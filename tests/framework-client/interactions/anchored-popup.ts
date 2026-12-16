// Placement for every popup engine: a popup is `position: fixed`, stays in the DOM, and needs no ancestor with a fixed containing block.

import { BottomBarAttribute, DialogAttribute, DrawerOpenAttribute, ItemsHostAttribute, NotificationHostClass, PopupCappedAttribute, PopupLiftedAttribute, PopupPlacementAttribute, PopupStoodInAttribute, RegionAttribute, ScrollFadeAttribute, ScrollYDisabledClass, SheetAttribute, SheetScrimClass, SurfaceImageBlurAttribute, ThemeAttribute } from "../addressing/dom-attributes.ts";
import { afterTransitions, motion } from "../rendering/motion.ts";
import { reachesTier } from "../rendering/responsive-tier.ts";
import { withoutRuntimeCleanup } from "../runtime/cleanup-scope.ts";
import { resolveVisualRect } from "./element-visibility.ts";
import { isBehindModal } from "./open-dialogs.ts";

export type AnchoredPopupPlacement =
    | "top-start" | "top" | "top-end"
    | "bottom-start" | "bottom" | "bottom-end"
    | "left-start" | "left" | "left-end"
    | "right-start" | "right" | "right-end";

const placements = new Set<string>([
    "top-start", "top", "top-end",
    "bottom-start", "bottom", "bottom-end",
    "left-start", "left", "left-end",
    "right-start", "right", "right-end"
]);

/** Whether a token names a placement. */
export function isAnchoredPopupPlacement(token: string): token is AnchoredPopupPlacement {
    return placements.has(token);
}

/**
 * The room between a popup and what it opens from — a control's box, or the popup or bar its anchor stands in — for every popup that
 * opens from something; a tooltip's wider air gap, a slider bubble's arrow gap, or a bar over its host keeps its own.
 */
export const PopupGap = 2;

export type AnchoredPopupOptions = {
    /** Preferred side, not a demand — a side with no room flips to its opposite, and with room on neither, to a side across. */
    readonly placement: AnchoredPopupPlacement;
    /** Distance between anchor (or `surface`) and popup along the main axis, in pixels; unset, `PopupGap`. */
    readonly gap?: number;
    /** Makes the popup at least as wide as the anchor before measuring, wider when its content asks, for dropdown-shaped popups. */
    readonly minAnchorWidth?: boolean;
    /** Aligns the popup along the cross axis to this element instead of the anchor. */
    readonly crossAnchor?: Element;
    /** The popup draws an arrow at the anchor, so it may be shifted along the cross axis to let the arrow reach a small anchor's centre. */
    readonly arrow?: boolean;
    /**
     * The box whose room the side is chosen in, where the popup belongs (a list's scrolling box, a canvas), rather than the window's
     * alone: an action bar over a row the list's top edge cuts stands under the row, inside the list.
     */
    readonly boundary?: Element;
    /**
     * The popup or bar the anchor stands in — the menu whose entry opens a submenu, the action bar whose "…" opens a menu: the gap is
     * kept from its edge rather than the anchor's, so a popup opened from a popup stands as far off as one opened from a control.
     */
    readonly surface?: Element;
    /** Shares `surface`'s border on the side the popup docks to, so a submenu and its parent popup draw one 1 px seam between them. */
    readonly docked?: boolean;
    /** Moves the popup along the cross axis by its own padding and border, so its first entry (its last, run the other way) stands level with the anchor, as a submenu beside its entry. */
    readonly alignEntries?: boolean;
};

// The anchor is any element — an SVG shape as well as a control — since only its box is read.
type TrackedPopup = {
    readonly anchor: Element;
    readonly options?: AnchoredPopupOptions;
    readonly point?: { readonly x: number; readonly y: number };
    /** The side it stands on, kept while it fits as its own size changes: a list narrowed as the reader types would jump across. */
    side?: AnchoredPopupPlacement;
};

const ViewportMargin = 4;

// How close to a corner an arrow may be drawn before the popup's own rounding cuts it.
const ArrowInset = 12;

const tracked = new Map<HTMLElement, TrackedPopup>();
// A popup standing above its field holds `minHeight` against shrinking as options narrow (`holdHeightAbove`); when the room shrinks (the
// on-screen keyboard rises), `capTo` lowers `minHeight` to the cap so `min-height` never overrides `max-height`, and `uncap` restores it.
const heldMinHeights = new WeakMap<HTMLElement, string>();
let listening = false;
let resizeObserver: ResizeObserver | null = null;
let pendingFrame: number | null = null;
let pendingTarget: EventTarget | null | undefined;

// The elements that stand for a part put out of sight: a popup anchored inside it is placed against the stand-in meanwhile.
const standIns = new WeakMap<Element, Element>();

