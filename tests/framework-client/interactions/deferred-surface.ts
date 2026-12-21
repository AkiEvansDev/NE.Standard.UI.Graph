import { DeferredAssetsAttribute } from "../addressing/dom-attributes.ts";
import { isDeferredSurfaceTemplate, markDeferredAssetsPending } from "../addressing/deferred-surface.ts";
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
const inFlightDeferredSheets = new WeakSet<Element>();
const activeSheetLoads = new Map<string, Promise<void>>();
const activeModuleLoads = new Map<string, Promise<void>>();

/**
 * Replaces an inert deferred surface `<template>` inside `surface` with its live DOM fragment (or finishes loading deferred assets
 * preserved on `surface` by the pre-paint pass), flushes root mutations so core component engines adopt newly connected descendants
 * synchronously, and runs `onMount` hydration once any required add-on CSS/JS bundles have loaded.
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

            const rawPayload = readDeferredAssetsText(template, root);
            const pending = parsePendingDeferredAssets(rawPayload, resolveDocument(root));

            template.replaceWith(template.content);
            flushRootMutations(root);

            return runDeferredMount(surface, root, rawPayload, pending, onMount, importModule);
        }
    }

    if (surface.hasAttribute(DeferredAssetsAttribute)) {
        const rawPayload = surface.getAttribute(DeferredAssetsAttribute);

        surface.removeAttribute(DeferredAssetsAttribute);
        flushRootMutations(root);

        const pending = parsePendingDeferredAssets(rawPayload, resolveDocument(root));

        return runDeferredMount(surface, root, rawPayload, pending, onMount, importModule);
    }

    return false;
}

function runDeferredMount(
    surface: HTMLElement,
    root: ParentNode,
    rawPayload: string | null,
    pending: { readonly css: readonly string[]; readonly js: readonly string[] } | null,
    onMount: (() => void) | undefined,
    importModule: (href: string) => Promise<unknown>
): boolean {
    if (pending === null) {
        onMount?.();
        return true;
    }

    markDeferredAssetsPending(surface, true);
    const finishLoading = beginSurfaceCommandLoading(surface, "subtle");

    void ensureDeferredAssetsAsync(root, rawPayload, pending, importModule)
        .then(allLoaded => {
            if (!allLoaded && rawPayload !== null && rawPayload.trim().length > 0)
                surface.setAttribute(DeferredAssetsAttribute, rawPayload);
        })
        .finally(() => {
            markDeferredAssetsPending(surface, false);
            finishLoading();
        })
        .then(() => {
            flushRootMutations(root);
            onMount?.();
        });

    return true;
}

export function clearDeferredAssetCacheForTests(): void {
    loadedDeferredModules.clear();
    loadedDeferredSheets.clear();
    activeSheetLoads.clear();
    activeModuleLoads.clear();
}

function readDeferredAssetsText(template: Element, root: ParentNode): string | null {
    if (template.hasAttribute(DeferredAssetsAttribute))
        return template.getAttribute(DeferredAssetsAttribute);

    const doc = resolveDocument(root);
    const script = root.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)
        ?? doc?.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)
        ?? null;

    return script?.textContent ?? null;
}

function parsePendingDeferredAssets(
    rawPayload: string | null,
    doc: Document | null
): { readonly css: readonly string[]; readonly js: readonly string[] } | null {
    const text = rawPayload?.trim() ?? "";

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
    _rawPayload: string | null,
    pending: { readonly css: readonly string[]; readonly js: readonly string[] },
    importModule: (href: string) => Promise<unknown>
): Promise<boolean> {
    const doc = resolveDocument(root);
    const sheetTasks = pending.css.map(href => ensureSheetLoadedAsync(doc, href));
    const moduleTasks = pending.js.map(href => ensureModuleLoadedAsync(doc, href, importModule));
    const results = await Promise.allSettled([...sheetTasks, ...moduleTasks]);
    let allLoaded = true;

    for (const result of results) {
        if (result.status === "rejected") {
            allLoaded = false;
            logWarn("loading a deferred add-on bundle failed.", result.reason);
        }
    }

    return allLoaded;
}

async function ensureSheetLoadedAsync(doc: Document | null, href: string): Promise<void> {
    const key = normalizeAssetPath(href, doc);

    while (true) {
        if (loadedDeferredSheets.has(key) || collectExistingHrefPaths(doc, "link[rel='stylesheet'][href]").has(key))
            return;

        const existing = activeSheetLoads.get(key);

        if (existing !== undefined) {
            try {
                await existing;
                return;
            }
            catch {
                continue;
            }
        }

        const task = loadDeferredStylesheetAsync(doc, href);
        activeSheetLoads.set(key, task);

        try {
            await task;
            return;
        }
        finally {
            if (activeSheetLoads.get(key) === task)
                activeSheetLoads.delete(key);
        }
    }
}

async function ensureModuleLoadedAsync(
    doc: Document | null,
    href: string,
    importModule: (href: string) => Promise<unknown>
): Promise<void> {
    const resolved = resolveAssetHref(href, doc);

    while (true) {
        if (loadedDeferredModules.has(resolved) || collectExistingHrefs(doc, "script[type='module'][src]").has(resolved))
            return;

        const existing = activeModuleLoads.get(resolved);

        if (existing !== undefined) {
            try {
                await existing;
                return;
            }
            catch {
                continue;
            }
        }

        let rawLoad: Promise<unknown>;
        try {
            rawLoad = Promise.resolve(importModule(resolved));
        }
        catch (error) {
            rawLoad = Promise.reject(error);
        }

        const task = rawLoad.then(() => {
            loadedDeferredModules.add(resolved);
        });
        activeModuleLoads.set(resolved, task);

        try {
            await task;
            return;
        }
        finally {
            if (activeModuleLoads.get(resolved) === task)
                activeModuleLoads.delete(resolved);
        }
    }
}

function loadDeferredStylesheetAsync(doc: Document | null, href: string): Promise<void> {
    const key = normalizeAssetPath(href, doc);

    if (doc === null || doc.head === null || !("createElement" in doc)) {
        loadedDeferredSheets.add(key);
        return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
        const link = doc.createElement("link");
        let settled = false;
        const scheduleTimeout = typeof window !== "undefined" && typeof window.setTimeout === "function"
            ? window.setTimeout.bind(window)
            : globalThis.setTimeout.bind(globalThis);
        const cancelTimeout = typeof window !== "undefined" && typeof window.clearTimeout === "function"
            ? window.clearTimeout.bind(window)
            : globalThis.clearTimeout.bind(globalThis);
        const succeed = (): void => {
            if (settled)
                return;

            settled = true;
            cancelTimeout(timer);
            inFlightDeferredSheets.delete(link);
            loadedDeferredSheets.add(key);
            resolve();
        };
        const fail = (): void => {
            if (settled)
                return;

            settled = true;
            cancelTimeout(timer);
            inFlightDeferredSheets.delete(link);
            link.remove();
            reject(new Error(`Failed to load deferred stylesheet '${href}'.`));
        };
        const timer = scheduleTimeout(fail, DeferredStylesheetTimeoutMilliseconds);

        link.rel = "stylesheet";
        link.href = href;
        link.addEventListener("load", succeed, { once: true });
        link.addEventListener("error", fail, { once: true });
        inFlightDeferredSheets.add(link);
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
        if (inFlightDeferredSheets.has(element))
            continue;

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
