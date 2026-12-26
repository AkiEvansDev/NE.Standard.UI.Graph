// `.ts` on the value imports: `node --test` runs this module directly.
import {
    ActionBarClass, EmptyPlaceholderAttribute, GroupHeaderAttribute, HostModeAttribute, NonItemAttribute, PopupRoleSelector, ScrollAnchorAttribute, ScrollAnchorSmoothAttribute,
    VisibilityTierAttributes, WindowMoreAfterAttribute, WindowSpacerAttribute
} from "../addressing/dom-attributes.ts";
import { componentParts } from "../addressing/dom-registry.ts";
import { observeMutations } from "./dom-mutations.ts";
import { letGoOfRowsUnder } from "../addressing/item-reveal.ts";
import { readWindowFlag } from "../addressing/items-host-mode.ts";
import { noteProgrammaticScroll } from "../addressing/items-viewport.ts";
import { prefersReducedMotion } from "../rendering/motion.ts";
import { listen } from "../runtime/cleanup-scope.ts";

const EndAnchor = "End";
const EndAnchoredSelector = `[${ScrollAnchorAttribute}="${EndAnchor}"]`;

const EndReserveVariable = "--ui-items-view-end-reserve";
const EndReserveMaxVariable = "--ui-scroll-end-reserve-max";
const ActiveEndReserveVariable = "--ui-scroll-end-reserve";

// Slack rather than an exact comparison: fractional scroll positions and sub-pixel row heights fall short of it.
const EndThreshold = 4;

// Exponential smoothing time constant (~168 ms to 95% settle, frame-rate independent) and snap epsilon for `ScrollAnchorSmooth`.
const ChaseTauMs = 56;
const ChaseSnapEpsilon = 0.75;

// What the reader does to scroll a list themselves, which lets go of a list held at its end, and of a row held in view (`item-reveal.ts`).
const ReaderScrollEvents = ["wheel", "touchstart", "pointerdown", "keydown"];

type ChaseState = {
    lastTime: number;
    lastTop: number;
};

// The containers a jump to the end stands at the end of — through the window it reads there, and whatever grows meanwhile — until the
// reader scrolls: the scroll it causes and a window swapped under it are not the reader leaving the end.
const heldAtEnd = new WeakSet<Element>();
const pinnedToEnd = new WeakSet<Element>();
const unpinnedFromEnd = new WeakSet<Element>();
const clampGuarded = new WeakSet<Element>();
const activeChases = new Map<Element, ChaseState>();

/** Holds an end-anchored container at its end until the reader scrolls it themselves: what a Scroll effect to the end asks for. */
export function holdAtEnd(container: Element): void {
    heldAtEnd.add(container);
    unpinnedFromEnd.delete(container);
}

/**
 * Lets go of every hold around an element a scroll the page was asked for moves to — a component or a row brought into view, a container
 * scrolled: each list around it held at its end, and a row held in view, or the next window or message snaps the list back.
 */
export function releaseScrollHolds(element: Element): void {
    letGoOfRowsUnder(element);

    for (let container = element.closest(EndAnchoredSelector); container !== null; container = container.parentElement?.closest(EndAnchoredSelector) ?? null) {
        heldAtEnd.delete(container);
        clampGuarded.delete(container);
        activeChases.delete(container);
    }
}

/** Whether an end-anchored container is currently held, gliding, or pinned at its newest end so window layout must not pull it back. */
export function followsEndAnchor(container: Element): boolean {
    if (!isEndAnchored(container))
        return false;

    if (heldAtEnd.has(container) || activeChases.has(container))
        return true;

    if (holdsOlderWindow(container) || unpinnedFromEnd.has(container))
        return false;

    return pinnedToEnd.has(container) || isAtEnd(container);
}

export type ScrollAnchorEngineOptions = {
    readonly root?: ParentNode;
    readonly propertyPatchEngine?: {
        addValueChangeHandler(handler: (change: { readonly components: readonly Element[] }) => void): () => void;
    };
};

/**
 * Keeps an end-anchored container at its newest content while the viewer is at the bottom, and, once they scrolled up, the row they
 * are reading where it is while rows above it grow.
 */