/**
 * Names what a popup anchored inside `part` is placed against while `part` is out of sight — a command in a bar's "…" list, the
 * "…" — or, with `null`, puts the part back in its own place.
 */
export function setAnchorStandIn(part: Element, standIn: Element | null): void {
    if (standIn === null)
        standIns.delete(part);
    else
        standIns.set(part, standIn);
}

const CarriedPopupProperties = ["--ui-popup-ground", "--ui-popup-border", "--ui-popup-divider"] as const;

/**
 * Gives a popup that lives on `document.body` (the tooltip, the tab strip's "…" list) the popup tier a popup inside its anchor's
 * surface or `Filled` code editor would inherit; under another theme than the body's it keeps the body's own tokens.
 */
export function carryPopupGround(anchor: Element, popup: HTMLElement): void {
    const sameTheme = anchor.closest(`[${ThemeAttribute}]`) === popup.closest(`[${ThemeAttribute}]`);
    const style = sameTheme ? getComputedStyle(anchor) : null;

    for (const property of CarriedPopupProperties) {
        const value = style?.getPropertyValue(property).trim() ?? "";

        if (value.length === 0)
            popup.style.removeProperty(property);
        else
            popup.style.setProperty(property, value);
    }
}

export function placeAnchoredPopup(anchor: Element, popup: HTMLElement, options: AnchoredPopupOptions): void {
    tracked.set(popup, { anchor, options });
    attachListeners();
    resizeObserver?.observe(popup);
    liftOutOfTransform(anchor, popup);
    position(anchor, popup, options);
}

/** Below the small breakpoint a list popup is a sheet from the bottom: beside its anchor it would be a strip under a finger. */
export function placesAsSheet(): boolean {
    return typeof matchMedia === "function" && !reachesTier("sm");
}

/** Whether a popup stands as a sheet now, which no anchored placement moves. */
export function isSheet(popup: Element): boolean {
    return popup.hasAttribute(SheetAttribute);
}

/** Lifts a sheet into the top layer whatever stands around it: over the bottom bar, a dialog and the veil shown just before it. */
export function liftIntoTopLayer(popup: HTMLElement): void {
    if (popup.hasAttribute(PopupLiftedAttribute)) {
        if (!popup.matches(":popover-open")) {
            popup.showPopover();
            keepNotificationsAbove(popup);
        }

        return;
    }

    popup.setAttribute("popover", "manual");
    popup.setAttribute(PopupLiftedAttribute, "");
    showInTopLayerAtOnce(popup);
}

function keepNotificationsAbove(popup: HTMLElement): void {
    const root: ParentNode | null = popup.ownerDocument ?? (typeof document === "undefined" ? null : document);

    if (root === null || !("querySelectorAll" in root))
        return;

    for (const host of root.querySelectorAll<HTMLElement>(`.${NotificationHostClass}`)) {
        if (host.children.length > 0 && typeof host.showPopover === "function" && host.matches(":popover-open")) {
            host.hidePopover();
            host.showPopover();
        }
    }
}

const RaisedLayerSelector = `dialog:modal, [${DialogAttribute}]:not([hidden]), [${DrawerOpenAttribute}="left-side"] > [${RegionAttribute}="left-side"], [${DrawerOpenAttribute}="right-side"] > [${RegionAttribute}="right-side"]`;

/**
 * Lowers any tracked popup that an open modal dialog now stands over out of the top layer so the dialog paints above it, and lifts
 * it back once that dialog closes.
 */
export function syncLiftedPopups(): void {
    for (const [popup, { anchor }] of tracked) {
        if (!popup.isConnected)
            continue;

        if (isBehindModal(anchor)) {
            if (popup.hasAttribute(PopupLiftedAttribute)) {
                if (popup.matches(":popover-open"))
                    popup.hidePopover();

                popup.removeAttribute("popover");
                popup.removeAttribute(PopupLiftedAttribute);
            }
        }
        else {
            liftOutOfTransform(anchor, popup);
        }
    }
}

/**
 * Lifts a popup out from under a confining ancestor — one that fixes and scales `position: fixed` descendants to itself (`transform`,
 * `filter`, `backdrop-filter`, `perspective`, layout/paint containment) or clips/masks them to its box (`mask-image` on a faded scroll
 * box in a dialog or button group, `clip-path`, `content-visibility: auto`) — into the top layer, and one under a surface blurring its
 * picture, whose isolated stacking would paint it under a later sibling, and one opened from inside a popup lifted there, or from inside
 * a modal `<dialog>`, open dialog or open drawer it stands outside of (the tooltip or a strip's "…" list, under the body), which that
 * layer would otherwise paint over.
 */
