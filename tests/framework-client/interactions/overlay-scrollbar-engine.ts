// The theme's overlay scrollbars (`data-ui-overlay-scrollbars`, UITheme.OverlayScrollbars): where a pointer hovers, no scroller draws
// the platform's bar (core/scrollbar.less, where the framework's scrollers keep this one's room), and this draws a thin thumb per axis
// over the edge of the scroller the pointer is over — and of one the reader's keys move while the pointer is elsewhere — which the
// pointer may drag. As the platforms' own overlay bars, it shows while the reader scrolls, until the scroll settles, and while the
// pointer nears the edge it stands at, not all the while the pointer rests over the words: a feed being read keeps its words clear. A
// script's scroll (a list held at its end as a reply streams in) shows nothing. Wheel, keys and touch scroll natively; the thumb is only
// the sight of where the reader is, and a handle. One layer for the page, in the top layer, so a popover's list shows its thumb too —
// inside an open modal <dialog> while one of its scrollers is shown, since the page outside it is inert and painted under it; each
// thumb is clipped to what can be seen of its scroller.

// `.ts` on the value imports: `node --test` loads this module directly.
import { OverlayScrollbarBoxClass, OverlayScrollbarClass, OverlayScrollbarShownClass, OverlayScrollbarThumbClass, OverlayScrollbarThumbHeldClass } from "../addressing/dom-attributes.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { setPressStandIn } from "./popup-dismissal.ts";
import { isComposing } from "./keyboard-shortcut.ts";
import { releaseScrollHolds } from "./scroll-anchor-engine.ts";

// Where the bars are drawn over the content: a pointer that hovers, and no forced colours, which keep the platform's own bar
// (core/scrollbar.less reads the same condition).
const OverlayQuery = "(hover: hover) and (forced-colors: none)";

// A scroller that draws no bar on purpose — a strip whose ends say it scrolls, a wheel's column — says so here, and gets no thumb.
const ThumbProperty = "--ui-overlay-thumb";

// What a scroller hangs of the bar's room past its box, as a transparent end border, where its upright thumb stands (core/scrollbar.less).
const HungProperty = "--ui-scroll-hung";

// The thumb's strip, which takes the pointer, wider than the bar the stylesheet draws in it; off the scroller's ends by `Inset`.
const Strip = 12;
const Inset = 4;
const LeastThumb = 24;
// The 6px pill drawn 2px inside the strip: its 3px round cap stands 5px in from the edge, and keeps 2px off a rounded corner's arc.
const CapRadius = 3;
const CapOffset = 5;
// Room left at the lower-right corner for a resizable box's 8px grip (`::-webkit-resizer`, 3px off the edge).
const ResizerInset = 14;
// How far past the strip a pointer nearing the edge brings the thumb in.
const Approach = 16;
// How long a scroll keeps its thumb shown after it settles, and a scroller the pointer left stays the one.
const SettleDelay = 900;
// How soon after the reader's wheel or key a scroll counts as theirs, rather than a script's.
const InputWindow = 400;
// A wheel's line, where the wheel counts in lines rather than pixels.
const WheelLine = 16;

type Axis = "y" | "x";

type Box = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number; readonly width: number; readonly height: number };

type Track = { readonly start: number; readonly length: number; readonly thumb: number; readonly max: number };

/** Where a thumb stands on the viewport. */
type ThumbBox = { readonly left: number; readonly top: number; readonly width: number; readonly height: number };

type TrackGeometry = { readonly client: Box; readonly start: number; readonly end: number };

type Placement = { readonly view: Box; readonly track: TrackGeometry; readonly thumb: ThumbBox };

type Drag = {
    readonly axis: Axis;
    readonly scroller: Element;
    readonly pointerId: number;
    readonly from: number;
    readonly scroll: number;
    readonly ratio: number;
};

type Point = { readonly x: number; readonly y: number };

/** `view`, the scroller's seen box as the last frame measured it, answers whether the pointer nears the bar between frames. */
type Bar = {
    readonly axis: Axis;
    readonly box: HTMLElement;
    readonly thumb: HTMLElement;
    scroller: Element | null;
    view: Box | null;
    track: TrackGeometry | null;
    near: boolean;
};

export class OverlayScrollbarEngine {
    private readonly doc: Document;
    private readonly layer: HTMLElement;
    private readonly bars: Record<Axis, Bar>;
    private readonly media: MediaQueryList;
    private readonly resized = new ResizeObserver(entries => this.handleResize(entries));
    // Rows put in or taken out anywhere in the scroller change how much it holds, though no box the observer above watches changes.
    private readonly changed = new MutationObserver(() => this.handleContentChange());
    private active: boolean;
    private target: Element | null = null;
    // Where the pointer last stood: what lies under it changes when a page scrolls under a still pointer.
    private point: Point | null = null;
    // What the next frame picks from: the element the pointer moved onto, or whatever stands under it now.
    private pickTarget = false;
    private repick = false;
    private contentDirty = false;
    private boxDirty = false;
    private hovered = false;
    private drag: Drag | null = null;
    private frame = 0;
    private settle = 0;
    // The reader is scrolling: the thumbs show until it settles.
    private scrolling = false;
    private fade = 0;
    // When the reader last turned a wheel or pressed a key, which a scroll soon after is taken to come from.
    private inputAt = Number.NEGATIVE_INFINITY;

