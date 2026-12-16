import { DeferredAssetsAttribute } from "../addressing/dom-attributes.ts";
import { isDeferredSurfaceTemplate } from "../addressing/deferred-surface.ts";
import { logWarn } from "../metadata/logger.ts";
import { flushRootMutations } from "./dom-mutations.ts";
import { beginSurfaceCommandLoading } from "./surface-loading.ts";

type DeferredAssetsPayload = {
    readonly css?: readonly string[] | null;
    readonly js?: readonly string[] | null;
};

const DeferredStylesheetTimeoutMilliseconds = 3000;
const loadedDeferredModules = new Set<string>();
const loadedDeferredSheets = new Set<string>();
let activeDeferredLoad: Promise<void> | null = null;

/**
 * Replaces an inert deferred surface `<template>` inside `surface` with its live DOM fragment, flushes root mutations so core
 * component engines adopt newly connected descendants synchronously, and runs `onMount` hydration (deferring `onMount` until any
 * lazy add-on CSS/JS bundles required by deferred templates have loaded and registered their sinks/operations/engines).
 */
export function mountDeferredSurface(
    surface: HTMLElement,
    root: ParentNode,
    onMount?: () => void,
    importModule: (href: string) => Promise<unknown> = href => import(/* @vite-ignore */ href)
): boolean {
    for (const child of surface.children) {
        if (child.localName === "template" && isDeferredSurfaceTemplate(child)) {
            const template = child as HTMLTemplateElement;

            if (template.content === undefined)
                return false;

            const pending = readPendingDeferredAssets(root);

            template.replaceWith(template.content);
            flushRootMutations(root);

            if (pending === null) {
                onMount?.();
                return true;
            }

            const finishLoading = beginSurfaceCommandLoading(surface, "subtle");

            void ensureDeferredAssetsAsync(root, pending, importModule)
                .then(() => {
                    flushRootMutations(root);
                    onMount?.();
                })
                .finally(finishLoading);

            return true;
        }
    }

    return false;
}

export function clearDeferredAssetCacheForTests(): void {
    loadedDeferredModules.clear();
    loadedDeferredSheets.clear();
    activeDeferredLoad = null;
}

function readPendingDeferredAssets(root: ParentNode): { readonly css: readonly string[]; readonly js: readonly string[] } | null {
    const doc = resolveDocument(root);
    const script = root.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)
        ?? doc?.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)
        ?? null;

    if (script === null)
        return null;

    const text = script.textContent?.trim() ?? "";

    if (text.length === 0)
        return null;

    let parsed: DeferredAssetsPayload;

    try {
        parsed = JSON.parse(text) as DeferredAssetsPayload;
    }
    catch {
        return null;
    }

    const existingSheets = collectExistingHrefPaths(doc, "link[rel='stylesheet'][href]");
    const existingModules = collectExistingHrefs(doc, "script[type='module'][src]");
    const pendingCss: string[] = [];
    const pendingJs: string[] = [];

    for (const href of parsed.css ?? []) {
        const key = normalizeAssetPath(href, doc);

        if (!loadedDeferredSheets.has(key) && !existingSheets.has(key))
            pendingCss.push(href);
    }

    for (const src of parsed.js ?? []) {
        const resolved = resolveAssetHref(src, doc);

        if (!loadedDeferredModules.has(resolved) && !existingModules.has(resolved))
            pendingJs.push(resolved);
    }

    if (pendingCss.length === 0 && pendingJs.length === 0)
        return null;

    return { css: pendingCss, js: pendingJs };
}

async function ensureDeferredAssetsAsync(
    root: ParentNode,
    pending: { readonly css: readonly string[]; readonly js: readonly string[] },
    importModule: (href: string) => Promise<unknown>
): Promise<void> {
    if (activeDeferredLoad !== null) {
        await activeDeferredLoad;
        const remaining = readPendingDeferredAssets(root);

        if (remaining === null)
            return;

        pending = remaining;
    }

    const doc = resolveDocument(root);
    const task = (async (): Promise<void> => {
        const sheetTasks = pending.css.map(href => loadDeferredStylesheetAsync(doc, href));
        const moduleTasks = pending.js.map(async href => {
            await importModule(href);
            loadedDeferredModules.add(href);
        });

        try {
            await Promise.all([...sheetTasks, ...moduleTasks]);
        }
        catch (error) {
            logWarn("loading a deferred add-on bundle failed.", error);
        }
    })();

    activeDeferredLoad = task;

    try {
        await task;
    }
    finally {
        if (activeDeferredLoad === task)
            activeDeferredLoad = null;
    }
}

function loadDeferredStylesheetAsync(doc: Document | null, href: string): Promise<void> {
    const key = normalizeAssetPath(href, doc);
    loadedDeferredSheets.add(key);

    if (doc === null || doc.head === null || !("createElement" in doc))
        return Promise.resolve();

    return new Promise(resolve => {
        const link = doc.createElement("link");
        let settled = false;
        const finish = (): void => {
            if (settled)
                return;

            settled = true;
            if (typeof window !== "undefined")
                window.clearTimeout(timer);
            resolve();
        };
        const timer = typeof window !== "undefined"
            ? window.setTimeout(finish, DeferredStylesheetTimeoutMilliseconds)
            : 0;

        link.rel = "stylesheet";
        link.href = href;
        link.addEventListener("load", finish, { once: true });
        link.addEventListener("error", finish, { once: true });
        doc.head.append(link);
    });
}

function resolveDocument(root: ParentNode): Document | null {
    if ("head" in root && "createElement" in root)
        return root as Document;

    const owner = (root as Node).ownerDocument;

    if (owner !== null && owner !== undefined)
        return owner;

    return null;
}

function resolveAssetHref(href: string, doc: Document | null): string {
    const origin = doc?.location?.origin ?? (typeof window !== "undefined" ? window.location?.origin : undefined);

    if (typeof origin === "string" && origin.startsWith("http")) {
        try {
            return new URL(href, origin).href;
        }
        catch {
            return href;
        }
    }

    return href;
}

function normalizeAssetPath(href: string, doc: Document | null): string {
    const resolved = resolveAssetHref(href, doc);

    if (resolved.startsWith("http")) {
        try {
            return new URL(resolved).pathname;
        }
        catch {
            return href;
        }
    }

    const query = href.indexOf("?");
    return query >= 0 ? href.slice(0, query) : href;
}

function collectExistingHrefPaths(doc: Document | null, selector: string): Set<string> {
    const set = new Set<string>();

    if (doc === null)
        return set;

    for (const element of doc.querySelectorAll<HTMLElement>(selector)) {
        const raw = element.getAttribute("href") ?? "";

        if (raw.length > 0)
            set.add(normalizeAssetPath(raw, doc));
    }

    return set;
}

function collectExistingHrefs(doc: Document | null, selector: string): Set<string> {
    const set = new Set<string>();

    if (doc === null)
        return set;

    for (const element of doc.querySelectorAll<HTMLElement>(selector)) {
        const raw = element.getAttribute("src") ?? "";

        if (raw.length > 0)
            set.add(resolveAssetHref(raw, doc));
    }

    return set;
}