function liftOutOfTransform(anchor: Element, popup: HTMLElement): void {
    if (isBehindModal(anchor))
        return;

    // Still lifted from the last opening, its fade out not over yet, it is shown again where it stands (`liftIntoTopLayer`). A manual
    // popover rather than a move in the document: its engine still finds its options under it.
    if (popup.hasAttribute(PopupLiftedAttribute) || anchor.closest(`[${PopupLiftedAttribute}]`) !== null || isOutsideAnchorsModal(anchor, popup) || hasConfiningAncestor(popup))
        liftIntoTopLayer(popup);
}

/** Whether the anchor stands in a modal `<dialog>`, open dialog or open drawer that the popup is not inside, which would paint over it. */
function isOutsideAnchorsModal(anchor: Element, popup: HTMLElement): boolean {
    const layer = anchor.closest(RaisedLayerSelector);

    return layer !== null && !layer.contains(popup);
}

/**
 * Shows a popover in the top layer from its first frame. A popup's fade holds `overlay` so its exit is seen there, and on the way
 * in that would keep it drawn under its transformed ancestor — scaled with it, and measured so by the placement that follows —
 * until the fade is over: the hold is taken off this one showing.
 */
function showInTopLayerAtOnce(popup: HTMLElement): void {
    // A phone's sheet and its veil are never measured beside an anchor under a transformed ancestor, so they skip the synchronous style flushes.
    if (isSheet(popup) || popup.classList.contains(SheetScrimClass)) {
        popup.showPopover();
        keepNotificationsAbove(popup);
        return;
    }

    const style = getComputedStyle(popup);
    const properties = (style.transitionProperty ?? "").split(",").map(property => property.trim());
    const overlay = properties.indexOf("overlay");

    if (overlay === -1) {
        popup.showPopover();
        keepNotificationsAbove(popup);
        return;
    }

    // The durations repeat over the properties when the list is shorter.
    const durations = (style.transitionDuration ?? "").split(",").map(duration => duration.trim());

    popup.style.setProperty("transition-duration", properties.map((_, index) => index === overlay ? "0s" : durations[index % durations.length]).join(", "));
    popup.showPopover();
    // The style is settled with the hold off before it goes back on; the fade already under way keeps its own duration.
    void getComputedStyle(popup).getPropertyValue("overlay");
    popup.style.removeProperty("transition-duration");
    keepNotificationsAbove(popup);
}

// Microtask-scoped memoization so opening popups or syncing lifted popups in one turn reads each shared ancestor's computed style once.
let turnConfiningCache: WeakMap<Element, boolean> | null = null;

function confiningCacheForTurn(): WeakMap<Element, boolean> {
    if (turnConfiningCache === null) {
        turnConfiningCache = new WeakMap<Element, boolean>();
        queueMicrotask(() => {
            turnConfiningCache = null;
        });
    }

    return turnConfiningCache;
}

function hasConfiningAncestor(element: Element): boolean {
    const cache = confiningCacheForTurn();
    const visited: Element[] = [];
    let confined = false;

    for (let current = element.parentElement; current !== null; current = current.parentElement) {
        const cached = cache.get(current);

        if (cached !== undefined) {
            confined = cached;
            break;
        }

        visited.push(current);

        if (confinesElement(current)) {
            confined = true;
            break;
        }
    }

    for (let index = visited.length - 1; index >= 0; index--)
        cache.set(visited[index], confined);

    return confined;
}

function confinesElement(current: Element): boolean {
    // A mask or clip-path on an ancestor (a faded `.ui-scroll` box in a dialog, a button group) cuts its fixed descendants to its box —
    // `.ui-scroll[data-ui-scroll-fade]` keeps `mask-image: none` at rest for ClearType and activates its mask via `scroll(self block)`, so
    // check it directly too (items hosts — tables, items views and trees — fade via sibling ground overlays instead of `mask-image`).
    if (current.hasAttribute(ScrollFadeAttribute) && !current.hasAttribute(ItemsHostAttribute) && !current.classList.contains(ScrollYDisabledClass))
        return true;

    const style = getComputedStyle(current);

    if (isSet(style.transform) || isSet(style.filter) || isSet(style.perspective))
        return true;

    // The individual transforms confine as `transform` does, which still reads none under them alone: a thing standing level with
    // field boxes is set onto them by `translate` (core/runtime.less), even at 0.
    if (isSet(style.translate) || isSet(style.scale) || isSet(style.rotate))
        return true;

    // A mask or clip-path on an ancestor (a faded scroll box in a dialog, a button group) cuts its fixed descendants to its box;
    // a backdrop filter or layout/paint containment makes the ancestor their fixed containing block.
    if (isSet(style.maskImage) || isSet(style.clipPath) || isSet(style.backdropFilter))
        return true;

    if (confinesFixed(style.contain) || isContentContained(style.contentVisibility))
        return true;

    // Only while its blur layer is drawn (mixins/surface-image.less), which a loading surface does not.
    return current.hasAttribute(SurfaceImageBlurAttribute) && style.isolation === "isolate";
}

