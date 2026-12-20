// `.ts` on value imports: `node --test` loads this module directly.
import {
    ComponentNameAttribute, ConnectionAttribute, DeferredAssetsAttribute, FormsHolderAttribute, HydrationAttribute,
    KeyboardUpAttribute, MetadataAttribute, NotificationHostClass, PageTemporalAttribute, RegionAttribute, RootAttribute,
    StringsAttribute, ThemeColorsAttribute, ThemeStylesheetAttribute, writeAttribute
} from "../addressing/dom-attributes.ts";
import { applyPrePaintPass } from "../rendering/pre-paint-pass.ts";
import { logWarn } from "../metadata/logger.ts";
import { isLocalRoute } from "../rendering/url-safety.ts";

export const SoftNavigationHeader = "X-NE-Navigation";
export const ClientWindowHeader = "X-NE-Window";
export const SessionIssuedHeader = "X-NE-Session-Issued";
export const MetadataHeader = "X-NE-Metadata";
export const StylesHeader = "X-NE-Styles";
export const ModulesHeader = "X-NE-Modules";

export type SoftNavigationAssetPrefetch = {
    readonly conflict: boolean;
    readonly stylesheets: ReadonlyMap<string, Promise<void>>;
    readonly modules: ReadonlyMap<string, Promise<void>>;
    readonly appendedLinks: HTMLLinkElement[];
};

const StylesheetLoadTimeoutMilliseconds = 3000;
const NotificationWidthPrefix = ":root{--ui-notification-width:";
const KeptHtmlAttributes = new Set([ConnectionAttribute, KeyboardUpAttribute]);
const SideRegions: readonly string[] = ["left-side", "right-side"];

export type SavedScrollPosition = {
    readonly top: number;
    readonly left: number;
};

/** Resolves `url` when it names another application route on this origin; null when it stays on this route or leaves the app. */
export function isSoftNavigableUrl(url: string, currentLocation: Pick<Location, "href" | "origin" | "pathname">): URL | null {
    const target = tryParseUrl(url, currentLocation.href);

    if (target === null || target.origin !== currentLocation.origin || target.pathname === currentLocation.pathname)
        return null;

    if (target.pathname === "/_ne" || target.pathname.startsWith("/_ne/"))
        return null;

    return isLocalRoute(`${target.pathname}${target.search}${target.hash}`) ? target : null;
}

/** Records scroll offsets of named elements and scrollers inside `left-side` and `right-side` without reading layout box sizes. */
export function captureSideScroll(root: ParentNode): ReadonlyMap<string, SavedScrollPosition> {
    const saved = new Map<string, SavedScrollPosition>();

    for (const sideName of SideRegions) {
        const region = root.querySelector<HTMLElement>(`[${RegionAttribute}="${sideName}"]`);

        if (region === null)
            continue;

        for (const named of region.querySelectorAll<HTMLElement>(`[${ComponentNameAttribute}]`)) {
            const name = named.getAttribute(ComponentNameAttribute);

            if (name === null || name.length === 0)
                continue;

            if (named.scrollTop > 0 || named.scrollLeft > 0)
                saved.set(`name:${name}`, { top: named.scrollTop, left: named.scrollLeft });

            if (named.children.length > 0)
                captureDescendants(named, `within:${name}\0`, saved);
        }
    }

    return saved;
}

function captureDescendants(parent: Element, prefix: string, saved: Map<string, SavedScrollPosition>): void {
    const children = parent.children;

    for (let index = 0; index < children.length; index++) {
        const child = children[index] as HTMLElement;
        const ownName = child.getAttribute(ComponentNameAttribute);

        if (ownName !== null && ownName.length > 0)
            continue;

        const step = `${prefix}${index}:${child.tagName}`;

        if (child.scrollTop > 0 || child.scrollLeft > 0)
            saved.set(step, { top: child.scrollTop, left: child.scrollLeft });

        if (child.children.length > 0)
            captureDescendants(child, `${step}/`, saved);
    }
}

