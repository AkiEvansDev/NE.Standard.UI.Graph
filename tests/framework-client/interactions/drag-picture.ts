// A dragged element's picture, drawn by the page: a copy that follows the pointer in the top layer, whole and opaque. The browser's
// own is the operating system's to draw, and Windows fades one wider than about 300 px into nothing towards its edges, after Chrome
// has dimmed all of it — a row's far end was gone; a pane carried by its grip (pane-container-engine.ts) is the pane itself and shows
// neither. The copy wears its look inline, frozen from the element as it stands, and none of its marks: no rule and no engine that
// looks for a row finds it.

import { DragPartAttribute, DragPictureClass, PressWaveClass } from "../addressing/dom-attributes.ts";
import { isTouchLast } from "./popup-focus.ts";

const Pseudos = ["::before", "::after"] as const;

// A transparent pixel in place of the browser's picture: made ahead of the first drag, which takes no picture still loading.
const BlankPixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

// A compact pill's room around a sub-part lifted out of a full-width row (a tree node's icon and title).
const CompactPadX = 8;
const CompactPadY = 4;
const CompactMaxWidth = "240px";

// On touch, a finger hides what sits directly under it: lift the picture clear above the touch point (or flip below near the top edge).
const TouchLiftY = 32;
const TouchMargin = 4;

// The marks a copy keeps: the ones a picture or a drawing is made of. A class, an id or a data mark would let a rule or an engine
// take it for the element it copies.
const KeptAttributes = new Set([
    "src", "srcset", "sizes", "alt", "width", "height", "type", "viewbox", "preserveaspectratio", "href", "xlink:href", "d", "points",
    "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "fill", "stroke", "stroke-width", "transform"
]);

// Visual, layout and SVG properties that define a frozen snapshot's appearance: omits transitions, animations, scroll timelines and
// hundreds of irrelevant defaults/custom properties so dragstart stays under a few milliseconds and the snapshot stays small.
const FrozenProperties: readonly string[] = [
    "display", "box-sizing", "position", "top", "right", "bottom", "left", "z-index", "float", "clear", "isolation",
    "width", "height", "min-width", "max-width", "min-height", "max-height", "aspect-ratio",
    "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis", "order",
    "grid-template-columns", "grid-template-rows", "grid-auto-columns", "grid-auto-rows", "grid-auto-flow",
    "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end", "column-gap", "row-gap",
    "align-items", "justify-items", "align-content", "justify-content", "align-self", "justify-self",
    "overflow-x", "overflow-y", "overflow-clip-margin", "text-overflow", "white-space", "word-break", "overflow-wrap", "vertical-align", "direction",
    "line-clamp", "-webkit-line-clamp", "-webkit-box-orient",
    "color", "opacity", "visibility", "mix-blend-mode",
    "background-color", "background-image", "background-size", "background-position", "background-repeat", "background-clip", "background-origin",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
    "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
    "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius", "corner-shape",
    "box-shadow", "outline-width", "outline-style", "outline-color", "outline-offset",
    "font-family", "font-size", "font-weight", "font-style", "font-variant", "font-feature-settings", "font-variation-settings",
    "line-height", "letter-spacing", "text-align", "text-decoration-line", "text-decoration-color", "text-decoration-style", "text-decoration-thickness", "text-underline-offset", "text-transform",
    "font-kerning", "text-rendering", "-webkit-font-smoothing",
    "transform", "transform-origin", "translate", "scale", "rotate", "filter", "backdrop-filter", "-webkit-backdrop-filter", "clip-path",
    "object-fit", "object-position", "image-rendering",
    "mask-image", "mask-size", "mask-position", "mask-repeat", "mask-mode", "mask-composite",
    "-webkit-mask-image", "-webkit-mask-size", "-webkit-mask-position", "-webkit-mask-repeat",
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-opacity", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray",
    "list-style-type", "appearance"
];

