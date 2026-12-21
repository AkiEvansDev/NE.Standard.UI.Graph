// Shared pre-paint DOM pass run both incrementally as the initial HTML parser streams elements in (`boot.ts`) and synchronously on an
// incoming document's root before `swapDocumentBody` attaches it during cross-route soft navigation (`soft-navigation-dom.ts`).

import { AddressKeyAttribute, ComponentKeyAttribute, ComponentNameAttribute, DeferredAssetsAttribute, DrawerTemplateAttribute, FileTileClass, FileTileSizeAttribute, FileTileSizeClass, FrameworkAttributePrefix, MenuRailTiersAttribute, PageWrittenAttribute, pinnedAttribute, RootAttribute, TabActionsAttribute, TabCaptionClass, TabCaptionSelectedClass, TabItemClass, TabItemLabelClass, TabItemPageClass, TabItemSelectedClass, TabKeyAttribute, TabPageAttribute, TabsClass, TabsSelectedAttribute, TabsViewClass, TabTemplateAttribute, TimestampClass, TimestampFormatAttribute, TimestampTextClass, TooltipAttribute, TreeRootClass, TreeRowClass, WordsAttribute, WordsTextTarget, writeAttribute } from "../addressing/dom-attributes.ts";
import { formatFileSize, serverFileSizePaint, tileSizeText } from "./file-size.ts";
import { PageWrittenMarkSelector, paintedOfMark, readPageTemporal, readPageWrittenAttribute, serverMomentPaint } from "./first-paint-words.ts";
import type { PaintedValue } from "./first-paint-words.ts";
import { fitGlyphEdges, GlyphEdgeHostSelector } from "./glyph-edge.ts";
import { fitMenuShape } from "./menu-shape.ts";
import { fitTierClasses, TierClassSelector } from "./tier-class.ts";
import { syncStyleHook } from "./style-hooks.ts";
import type { TemporalLanguage } from "./temporal-format.ts";
import { AwaitsDrawSelector, holdRegionOf } from "./region-hold.ts";
import { declaredTheme, markThemeChoice, ThemeFieldPartSelector } from "./theme-choice.ts";
import { formatTimestamp, readInstant, readTimestampFormat, timestampText } from "./timestamp-format.ts";
import type { TimestampWords } from "./timestamp-format.ts";
import { LegacyTreeFoldSlots, readTreeFold, treeFoldWalk } from "./tree-boot-fold.ts";

const KeyPrefix = "ne.ui:";
const KeySuffix = ":boot";
const TextPlace = "#text";
const AnyPlace = "*";

type BootPatch = {
    readonly selector?: string;
    readonly root?: boolean;
    readonly attributes?: Readonly<Record<string, string | null>>;
    readonly styles?: Readonly<Record<string, string>>;
    readonly fold?: unknown;
};

type BootJob = {
    readonly selector: string;
    readonly apply: (element: Element) => boolean;
    readonly done: WeakSet<Element>;
    readonly pending: Set<Element>;
};

export type PrePaintPass = {
    visit(root: Element): void;
    retryPending(): void;
};