/** Restores side-region scroll offsets captured by `captureSideScroll` onto matching `[data-ui-name]` hosts in `root`. */
export function restoreSideScroll(root: ParentNode, saved: ReadonlyMap<string, SavedScrollPosition>): void {
    if (saved.size === 0)
        return;

    const namedByKey = new Map<string, HTMLElement>();

    for (const sideName of SideRegions) {
        const region = root.querySelector<HTMLElement>(`[${RegionAttribute}="${sideName}"]`);

        if (region === null)
            continue;

        for (const named of region.querySelectorAll<HTMLElement>(`[${ComponentNameAttribute}]`)) {
            const name = named.getAttribute(ComponentNameAttribute);

            if (name !== null && name.length > 0 && !namedByKey.has(name))
                namedByKey.set(name, named);
        }
    }

    if (namedByKey.size === 0)
        return;

    for (const [key, position] of saved) {
        if (key.startsWith("name:")) {
            const target = namedByKey.get(key.slice(5));

            if (target !== undefined) {
                target.scrollTop = position.top;
                target.scrollLeft = position.left;
            }

            continue;
        }

        if (!key.startsWith("within:"))
            continue;

        const separator = key.indexOf("\0", 7);

        if (separator < 0)
            continue;

        const host = namedByKey.get(key.slice(7, separator));

        if (host === undefined)
            continue;

        const target = resolveDescendant(host, key.slice(separator + 1));

        if (target !== null) {
            target.scrollTop = position.top;
            target.scrollLeft = position.left;
        }
    }
}

function resolveDescendant(host: HTMLElement, path: string): HTMLElement | null {
    let current: HTMLElement = host;

    for (const part of path.split("/")) {
        const colon = part.indexOf(":");

        if (colon <= 0)
            return null;

        const index = Number.parseInt(part.slice(0, colon), 10);
        const tag = part.slice(colon + 1);
        const next = current.children[index] as HTMLElement | undefined;

        if (next === undefined || next.tagName !== tag)
            return null;

        const ownName = next.getAttribute(ComponentNameAttribute);

        if (ownName !== null && ownName.length > 0)
            return null;

        current = next;
    }

    return current;
}

/**
 * Starts loading add-on stylesheets and module scripts advertised on soft-navigation response headers so they transfer in parallel
 * with the HTML body stream; `syncDocumentHeadAsync` awaits and reconciles the started loads once the HTML document is parsed.
 */
export function prefetchSoftNavigationAssets(
    currentDoc: Document,
    stylesHeader: string | null,
    modulesHeader: string | null,
    loadedModules: Set<string>,
    importModule: (href: string) => Promise<unknown>
): SoftNavigationAssetPrefetch {
    const stylesheets = new Map<string, Promise<void>>();
    const modules = new Map<string, Promise<void>>();
    const appendedLinks: HTMLLinkElement[] = [];
    const styleHrefs = splitHeaderAssetList(stylesHeader);
    const moduleHrefs = splitHeaderAssetList(modulesHeader);

    if (styleHrefs.length === 0 && moduleHrefs.length === 0)
        return { conflict: false, stylesheets, modules, appendedLinks };

    const origin = currentDoc.location.origin;
    const existingVersions = collectAssetVersions(currentDoc, origin);

    for (const raw of [...styleHrefs, ...moduleHrefs]) {
        const resolved = tryParseUrl(raw, origin);

        if (resolved === null)
            continue;

        const existingSearch = existingVersions.get(resolved.pathname);

        if (existingSearch !== undefined && existingSearch !== resolved.search)
            return { conflict: true, stylesheets, modules, appendedLinks };
    }

    for (const href of styleHrefs) {
        const resolved = tryParseUrl(href, origin);

        if (resolved === null || existingVersions.has(resolved.pathname) || stylesheets.has(resolved.pathname))
            continue;

        const load = loadStylesheetAsync(currentDoc, href, appendedLinks);
        load.catch(() => { });
        stylesheets.set(resolved.pathname, load);
    }

    for (const src of moduleHrefs) {
        const resolved = tryParseUrl(src, origin);

        if (resolved === null || existingVersions.has(resolved.pathname) || loadedModules.has(resolved.href) || modules.has(resolved.href))
            continue;

        const load = Promise.resolve().then(() => importModule(resolved.href)).then(() => {
            loadedModules.add(resolved.href);
        });
        load.catch(() => { });
        modules.set(resolved.href, load);
    }

    return { conflict: false, stylesheets, modules, appendedLinks };
}