// Properties whose browser default on every element is `none`; skipping them when `none` keeps frozen styles compact with no visual drift.
const NoneDefaultProperties = new Set([
    "background-image", "box-shadow", "filter", "backdrop-filter", "-webkit-backdrop-filter", "clip-path",
    "mask-image", "-webkit-mask-image", "transform", "translate", "scale", "rotate",
    "text-decoration-line", "text-transform", "list-style-type", "float", "clear", "outline-style", "line-clamp"
]);

let blank: HTMLImageElement | null = null;
let finishShown: (() => void) | null = null;

if (typeof Image === "function")
    blankPixel();

/**
 * Gives a starting drag the page's own picture of the element (or a compact part inside it, such as a tree node's label or a table
 * row's primary cell), held where the press took it. Where the page cannot lift one into the top layer, the browser's, offset from the
 * picture's own box: its default measures all it paints, a press's wave included, and lifted the picture off the pointer.
 */
export function giveDragPicture(domEvent: DragEvent, dataTransfer: DataTransfer, element: HTMLElement, pictureSource: HTMLElement = element, touch: boolean = isTouchLast()): void {
    const pixel = blankPixel();

    finishShown?.();

    withMeasuredSource(element, pictureSource, domEvent.clientX, domEvent.clientY, (measured, bounds) => {
        if (pixel === null || typeof element.showPopover !== "function") {
            const x = measured.compact ? clamp(domEvent.clientX - bounds.left, 0, bounds.width) : measured.offsetX;
            const y = measured.compact ? clamp(domEvent.clientY - bounds.top, 0, bounds.height) : measured.offsetY;

            dataTransfer.setDragImage(pictureSource, x, y);
            return;
        }

        const [left, top] = touch
            ? touchCoordinates(domEvent.clientX, domEvent.clientY, measured.width, measured.height, measured.offsetX, measured.compact)
            : [measured.left, measured.top];

        dataTransfer.setDragImage(pixel, 0, 0);
        show(element, pictureSource, left, top, measured.width, measured.height, measured.compact, measured.offsetX, measured.offsetY, touch);
    });

    // A listener after this one may still refuse the drag, which then neither drops nor ends.
    setTimeout(() => {
        if (domEvent.defaultPrevented)
            finishShown?.();
    }, 0);
}

/** Shows the dragged element's frozen copy in the top layer for a pointer/touch drag, returning callbacks to move and remove it. */
export function showPointerDragPicture(element: HTMLElement, clientX: number, clientY: number, pictureSource: HTMLElement = element, touch: boolean = isTouchLast()): { move(x: number, y: number): void; finish(): void } | null {
    if (typeof element.showPopover !== "function")
        return null;

    finishShown?.();

    const mounted = withMeasuredSource(element, pictureSource, clientX, clientY, measured => {
        const [left, top] = touch
            ? touchCoordinates(clientX, clientY, measured.width, measured.height, measured.offsetX, measured.compact)
            : [measured.left, measured.top];

        return {
            picture: mountPicture(pictureSource, left, top, measured.width, measured.height, measured.compact),
            width: measured.width,
            height: measured.height,
            offsetX: measured.offsetX,
            offsetY: measured.offsetY,
            compact: measured.compact
        };
    });
    const finish = (): void => {
        mounted.picture.remove();

        if (finishShown === finish)
            finishShown = null;
    };

    finishShown = finish;

    return {
        move: (x, y) => {
            const [left, top] = touch
                ? touchCoordinates(x, y, mounted.width, mounted.height, mounted.offsetX, mounted.compact)
                : [x - mounted.offsetX, y - mounted.offsetY];

            place(mounted.picture, left, top);
        },
        finish
    };
}

type MeasuredPicture = {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly compact: boolean;
};

/**
 * Measures `pictureSource` — temporarily un-stretching a sub-part into a compact pill when it is narrower than `element` — and runs
 * `use` while those compact dimensions are still in effect so `freeze()` reads the pill's own layout.
 */