    public constructor(doc: Document = document) {
        this.doc = doc;
        this.layer = doc.createElement("div");
        this.layer.className = OverlayScrollbarClass;
        this.layer.setAttribute("aria-hidden", "true");
        this.layer.setAttribute("popover", "manual");
        this.bars = { y: this.createBar(doc, "y"), x: this.createBar(doc, "x") };
        // A press on a thumb keeps the focus where it was, as a press on a native bar does: a field's editor stays open.
        this.layer.addEventListener("mousedown", domEvent => domEvent.preventDefault());
        this.layer.addEventListener("contextmenu", domEvent => domEvent.preventDefault());
        doc.body.append(this.layer);

        // A press on a thumb is a press on its scroller, which a popup around the scroller counts as inside it. Its click comes before
        // the next frame, so the thumb still stands for the scroller it was pressed for (`release` picks again only on the frame).
        setPressStandIn(path => path.includes(this.bars.y.box) ? this.bars.y.scroller : path.includes(this.bars.x.box) ? this.bars.x.scroller : null);

        // Followed live: a tablet docked to a keyboard and a mouse starts to hover, and its bars go over the content with it.
        this.media = window.matchMedia(OverlayQuery);
        this.active = this.media.matches;
        listen(this.media, "change", () => this.follow());

        listen(doc, "pointermove", domEvent => this.handlePointerMove(domEvent as PointerEvent), { capture: true, passive: true });
        listen(doc.documentElement, "pointerleave", () => this.leave());
        listen(doc, "scroll", domEvent => this.handleScroll(domEvent), { capture: true, passive: true });
        listen(doc, "wheel", domEvent => this.noteInput(domEvent), { capture: true, passive: true });
        listen(doc, "keydown", domEvent => this.noteInput(domEvent), { capture: true, passive: true });
        // On the window, first to hear a key, as a handle's drag (pointer-drag.ts): Escape mid-drag puts the scroller back rather than
        // closing the popup it scrolls in. A drag of its own, not that one: the thumb lives on a layer over the page, and a capture
        // taken away with no release ends it.
        listen(window, "keydown", domEvent => this.cancelDrag(domEvent as KeyboardEvent), true);
        listen(window, "resize", () => {
            this.boxDirty = true;
            this.schedule();
        });
    }

    public dispose(): void {
        if (this.frame !== 0) {
            window.cancelAnimationFrame(this.frame);
            this.frame = 0;
        }

        window.clearTimeout(this.settle);
        window.clearTimeout(this.fade);
        this.drag = null;
        this.target = null;
        this.resized.disconnect();
        this.changed.disconnect();
        this.layer.remove();
    }

    private createBar(doc: Document, axis: Axis): Bar {
        const box = doc.createElement("div");
        const thumb = doc.createElement("div");

        box.className = `${OverlayScrollbarBoxClass} ${OverlayScrollbarBoxClass}--${axis}`;
        thumb.className = `${OverlayScrollbarThumbClass} ${OverlayScrollbarThumbClass}--${axis}`;
        box.append(thumb);
        this.layer.append(box);

        thumb.addEventListener("pointerdown", domEvent => this.grab(domEvent, axis));
        thumb.addEventListener("pointermove", domEvent => this.pull(domEvent));
        thumb.addEventListener("pointerup", domEvent => this.release(domEvent));
        thumb.addEventListener("pointercancel", domEvent => this.release(domEvent));
        // Capture taken away with no release — the thumb hidden under the press, the window left — ends the drag all the same.
        thumb.addEventListener("lostpointercapture", domEvent => this.lose(domEvent));
        // A wheel over the thumb is the scroller's: the layer is no ancestor of it, so the browser would scroll nothing.
        thumb.addEventListener("wheel", domEvent => this.forwardWheel(domEvent, axis), { passive: false });

        return { axis, box, thumb, scroller: null, view: null, track: null, near: false };
    }

    private handleResize(entries: readonly ResizeObserverEntry[]): void {
        if (!this.active)
            return;

        let scrollerResized = false;

        for (const entry of entries) {
            if (entry.target === this.bars.y.scroller || entry.target === this.bars.x.scroller)
                scrollerResized = true;
        }

        // Hidden bars do not schedule rAF or force layout while content folds inside the scroller; geometry refreshes lazily when shown.
        if (!this.wantsShow()) {
            this.contentDirty = true;

            if (scrollerResized)
                this.boxDirty = true;

            return;
        }

        if (scrollerResized || this.boxDirty || this.pickTarget || this.repick) {
            this.boxDirty = true;
            this.schedule();
            return;
        }

        // Content inside a fixed-box scroller resized: ResizeObserver runs right after layout, so updating the thumb from cached track
        // bounds reads only integer scroll metrics and schedules no next-frame forced synchronous reflow.
        if (!this.refreshContentTrack("y") || !this.refreshContentTrack("x"))
            this.schedule();
    }

    private wantsShow(): boolean {
        return this.scrolling || this.bars.y.near || this.bars.x.near || this.drag !== null;
    }