export function discardSoftNavigationPrefetch(prefetched: SoftNavigationAssetPrefetch | undefined): void {
    if (prefetched === undefined)
        return;

    for (const link of prefetched.appendedLinks)
        link.remove();
}

function splitHeaderAssetList(header: string | null): string[] {
    if (header === null || header.trim().length === 0)
        return [];

    return header.split(",").map(item => item.trim()).filter(item => item.length > 0);
}

/**
 * Verifies core bundle versions match, loads any add-on stylesheets and module scripts required by `nextDoc` before paint,
 * and updates title, icon, theme, notification width, font preloads, and temporal JSON in `currentDoc.head`.
 */
export async function syncDocumentHeadAsync(
    currentDoc: Document,
    nextDoc: Document,
    loadedModules: Set<string>,
    importModule: (href: string) => Promise<unknown>,
    prefetched?: SoftNavigationAssetPrefetch
): Promise<boolean> {
    if (prefetched?.conflict === true) {
        discardSoftNavigationPrefetch(prefetched);
        return false;
    }

    const origin = currentDoc.location.origin;
    const ignoredLinks = prefetched === undefined || prefetched.appendedLinks.length === 0 ? null : new Set<Element>(prefetched.appendedLinks);
    const existingVersions = collectAssetVersions(currentDoc, origin, ignoredLinks);

    for (const element of nextDoc.querySelectorAll<HTMLElement>("link[rel='stylesheet'][href], script[type='module'][src]")) {
        if (element.hasAttribute(ThemeStylesheetAttribute))
            continue;

        const raw = element.getAttribute("href") ?? element.getAttribute("src") ?? "";
        const resolved = tryParseUrl(raw, origin);

        if (resolved === null)
            continue;

        const existingSearch = existingVersions.get(resolved.pathname);

        if (existingSearch !== undefined && existingSearch !== resolved.search) {
            discardSoftNavigationPrefetch(prefetched);
            return false;
        }
    }

    const pendingSheets: Promise<void>[] = [];
    const appendedLinks: HTMLLinkElement[] = prefetched === undefined ? [] : [...prefetched.appendedLinks];

    if (prefetched !== undefined) {
        for (const [pathname, started] of prefetched.stylesheets) {
            existingVersions.set(pathname, "");
            pendingSheets.push(started);
        }
    }

    for (const nextSheet of nextDoc.head.querySelectorAll<HTMLLinkElement>("link[rel='stylesheet'][href]")) {
        if (nextSheet.hasAttribute(ThemeStylesheetAttribute))
            continue;

        const href = nextSheet.getAttribute("href") ?? "";
        const resolved = tryParseUrl(href, origin);

        if (resolved === null || existingVersions.has(resolved.pathname))
            continue;

        existingVersions.set(resolved.pathname, resolved.search);
        pendingSheets.push(loadStylesheetAsync(currentDoc, href, appendedLinks));
    }

    const seenModules = new Set<string>();
    const pendingModules: Promise<void>[] = [];

    if (prefetched !== undefined) {
        for (const [href, started] of prefetched.modules) {
            seenModules.add(href);
            pendingModules.push(started);
        }
    }

    for (const nextModule of nextDoc.querySelectorAll<HTMLScriptElement>("script[type='module'][src]")) {
        const src = nextModule.getAttribute("src") ?? "";
        const resolved = tryParseUrl(src, origin);

        if (resolved === null || existingVersions.has(resolved.pathname) || loadedModules.has(resolved.href) || seenModules.has(resolved.href))
            continue;

        seenModules.add(resolved.href);
        pendingModules.push(Promise.resolve().then(() => importModule(resolved.href)).then(() => {
            loadedModules.add(resolved.href);
        }));
    }

    if (pendingSheets.length > 0 || pendingModules.length > 0) {
        try {
            await Promise.all([...pendingSheets, ...pendingModules]);
        }
        catch (error) {
            for (const link of appendedLinks)
                link.remove();

            logWarn("loading an add-on asset during soft navigation failed; falling back to a full page load.", error);
            return false;
        }
    }

    syncPreloadFonts(currentDoc, nextDoc, origin);
    currentDoc.title = nextDoc.title;
    syncIconLink(currentDoc.head, nextDoc.head);
    syncThemeStylesheet(currentDoc.head, nextDoc.head);
    syncOptionalElement(currentDoc.head, nextDoc.head, `style[${ThemeColorsAttribute}]`);
    syncNotificationWidthStyle(currentDoc.head, nextDoc.head);
    syncOptionalElement(currentDoc.head, nextDoc.head, `script[${PageTemporalAttribute}]`);

    return true;
}