export class ScrollAnchorEngine {
    private readonly root: ParentNode;

    // Whether each container was at its end when last observed; an unseen one counts as pinned.
    private readonly pinned = new WeakMap<Element, boolean>();

    // A row that grows once drawn (a picture loading) touches no node or character: only its box says so. None without the observer.
    private readonly resizes = typeof ResizeObserver === "function" ? new ResizeObserver(entries => this.handleResize(entries)) : null;

    // The rows watched in each container, the subset that stand for real content items, each container's last item, and row heights.
    private readonly watched = new WeakMap<Element, Set<Element>>();
    private readonly watchedItems = new WeakMap<Element, Set<Element>>();
    private readonly lastItems = new WeakMap<Element, Element | null>();
    // The containers whose own box is watched: a padding grown inside the scroll (what stands over the end) moves the end too.
    private readonly watchedContainers = new WeakSet<Element>();
    private readonly clientHeights = new WeakMap<Element, number>();
    private readonly heights = new WeakMap<Element, number>();
    private readonly configuredReserves = new WeakMap<Element, number>();
    private readonly reserves = new WeakMap<Element, number>();
    private readonly clampedContainers = new Set<Element>();
    private readonly unsubscribePatches: (() => void) | null;
    private chaseFrame = 0;
    private clampGuardFrame = 0;

    public constructor(options: ScrollAnchorEngineOptions = {}) {
        this.root = options.root ?? document;

        listen(this.root, "scroll", domEvent => this.handleScroll(domEvent), { capture: true, passive: true });
        listen(this.root, "beforeinput", domEvent => this.handleEditableInput(domEvent), { capture: true, passive: true });
        listen(this.root, "input", domEvent => this.handleEditableInput(domEvent), { capture: true, passive: true });

        for (const type of ReaderScrollEvents)
            listen(this.root, type, domEvent => this.handleReaderGesture(domEvent), { capture: true, passive: true });

        this.unsubscribePatches = options.propertyPatchEngine?.addValueChangeHandler(change => {
            for (const container of componentParts(change.components, EndAnchoredSelector))
                this.syncConfiguredReserve(container);
        }) ?? null;

        // Visibility watched too: revealing a component inside an anchored pane is content arriving, and it touches no node or character.
        observeMutations(
            this.root,
            { childList: true, characterData: true, attributeFilter: VisibilityTierAttributes },
            records => this.handleMutations(records)
        );

        this.followContent();
    }

    public dispose(): void {
        this.unsubscribePatches?.();
        this.resizes?.disconnect();
        this.clearClampGuards();

        if (this.chaseFrame !== 0 && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(this.chaseFrame);
            this.chaseFrame = 0;
        }

        if (this.clampGuardFrame !== 0 && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(this.clampGuardFrame);
            this.clampGuardFrame = 0;
        }
    }

    private handleScroll(domEvent: Event): void {
        const container = domEvent.target;

        if (!(container instanceof Element) || !isEndAnchored(container))
            return;

        const chase = activeChases.get(container);

        if (chase !== undefined) {
            // A scroll upward during a smooth glide is the reader pulling away; the glide's own forward ticks stay pinned.
            if (container.scrollTop < chase.lastTop - 1 && !heldAtEnd.has(container)) {
                activeChases.delete(container);
                this.setPinned(container, false);
            }

            return;
        }

        // Replacing multi-line text in an auto-growing field can collapse the field for one layout pass, clamping `scrollTop` before the
        // field restores its height and fires the queued `scroll` event: keep the feed pinned and snap back unless the reader scrolled.
        if (!heldAtEnd.has(container) && clampGuarded.has(container) && !holdsOlderWindow(container)) {
            if (!isAtEnd(container))
                scrollToEnd(container);

            this.setPinned(container, true);
            return;
        }

        this.setPinned(container, heldAtEnd.has(container) || (isAtEnd(container) && !holdsOlderWindow(container)));
    }

    private handleEditableInput(domEvent: Event): void {
        if (!isEditableTarget(domEvent.target))
            return;

        for (const container of this.root.querySelectorAll(EndAnchoredSelector)) {
            if (this.followsEnd(container) && !holdsOlderWindow(container))
                this.armClampGuard(container);
        }
    }