    /** Updates `axis` thumb along its cached track when only scroll range changed; returns `false` if full measurement is needed. */
    private refreshContentTrack(axis: Axis): boolean {
        const bar = this.bars[axis];
        const scroller = bar.scroller;

        if (scroller === null)
            return true;

        if (!scroller.isConnected)
            return false;

        const shown = axis === "y" ? scroller.clientHeight : scroller.clientWidth;
        const whole = axis === "y" ? scroller.scrollHeight : scroller.scrollWidth;
        const overflows = whole - shown > 1;

        if (overflows !== (bar.view !== null))
            return false;

        if (!overflows || bar.view === null || bar.track === null)
            return true;

        placeIn(bar.thumb, thumbAlongTrack(scroller, axis, bar.track, shown, whole), bar.view);

        return true;
    }

    private handleContentChange(): void {
        if (!this.active)
            return;

        if (!this.wantsShow()) {
            this.contentDirty = true;
            return;
        }

        this.schedule();
    }

    /** The overlay starts or stops as the pointer's hover and the forced colours come and go. */
    private follow(): void {
        this.active = this.media.matches;
        this.drag = null;
        this.target = null;
        this.hovered = false;
        this.scrolling = false;
        this.bars.y.near = false;
        this.bars.x.near = false;
        window.clearTimeout(this.fade);
        this.forget();

        if (this.active) {
            this.raise();
            this.schedule();
        }
        else if (this.layer.matches(":popover-open")) {
            this.layer.hidePopover();
        }
    }

    /** Into the top layer again, above whatever popover opened since: one whose list scrolls is under the pointer. */
    private raise(): void {
        if (typeof this.layer.showPopover !== "function")
            return;

        if (this.layer.matches(":popover-open"))
            this.layer.hidePopover();

        this.layer.showPopover();
    }

    /**
     * The layer stands in the open modal dialog that holds the scroller, where it is neither inert nor painted under the dialog, and
     * in the body otherwise; a popover's scroller raises it above the popover.
     */
    private place(scroller: Element | null): void {
        // No thumb to show: the layer stays where it stands.
        if (scroller === null)
            return;

        const modal = scroller.closest("dialog:modal");
        const host = modal ?? this.doc.body;

        if (this.layer.parentElement !== host) {
            host.append(this.layer);

            // Shown in the closed dialog the layer would not be drawn at all.
            modal?.addEventListener("close", () => this.leaveDialog(modal), { once: true });
            this.raise();
            return;
        }

        if (!this.layer.matches(":popover-open") || scroller.closest(":popover-open") !== null)
            this.raise();
    }

    private leaveDialog(modal: Element): void {
        if (this.layer.parentElement !== modal)
            return;

        this.forget();
        this.doc.body.append(this.layer);

        if (this.active)
            this.raise();

        this.schedule();
    }

    private handlePointerMove(domEvent: PointerEvent): void {
        if (!this.active || domEvent.pointerType !== "mouse" || this.drag !== null)
            return;

        const target = domEvent.target instanceof Element ? domEvent.target : null;

        this.point = { x: domEvent.clientX, y: domEvent.clientY };

        if (this.boxDirty || (this.contentDirty && ((this.bars.y.scroller !== null && this.bars.y.view === null) || (this.bars.x.scroller !== null && this.bars.x.view === null))))
            this.schedule();

        this.approach();

        // Over a thumb, the scroller it stands for stays the one.
        if (target === this.target || (target !== null && this.layer.contains(target)))
            return;

        // Picked on the frame: reading what scrolls here, on the move itself, would lay the page out under every move.
        this.target = target;
        this.pickTarget = true;
        this.schedule();
    }

    private handleScroll(domEvent: Event): void {
        if (!this.active)
            return;

        const scroller = domEvent.target instanceof Element ? domEvent.target : document.scrollingElement;

        if (scroller === null)
            return;

        if (scroller === this.bars.y.scroller || scroller === this.bars.x.scroller) {
            // A scroll under way goes on showing, however it carries on (a smooth one, a fling).
            if (this.scrolling || this.drag !== null || this.readerScrolled(domEvent))
                this.flash();

            this.schedule();

            if (!this.hovered && this.drag === null)
                this.settleLater();

            return;
        }

        // Something around the shown scrollers moved — a page carrying on a wheel the scroller had no more room for — and them with it,
        // and under a still pointer another element may stand now: both are read again on the next frame. A child or top-layer popup
        // scrolling inside or over the page moves neither shown scroller.
        if ((this.hovered || this.drag !== null) && this.movesShownScroller(scroller)) {
            this.repick = this.hovered && this.drag === null;
            this.schedule();
            return;
        }

        if (this.hovered || this.drag !== null)
            return;

        // A scroller the reader's keys moved while the pointer is elsewhere shows where it went, until it settles; a script's, nothing.
        if (!this.readerScrolled(domEvent))
            return;

        const y = canScroll(scroller, "y") ? scroller : null;
        const x = canScroll(scroller, "x") ? scroller : null;

        if (y === null && x === null)
            return;

        this.pick(y, x, false);
        this.flash();
        this.settleLater();
        this.schedule();
    }