/** Replaces the shell root, hidden form owners, metadata, strings, and hydration JSON in `currentDoc.body` from `nextDoc`. */
export function swapDocumentBody(currentDoc: Document, nextDoc: Document, search = ""): boolean {
    const currentRoot = currentDoc.querySelector(`form[${RootAttribute}]`);
    const nextRoot = nextDoc.querySelector(`form[${RootAttribute}]`);

    if (currentRoot === null || nextRoot === null)
        return false;

    syncHtmlAttributes(currentDoc.documentElement, nextDoc.documentElement);

    const toastHost = currentDoc.querySelector(`.${NotificationHostClass}`);

    if (toastHost !== null) {
        while (toastHost.firstElementChild !== null)
            toastHost.firstElementChild.remove();
    }

    const importedRoot = currentDoc.importNode(nextRoot, true);

    applyPrePaintPass(importedRoot, currentDoc, search);
    replaceElement(currentRoot, importedRoot);

    syncBodySlot(currentDoc, nextDoc, `[${FormsHolderAttribute}]`);
    syncBodySlot(currentDoc, nextDoc, `script[${MetadataAttribute}]`);
    syncBodySlot(currentDoc, nextDoc, `script[${StringsAttribute}]`);
    syncBodySlot(currentDoc, nextDoc, `script[${HydrationAttribute}]`);
    syncBodySlot(currentDoc, nextDoc, `script[${DeferredAssetsAttribute}]`);

    return true;
}

export function collectInitialModules(doc: Document): Set<string> {
    const modules = new Set<string>();
    const origin = doc.location.origin;

    for (const script of doc.querySelectorAll<HTMLScriptElement>("script[type='module'][src]")) {
        const resolved = tryParseUrl(script.getAttribute("src") ?? "", origin);

        if (resolved !== null)
            modules.add(resolved.href);
    }

    return modules;
}

export function tryParseUrl(url: string, base: string): URL | null {
    try {
        return new URL(url, base);
    }
    catch {
        return null;
    }
}

function collectAssetVersions(doc: Document, origin: string, ignored: ReadonlySet<Element> | null = null): Map<string, string> {
    const versions = new Map<string, string>();

    for (const element of doc.querySelectorAll<HTMLElement>("link[rel='stylesheet'][href], script[type='module'][src]")) {
        if (ignored?.has(element) === true || element.hasAttribute(ThemeStylesheetAttribute))
            continue;

        const raw = element.getAttribute("href") ?? element.getAttribute("src") ?? "";
        const resolved = tryParseUrl(raw, origin);

        if (resolved !== null)
            versions.set(resolved.pathname, resolved.search);
    }

    return versions;
}

function loadStylesheetAsync(doc: Document, href: string, appendedLinks: HTMLLinkElement[]): Promise<void> {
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
            resolve();
        };
        const fail = (): void => {
            if (settled)
                return;

            settled = true;
            cancelTimeout(timer);
            link.remove();
            reject(new Error(`Failed to load stylesheet '${href}'.`));
        };
        const timer = scheduleTimeout(fail, StylesheetLoadTimeoutMilliseconds);

        link.rel = "stylesheet";
        link.href = href;
        link.addEventListener("load", succeed, { once: true });
        link.addEventListener("error", fail, { once: true });
        appendedLinks.push(link);
        doc.head.append(link);
    });
}