function isSet(value: string | undefined): boolean {
    return value !== undefined && value !== "" && value !== "none";
}

function confinesFixed(contain: string | undefined): boolean {
    return contain !== undefined && contain !== "" && contain !== "none" && contain !== "style" && /\b(?:paint|layout|content|strict)\b/.test(contain);
}

function isContentContained(visibility: string | undefined): boolean {
    return visibility !== undefined && visibility !== "" && visibility !== "visible";
}

// The longest a lowering waits for a popup's exit to end: well past any popup's motion, for a page that stopped drawing meanwhile.
const LowerLimit = motion.normal * 5;

/**
 * Hides a lifted popup and takes it off the top layer once its exit is over, then runs `lowered`; one opened again meanwhile stays
 * lifted.
 */
export function lowerIntoPlace(popup: HTMLElement, lowered?: () => void): void {
    if (!popup.hasAttribute(PopupLiftedAttribute))
        return;

    if (popup.matches(":popover-open"))
        popup.hidePopover();

    // Not at once, nor after the exit's length: while the exit holds `display`, the popup dropped from under it would show in its
    // own look, at the place its lifted rule gave it.
    afterTransitions(popup, LowerLimit, () => {
        if (popup.matches(":popover-open") || tracked.has(popup))
            return;

        popup.removeAttribute("popover");
        popup.removeAttribute(PopupLiftedAttribute);
        lowered?.();
    });
}

/** Places a tracked popup again, for an engine that knows its anchor moved with no scroll or resize (a list redrawn around a row). */
export function repositionAnchoredPopup(popup: HTMLElement): void {
    const tracking = tracked.get(popup);

    if (tracking?.point !== undefined)
        placePoint(popup, tracking.point.x, tracking.point.y);
    else if (tracking?.options !== undefined)
        position(tracking.anchor, popup, tracking.options);
}

export function releaseAnchoredPopup(popup: HTMLElement | null | undefined): void {
    if (popup === null || popup === undefined)
        return;

    tracked.delete(popup);
    heldMinHeights.delete(popup);
    resizeObserver?.unobserve(popup);

    if (tracked.size === 0 && pendingFrame !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(pendingFrame);
        pendingFrame = null;
        pendingTarget = undefined;
    }

    lowerIntoPlace(popup);
}

function scheduleMotionReposition(target: EventTarget | null): void {
    if (tracked.size === 0 || !(target instanceof Node))
        return;

    for (const [popup, { anchor }] of tracked) {
        if (!popup.contains(target) && target.contains(resolveStandIn(anchor))) {
            scheduleReposition(null);
            return;
        }
    }
}

function scheduleScrollReposition(scrolled: EventTarget | null): void {
    if (tracked.size === 0)
        return;

    if (scrolled instanceof Node) {
        let relevant = false;

        for (const [popup, entry] of tracked) {
            if (isSheet(popup) || entry.point !== undefined || popup.contains(scrolled))
                continue;

            const ownerDocument = popup.ownerDocument ?? document;

            if (scrolled === ownerDocument || scrolled === ownerDocument.documentElement || scrolled.contains(resolveStandIn(entry.anchor))) {
                relevant = true;
                break;
            }
        }

        if (!relevant)
            return;
    }

    scheduleReposition(scrolled);
}

function scheduleReposition(scrolled: EventTarget | null): void {
    if (tracked.size === 0)
        return;

    if (typeof requestAnimationFrame !== "function") {
        repositionAll(scrolled);
        return;
    }

    pendingTarget = pendingTarget === undefined || pendingTarget === scrolled ? scrolled : null;

    if (pendingFrame !== null)
        return;

    pendingFrame = requestAnimationFrame(() => {
        const target = pendingTarget ?? null;
        pendingFrame = null;
        pendingTarget = undefined;
        repositionAll(target);
    });
}

function attachListeners(): void {
    if (listening)
        return;

    listening = true;

    withoutRuntimeCleanup(() => {
        // Capture phase: a popup can sit inside any scrollable ancestor, and scroll does not bubble.
        document.addEventListener("scroll", domEvent => scheduleScrollReposition(domEvent.target), { capture: true, passive: true });
        // A dialog surface or drawer finishing its entrance motion settles its anchor with no scroll or resize.
        document.addEventListener("animationend", domEvent => scheduleMotionReposition(domEvent.target), true);
        document.addEventListener("transitionend", domEvent => scheduleMotionReposition(domEvent.target), true);
        window.addEventListener("resize", () => scheduleReposition(null));
        // A phone's on-screen keyboard shrinks the visual viewport alone, and the window's size says nothing of it.
        window.visualViewport?.addEventListener("resize", () => scheduleReposition(null));
        window.visualViewport?.addEventListener("scroll", () => scheduleReposition(null), { passive: true });

        // A fixed popup does not re-lay-out for free when its own contents change size.
        if (typeof ResizeObserver !== "undefined") {
            resizeObserver = new ResizeObserver(entries => {
                for (const entry of entries) {
                    if (!(entry.target instanceof HTMLElement))
                        continue;

                    const tracking = tracked.get(entry.target);

                    // Its own size changed, not where its anchor stands: it keeps its side while that fits.
                    if (tracking?.point !== undefined)
                        placePoint(entry.target, tracking.point.x, tracking.point.y);
                    else if (tracking?.options !== undefined)
                        position(tracking.anchor, entry.target, tracking.options, true);
                }
            });
        }
    });
}