function withMeasuredSource<T>(element: HTMLElement, pictureSource: HTMLElement, clientX: number, clientY: number, use: (measured: MeasuredPicture, bounds: DOMRect) => T): T {
    if (pictureSource === element) {
        const bounds = element.getBoundingClientRect();

        return use({
            left: bounds.left,
            top: bounds.top,
            width: bounds.width,
            height: bounds.height,
            offsetX: clientX - bounds.left,
            offsetY: clientY - bounds.top,
            compact: false
        }, bounds);
    }

    const previousFlex = pictureSource.style.flex;
    const previousWidth = pictureSource.style.width;
    const previousMaxWidth = pictureSource.style.maxWidth;

    // A stretched row part (`flex: 1`) is measured and frozen at its own content width so the pill carries only the label, not the row's tail.
    try {
        pictureSource.style.flex = "0 0 auto";
        pictureSource.style.width = "max-content";
        pictureSource.style.maxWidth = CompactMaxWidth;

        const bounds = pictureSource.getBoundingClientRect();
        const width = bounds.width + CompactPadX * 2;
        const height = bounds.height + CompactPadY * 2;
        const naturalLeft = bounds.left - CompactPadX;
        const naturalTop = bounds.top - CompactPadY;
        const offsetX = clamp(clientX - naturalLeft, CompactPadX, Math.max(CompactPadX, width - CompactPadX));
        const offsetY = clamp(clientY - naturalTop, CompactPadY, Math.max(CompactPadY, height - CompactPadY));

        return use({
            left: clientX - offsetX,
            top: clientY - offsetY,
            width,
            height,
            offsetX,
            offsetY,
            compact: true
        }, bounds);
    }
    finally {
        pictureSource.style.flex = previousFlex;
        pictureSource.style.width = previousWidth;
        pictureSource.style.maxWidth = previousMaxWidth;
    }
}