/** Builds a stateful pre-paint pass against `doc` and URL `search` (`streaming = true` while initial HTML parsing is still loading). */
export function createPrePaintPass(doc: Document, search = "", streaming = false): PrePaintPass {
    const jobs: BootJob[] = [];
    const unwritten = new WeakMap<Element, Map<string, PaintedValue[]>>();
    const treeWalks = new WeakMap<Element, (row: Element) => boolean>();
    const patchesByName = readPatches();
    const temporal = readPageTemporal(doc);

    if (patchesByName.size > 0) {
        jobs.push(job(`[${DrawerTemplateAttribute}]`, element => restoreDeferredDrawerPin(element, patchesByName)));
        jobs.push(job(`[${ComponentNameAttribute}]`, element => applyPatches(element, patchesByName)));
    }

    if ([...patchesByName.values()].some(patches => patches.some(patch => patch.fold !== undefined))) {
        jobs.push(job(`.${TreeRowClass}`, row => {
            const tree = row.closest(`.${TreeRootClass}`);
            const walk = tree === null ? undefined : treeWalks.get(tree);

            return walk === undefined || walk(row);
        }));
    }

    jobs.push(job(AwaitsDrawSelector, element => {
        holdRegionOf(element);
        return true;
    }));

    jobs.push(job(TierClassSelector, element => {
        fitTierClasses(element);
        return true;
    }));

    jobs.push(job(`[${MenuRailTiersAttribute}]`, element => {
        fitMenuShape(element);
        return true;
    }));

    const theme = declaredTheme(doc);

    jobs.push(job(ThemeFieldPartSelector, element => {
        markThemeChoice(element, theme);
        return true;
    }));

    const language = doc.documentElement.getAttribute("lang") ?? doc.documentElement.lang ?? "";
    const words: TimestampWords | null = temporal === null ? null : { temporal, language };
    const now = Date.now();

    if (temporal !== null && words !== null)
        jobs.push(job(`.${TimestampClass}`, element => writeTimestamp(element, temporal, words, now)));

    jobs.push(job(PageWrittenMarkSelector, element => writePageWrittenWords(element)));
    jobs.push(job(`[${PageWrittenAttribute}]`, element => writeValues(element, AnyPlace, () => readPageWrittenAttribute(element.getAttribute(PageWrittenAttribute)))));
    jobs.push(job(`.${FileTileClass}`, element => writeTileSize(element)));

    if (search.length > 1) {
        const query = new URLSearchParams(search);

        jobs.push(job(`[${AddressKeyAttribute}]`, element => applyAddressTab(element, query)));
    }

    jobs.push(job(GlyphEdgeHostSelector, element => {
        fitGlyphEdges(element);
        return !streaming || doc.readyState !== "loading";
    }));

    function job(selector: string, apply: (element: Element) => boolean): BootJob {
        return { selector, apply, done: new WeakSet<Element>(), pending: new Set<Element>() };
    }

    function restoreDeferredDrawerPin(templateElement: Element, byName: ReadonlyMap<string, readonly BootPatch[]>): boolean {
        const template = templateElement as HTMLTemplateElement;
        const fragment = template.content;

        if (fragment === undefined || !("querySelector" in fragment))
            return true;

        const named = fragment.querySelector(`[${ComponentNameAttribute}]`);

        if (named === null)
            return true;

        const patches = byName.get(named.getAttribute(ComponentNameAttribute) ?? "");

        if (patches === undefined)
            return true;

        const pinnedLeft = pinnedAttribute("left-side");
        const pinnedRight = pinnedAttribute("right-side");
        const hasPinPatch = patches.some(patch =>
            patch.root === true &&
            patch.attributes !== undefined &&
            (Object.hasOwn(patch.attributes, pinnedLeft) || Object.hasOwn(patch.attributes, pinnedRight))
        );

        if (!hasPinPatch)
            return true;

        const root = templateElement.closest(`[${RootAttribute}]`);

        if (root === null)
            return false;

        for (const patch of patches) {
            if (patch.root !== true || patch.attributes === undefined)
                continue;

            for (const [name, value] of Object.entries(patch.attributes)) {
                if (isAllowedAttributeName(name))
                    writeAttribute(root, name, value);
            }
        }

        const win = doc.defaultView;

        if (win === null || typeof win.innerWidth !== "number" || win.innerWidth >= 1280) {
            const parent = template.parentElement;

            if (parent !== null) {
                const deferredAssets = template.getAttribute(DeferredAssetsAttribute)
                    ?? doc.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)?.textContent?.trim()
                    ?? "";

                if (deferredAssets.length > 0) {
                    preloadDeferredStylesheets(doc, deferredAssets);
                    writeAttribute(parent, DeferredAssetsAttribute, deferredAssets);
                }
            }

            template.replaceWith(fragment);

            if (parent !== null)
                visit(parent);
        }

        return true;
    }

    function applyPatches(element: Element, byName: ReadonlyMap<string, readonly BootPatch[]>): boolean {
        const patches = byName.get(element.getAttribute(ComponentNameAttribute) ?? "");

        if (patches === undefined)
            return true;

        let complete = true;

        for (const patch of patches) {
            if (patch.fold !== undefined) {
                const fold = readTreeFold(patch.fold);

                if (fold !== null && !treeWalks.has(element))
                    treeWalks.set(element, treeFoldWalk(fold));

                continue;
            }

            const root = patch.root === true ? element.closest(`[${RootAttribute}]`) : null;
            const targets = patch.root === true ? (root === null ? [] : [root]) : patch.selector === undefined ? [element] : [...element.querySelectorAll(patch.selector)];

            if (patch.selector !== undefined || targets.length === 0)
                complete = false;

            for (const target of targets) {
                for (const [name, value] of Object.entries(patch.attributes ?? {})) {
                    if (!isAllowedAttributeName(name))
                        continue;

                    writeAttribute(target, name, value);
                }

                if (typeof target === "object" && target !== null && "style" in target) {
                    const style = (target as HTMLElement).style;

                    for (const [property, value] of Object.entries(patch.styles ?? {})) {
                        if (property.startsWith("--") && style.getPropertyValue?.(property) !== value) {
                            style.setProperty(property, value);
                            syncStyleHook(target, property);
                        }
                    }
                }
            }
        }

        return complete;
    }

    function writeTimestamp(element: Element, pageTemporal: TemporalLanguage, tsWords: TimestampWords, instantNow: number): boolean {
        const instant = readInstant(element.getAttribute("datetime"));
        const text = element.querySelector(`.${TimestampTextClass}`);

        if (instant === null)
            return true;

        const format = readTimestampFormat(element.getAttribute(TimestampFormatAttribute));

        if (text === null || text.textContent !== serverMomentPaint({ instant, format }, pageTemporal))
            return false;

        text.textContent = timestampText(instant, format, tsWords, instantNow);
        return true;
    }

    function writePageWrittenWords(element: Element): boolean {
        let marks: Record<string, unknown>;

        try {
            marks = JSON.parse(element.getAttribute(WordsAttribute) ?? "{}") as Record<string, unknown>;
        }
        catch {
            return true;
        }

        let complete = true;

        for (const [target, mark] of Object.entries(marks))
            complete = writeValues(element, target === WordsTextTarget ? TextPlace : target, () => paintedOfMark(mark)) && complete;

        return complete;
    }

    function writeValues(element: Element, place: string, read: () => PaintedValue[]): boolean {
        let places = unwritten.get(element);

        if (places === undefined) {
            places = new Map<string, PaintedValue[]>();
            unwritten.set(element, places);
        }

        let left = places.get(place);

        if (left === undefined) {
            left = read();
            places.set(place, left);
        }

        while (left.length > 0) {
            const writing = writingOf(left[0]);

            if (writing !== null && !replacePaint(element, place, writing.painted, writing.written))
                return false;

            left.shift();
        }

        return true;
    }

    function writingOf(value: PaintedValue): { readonly painted: string; readonly written: string } | null {
        if ("bytes" in value)
            return { painted: serverFileSizePaint(value.bytes), written: formatFileSize(value.bytes, language) };

        if (temporal === null || words === null)
            return null;

        return { painted: serverMomentPaint(value, temporal), written: formatTimestamp(value.instant, value.format, words, now) };
    }

    function replacePaint(element: Element, place: string, painted: string, written: string): boolean {
        if (place === TextPlace || place === AnyPlace) {
            if (typeof doc.createTreeWalker === "function") {
                const texts = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);

                for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
                    const text = node as Text;
                    const at = text.data.indexOf(painted);

                    if (at >= 0) {
                        text.data = text.data.slice(0, at) + written + text.data.slice(at + painted.length);
                        return true;
                    }
                }
            }
            else if (replaceInTextLeaves(element, painted, written)) {
                return true;
            }
        }

        if (place === TextPlace)
            return false;

        for (const attribute of [...element.attributes]) {
            if ((place === AnyPlace ? (attribute.name.startsWith(FrameworkAttributePrefix) && attribute.name !== TooltipAttribute) : attribute.name !== place) || !attribute.value.includes(painted))
                continue;

            element.setAttribute(attribute.name, attribute.value.replace(painted, () => written));
            return true;
        }

        return false;
    }

    function writeTileSize(tile: Element): boolean {
        let size: Element | null = null;

        for (const child of tile.children) {
            if (child.classList.contains(FileTileSizeClass)) {
                size = child;
                break;
            }
        }

        if (size === null)
            return false;

        const text = tileSizeText(tile.getAttribute(FileTileSizeAttribute), language);

        if (size.textContent !== text)
            size.textContent = text;

        return true;
    }

    function applyAddressTab(strip: Element, query: URLSearchParams): boolean {
        const key = strip.getAttribute(AddressKeyAttribute)?.trim() ?? "";

        if (key.length === 0)
            return true;

        const requested = query.get(key);

        if (requested === null || requested.length === 0)
            return true;

        const finished = !streaming || doc.readyState !== "loading";

        if (strip.classList.contains(TabsClass)) {
            const captions = [...strip.querySelectorAll(`.${TabCaptionClass}`)].filter(caption => caption.closest(`.${TabsClass}`) === strip);

            if (!captions.some(caption => caption.getAttribute(TabKeyAttribute) === requested))
                return finished;

            writeAttribute(strip, TabsSelectedAttribute, requested);

            for (const caption of captions) {
                const own = caption.getAttribute(TabKeyAttribute) === requested;

                caption.classList.toggle(TabCaptionSelectedClass, own);
                writeAttribute(caption, "aria-selected", own ? "true" : "false");
            }

            for (const group of strip.querySelectorAll<HTMLElement>(`[${TabActionsAttribute}]`)) {
                if (group.closest(`.${TabsClass}`) === strip)
                    group.hidden = group.getAttribute(TabActionsAttribute) !== requested;
            }

            for (const page of strip.querySelectorAll<HTMLElement>(`[${TabPageAttribute}]`)) {
                if (page.closest(`.${TabsClass}`) === strip) {
                    const own = page.getAttribute(TabPageAttribute) === requested;

                    page.hidden = !own;

                    if (own)
                        unwrapDeferredTabPage(page);
                }
            }

            return finished;
        }

        if (strip.classList.contains(TabsViewClass)) {
            const items = [...strip.querySelectorAll(`.${TabItemClass}`)].filter(item => item.closest(`.${TabsViewClass}`) === strip);
            const keyOf = (item: Element): string => item.closest(`[${ComponentKeyAttribute}]`)?.getAttribute(ComponentKeyAttribute) ?? "";

            if (!items.some(item => keyOf(item) === requested))
                return finished;

            writeAttribute(strip, TabsSelectedAttribute, requested);

            for (const item of items) {
                const own = keyOf(item) === requested;

                item.classList.toggle(TabItemSelectedClass, own);
                const label = item.querySelector(`.${TabItemLabelClass}`);

                if (label !== null)
                    writeAttribute(label, "aria-selected", own ? "true" : "false");

                for (const page of item.querySelectorAll<HTMLElement>(`.${TabItemPageClass}`))
                    page.hidden = !own;
            }

            return finished;
        }

        return true;
    }

    function unwrapDeferredTabPage(page: Element): void {
        for (const child of [...page.children]) {
            if (child.localName === "template" && child.hasAttribute(TabTemplateAttribute)) {
                const fragment = (child as HTMLTemplateElement).content;

                if (fragment !== undefined) {
                    const deferredAssets = child.getAttribute(DeferredAssetsAttribute)
                        ?? doc?.querySelector<HTMLScriptElement>(`script[${DeferredAssetsAttribute}]`)?.textContent?.trim()
                        ?? "";

                    if (deferredAssets.length > 0) {
                        preloadDeferredStylesheets(doc, deferredAssets);
                        writeAttribute(page, DeferredAssetsAttribute, deferredAssets);
                    }

                    child.replaceWith(fragment);
                    visit(page);
                }
            }
        }
    }

    function preloadDeferredStylesheets(targetDoc: Document | null, rawPayload: string): void {
        if (targetDoc === null || targetDoc.head === null || targetDoc.head === undefined || !("createElement" in targetDoc))
            return;

        let parsed: { readonly css?: readonly string[] | null };

        try {
            parsed = JSON.parse(rawPayload) as { readonly css?: readonly string[] | null };
        }
        catch {
            return;
        }

        if (!Array.isArray(parsed.css) || parsed.css.length === 0)
            return;

        const existing = new Set<string>();

        for (const link of targetDoc.querySelectorAll("link[rel='stylesheet'][href]")) {
            const href = link.getAttribute("href") ?? "";

            if (href.length > 0)
                existing.add(stripSheetQuery(href));
        }

        for (const href of parsed.css) {
            if (typeof href !== "string" || href.length === 0)
                continue;

            const key = stripSheetQuery(href);

            if (existing.has(key))
                continue;

            existing.add(key);

            const link = targetDoc.createElement("link");

            link.setAttribute("rel", "stylesheet");
            link.setAttribute("href", href);
            targetDoc.head.append(link);
        }
    }

    function stripSheetQuery(href: string): string {
        const query = href.indexOf("?");

        return query >= 0 ? href.slice(0, query) : href;
    }

    function visit(root: Element): void {
        for (const { selector, apply, done, pending } of jobs) {
            const candidates = typeof root.matches === "function" && root.matches(selector)
                ? [root, ...root.querySelectorAll(selector)]
                : root.querySelectorAll(selector);

            for (const element of candidates) {
                if (done.has(element))
                    continue;

                if (apply(element)) {
                    pending.delete(element);
                    done.add(element);
                }
                else {
                    pending.add(element);
                }
            }
        }
    }

    function retryPending(): void {
        for (const { apply, done, pending } of jobs) {
            for (const element of pending) {
                if (apply(element)) {
                    pending.delete(element);
                    done.add(element);
                }
            }
        }
    }

    return { visit, retryPending };
}