    private movesShownScroller(scroller: Element): boolean {
        if (scroller === this.doc.scrollingElement || scroller === this.doc.documentElement)
            return true;

        return (this.bars.y.scroller !== null && scroller.contains(this.bars.y.scroller))
            || (this.bars.x.scroller !== null && scroller.contains(this.bars.x.scroller));
    }

    private noteInput(domEvent: Event): void {
        this.inputAt = domEvent.timeStamp;
    }

    /** Whether the scroll came soon after the reader's wheel or key, rather than from a script. */
    private readerScrolled(domEvent: Event): boolean {
        return domEvent.timeStamp - this.inputAt < InputWindow;
    }

    /** The thumbs show while the reader scrolls, and fade once the scroll has settled. */
    private flash(): void {
        this.scrolling = true;
        window.clearTimeout(this.fade);
        this.fade = window.setTimeout(() => {
            this.fade = 0;
            this.scrolling = false;
            this.paint();
        }, SettleDelay);

        if (!this.contentDirty && !this.boxDirty)
            this.paint();
    }

    /** Whether the pointer nears each bar, on the box the last frame measured; read on every move, so it lays nothing out. */
    private approach(): void {
        let changed = false;

        for (const bar of [this.bars.y, this.bars.x]) {
            const near = this.point !== null && bar.view !== null && nearsBar(this.point, bar.view, bar.axis);

            changed ||= near !== bar.near;
            bar.near = near;
        }

        if (changed) {
            if ((this.contentDirty || this.boxDirty) && this.wantsShow())
                this.schedule();
            else
                this.paint();
        }
    }

    /** Each measured thumb shown or faded as the reader scrolls, nears it or holds it. */
    private paint(): void {
        for (const bar of [this.bars.y, this.bars.x]) {
            const held = this.drag?.axis === bar.axis;

            bar.box.classList.toggle(OverlayScrollbarShownClass, bar.view !== null && (this.scrolling || bar.near || held));
        }
    }

    private pick(y: Element | null, x: Element | null, hovered: boolean): void {
        const moved = y !== this.bars.y.scroller || x !== this.bars.x.scroller;

        this.hovered = hovered && (y !== null || x !== null);

        if (moved) {
            this.forget();
            this.bars.y.scroller = y;
            this.bars.x.scroller = x;

            for (const scroller of y === x ? [y] : [y, x]) {
                if (scroller === null)
                    continue;

                this.resized.observe(scroller);
                this.changed.observe(scroller, { childList: true, subtree: true });

                // What the scroller holds grows without the scroller changing its own size: a feed's reply streaming in.
                if (scroller.firstElementChild !== null)
                    this.resized.observe(scroller.firstElementChild);
            }

            this.place(y ?? x);
        }

        if (this.hovered) {
            window.clearTimeout(this.settle);
            this.settle = 0;
        }
        else if (hovered && this.drag === null) {
            this.settleLater();
        }
    }

    /** No scroller shown, and nothing of one watched; the next frame takes the thumbs away. */
    private forget(): void {
        this.resized.disconnect();
        this.changed.disconnect();
        this.bars.y.scroller = null;
        this.bars.x.scroller = null;
        this.bars.y.track = null;
        this.bars.x.track = null;
        this.contentDirty = false;
        this.boxDirty = false;
    }

    private leave(): void {
        this.target = null;
        this.point = null;
        this.approach();

        if (this.drag === null) {
            this.hovered = false;
            this.settleLater();
        }
    }

    private settleLater(): void {
        window.clearTimeout(this.settle);
        this.settle = window.setTimeout(() => {
            this.settle = 0;

            if (this.hovered || this.drag !== null)
                return;

            this.forget();
            this.schedule();
        }, SettleDelay);
    }

    private schedule(): void {
        if (this.frame === 0)
            this.frame = window.requestAnimationFrame(() => this.drawFrame());
    }

    private drawFrame(): void {
        this.frame = 0;

        if (!this.active)
            return;

        // A dialog it stood in, taken off the page with it.
        if (!this.layer.isConnected) {
            this.doc.body.append(this.layer);
            this.raise();
        }

        if (this.repick)
            this.pickAt(this.point === null ? null : document.elementFromPoint(this.point.x, this.point.y));
        else if (this.pickTarget)
            this.pickAt(this.target);

        this.repick = false;
        this.pickTarget = false;
        this.contentDirty = false;
        this.boxDirty = false;

        // Both read, then both written: a write between the reads would lay the page out again for the second.
        const y = this.measure("y");
        const x = this.measure("x");

        this.apply(this.bars.y, y);
        this.apply(this.bars.x, x);

        // The page may have moved the bars under a still pointer.
        this.approach();
        this.paint();
    }

    /** What the pointer stands over, as a move there finds it; over a thumb, the scroller it stands for stays the one. */
    private pickAt(under: Element | null): void {
        if (under !== null && this.layer.contains(under))
            return;

        this.target = under;
        this.pick(nearestScroller(under, "y"), nearestScroller(under, "x"), true);
    }