/** Places every popup again after `scrolled` moved (null: the window changed); one the scroll was inside stays where it is. */
export function repositionAll(scrolled: EventTarget | null): void {
    for (const [popup, entry] of tracked) {
        // An engine that tears its popup out of the DOM without releasing it would otherwise leak an entry.
        if (!popup.isConnected) {
            releaseAnchoredPopup(popup);
            continue;
        }

        // Its own list scrolling moves no anchor: placed again, a capped list was uncapped and lost its scroll under every move.
        if (scrolled instanceof Node && popup.contains(scrolled))
            continue;

        if (entry.point !== undefined) {
            if (scrolled === null)
                placePoint(popup, entry.point.x, entry.point.y);
        }
        else if (entry.options !== undefined) {
            position(entry.anchor, popup, entry.options);
        }
    }
}

function position(placed: Element, popup: HTMLElement, options: AnchoredPopupOptions, keepSide = false): void {
    // An anchor the page redrew away measures as a zero box at the corner: the popup stays where it stood rather than jumping there.
    if (!placed.isConnected)
        return;

    const anchor = resolveStandIn(placed);
    const stoodIn = anchor !== placed;

    // Written only on change, as the placement is. Left on at a close: the closed popup is not displayed, and the next opening rewrites it.
    if (popup.hasAttribute(PopupStoodInAttribute) !== stoodIn)
        popup.toggleAttribute(PopupStoodInAttribute, stoodIn);

    const anchorRect = measureAnchorRect(anchor);

    if (options.minAnchorWidth === true)
        popup.style.minWidth = `${anchorRect.width}px`;

    // Its own size, not the one a cap gave it the last time round: room that came back lets it stand whole again. Read first: the
    // uncapped list scrolls no more, and capped again it would stand at its top.
    const scrolled = popup.hasAttribute(PopupCappedAttribute) ? { top: popup.scrollTop, left: popup.scrollLeft } : null;

    uncap(popup);

    const crossElement = anchor === placed ? options.crossAnchor ?? anchor : anchor;
    const crossRect = crossElement === anchor ? anchorRect : measureAnchorRect(crossElement);
    // The edge the gap is kept from: the surface the anchor stands in, unless a stand-in has taken the anchor's place. A submenu
    // docked to a popup menu shares that menu's border along the seam between them.
    const surface = anchor === placed ? options.surface : undefined;
    const edgeRect = surface !== undefined && surface !== anchor ? measureAnchorRect(surface) : anchorRect;
    const docked = surface !== undefined && (options.docked ?? options.alignEntries === true);
    const gapFor = (placement: AnchoredPopupPlacement): number => {
        if (options.gap !== undefined)
            return options.gap;

        if (!docked || surface === undefined)
            return PopupGap;

        const border = surfaceBorder(surface, placement);

        return border > 0 ? -border : 0;
    };
    let popupRect = popup.getBoundingClientRect();
    const band = visibleBand();
    const room = roomOf(options.boundary, band);
    const tracking = tracked.get(popup);
    const kept = keepSide ? tracking?.side : undefined;
    const side = kept !== undefined && fits(edgeRect, popupRect, kept, gapFor(kept), room) ? kept : resolveSide(edgeRect, popupRect, options.placement, gapFor, room);
    const gap = gapFor(side);

    if (tracking !== undefined)
        tracking.side = side;

    // No side had room for it whole: on the larger side of its axis it is capped to that side's room and scrolls inside, the anchor in
    // sight, rather than clamped over the anchor it would be put away by.
    if (!fits(edgeRect, popupRect, side, gap, room)) {
        capTo(popup, side, sideSpace(edgeRect, side, room) - gap - ViewportMargin);
        popupRect = popup.getBoundingClientRect();

        if (scrolled !== null) {
            popup.scrollTop = scrolled.top;
            popup.scrollLeft = scrolled.left;
        }
    }

    const inset = options.alignEntries === true ? entryInset(popup, side) : NoInset;
    let top = topOffset(edgeRect, crossRect, popupRect, side, gap, inset);
    let left = leftOffset(edgeRect, crossRect, popupRect, side, gap, inset);

    // The popup moves so the arrow lands on the anchor's centre; clamped instead, it would miss a small mark's.
    if (options.arrow === true) {
        if (isVertical(side))
            left = aimAtAnchor(left, crossRect.left + (crossRect.width / 2), popupRect.width);
        else
            top = aimAtAnchor(top, crossRect.top + (crossRect.height / 2), popupRect.height);
    }

    top = band.top + clampToViewport(top - band.top, popupRect.height, band.bottom - band.top);
    left = clampToViewport(left, popupRect.width, window.innerWidth);

    popup.style.top = `${top}px`;
    popup.style.left = `${left}px`;

    // The side used after a flip, for the arrow; written only on change, or an engine observing its popup answers every scroll frame.
    if (popup.getAttribute(PopupPlacementAttribute) !== side)
        popup.setAttribute(PopupPlacementAttribute, side);

    setArrowOffset(popup, crossRect, popupRect, side, top, left);
}