    private handleReaderGesture(domEvent: Event): void {
        letGoOfRowsUnder(domEvent.target);

        const container = domEvent.target instanceof Element ? domEvent.target.closest(EndAnchoredSelector) : null;

        if (container === null)
            return;

        heldAtEnd.delete(container);

        if (domEvent.type !== "keydown" || !isEditableTarget(domEvent.target)) {
            clampGuarded.delete(container);
            this.clampedContainers.delete(container);
        }

        if (domEvent.type === "wheel" && "deltaY" in domEvent && (domEvent as WheelEvent).deltaY < 0) {
            activeChases.delete(container);

            if (!isAtEnd(container))
                this.setPinned(container, false);
        }
    }

    private followContent(): void {
        this.followEach(this.root.querySelectorAll<HTMLElement>(EndAnchoredSelector));
    }

    private handleMutations(records: readonly MutationRecord[]): void {
        const containers = new Set<Element>();
        const childrenChanged = new Set<Element>();

        for (const mutation of records) {
            const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;

            if (target === null)
                continue;

            const owner = target.closest(EndAnchoredSelector);

            if (owner !== null) {
                if (mutation.type === "childList" && isAnchoredOverlayMutation(mutation, target, owner))
                    continue;

                if (mutation.type === "childList" && target === owner) {
                    containers.add(owner);
                    childrenChanged.add(owner);
                    continue;
                }

                // Streamed text and inner markup inside an already-measured row need no synchronous `scrollHeight` read on every token:
                // `ResizeObserver` runs before paint on the exact frames where the row's box actually grows.
                if (this.resizes !== null && mutation.type !== "attributes" && this.isObservedSizedRowContent(owner, target))
                    continue;

                containers.add(owner);
                continue;
            }

            if (mutation.type !== "childList")
                continue;

            const added = mutation.addedNodes;
            const nodeCount = (added?.length ?? 0) + (mutation.removedNodes?.length ?? 0);

            if (nodeCount === 0) {
                for (const found of target.querySelectorAll(EndAnchoredSelector)) {
                    containers.add(found);
                    childrenChanged.add(found);
                }

                continue;
            }

            if (added !== undefined) {
                for (let i = 0; i < added.length; i++) {
                    const node = added[i];

                    if (!(node instanceof Element) || !node.isConnected)
                        continue;

                    if (node.matches(EndAnchoredSelector)) {
                        containers.add(node);
                        childrenChanged.add(node);
                    }

                    for (const nested of node.querySelectorAll(EndAnchoredSelector)) {
                        containers.add(nested);
                        childrenChanged.add(nested);
                    }
                }
            }
        }

        if (containers.size > 0)
            this.followEach(containers, childrenChanged);
    }

    private isObservedSizedRowContent(owner: Element, target: Element): boolean {
        let row: Element | null = target;

        while (row !== null && row.parentElement !== owner)
            row = row.parentElement;

        return row !== null && this.watched.get(owner)?.has(row) === true && (this.heights.get(row) ?? 0) > 0;
    }

    private followEach(containers: Iterable<Element>, childrenChanged?: ReadonlySet<Element>): void {
        for (const container of containers) {
            const instant = childrenChanged === undefined || childrenChanged.has(container) || !this.watched.has(container)
                ? this.watchRows(container)
                : false;

            if (heldAtEnd.has(container)) {
                this.setPinned(container, true);
                this.scrollEnd(container, instant);
                continue;
            }

            if (this.pinned.get(container) === false)
                continue;

            // Short of the source's end the end is a spacer: scrolling there would swap the window opened on (a search hit) for the newest.
            if (holdsOlderWindow(container)) {
                this.setPinned(container, false);
                continue;
            }

            this.setPinned(container, true);
            this.scrollEnd(container, instant);
        }
    }