    private measure(axis: Axis): Placement | null {
        const scroller = this.bars[axis].scroller;

        if (scroller === null || !scroller.isConnected || !canScroll(scroller, axis))
            return null;

        const view = visibleBox(scroller);

        if (view === null)
            return null;

        const both = this.bars[axis === "y" ? "x" : "y"].scroller === scroller;
        const client = axis === "y" ? barBox(scroller) : clientBox(scroller);
        const stuck = axis === "y" ? stuckRows(scroller) : { top: 0, bottom: 0 };
        const bounds = trackBounds(scroller, axis, client, stuck, both);
        const track: TrackGeometry = { client, start: bounds.start, end: bounds.end };
        const shown = axis === "y" ? scroller.clientHeight : scroller.clientWidth;
        const whole = axis === "y" ? scroller.scrollHeight : scroller.scrollWidth;

        return { view, track, thumb: thumbAlongTrack(scroller, axis, track, shown, whole) };
    }

    /** Where the thumb stands; whether it shows is paint's. */
    private apply(bar: Bar, placement: Placement | null): void {
        bar.view = placement?.view ?? null;
        bar.track = placement?.track ?? null;

        if (placement === null)
            return;

        const { view, thumb } = placement;

        writeBoxStyle(bar.box, view.left, view.top, view.width, view.height);
        placeIn(bar.thumb, thumb, view);
    }

    private grab(domEvent: PointerEvent, axis: Axis): void {
        const scroller = this.bars[axis].scroller;

        if (domEvent.button !== 0 || scroller === null)
            return;

        const track = trackOf(scroller, axis, axis === "y" ? barBox(scroller) : clientBox(scroller), this.bars[axis === "y" ? "x" : "y"].scroller === scroller);
        const room = track.length - track.thumb;

        // The reader moves the list: a list held at its end, or a row held in view, lets go, as under the reader's own wheel.
        releaseScrollHolds(scroller);

        this.bars[axis].thumb.setPointerCapture(domEvent.pointerId);
        this.bars[axis].thumb.classList.add(OverlayScrollbarThumbHeldClass);
        this.drag = {
            axis,
            scroller,
            pointerId: domEvent.pointerId,
            from: axis === "y" ? domEvent.clientY : domEvent.clientX,
            scroll: position(scroller, axis),
            ratio: room > 0 ? track.max / room : 0
        };
    }

    private pull(domEvent: PointerEvent): void {
        const drag = this.drag;

        if (drag === null || domEvent.pointerId !== drag.pointerId || !drag.scroller.isConnected)
            return;

        const moved = (drag.axis === "y" ? domEvent.clientY : domEvent.clientX) - drag.from;

        if (drag.axis === "y")
            drag.scroller.scrollTop = dragScroll(drag.scroll, moved, drag.ratio);
        else
            drag.scroller.scrollLeft = dragScroll(drag.scroll, moved, drag.ratio);
    }

    private release(domEvent: PointerEvent): void {
        if (this.drag === null || domEvent.pointerId !== this.drag.pointerId)
            return;

        this.endDrag();

        // Let go off the scroller, the pointer is over something else: what it is over decides again, on the frame — after the click
        // the release raises, which is still the press on the scroller the thumb stood for.
        this.point = { x: domEvent.clientX, y: domEvent.clientY };
        this.repick = true;
        this.schedule();
    }

    private lose(domEvent: PointerEvent): void {
        if (this.drag === null || domEvent.pointerId !== this.drag.pointerId)
            return;

        this.endDrag();
        this.hovered = false;
        this.settleLater();
    }

    /** Escape mid-drag: the scroller back where the press found it, the thumb let go. */
    private cancelDrag(domEvent: KeyboardEvent): void {
        const drag = this.drag;

        if (drag === null || domEvent.key !== "Escape" || domEvent.defaultPrevented || isComposing(domEvent))
            return;

        domEvent.preventDefault();

        if (drag.axis === "y")
            drag.scroller.scrollTop = drag.scroll;
        else
            drag.scroller.scrollLeft = drag.scroll;

        // Let go before the capture is released, so the `lostpointercapture` it raises finds no drag to end again.
        this.endDrag();

        try {
            this.bars[drag.axis].thumb.releasePointerCapture(drag.pointerId);
        }
        catch {
            // Already released, or never held (a synthesized press): there is nothing to let go of.
        }
    }

    private endDrag(): void {
        if (this.drag !== null)
            this.bars[this.drag.axis].thumb.classList.remove(OverlayScrollbarThumbHeldClass);

        this.drag = null;
        this.paint();
    }

    private forwardWheel(domEvent: WheelEvent, axis: Axis): void {
        const scroller = this.bars[axis].scroller;

        // Ctrl with a wheel, or a pinch on a touchpad, is the browser's zoom, not a scroll.
        if (scroller === null || domEvent.ctrlKey)
            return;

        const along: Axis = Math.abs(domEvent.deltaY) >= Math.abs(domEvent.deltaX) ? "y" : "x";
        const left = domEvent.deltaX * wheelUnit(domEvent, scroller, "x");
        const top = domEvent.deltaY * wheelUnit(domEvent, scroller, "y");
        // At its end, the wheel carries on to what scrolls around it, as a wheel over the scroller itself does.
        const moved = scrollerWithRoom(scroller, along, along === "y" ? top : left);

        domEvent.preventDefault();

        if (moved === null)
            return;

        releaseScrollHolds(moved);
        moved.scrollBy({ left, top });
    }
}