/** Measures an anchor element's visual box even when `display: contents` leaves `getClientRects()` empty. */
function measureAnchorRect(element: Element): DOMRect {
    const resolved = resolveVisualRect(element);

    if (resolved !== null)
        return resolved;

    return element.parentElement !== null ? measureAnchorRect(element.parentElement) : element.getBoundingClientRect();
}

/** Caps a popup's span along a placement's axis to `span` pixels, scrolling inside on that axis. */
function capTo(popup: HTMLElement, placement: AnchoredPopupPlacement, span: number): void {
    const vertical = isVertical(placement);
    const capped = Math.max(0, span);

    popup.setAttribute(PopupCappedAttribute, "");
    popup.style.setProperty(vertical ? "max-height" : "max-width", `${capped}px`);
    popup.style.setProperty(vertical ? "overflow-y" : "overflow-x", "auto");

    const minHeight = typeof popup.style.minHeight === "string" ? popup.style.minHeight : "";

    if (vertical && minHeight.length > 0 && pixels(minHeight) > capped) {
        heldMinHeights.set(popup, minHeight);
        popup.style.minHeight = `${capped}px`;
    }
}

function uncap(popup: HTMLElement): void {
    if (!popup.hasAttribute(PopupCappedAttribute))
        return;

    popup.removeAttribute(PopupCappedAttribute);

    for (const property of ["max-height", "max-width", "overflow-y", "overflow-x"])
        popup.style.removeProperty(property);

    const heldMinHeight = heldMinHeights.get(popup);

    if (heldMinHeight !== undefined) {
        heldMinHeights.delete(popup);
        popup.style.minHeight = heldMinHeight;
    }
}

/**
 * The stand-in named for a part around the anchor that is out of sight, else the anchor itself — also for an anchor inside a popup
 * shown over that part (a submenu's item), which is in sight.
 */
export function resolveStandIn(anchor: Element): Element {
    for (let current: Element | null = anchor; current !== null; current = current.parentElement) {
        if (current.hasAttribute(PopupStoodInAttribute))
            return anchor;

        const standIn = standIns.get(current);

        if (standIn !== undefined)
            return standIn;
    }

    return anchor;
}

// The cross-axis offset that keeps the anchor's centre at least an arrow's inset inside the popup's edge.
function aimAtAnchor(offset: number, anchorCentre: number, popupSpan: number): number {
    const centre = anchorCentre - offset;

    if (centre < ArrowInset)
        return offset - (ArrowInset - centre);

    if (centre > popupSpan - ArrowInset)
        return offset + (centre - (popupSpan - ArrowInset));

    return offset;
}

// Where along its own edge a popup draws its arrow, so it points at the anchor even after the clamp moved the popup.
function setArrowOffset(popup: HTMLElement, crossRect: DOMRect, popupRect: DOMRect, placement: AnchoredPopupPlacement, top: number, left: number): void {
    const vertical = isVertical(placement);
    const centre = vertical
        ? crossRect.left + (crossRect.width / 2) - left
        : crossRect.top + (crossRect.height / 2) - top;
    const span = vertical ? popupRect.width : popupRect.height;

    popup.style.setProperty("--ui-popup-arrow", `${Math.max(ArrowInset, Math.min(centre, span - ArrowInset))}px`);
}

/** The room a popup's side is chosen in: the window, or the part of a boundary inside it. */
type Room = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

function roomOf(boundary: Element | undefined, band: { readonly top: number; readonly bottom: number }): Room {
    const room = { left: 0, top: band.top, right: window.innerWidth, bottom: band.bottom };

    if (boundary === undefined || !boundary.isConnected)
        return room;

    // Its client box: a scrollbar or a border is no room for the popup.
    const box = boundary.getBoundingClientRect();
    const left = box.left + boundary.clientLeft;
    const top = box.top + boundary.clientTop;

    return {
        left: Math.max(room.left, left),
        top: Math.max(room.top, top),
        right: Math.min(room.right, left + boundary.clientWidth),
        bottom: Math.min(room.bottom, top + boundary.clientHeight)
    };
}