function blankPixel(): HTMLImageElement | null {
    if (blank === null && typeof Image === "function") {
        blank = new Image(1, 1);
        blank.src = BlankPixel;
    }

    return blank;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function show(element: HTMLElement, source: HTMLElement, left: number, top: number, width: number, height: number, compact: boolean, offsetX: number, offsetY: number, touch: boolean): void {
    const picture = mountPicture(source, left, top, width, height, compact);

    const follow = (domEvent: DragEvent): void => {
        const [nextLeft, nextTop] = touch
            ? touchCoordinates(domEvent.clientX, domEvent.clientY, width, height, offsetX, compact)
            : [domEvent.clientX - offsetX, domEvent.clientY - offsetY];

        place(picture, nextLeft, nextTop);
    };
    // Out of the window the pointer is the operating system's: the picture waits off sight until it comes back.
    const leave = (domEvent: DragEvent): void => {
        if (domEvent.relatedTarget === null)
            picture.style.visibility = "hidden";
    };
    const enter = (): void => {
        picture.style.visibility = "";
    };
    // Dropped on the page, or ended at the element: a drop that redraws its list may have taken the element out of the page first.
    const finish = (): void => {
        document.removeEventListener("dragover", follow, true);
        document.removeEventListener("dragleave", leave, true);
        document.removeEventListener("dragenter", enter, true);
        document.removeEventListener("drop", finish, true);
        document.removeEventListener("dragend", finish, true);
        element.removeEventListener("dragend", finish);
        picture.remove();

        if (finishShown === finish)
            finishShown = null;
    };

    document.addEventListener("dragover", follow, true);
    document.addEventListener("dragleave", leave, true);
    document.addEventListener("dragenter", enter, true);
    document.addEventListener("drop", finish, true);
    document.addEventListener("dragend", finish, true);
    element.addEventListener("dragend", finish);
    finishShown = finish;
}

/** Places a touch-dragged picture clear above the finger (flipping below near the top viewport edge) and clamped inside viewport margins. */
function touchCoordinates(x: number, y: number, width: number, height: number, offsetX: number, compact: boolean): [number, number] {
    const viewportWidth = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : document.documentElement?.clientWidth ?? 0;
    const viewportHeight = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : document.documentElement?.clientHeight ?? 0;
    const rawLeft = Math.round(compact ? x - width / 2 : x - offsetX);
    const left = viewportWidth > 0 ? clamp(rawLeft, TouchMargin, Math.max(TouchMargin, viewportWidth - width - TouchMargin)) : rawLeft;
    const above = Math.round(y - height - TouchLiftY);
    const below = Math.round(y + TouchLiftY);
    const top = above >= TouchMargin || (viewportHeight > 0 && below + height + TouchMargin > viewportHeight)
        ? Math.max(TouchMargin, above)
        : viewportHeight > 0
            ? Math.min(below, Math.max(TouchMargin, viewportHeight - height - TouchMargin))
            : below;

    return [left, top];
}

function mountPicture(source: HTMLElement, left: number, top: number, width: number, height: number, compact: boolean): HTMLElement {
    const picture = document.createElement("div");
    const copy = source.cloneNode(true) as HTMLElement;
    const shadow = typeof picture.attachShadow === "function" ? picture.attachShadow({ mode: "open" }) : null;
    const rules: string[] = [];

    picture.className = DragPictureClass;
    picture.setAttribute("popover", "manual");
    picture.setAttribute("aria-hidden", "true");
    picture.inert = true;
    picture.style.width = `${width}px`;
    picture.style.height = `${height}px`;

    if (compact)
        picture.style.padding = `${CompactPadY}px ${CompactPadX}px`;

    freeze(source, copy, rules, shadow !== null);

    // In the frame rather than where the element stood among its siblings, and at full strength: it is what is carried.
    for (const [name, value] of [["position", "relative"], ["inset", "auto"], ["margin", "0"], ["transform", "none"], ["translate", "none"], ["opacity", "1"]])
        copy.style.setProperty(name, value);

    // Shadow DOM isolates the cloned subtree and its pseudo rules from document ancestor selectors (such as `[style*=...]`) and engines.
    const host: ParentNode = shadow ?? picture;

    if (shadow !== null)
        rules.unshift("*, ::before, ::after { box-sizing: border-box; }");

    if (rules.length > 0) {
        const sheet = document.createElement("style");

        sheet.textContent = rules.join("\n");
        host.append(sheet);
    }

    host.append(copy);
    place(picture, left, top);
    document.body.append(picture);
    picture.showPopover();

    return picture;
}

function place(picture: HTMLElement, left: number, top: number): void {
    picture.style.transform = `translate(${left}px, ${top}px)`;
}

/**
 * Writes the element's computed look onto its copy inline, part by part, and takes off every mark a rule or an engine reads; what a
 * part draws before or after itself goes into `rules`, aimed at the part by a number of its own.
 */
function freeze(source: Element, copy: Element, rules: string[], inShadow: boolean): void {
    const target = (copy as Partial<ElementCSSInlineStyle>).style;

    if (target !== undefined && typeof getComputedStyle === "function") {
        applyFrozenStyle(getComputedStyle(source), target);
        unSubgrid(source, target, "columns");
        unSubgrid(source, target, "rows");
    }

    for (const name of copy.getAttributeNames()) {
        if (name !== "style" && !KeptAttributes.has(name.toLowerCase()))
            copy.removeAttribute(name);
    }

    if (typeof getComputedStyle === "function")
        freezePseudos(source, copy, rules, inShadow);

    if (source instanceof HTMLInputElement && copy instanceof HTMLInputElement) {
        copy.value = source.value;
        copy.checked = source.checked;
    }

    // From the end, so a wave taken out of the copy leaves the parts before it paired; a press's wave is no part of what was pressed.
    for (let index = source.children.length - 1; index >= 0; index--) {
        const sourceChild = source.children[index];
        const copyChild = copy.children[index];

        if (sourceChild.classList.contains(PressWaveClass))
            copyChild.remove();
        else
            freeze(sourceChild, copyChild, rules, inShadow);
    }
}

/** A subgrid's tracks and `normal` gap are its parents', which the copy stands without (a table's row) or un-subgrids into its own grid. */
function unSubgrid(source: Element, target: CSSStyleDeclaration, axis: "columns" | "rows"): void {
    if (!target.getPropertyValue(`grid-template-${axis}`).startsWith("subgrid"))
        return;

    target.setProperty(`grid-template-${axis}`, resolvedTracks(source, axis).join(" "));

    const gapProperty = axis === "columns" ? "column-gap" : "row-gap";
    const ownGap = target.getPropertyValue(gapProperty);

    if (ownGap === "normal" || ownGap === "") {
        const gap = resolvedGap(source.parentElement, axis, gapProperty);

        if (gap !== null)
            target.setProperty(gapProperty, gap);
    }
}

/** The tracks a grid lays out on, a subgrid's taken from the grid above it by the lines it is placed on. */
function resolvedTracks(element: Element, axis: "columns" | "rows"): string[] {
    const style = getComputedStyle(element);
    const value = style.getPropertyValue(`grid-template-${axis}`);

    if (!value.startsWith("subgrid"))
        return value.split(/\s+/).filter(track => /^-?[\d.]+px$/.test(track));

    if (element.parentElement === null)
        return [];

    const tracks = resolvedTracks(element.parentElement, axis);
    const line = axis === "columns" ? "column" : "row";
    const start = Number.parseInt(style.getPropertyValue(`grid-${line}-start`), 10);
    const end = Number.parseInt(style.getPropertyValue(`grid-${line}-end`), 10);
    // Lines counted from the end are negative; an unnumbered placement takes them all.
    const from = Number.isNaN(start) ? 0 : start > 0 ? start - 1 : tracks.length + start + 1;
    const to = Number.isNaN(end) ? tracks.length : end > 0 ? end - 1 : tracks.length + end + 1;

    return tracks.slice(from, to);
}

/** A subgrid whose own gap is `normal` lays out across the gap of the ancestor grid that defines its tracks. */
function resolvedGap(element: Element | null, axis: "columns" | "rows", gapProperty: string): string | null {
    for (let current = element; current !== null; current = current.parentElement) {
        const style = getComputedStyle(current);
        const gap = style.getPropertyValue(gapProperty);

        if (gap !== "normal" && gap !== "")
            return gap;

        if (!style.getPropertyValue(`grid-template-${axis}`).startsWith("subgrid"))
            return null;
    }

    return null;
}

function freezePseudos(source: Element, copy: Element, rules: string[], inShadow: boolean): void {
    const scope = inShadow ? "" : `.${DragPictureClass} `;

    for (const pseudo of Pseudos) {
        const style = getComputedStyle(source, pseudo);

        if (style.content === undefined || style.content === "none" || style.content === "normal")
            continue;

        if (!copy.hasAttribute(DragPartAttribute))
            copy.setAttribute(DragPartAttribute, String(rules.length));

        const declarations: string[] = [`content: ${style.content};`];

        copyStyle(style, (name, value) => declarations.push(`${name}: ${value};`));
        rules.push(`${scope}[${DragPartAttribute}="${copy.getAttribute(DragPartAttribute)}"]${pseudo} { ${declarations.join(" ")} }`);
    }
}

/** Writes the frozen visual declarations in one `cssText` assignment in real DOMs, or per property in lightweight test stubs. */
function applyFrozenStyle(style: CSSStyleDeclaration, target: CSSStyleDeclaration): void {
    if (typeof target.cssText === "string") {
        const declarations: string[] = [];

        copyStyle(style, (name, value) => declarations.push(`${name}:${value}`));
        target.cssText = declarations.join(";");
        return;
    }

    copyStyle(style, (name, value) => target.setProperty(name, value));
}

/** Copies the curated visual and layout properties, skipping unset values and redundant `none` defaults. */
function copyStyle(style: CSSStyleDeclaration, write: (name: string, value: string) => void): void {
    for (let index = 0; index < FrozenProperties.length; index++) {
        const name = FrozenProperties[index];
        const value = style.getPropertyValue(name);

        if (value.length === 0 || (value === "none" && NoneDefaultProperties.has(name)))
            continue;

        write(name, value);
    }
}