/** Whether the pointer stands near enough the bar along `axis` to bring it in: over the strip at the edge it stands at in `view`, or a little short of it. */
export function nearsBar(point: Point, view: Box, axis: Axis): boolean {
    const reach = Strip + Approach;

    if (axis === "x")
        return point.x >= view.left && point.x <= view.right && point.y <= view.bottom && point.y > view.bottom - reach;

    if (point.y < view.top || point.y > view.bottom)
        return false;

    return point.x <= view.right && point.x > view.right - reach;
}

/** The nearest element at or above `start` that scrolls along `axis`, stopping at top-layer popovers so hovering a popup never lights the page's bar behind it. */
function nearestScroller(start: Element | null, axis: Axis): Element | null {
    for (let current = start; current !== null; current = current.parentElement) {
        if (canScroll(current, axis))
            return current;

        if (current.matches(":popover-open, dialog:modal"))
            return null;
    }

    return null;
}

/** The scroller at or around `scroller` that can still move `delta` along `axis`; null where none can. */
function scrollerWithRoom(scroller: Element, axis: Axis, delta: number): Element | null {
    for (let current: Element | null = scroller; current !== null; current = nearestScroller(current.parentElement, axis)) {
        if (canScroll(current, axis) && hasRoom(current, axis, delta))
            return current;
    }

    return null;
}

function hasRoom(scroller: Element, axis: Axis, delta: number): boolean {
    const max = axis === "y" ? scroller.scrollHeight - scroller.clientHeight : scroller.scrollWidth - scroller.clientWidth;
    const at = position(scroller, axis);

    return delta !== 0 && (delta > 0 ? at < max - 1 : at > 0);
}

function wheelUnit(domEvent: WheelEvent, scroller: Element, axis: Axis): number {
    if (domEvent.deltaMode === WheelEvent.DOM_DELTA_LINE)
        return WheelLine;

    if (domEvent.deltaMode === WheelEvent.DOM_DELTA_PAGE)
        return axis === "y" ? scroller.clientHeight : scroller.clientWidth;

    return 1;
}

/**
 * Whether the element scrolls along `axis` now: more to show than it shows, and an overflow that lets the reader move it — and no
 * thumb refused by its stylesheet (`--ui-overlay-thumb: none`).
 */
export function canScroll(element: Element, axis: Axis): boolean {
    const more = axis === "y" ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;

    if (more <= 1)
        return false;

    // The document's scroller scrolls the viewport, whose overflow is the root's unless the root's is visible.
    const page = element === document.scrollingElement;
    const style = getComputedStyle(page ? document.documentElement : element);
    const overflow = axis === "y" ? style.overflowY : style.overflowX;

    if (page)
        return overflow !== "hidden" && overflow !== "clip";

    return (overflow === "auto" || overflow === "scroll") && style.getPropertyValue(ThumbProperty).trim() !== "none";
}

/**
 * The scroller's scrollport on the viewport: its padding box, the borders off it — scaled by any transform around it (a canvas's
 * zoom), which its own client sizes leave out and its box on the viewport takes in.
 */
export function clientBox(scroller: Element): Box {
    if (scroller === document.scrollingElement)
        return box(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);

    const rect = scroller.getBoundingClientRect();
    const laidOut = scroller instanceof HTMLElement ? scroller : null;
    const scaleX = scaleOf(rect.width, laidOut?.offsetWidth);
    const scaleY = scaleOf(rect.height, laidOut?.offsetHeight);
    const left = rect.left + scroller.clientLeft * scaleX;
    const top = rect.top + scroller.clientTop * scaleY;

    return box(left, top, left + scroller.clientWidth * scaleX, top + scroller.clientHeight * scaleY);
}

/** How much a transform scales a box laid out `laidOut` wide to `drawn` on the viewport; 1 where there is no layout size to compare. */
function scaleOf(drawn: number, laidOut: number | undefined): number {
    return laidOut === undefined || laidOut <= 0 || drawn <= 0 ? 1 : drawn / laidOut;
}

/** The scrollport with the room the scroller hangs past it taken in: where its upright bar stands. */
export function barBox(scroller: Element): Box {
    const client = clientBox(scroller);

    if (scroller === document.scrollingElement)
        return client;

    const hung = Number.parseFloat(getComputedStyle(scroller).getPropertyValue(HungProperty));

    if (!(hung > 0))
        return client;

    return box(client.left, client.top, client.right + hung, client.bottom);
}

/**
 * What can be seen of the scroller and the room it hangs past it: cut by every box above it that clips, as far as it clips — along an
 * axis it clips, past its `overflow-clip-margin` where it clips with `clip` — and by the viewport; null where nothing. A fixed box or
 * one in the top layer (a popup's list, a modal dialog) is cut by none of the boxes around it in the document.
 */