function surfaceBorder(surface: Element, placement: AnchoredPopupPlacement): number {
    const style = getComputedStyle(surface);

    if (placement.startsWith("top"))
        return pixels(style.borderTopWidth);

    if (placement.startsWith("bottom"))
        return pixels(style.borderBottomWidth);

    if (placement.startsWith("left"))
        return pixels(style.borderLeftWidth);

    return pixels(style.borderRightWidth);
}

function resolveSide(anchorRect: DOMRect, popupRect: DOMRect, side: AnchoredPopupPlacement, gapFor: (placement: AnchoredPopupPlacement) => number, room: Room): AnchoredPopupPlacement {
    const opposite = flip(side);

    if (fits(anchorRect, popupRect, side, gapFor(side), room))
        return side;

    if (fits(anchorRect, popupRect, opposite, gapFor(opposite), room))
        return opposite;

    // Clamped into a window too short (or too narrow) for either side of its axis, the popup would cover its own anchor: beside it
    // across the axis, it leaves the anchor in sight.
    for (const across of acrossSides(side)) {
        if (fits(anchorRect, popupRect, across, gapFor(across), room))
            return across;
    }

    // A popup that fits nowhere takes the larger side of its axis, where `position` caps it to the room; the side it asked for on a tie.
    return sideSpace(anchorRect, opposite, room) > sideSpace(anchorRect, side, room) ? opposite : side;
}

function fits(anchorRect: DOMRect, popupRect: DOMRect, placement: AnchoredPopupPlacement, gap: number, room: Room): boolean {
    return sideSpace(anchorRect, placement, room) >= mainAxisSpan(popupRect, placement) + gap;
}

/** The sides across a placement's axis, the reading direction's first, each aligned to run on the way the placement asked for. */
function acrossSides(placement: AnchoredPopupPlacement): readonly AnchoredPopupPlacement[] {
    if (placement.startsWith("bottom"))
        return ["right-start", "left-start"];

    if (placement.startsWith("top"))
        return ["right-end", "left-end"];

    if (placement.startsWith("right"))
        return ["bottom-start", "top-start"];

    return ["bottom-end", "top-end"];
}

function mainAxisSpan(popupRect: DOMRect, placement: AnchoredPopupPlacement): number {
    return isVertical(placement) ? popupRect.height : popupRect.width;
}

function isVertical(placement: AnchoredPopupPlacement): boolean {
    return placement.startsWith("top") || placement.startsWith("bottom");
}

function sideSpace(anchorRect: DOMRect, placement: AnchoredPopupPlacement, room: Room): number {
    if (placement.startsWith("top"))
        return anchorRect.top - room.top;

    if (placement.startsWith("bottom"))
        return room.bottom - anchorRect.bottom;

    if (placement.startsWith("left"))
        return anchorRect.left - room.left;

    return room.right - anchorRect.right;
}

function flip(placement: AnchoredPopupPlacement): AnchoredPopupPlacement {
    if (placement.startsWith("top"))
        return `bottom${alignmentSuffix(placement)}` as AnchoredPopupPlacement;

    if (placement.startsWith("bottom"))
        return `top${alignmentSuffix(placement)}` as AnchoredPopupPlacement;

    if (placement.startsWith("left"))
        return `right${alignmentSuffix(placement)}` as AnchoredPopupPlacement;

    return `left${alignmentSuffix(placement)}` as AnchoredPopupPlacement;
}

function alignmentSuffix(placement: AnchoredPopupPlacement): string {
    const separator = placement.indexOf("-");

    return separator === -1 ? "" : placement.slice(separator);
}

/** How far in from its edges along the cross axis a popup's entries start: its padding and border at either end. */
type Inset = { readonly start: number; readonly end: number };

const NoInset: Inset = { start: 0, end: 0 };

function entryInset(popup: HTMLElement, placement: AnchoredPopupPlacement): Inset {
    const style = getComputedStyle(popup);

    if (isVertical(placement))
        return { start: pixels(style.paddingLeft) + pixels(style.borderLeftWidth), end: pixels(style.paddingRight) + pixels(style.borderRightWidth) };

    const padTop = pixels(style.paddingTop);
    const padBottom = pixels(style.paddingBottom);
    const display = style.display ?? "";
    const gap = display.includes("flex") || display.includes("grid") ? pixels(style.rowGap) : 0;

    return {
        start: (padTop > 0 ? padTop : scrollFadeBlockPad(popup, "::before", gap)) + pixels(style.borderTopWidth),
        end: (padBottom > 0 ? padBottom : scrollFadeBlockPad(popup, "::after", gap)) + pixels(style.borderBottomWidth)
    };
}