    /** Watches the boxes of the container's rows as they stand and updates any tail reserve; returns true when scroll must be instant. */
    private watchRows(container: Element): boolean {
        if (this.resizes !== null && !this.watchedContainers.has(container)) {
            this.watchedContainers.add(container);
            this.clientHeights.set(container, container.getBoundingClientRect().height);
            this.resizes.observe(container);
        }

        const previous = this.watched.get(container);
        const previousItems = this.watchedItems.get(container);
        const current = new Set<Element>();
        const currentItems = new Set<Element>();
        let overlapCount = 0;
        let lastItem: Element | null = null;

        for (const child of container.children) {
            if (child.hasAttribute(WindowSpacerAttribute))
                continue;

            current.add(child);

            if (previous?.has(child) !== true)
                this.resizes?.observe(child);

            if (isRealContentRow(child)) {
                currentItems.add(child);
                lastItem = child;

                if (previousItems?.has(child) === true)
                    overlapCount++;
            }
        }

        for (const child of previous ?? []) {
            if (!current.has(child))
                this.forget(child);
        }

        this.watched.set(container, current);
        this.watchedItems.set(container, currentItems);
        this.lastItems.set(container, lastItem);

        const configured = readConfiguredReserve(container);

        this.configuredReserves.set(container, configured);

        if (previousItems === undefined) {
            this.writeReserve(container, 0);
            return true;
        }

        // An emptied container (Invalidate, Clear) has no row left for the reader to stand on: its next rows open at its end again.
        if (currentItems.size === 0) {
            this.writeReserve(container, 0);
            activeChases.delete(container);

            if (previousItems.size > 0)
                this.setPinned(container, true);

            return true;
        }

        // Every prior row disappeared in one swap (switching conversations or windows): jump straight to the new end with no reserve.
        if (previousItems.size > 0 && overlapCount === 0) {
            this.writeReserve(container, 0);
            activeChases.delete(container);
            return true;
        }

        // New trailing row(s) appended to a live list standing at its end arm the absorbing cushion for incoming streamed growth.
        if (lastItem !== null && !previousItems.has(lastItem) && this.followsEnd(container) && configured > 0)
            this.writeReserve(container, configured);

        return false;
    }

    private handleResize(entries: readonly ResizeObserverEntry[]): void {
        // By container: how much the rows wholly above what the reader sees grew, for this batch of boxes.
        const grown = new Map<Element, number>();

        for (const entry of entries) {
            const row = entry.target;

            if (this.watchedContainers.has(row)) {
                this.followOwnBox(row);
                continue;
            }

            const container = row.parentElement;

            if (!row.isConnected || container === null || !isEndAnchored(container)) {
                this.forget(row);
                continue;
            }

            const box = row.getBoundingClientRect();
            const before = this.heights.get(row);

            this.heights.set(row, box.height);

            if (before === box.height)
                continue;

            if (before !== undefined && box.height > before && row === this.lastItems.get(container) && this.followsEnd(container)) {
                const active = this.reserves.get(container) ?? 0;

                if (active > 0) {
                    const delta = box.height - before;
                    const absorbed = Math.min(active, delta);

                    this.writeReserve(container, active - absorbed);

                    if (delta <= active)
                        continue;
                }
            }

            // The first sight of a row is its drawing, which the container's own change answered — but it may have grown since that
            // answer measured it (a picture sized between the two), which only a container held at its end has to follow.
            const above = before !== undefined && box.top + before <= container.getBoundingClientRect().top ? box.height - before : 0;

            grown.set(container, (grown.get(container) ?? 0) + above);
        }

        for (const [container, above] of grown) {
            if (this.followsEnd(container)) {
                this.scrollEnd(container, false);
            }
            // Where the browser anchors the scroll itself it has already kept the row in place, and a virtualized host holds its top row
            // on its own next pass; a windowed host, which turns the browser's off, is kept here.
            else if (above !== 0 && container.getAttribute(HostModeAttribute) !== "virtualized" && getComputedStyle(container).overflowAnchor === "none") {
                container.scrollTop += above;
            }
        }
    }

    /**
     * A container's own box changed — its padding, its size (a composer growing under it) — which moves its end without a row changing:
     * followed at once even when smooth, since no content arrived to glide over and a glide would leave the last row under what grew.
     */
    private followOwnBox(container: Element): void {
        if (!container.isConnected || !isEndAnchored(container)) {
            this.watchedContainers.delete(container);
            this.clientHeights.delete(container);
            this.resizes?.unobserve(container);
            return;
        }

        const height = container.getBoundingClientRect().height;
        const previousHeight = this.clientHeights.get(container);

        this.clientHeights.set(container, height);

        if (this.followsEnd(container)) {
            if (previousHeight !== undefined && height > previousHeight && !holdsOlderWindow(container))
                this.armClampGuard(container);

            this.scrollEnd(container, true);
        }
    }