export function visibleBox(scroller: Element): Box | null {
    let seen = barBox(scroller);

    for (let current: Element | null = scroller; current !== null && current !== document.documentElement; current = current.parentElement) {
        const style = getComputedStyle(current);

        if (current !== scroller && (style.overflowX !== "visible" || style.overflowY !== "visible"))
            seen = cut(seen, clipBox(current, style));

        if (style.position === "fixed" || current.matches(":popover-open, dialog:modal"))
            break;
    }

    seen = cut(seen, box(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight));

    return seen.width > 0 && seen.height > 0 ? seen : null;
}

/** What a box clips its content to: its padding box along an axis it clips, widened by its clip margin where that is `clip`. */
function clipBox(element: Element, style: CSSStyleDeclaration): Box {
    const client = clientBox(element);
    // The margin's reference box is the padding box unless it names another, which nothing here does.
    const margin = Number.parseFloat((style.overflowClipMargin ?? "").split(" ").at(-1) ?? "") || 0;
    const x = style.overflowX === "visible" ? Number.POSITIVE_INFINITY : style.overflowX === "clip" ? margin : 0;
    const y = style.overflowY === "visible" ? Number.POSITIVE_INFINITY : style.overflowY === "clip" ? margin : 0;

    return box(client.left - x, client.top - y, client.right + x, client.bottom + y);
}

/** Where the thumb along `axis` stands over the scroller's scrollport `client`, for how far it has scrolled. */
export function thumbBox(scroller: Element, axis: Axis, client: Box, both: boolean): ThumbBox {
    const stuck = axis === "y" ? stuckRows(scroller) : { top: 0, bottom: 0 };
    const bounds = trackBounds(scroller, axis, client, stuck, both);
    const shown = axis === "y" ? scroller.clientHeight : scroller.clientWidth;
    const whole = axis === "y" ? scroller.scrollHeight : scroller.scrollWidth;

    return thumbAlongTrack(scroller, axis, { client, start: bounds.start, end: bounds.end }, shown, whole);
}

function thumbAlongTrack(scroller: Element, axis: Axis, track: TrackGeometry, shown: number, whole: number): ThumbBox {
    const length = Math.max(0, track.end - track.start);
    const thumb = Math.min(length, Math.max(LeastThumb, whole > 0 ? (length * shown) / whole : length));
    const max = whole - shown;
    const along = max > 0 ? (position(scroller, axis) / max) * (length - thumb) : 0;

    if (axis === "y")
        return { left: track.client.right - Strip, top: track.start + along, width: Strip, height: thumb };

    return { left: track.start + along, top: track.client.bottom - Strip, width: thumb, height: Strip };
}

function trackOf(scroller: Element, axis: Axis, client: Box, both: boolean): Track {
    const stuck = axis === "y" ? stuckRows(scroller) : { top: 0, bottom: 0 };
    const bounds = trackBounds(scroller, axis, client, stuck, both);
    const length = Math.max(0, bounds.end - bounds.start);
    const shown = axis === "y" ? scroller.clientHeight : scroller.clientWidth;
    const whole = axis === "y" ? scroller.scrollHeight : scroller.scrollWidth;

    return { start: bounds.start, length, thumb: Math.min(length, Math.max(LeastThumb, whole > 0 ? (length * shown) / whole : length)), max: whole - shown };
}

/**
 * What sticks over the scroller's top and bottom — a table's header, a package's totals — as its `scroll-padding` says for the rows
 * the keyboard brings into view (ui-table.less): the upright bar runs beside the rows that scroll, not beside what stays.
 */
function stuckRows(scroller: Element): { readonly top: number; readonly bottom: number } {
    if (scroller === document.scrollingElement)
        return { top: 0, bottom: 0 };

    const style = getComputedStyle(scroller);

    return { top: Number.parseFloat(style.scrollPaddingTop) || 0, bottom: Number.parseFloat(style.scrollPaddingBottom) || 0 };
}

/**
 * Where the track starts and ends along `axis`: `Inset` off the scrollport (and past the sibling bar where both axes scroll), pulled
 * further in where a rounded corner clips the bar's end or a native resize grip stands at the lower-right corner.
 */
