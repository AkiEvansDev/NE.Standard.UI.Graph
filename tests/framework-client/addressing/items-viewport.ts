// The element a host's rows are seen through: the host, or its parent under `data-ui-host-viewport="parent"` (a wide table's root, so
// header and rows move together); the scroll is read in the host's own coordinates, a top of 0 being its first row.

// `.ts` on the value import: `node --test` runs this module through `item-reveal.ts`.
import { HostViewportAttribute, ItemsHostAttribute } from "./dom-attributes.ts";

let programmaticScrollEpoch = 0;

/** Monotonic counter incremented whenever framework code programmatically moves a scroll container or window. */
export function currentScrollEpoch(): number {
    return programmaticScrollEpoch;
}

/** Records a programmatic scroll write so cached scroll snapshots know the viewport moved synchronously. */
export function noteProgrammaticScroll(): void {
    programmaticScrollEpoch++;
}

/** Where the host's rows stand in their viewport. */
export type HostScroll = {
    /** How far the viewport has scrolled past the host's top; negative while the host is still below the top edge. */
    readonly top: number;
    /** The viewport's height. */
    readonly height: number;
    /** The height of everything the host holds. */
    readonly contentHeight: number;
};

export function viewportOf(host: Element): Element {
    return host.hasAttribute(HostViewportAttribute) ? host.parentElement ?? host : host;
}

/** The hosts a scroll event moves: the host itself, or any held host scrolled by an ancestor box or the document. */
export function hostsOfScrollTarget(target: EventTarget | null, candidates: Iterable<Element>): Element[] {
    const direct = hostOfScrollTarget(target);

    if (direct !== null && resolveScroller(direct) === viewportOf(direct))
        return [direct];

    const matched: Element[] = [];

    if (isDocumentScrollTarget(target)) {
        for (const candidate of candidates) {
            if (candidate.isConnected && resolveScroller(candidate) === "window")
                matched.push(candidate);
        }

        return matched;
    }

    if (!(target instanceof Element))
        return matched;

    for (const candidate of candidates) {
        if (candidate.isConnected && target.contains(candidate) && resolveScroller(candidate) === target)
            matched.push(candidate);
    }

    return matched;
}

export function readHostScroll(host: Element): HostScroll {
    const scroller = resolveScroller(host);

    if (scroller === "window")
        return { top: -host.getBoundingClientRect().top, height: window.innerHeight, contentHeight: host.scrollHeight };

    if (scroller === host)
        return { top: host.scrollTop, height: host.clientHeight, contentHeight: host.scrollHeight };

    return { top: scroller.scrollTop - hostOffset(host, scroller), height: scroller.clientHeight, contentHeight: host.scrollHeight };
}

/** The lowest host-relative `top` reachable when the active scroller stands at its physical top edge (`0`, or negative past content above `host`). */
export function minHostScrollTop(host: Element): number {
    const scroller = resolveScroller(host);

    if (scroller === host)
        return 0;

    if (scroller === "window")
        return -Math.max(0, host.getBoundingClientRect().top + windowScrollTop());

    return -Math.max(0, hostOffset(host, scroller));
}

/** Scrolls the host's active scroller so that `top`, in the host's coordinates, stands at the viewport's top edge. */
export function scrollHostTo(host: Element, top: number): void {
    noteProgrammaticScroll();

    const scroller = resolveScroller(host);

    if (scroller === "window") {
        scrollWindowTo(Math.max(0, top + host.getBoundingClientRect().top + windowScrollTop()));
        return;
    }

    scroller.scrollTop = scroller === host ? top : top + hostOffset(host, scroller);
}

/** The active scroller's top edge on the screen, inside its border: 0 when the window itself scrolls the host. */
export function viewportTop(host: Element): number {
    const scroller = resolveScroller(host);

    return scroller === "window" ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
}

/**
 * The element or window that actually scrolls `host`: `viewportOf(host)` when bounded and scrolling itself, else a scrolling ancestor
 * box, else `"window"` when an unbounded host grows with the document (for example below the medium breakpoint, `core/runtime.less`).
 */
export function resolveScroller(host: Element): Element | "window" {
    const own = viewportOf(host);

    if (typeof getComputedStyle !== "function")
        return own;

    const ownOverflow = getComputedStyle(own)?.overflowY;

    if (typeof ownOverflow !== "string" || ownOverflow.length === 0)
        return own;

    const ownScrolls = ownOverflow === "auto" || ownOverflow === "scroll";

    if (own.scrollTop > 0 || (ownScrolls && own.scrollHeight > own.clientHeight + 1))
        return own;

    for (let current = own.parentElement; current !== null && current !== document.body && current !== document.documentElement; current = current.parentElement) {
        const overflow = getComputedStyle(current)?.overflowY;
        const scrolls = overflow === "auto" || overflow === "scroll";

        if ((current.scrollTop > 0 || (scrolls && current.scrollHeight > current.clientHeight + 1)) && (!ownScrolls || own.clientHeight > current.clientHeight))
            return current;
    }

    if (typeof window !== "undefined" && typeof window.innerHeight === "number" && window.innerHeight > 0 && (!ownScrolls || own.clientHeight > window.innerHeight))
        return "window";

    return own;
}

function hostOfScrollTarget(target: EventTarget | null): Element | null {
    if (!(target instanceof Element))
        return null;

    if (target.hasAttribute(ItemsHostAttribute))
        return target;

    return target.querySelector(`:scope > [${ItemsHostAttribute}][${HostViewportAttribute}]`);
}

function isDocumentScrollTarget(target: EventTarget | null): boolean {
    if (typeof document === "undefined" || target === null)
        return false;

    return target === document || target === document.documentElement || target === document.body || (typeof window !== "undefined" && target === window);
}

function windowScrollTop(): number {
    if (typeof window !== "undefined" && typeof window.scrollY === "number")
        return window.scrollY;

    return typeof document !== "undefined" ? document.documentElement?.scrollTop ?? 0 : 0;
}

function scrollWindowTo(top: number): void {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo(typeof window.scrollX === "number" ? window.scrollX : 0, top);
        return;
    }

    if (typeof document !== "undefined" && document.documentElement !== null && document.documentElement !== undefined)
        document.documentElement.scrollTop = top;
}

/** Where the host's top stands in the viewport's scroll range. */
function hostOffset(host: Element, viewport: Element): number {
    return host.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientTop + viewport.scrollTop;
}

/** The box a row stands in; a wrapping host's row is `display: contents` and measures as nothing, so its template's root is measured. */
export function itemBox(row: Element): DOMRect {
    const box = row.getBoundingClientRect();

    return box.height > 0 || row.firstElementChild === null ? box : row.firstElementChild.getBoundingClientRect();
}