function syncPreloadFonts(currentDoc: Document, nextDoc: Document, origin: string): void {
    const existing = new Set<string>();

    for (const link of currentDoc.head.querySelectorAll<HTMLLinkElement>("link[rel='preload'][as='font'][href]")) {
        const resolved = tryParseUrl(link.getAttribute("href") ?? "", origin);

        if (resolved !== null)
            existing.add(resolved.pathname);
    }

    for (const nextLink of nextDoc.head.querySelectorAll<HTMLLinkElement>("link[rel='preload'][as='font'][href]")) {
        const resolved = tryParseUrl(nextLink.getAttribute("href") ?? "", origin);

        if (resolved === null || existing.has(resolved.pathname))
            continue;

        existing.add(resolved.pathname);
        currentDoc.head.append(currentDoc.importNode(nextLink, true));
    }
}

function syncIconLink(currentHead: HTMLHeadElement, nextHead: HTMLHeadElement): void {
    const nextIcon = nextHead.querySelector<HTMLLinkElement>("link[rel='icon']");

    if (nextIcon === null)
        return;

    const currentIcon = currentHead.querySelector<HTMLLinkElement>("link[rel='icon']");

    if (currentIcon === null) {
        currentHead.append(currentHead.ownerDocument.importNode(nextIcon, true));
        return;
    }

    writeAttribute(currentIcon, "href", nextIcon.getAttribute("href"));
    writeAttribute(currentIcon, "type", nextIcon.getAttribute("type"));
}

function syncThemeStylesheet(currentHead: HTMLHeadElement, nextHead: HTMLHeadElement): void {
    const nextTheme = nextHead.querySelector<HTMLLinkElement>(`link[${ThemeStylesheetAttribute}]`);
    const currentTheme = currentHead.querySelector<HTMLLinkElement>(`link[${ThemeStylesheetAttribute}]`);

    if (nextTheme !== null && currentTheme !== null)
        writeAttribute(currentTheme, "href", nextTheme.getAttribute("href"));
}

function syncOptionalElement(currentHead: HTMLHeadElement, nextHead: HTMLHeadElement, selector: string): void {
    const current = currentHead.querySelector(selector);
    const next = nextHead.querySelector(selector);

    if (next === null) {
        current?.remove();
        return;
    }

    if (current === null) {
        currentHead.append(currentHead.ownerDocument.importNode(next, true));
        return;
    }

    if (current.textContent !== next.textContent)
        current.textContent = next.textContent;
}

function syncNotificationWidthStyle(currentHead: HTMLHeadElement, nextHead: HTMLHeadElement): void {
    const findWidthStyle = (head: HTMLHeadElement): HTMLStyleElement | null => {
        for (const style of head.querySelectorAll("style")) {
            if ((style.textContent ?? "").startsWith(NotificationWidthPrefix))
                return style;
        }

        return null;
    };

    const current = findWidthStyle(currentHead);
    const next = findWidthStyle(nextHead);

    if (next !== null && current !== null && current.textContent !== next.textContent)
        current.textContent = next.textContent;
}

function syncHtmlAttributes(currentHtml: HTMLElement, nextHtml: HTMLElement): void {
    for (const name of currentHtml.getAttributeNames()) {
        if (!KeptHtmlAttributes.has(name) && !nextHtml.hasAttribute(name))
            currentHtml.removeAttribute(name);
    }

    for (const name of nextHtml.getAttributeNames()) {
        if (!KeptHtmlAttributes.has(name))
            writeAttribute(currentHtml, name, nextHtml.getAttribute(name));
    }
}

function syncBodySlot(currentDoc: Document, nextDoc: Document, selector: string): void {
    const current = currentDoc.body.querySelector(selector);
    const next = nextDoc.body.querySelector(selector);

    if (next === null) {
        current?.remove();
        return;
    }

    const imported = currentDoc.importNode(next, true);

    if (current !== null)
        replaceElement(current, imported);
    else
        currentDoc.body.append(imported);
}

function replaceElement(current: Element, replacement: Node): void {
    if (typeof current.replaceWith === "function") {
        current.replaceWith(replacement);
        return;
    }

    const parent = current.parentElement;

    if (parent !== null)
        parent.insertBefore(replacement, current);

    current.remove();
}