/** Restores the block clearance `.ui-scroll-fade-y()` moved from `padding-top`/`padding-bottom` into sticky `::before`/`::after` layers. */
function scrollFadeBlockPad(popup: HTMLElement, pseudo: "::before" | "::after", gap: number): number {
    const layer = getComputedStyle(popup, pseudo);
    const content = layer.content ?? "";

    if (content === "none" || content === "normal" || content.length === 0)
        return 0;

    return Math.max(0, pixels(layer.height) + pixels(layer.marginTop) + pixels(layer.marginBottom) + gap);
}

function pixels(value: string | undefined): number {
    const parsed = Number.parseFloat(value ?? "");

    return Number.isFinite(parsed) ? parsed : 0;
}

function topOffset(anchorRect: DOMRect, crossRect: DOMRect, popupRect: DOMRect, placement: AnchoredPopupPlacement, gap: number, inset: Inset): number {
    if (placement.startsWith("top"))
        return anchorRect.top - gap - popupRect.height;

    if (placement.startsWith("bottom"))
        return anchorRect.bottom + gap;

    return align(crossRect.top, crossRect.height, popupRect.height, placement, inset);
}

function leftOffset(anchorRect: DOMRect, crossRect: DOMRect, popupRect: DOMRect, placement: AnchoredPopupPlacement, gap: number, inset: Inset): number {
    if (placement.startsWith("left"))
        return anchorRect.left - gap - popupRect.width;

    if (placement.startsWith("right"))
        return anchorRect.right + gap;

    return align(crossRect.left, crossRect.width, popupRect.width, placement, inset);
}

function align(anchorStart: number, anchorSpan: number, popupSpan: number, placement: AnchoredPopupPlacement, inset: Inset): number {
    const suffix = alignmentSuffix(placement);

    if (suffix === "-start")
        return anchorStart - inset.start;

    if (suffix === "-end")
        return anchorStart + anchorSpan - popupSpan + inset.end;

    return anchorStart + (anchorSpan - popupSpan) / 2;
}

/**
 * The part of the window's height the reader sees: above a phone's on-screen keyboard, which shrinks the visual viewport and not the
 * window — a popup placed in the window's room stood under it — and above the page's bottom bar, which stands over whatever is under
 * it. The window whole while the page is zoomed, as it always was.
 */
function visibleBand(): { readonly top: number; readonly bottom: number } {
    const viewport = window.visualViewport;
    const zoomed = viewport === null || viewport === undefined || Math.abs(viewport.scale - 1) > 0.01;
    const top = zoomed ? 0 : Math.max(0, viewport.offsetTop);
    const bottom = zoomed ? window.innerHeight : Math.min(window.innerHeight, viewport.offsetTop + viewport.height);

    return { top, bottom: Math.min(bottom, bottomBarTop(bottom)) };
}

/** Where the page's bottom bar starts while it shows (a phone's rail, stepped aside while the on-screen keyboard is up), else `fallback`. */
export function bottomBarTop(fallback: number): number {
    const bar = document.querySelector(`[${BottomBarAttribute}]`);

    if (bar === null)
        return fallback;

    const rect = bar.getBoundingClientRect();

    // Where the view's sides are columns the region is the page's side column, as wide as the rail rather than the window.
    return rect.height > 0 && rect.width >= window.innerWidth - 1 && rect.top > 0 ? rect.top : fallback;
}

/**
 * Places a popup at a point — a context menu at the pointer or the finger — as a native menu stands: down and to the right of it, up
 * where there is no room below, leftward where there is none to the right, never over the point; clamped only where neither fits.
 */
export function placeAtPoint(popup: HTMLElement, x: number, y: number, anchor: Element = popup): void {
    if (isSheet(popup))
        return;

    tracked.set(popup, { anchor, point: { x, y } });
    attachListeners();
    resizeObserver?.observe(popup);
    liftOutOfTransform(anchor, popup);
    placePoint(popup, x, y);
}

function placePoint(popup: HTMLElement, x: number, y: number): void {
    // Measured once shown, or a display:none popup measures as zero and never turns.
    const rect = popup.getBoundingClientRect();
    const band = visibleBand();

    popup.style.left = `${fromPoint(x, rect.width, 0, window.innerWidth)}px`;
    popup.style.top = `${fromPoint(y, rect.height, band.top, band.bottom)}px`;
}

/** Along one axis: the popup's start at the point where it fits, else its end there, else clamped inside the room. */
function fromPoint(point: number, span: number, start: number, end: number): number {
    if (point + span <= end - ViewportMargin)
        return point;

    if (point - span >= start + ViewportMargin)
        return point - span;

    return start + clampToViewport(point - start, span, end - start);
}

/** Keeps a popup inside the viewport: past the far edge it moves back by its own size rather than clipping. */
function clampToViewport(offset: number, popupSpan: number, viewportSpan: number): number {
    return Math.max(ViewportMargin, Math.min(offset, viewportSpan - popupSpan - ViewportMargin));
}