    /** Updates active tail reserve when `BindEndReserve` transitions (`0 -> N` arms an in-place stream; `N -> 0` clears leftover room). */
    private syncConfiguredReserve(container: Element): void {
        const previous = this.configuredReserves.get(container) ?? 0;
        const configured = readConfiguredReserve(container);

        this.configuredReserves.set(container, configured);

        if (configured <= 0) {
            this.writeReserve(container, 0);
            return;
        }

        const active = this.reserves.get(container) ?? 0;

        if (previous <= 0 && this.followsEnd(container)) {
            this.writeReserve(container, configured);
            this.scrollEnd(container, false);
        }
        else if (active > configured) {
            this.writeReserve(container, configured);
        }
    }

    private armClampGuard(container: Element): void {
        clampGuarded.add(container);
        this.clampedContainers.add(container);

        if (this.clampGuardFrame !== 0)
            return;

        if (typeof requestAnimationFrame === "function") {
            this.clampGuardFrame = requestAnimationFrame(() => {
                this.clampGuardFrame = 0;
                this.clearClampGuards();
            });
        }
        else {
            this.clampGuardFrame = 1;
            queueMicrotask(() => {
                this.clampGuardFrame = 0;
                this.clearClampGuards();
            });
        }
    }

    private clearClampGuards(): void {
        for (const container of this.clampedContainers)
            clampGuarded.delete(container);

        this.clampedContainers.clear();
    }

    /** Whether a change in the container keeps it at its end: held there, or standing there and showing the source's newest window. */
    private followsEnd(container: Element): boolean {
        return heldAtEnd.has(container) || (this.pinned.get(container) !== false && !holdsOlderWindow(container));
    }

    private setPinned(container: Element, value: boolean): void {
        this.pinned.set(container, value);

        if (value) {
            pinnedToEnd.add(container);
            unpinnedFromEnd.delete(container);
        }
        else {
            pinnedToEnd.delete(container);
            unpinnedFromEnd.add(container);
            activeChases.delete(container);
        }
    }

    private scrollEnd(container: Element, instant: boolean): void {
        if (instant || !isSmoothAnchored(container)) {
            activeChases.delete(container);
            scrollToEnd(container);
            return;
        }

        const target = Math.max(0, container.scrollHeight - container.clientHeight);
        const remaining = target - container.scrollTop;

        if (remaining <= ChaseSnapEpsilon) {
            activeChases.delete(container);
            scrollToEnd(container);
            return;
        }

        const maxDistance = Math.max(container.clientHeight * 1.5, 640);

        if (remaining > maxDistance) {
            noteProgrammaticScroll();
            container.scrollTop = target - maxDistance;
        }

        const existing = activeChases.get(container);

        if (existing !== undefined)
            existing.lastTop = container.scrollTop;
        else
            activeChases.set(container, { lastTime: 0, lastTop: container.scrollTop });

        this.ensureChaseLoop();
    }

    private ensureChaseLoop(): void {
        if (this.chaseFrame !== 0 || activeChases.size === 0 || typeof requestAnimationFrame !== "function")
            return;

        this.chaseFrame = requestAnimationFrame(now => this.stepChases(now));
    }

    private stepChases(now: number): void {
        this.chaseFrame = 0;

        for (const [container, chase] of [...activeChases.entries()]) {
            if (!container.isConnected || !isEndAnchored(container) || !this.followsEnd(container)) {
                activeChases.delete(container);
                continue;
            }

            const target = Math.max(0, container.scrollHeight - container.clientHeight);
            const remaining = target - container.scrollTop;

            if (remaining <= ChaseSnapEpsilon) {
                activeChases.delete(container);
                scrollToEnd(container);
                continue;
            }

            const dt = chase.lastTime > 0 ? Math.min(64, Math.max(4, now - chase.lastTime)) : 16.67;
            const alpha = 1 - Math.exp(-dt / ChaseTauMs);
            const step = Math.min(remaining, Math.max(1, remaining * alpha));

            noteProgrammaticScroll();
            container.scrollTop += step;
            chase.lastTime = now;
            chase.lastTop = container.scrollTop;
        }

        this.ensureChaseLoop();
    }