function trackBounds(scroller: Element, axis: Axis, client: Box, stuck: { readonly top: number; readonly bottom: number }, both: boolean): { readonly start: number; readonly end: number } {
    // Where the scroller scrolls both ways the two thumbs keep clear of each other's corner: the vertical one's side, the bottom's end.
    let start = (axis === "y" ? client.top + stuck.top : client.left) + Inset;
    let end = (axis === "y" ? client.bottom - stuck.bottom : client.right) - Inset - (both ? Strip : 0);

    if (scroller === document.scrollingElement)
        return { start, end };

    const cap = (axis === "y" ? client.right : client.bottom) - CapOffset;

    for (let current: Element | null = scroller; current !== null && current !== document.documentElement; current = current.parentElement) {
        const style = getComputedStyle(current);

        if (current === scroller && isResizable(style)) {
            const own = clientBox(scroller);

            if (Math.abs(axis === "y" ? client.right - own.right : client.bottom - own.bottom) < 1)
                end = Math.min(end, (axis === "y" ? own.bottom : own.right) - ResizerInset);
        }

        if (current === scroller || (style.overflowX !== "visible" && style.overflowY !== "visible")) {
            const lead = cornerRadius(axis === "y" ? style.borderTopRightRadius : style.borderBottomLeftRadius);
            const trail = cornerRadius(style.borderBottomRightRadius);

            if (lead > 0 || trail > 0) {
                const rect = current.getBoundingClientRect();
                const laidOut = current instanceof HTMLElement ? current : null;
                const scale = Math.min(scaleOf(rect.width, laidOut?.offsetWidth), scaleOf(rect.height, laidOut?.offsetHeight));
                const maxOuter = Math.min(rect.width, rect.height) / 2;
                const frame = current === scroller ? clientBox(current) : clipBox(current, style);

                if (lead > 0) {
                    const radius = innerCornerRadius(lead, scale, maxOuter, axis === "y" ? rect.right - frame.right : frame.left - rect.left, axis === "y" ? frame.top - rect.top : rect.bottom - frame.bottom);
                    const reach = cornerReach(radius, axis === "y" ? frame.right - cap : frame.bottom - cap);

                    if (reach !== null)
                        start = Math.max(start, (axis === "y" ? frame.top : frame.left) + radius - reach - CapRadius);
                }

                if (trail > 0) {
                    const radius = innerCornerRadius(trail, scale, maxOuter, rect.right - frame.right, rect.bottom - frame.bottom);
                    const reach = cornerReach(radius, axis === "y" ? frame.right - cap : frame.bottom - cap);

                    if (reach !== null)
                        end = Math.min(end, (axis === "y" ? frame.bottom : frame.right) - radius + reach + CapRadius);
                }
            }
        }

        if (style.position === "fixed" || current.matches(":popover-open, dialog:modal"))
            break;
    }

    return { start, end };
}

function isResizable(style: CSSStyleDeclaration): boolean {
    const resize = style.resize || "";

    return resize !== "" && resize !== "none";
}

function cornerRadius(value: string): number {
    const raw = (value || "").trim();

    if (raw === "")
        return 0;

    let least = Number.POSITIVE_INFINITY;

    for (const part of raw.split(/\s+/)) {
        const parsed = Number.parseFloat(part);

        if (!(parsed > 0))
            return 0;

        least = Math.min(least, parsed);
    }

    return Number.isFinite(least) ? least : 0;
}

function innerCornerRadius(outer: number, scale: number, maxOuter: number, borderX: number, borderY: number): number {
    return Math.max(0, Math.min(maxOuter, outer * scale) - Math.max(borderX, borderY));
}

function cornerReach(radius: number, distanceFromEdge: number): number | null {
    const allowed = radius - CapOffset;
    const dx = radius - distanceFromEdge;

    if (allowed <= 0 || distanceFromEdge < 0 || dx <= 0)
        return null;

    return Math.sqrt(Math.max(0, allowed * allowed - dx * dx));
}

/** The scroll a drag puts the scroller at: where it stood, plus how far the pointer moved times the scroll a pixel of the track stands for. */
export function dragScroll(from: number, moved: number, ratio: number): number {
    return from + moved * ratio;
}

/** How far the scroller is along `axis`. */
function position(scroller: Element, axis: Axis): number {
    return axis === "y" ? scroller.scrollTop : scroller.scrollLeft;
}

type AppliedBoxStyle = {
    left: string;
    top: string;
    width: string;
    height: string;
};

const writtenBoxStyles = new WeakMap<HTMLElement, AppliedBoxStyle>();

function formatBoxPx(value: number): string {
    return `${Math.round(value * 100) / 100}px`;
}

/** Writes `left`, `top`, `width`, `height` in pixels onto `element.style`, skipping axes whose cached pixel value has not changed. */
export function writeBoxStyle(element: HTMLElement, left: number, top: number, width: number, height: number): number {
    const nextLeft = formatBoxPx(left);
    const nextTop = formatBoxPx(top);
    const nextWidth = formatBoxPx(width);
    const nextHeight = formatBoxPx(height);
    let cached = writtenBoxStyles.get(element);
    let writes = 0;

    if (cached === undefined) {
        cached = { left: "", top: "", width: "", height: "" };
        writtenBoxStyles.set(element, cached);
    }

    const style = element.style;

    if (cached.left !== nextLeft) {
        cached.left = nextLeft;
        style.left = nextLeft;
        writes++;
    }

    if (cached.top !== nextTop) {
        cached.top = nextTop;
        style.top = nextTop;
        writes++;
    }

    if (cached.width !== nextWidth) {
        cached.width = nextWidth;
        style.width = nextWidth;
        writes++;
    }

    if (cached.height !== nextHeight) {
        cached.height = nextHeight;
        style.height = nextHeight;
        writes++;
    }

    return writes;
}

/** Stands `part` at `at`, a box on the viewport, inside the bar's box at `view`. */
function placeIn(part: HTMLElement, at: ThumbBox, view: Box): void {
    writeBoxStyle(part, at.left - view.left, at.top - view.top, at.width, at.height);
}

function box(left: number, top: number, right: number, bottom: number): Box {
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function cut(a: Box, b: Box): Box {
    return box(Math.max(a.left, b.left), Math.max(a.top, b.top), Math.min(a.right, b.right), Math.min(a.bottom, b.bottom));
}