/** Runs all pre-paint DOM jobs synchronously on `root` before attaching it into `doc`. */
export function applyPrePaintPass(root: Element, doc: Document, search = ""): void {
    const pass = createPrePaintPass(doc, search, false);

    pass.visit(root);
    pass.retryPending();
}

function readPatches(): Map<string, readonly BootPatch[]> {
    const patches = new Map<string, readonly BootPatch[]>();

    try {
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);

            if (key === null || !key.startsWith(KeyPrefix) || !key.endsWith(KeySuffix))
                continue;

            const name = key.slice(KeyPrefix.length, key.length - KeySuffix.length);

            try {
                const stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, BootPatch>;

                patches.set(name, Object.entries(stored).filter(([slot]) => !LegacyTreeFoldSlots.includes(slot)).map(([, patch]) => patch));
            }
            catch {
                // Unreadable entry; the runtime drops it on its next write.
            }
        }
    }
    catch {
        // No storage: nothing was ever kept, so the server's shape is right.
    }

    return patches;
}

function isAllowedAttributeName(name: string): boolean {
    return name.startsWith("data-") || name.startsWith("aria-") || name === "class" || name === "hidden";
}

function replaceInTextLeaves(element: Element, painted: string, written: string): boolean {
    if (element.children.length === 0) {
        const content = element.textContent ?? "";
        const at = content.indexOf(painted);

        if (at >= 0) {
            element.textContent = content.slice(0, at) + written + content.slice(at + painted.length);
            return true;
        }

        return false;
    }

    for (const child of element.children) {
        if (replaceInTextLeaves(child, painted, written))
            return true;
    }

    return false;
}