    private writeReserve(container: Element, next: number): void {
        const clamped = next > 0.5 ? Math.round(next * 100) / 100 : 0;
        const previous = this.reserves.get(container) ?? 0;

        if (clamped === previous)
            return;

        this.reserves.set(container, clamped);

        const style = (container as HTMLElement).style;

        if (style === undefined)
            return;

        if (clamped > 0)
            style.setProperty(ActiveEndReserveVariable, `${clamped}px`);
        else
            style.removeProperty(ActiveEndReserveVariable);
    }

    private forget(row: Element): void {
        this.resizes?.unobserve(row);
        this.heights.delete(row);
    }
}

function isRealContentRow(child: Element): boolean {
    return !child.hasAttribute(EmptyPlaceholderAttribute)
        && !child.hasAttribute(GroupHeaderAttribute)
        && !child.hasAttribute(NonItemAttribute)
        && child.tagName !== "TEMPLATE"
        && !child.classList.contains(ActionBarClass);
}

function readConfiguredReserve(container: Element): number {
    const inlineStyle = container.getAttribute("style");

    if (inlineStyle === null || !inlineStyle.includes(EndReserveVariable))
        return 0;

    const computed = getComputedStyle(container).getPropertyValue?.(EndReserveMaxVariable) ?? "";
    const resolved = Number.parseFloat(computed);

    if (Number.isFinite(resolved) && resolved > 0)
        return resolved;

    const authored = (container as HTMLElement).style?.getPropertyValue?.(EndReserveVariable) ?? "";
    const fallback = Number.parseFloat(authored);

    return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

function isSmoothAnchored(container: Element): boolean {
    if (!container.hasAttribute(ScrollAnchorSmoothAttribute) || typeof requestAnimationFrame !== "function")
        return false;

    return !prefersReducedMotion();
}

// All the way, not to within `isAtEnd`'s slack: that slack says the reader is still at the end, but a list stopped inside it shows its
// last row a few pixels short. A list already there is not moved and raises no scroll.
function scrollToEnd(container: Element): void {
    noteProgrammaticScroll();
    container.scrollTop = container.scrollHeight;
}

export function isEndAnchored(container: Element): boolean {
    return container.getAttribute(ScrollAnchorAttribute) === EndAnchor;
}

/** Whether the container is a windowed host whose window has newer items after it, so its end is not the newest content. */
export function holdsOlderWindow(container: Element): boolean {
    return readWindowFlag(container, WindowMoreAfterAttribute);
}

export function isAtEnd(container: Element): boolean {
    return container.scrollHeight - container.scrollTop - container.clientHeight <= EndThreshold;
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element))
        return false;

    const tag = target.localName;

    return tag === "textarea" || tag === "input" || (target as HTMLElement).isContentEditable === true || target.hasAttribute("contenteditable");
}

function isAnchoredOverlayMutation(mutation: MutationRecord, target: Element, container: Element): boolean {
    if (target.closest(`.${ActionBarClass}`) !== null)
        return true;

    const popup = target.closest(PopupRoleSelector);

    if (popup !== null && popup !== container && container.contains(popup) && popup.closest(EndAnchoredSelector) === container)
        return true;

    const added = mutation.addedNodes;
    const removed = mutation.removedNodes;
    const count = (added?.length ?? 0) + (removed?.length ?? 0);

    return count > 0 && everyOverlayOrTemplate(added) && everyOverlayOrTemplate(removed);
}

function everyOverlayOrTemplate(nodes: ArrayLike<Node> | undefined): boolean {
    if (nodes === undefined)
        return true;

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];

        if (!(node instanceof Element))
            return false;

        if (node.tagName !== "TEMPLATE" && !node.classList.contains(ActionBarClass) && !(node.matches(PopupRoleSelector) && !node.matches(EndAnchoredSelector)))
            return false;
    }

    return true;
}
