// An items view's or a table's rows put in another order by the reader: dragged between rows, or moved a place by Alt with an
// arrow along the way the rows lie — Up and Down in a list, Left and Right too across a horizontal one, a line by Up and Down in a
// wrap. The row raises `move` with the index it takes and stands there at once; the controller moves it in its collection, and
// the answer says where it stays — the collection's Move leaves it there or puts it where the controller did, and a move the answer
// does not carry puts it back (`PendingMoves`). The tree's drag is the model: the same marks, the same event, the same refusals.
// A grouped view's row moves within its own group: the group is read off the row, so a move across one would regroup it.
// A host dragged by grips (`DragHandle`) lifts a row only by its grip, and the rest of the row keeps its text and presses.
// A host offering its rows as a kind (`DragKind`) lifts them too, sorted or not, for another host to take (item-drag-engine.ts).

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ComponentIdAttribute, ContextMenuAttribute, ContextMenuLaterAttribute, ContextMenuUseAttribute, DragKindAttribute, GroupAttribute, GroupHeaderAttribute, ItemsHostAttribute, ItemsViewItemClass, ItemsViewWrapClass, NoContextMenuAttribute, NoRowDragAttribute, OrientationHorizontalClass, RowDraggingClass, RowDropAttribute, RowGripClass, RowsDraggableAttribute, RowsDragHandleAttribute, TableCellHiddenAttribute, TableColumnAttribute, TableRowClass, TableSelectAttribute, ValidationMessageAttribute, WindowSpacerAttribute, WindowTotalAttribute } from "../addressing/dom-attributes.ts";
import { findOwningComponentId } from "../addressing/dom-registry.ts";
import { aheadOfAnswer } from "../events/ahead-of-answer.ts";
import type { EventRegistration } from "../events/event-descriptor.ts";
import { getRealItemElements } from "../addressing/items-empty-renderer.ts";
import { getActiveSorts, readItemsQuery } from "./interaction-evaluator.ts";
import { readWindowNumber, resolveHostMode, windowOffset } from "../addressing/items-host-mode.ts";
import { getSourceOrder } from "../addressing/items-source-order.ts";
import type { PendingMove, PendingMoves } from "../state/pending-moves.ts";
import type { MetadataIndex } from "../metadata/metadata-index.ts";
import { listen, trackObserver } from "../runtime/cleanup-scope.ts";
import type { PropertyStateStore } from "../state/property-state-store.ts";
import { clearDragMarks, leftAltogether, markDragStart } from "./drag-marks.ts";
import { showPointerDragPicture } from "./drag-picture.ts";
import { isInert } from "./interactive-state.ts";
import { allowedEffect, beginItemsDrag, carriedRows, isLiftable, offeredItems } from "./item-drags.ts";
import { isPlainKey } from "./keyboard-shortcut.ts";
import { announceMoved } from "./live-announcer.ts";
import { ownControlOf } from "./own-control.ts";
import { swallowReleaseClick } from "./pointer-drag.ts";
import { dispatchRowEvent, focusedRow, hostKeyTarget, lineNeighbour, setRowFocus } from "./row-cursor.ts";
import { hostOf, KeyboardRowsRootSelector, rowBox, rowKey, SelectionRootSelector, SelectionRowSelector } from "./row-selection.ts";
import { SwipeSlop } from "./swipe-follow.ts";
import { stripHostOf } from "./tab-rows.ts";
import { readColumnLayout } from "./table-column-layout.ts";
import { minHostScrollTop, readHostScroll, scrollHostTo, viewportTop } from "../addressing/items-viewport.ts";

const RowSelector = `.${ItemsViewItemClass}, .${TableRowClass}`;
// Written on the marked row's box: how far out from its edge the drop line's middle stands (ui-items-view.less).
const RowDropOffsetVariable = "--ui-row-drop-offset";
const MoveEventName = "move";
const WrapRootSelector = `.${ItemsViewWrapClass}`;

// The arrows Alt moves a row by.
const KeyMoves = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const TouchHoldMs = 260;
const AutoScrollBand = 40;
const AutoScrollStep = 12;
const CompactStackRowWidth = 280;

/** Where a row lands beside another: before it or after it, along the way the rows run. */
export type DropSide = "before" | "after";

/** A place between rows: the side of the row it is marked on. */
export type Place = {
    readonly anchor: HTMLElement;
    readonly side: DropSide;
};

/** How a host's rows run: across (a horizontal list, a wrap's lines) or down. */
export type Flow = {
    readonly across: boolean;
};

/** What a row's `move` carries past its keys: the index it takes in its collection — a tab's, its place in the strip. */
type ItemMoveDetail = {
    readonly index: number;
};

/** Raises a row's `move` with the index it takes: a list's, a table's, a tree node's or a tab's. */
export function raiseItemMove(row: HTMLElement, index: number): void {
    dispatchRowEvent(row, MoveEventName, { index } satisfies ItemMoveDetail);
}

/**
 * What a row's move asks of the rows moved ahead: a list's row put in its new place now and settled once its command is answered;
 * a strip a gesture already put in order (a tab's), brought back to the order its data holds once answered.
 */
export type MovesAhead = Pick<PendingMoves, "ahead" | "settle"> & {
    readonly resort: (host: Element) => void;
};

/** A move standing ahead of its answer: a list's row the ledger keeps, or a strip to sort again. */
type MadeMove = { readonly pending: PendingMove } | { readonly strip: Element };

/**
 * How the pipeline reads a row's `move`: the index rides after the row's own keys, where `UIAction.ArgEventValue` reads it. Once the
 * pipeline takes it, a list's row stands at that index ahead of the command and the answer settles it; a tab's strip, which the drag
 * already reordered, takes the order its data holds once answered, so a refused move puts the tab back. With no `moves`, the row
 * waits for the server.
 */
export function itemMoveEvent(moves?: MovesAhead): { readonly name: string; readonly registration: Omit<EventRegistration, "name"> } {
    return {
        name: MoveEventName,
        registration: {
            dynamicParameters: context => {
                const index = moveIndexOf(context.domEvent);

                return index === null ? null : [...context.dynamicParameters, index];
            },
            ...aheadOfAnswer<MadeMove>(
                domEvent => moves === undefined ? null : moveAhead(moves, domEvent),
                made => "pending" in made ? moves?.settle(made.pending) : moves?.resort(made.strip)
            )
        }
    };
}

/** The index a row's `move` carries; null for a move with none. */
function moveIndexOf(domEvent: Event): number | null {
    const index = domEvent instanceof CustomEvent ? (domEvent.detail as Partial<ItemMoveDetail> | null)?.index : undefined;

    return typeof index === "number" ? index : null;
}

/** Puts the list's row a `move` was raised on at the index it carries, or notes a tab's strip; null for a tree node's move. */
function moveAhead(moves: MovesAhead, domEvent: Event): MadeMove | null {
    const index = moveIndexOf(domEvent);

    if (index === null || !(domEvent.target instanceof Element))
        return null;

    const strip = stripHostOf(domEvent.target);

    if (strip !== null)
        return { strip };

    const row = domEvent.target.closest<HTMLElement>(RowSelector);
    const host = row?.parentElement ?? null;
    const pending = row === null || host === null || !host.hasAttribute(ItemsHostAttribute) ? null : moves.ahead(host, rowKey(row), index);

    return pending === null ? null : { pending };
}

/** The rules and the values the engine reads: whether a sort orders a host, and a virtualized host's whole collection. */
export type ItemsReorderServices = {
    readonly metadata: MetadataIndex;
    readonly state: PropertyStateStore;
    readonly keysOf: (host: Element) => readonly string[] | null;
};

export type ItemsReorderEngineOptions = {
    readonly root?: ParentNode;
    /** Without these no sort is seen and a virtualized host is read as its drawn rows — a test's host. */
    readonly services?: ItemsReorderServices;
};

/** A row that may be lifted, the root that lets it, and whether it moves among its own host's rows now; else it is only offered. */
type Lift = {
    readonly root: HTMLElement;
    readonly row: HTMLElement;
    readonly moves: boolean;
};

/** The row in the air, the root that let it go and the host it belongs to. */
type Drag = Lift & {
    readonly host: HTMLElement;
};

type TouchReorder = Drag & {
    readonly box: HTMLElement;
    readonly captureTarget: HTMLElement;
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly immediate: boolean;
    lastX: number;
    lastY: number;
    lastTarget: Element;
    active: boolean;
    holdTimer: number;
    picture: { move(x: number, y: number): void; finish(): void } | null;
};

export class ItemsReorderEngine {
    private readonly root: ParentNode;
    private readonly services: ItemsReorderServices | undefined;
    private drag: Drag | null = null;
    private readonly views: RowsViewCache;

    // The place the last dragover marked on the host as read: none until a reading's first dragover, which writes whatever it finds,
    // since the root may wear a stale mark till then.
    private marked: { readonly view: RowsView; readonly place: Place | null; readonly offset: number } | null = null;

    // The box a press made draggable, given back its own state once the gesture is over.
    private lifted: HTMLElement | null = null;
    private touchDrag: TouchReorder | null = null;

    public constructor(options: ItemsReorderEngineOptions = {}) {
        this.root = options.root ?? document;
        this.services = options.services;
        this.views = new RowsViewCache(this.root, options.services?.keysOf);

        // Draggable only under a press: a row that is always draggable takes the text selection from every cell in it.
        listen(this.root, "pointerdown", domEvent => this.handlePointerDown(domEvent), true);
        listen(this.root, "pointermove", domEvent => this.handlePointerMove(domEvent), true);
        // A drag the browser starts cancels the pointer too, after `dragstart`: the row it lifted stays lifted for the drag.
        listen(this.root, "pointerup", domEvent => this.handlePointerEnd(domEvent, true), true);
        listen(this.root, "pointercancel", domEvent => this.handlePointerEnd(domEvent, false), true);
        listen(this.root, "touchmove", domEvent => this.handleTouchMove(domEvent as TouchEvent), { capture: true, passive: false });
        listen(this.root, "keydown", domEvent => this.handleKeyDown(domEvent as KeyboardEvent), true);
        listen(this.root, "dragstart", domEvent => this.handleDragStart(domEvent as DragEvent), true);
        listen(this.root, "dragover", domEvent => this.handleDragOver(domEvent as DragEvent), true);
        listen(this.root, "dragleave", domEvent => this.handleDragLeave(domEvent as DragEvent), true);
        listen(this.root, "drop", domEvent => this.handleDrop(domEvent as DragEvent), true);
        listen(this.root, "dragend", () => this.endDrag(), true);
    }

    /** A press that lifts a row of a host whose rows move, or leave it for another, makes the row's box draggable until the gesture ends. */
    private handlePointerDown(domEvent: Event): void {
        this.release();
        this.cancelTouchDrag();

        if (!(domEvent instanceof PointerEvent) || domEvent.button !== 0 || !(domEvent.target instanceof Element))
            return;

        const found = this.liftableRow(domEvent.target);
        const box = found === null ? null : rowBox(found.row);

        if (found === null || box === null)
            return;

        const grip = shownGrip(found.root, found.row);

        if (grip === null ? !liftsWhole(domEvent.target, found.row) : !grip.contains(domEvent.target))
            return;

        // The grip is no stop of its own: a press on it gives the keyboard to the host, on its row, as a click on a row does.
        if (grip !== null) {
            setRowFocus(found.root, shownRows(found.row.parentElement ?? found.root), found.row);
            found.root.focus({ preventScroll: true });
        }

        // A selection the reader left across rows would be what the browser drags, and the row would not move.
        const selection = document.getSelection();

        if (selection !== null && !selection.isCollapsed)
            selection.removeAllRanges();

        if (domEvent.pointerType === "touch" && found.moves && found.row.parentElement instanceof HTMLElement) {
            this.beginTouchCandidate(domEvent, found, found.row.parentElement, box, grip);
            return;
        }

        if (!box.draggable) {
            box.draggable = true;
            this.lifted = box;
        }
    }

    private beginTouchCandidate(domEvent: PointerEvent, found: Lift, host: HTMLElement, box: HTMLElement, grip: HTMLElement | null): void {
        // Without a grip, a row carrying a context menu keeps long-press for its menu; otherwise holding still claims reorder.
        if (grip === null && hasContextMenu(found.row, found.root))
            return;

        const immediate = grip !== null;
        const candidate: TouchReorder = {
            ...found,
            host,
            box,
            captureTarget: grip ?? box,
            pointerId: domEvent.pointerId,
            startX: domEvent.clientX,
            startY: domEvent.clientY,
            lastX: domEvent.clientX,
            lastY: domEvent.clientY,
            lastTarget: domEvent.target instanceof Element ? domEvent.target : box,
            immediate,
            active: false,
            holdTimer: 0,
            picture: null
        };

        if (immediate) {
            domEvent.preventDefault();
        }
        else {
            candidate.holdTimer = window.setTimeout(() => {
                if (this.touchDrag === candidate && !candidate.active)
                    this.activateTouchDrag(candidate);
            }, TouchHoldMs);
        }

        this.touchDrag = candidate;
    }

    private activateTouchDrag(state: TouchReorder): void {
        if (state.active || !state.row.isConnected)
            return;

        if (state.holdTimer !== 0) {
            window.clearTimeout(state.holdTimer);
            state.holdTimer = 0;
        }

        state.active = true;
        clearDragMarks(state.root, RowDraggingClass);
        state.picture = showPointerDragPicture(state.box, state.lastX, state.lastY, rowPictureSource(state.root, state.row, state.box), true);
        state.box.classList.add(RowDraggingClass);
        this.dropView();

        try {
            state.captureTarget.setPointerCapture(state.pointerId);
        }
        catch {
            // Synthetic or released pointer.
        }
    }

    private handlePointerMove(domEvent: Event): void {
        const state = this.touchDrag;

        if (state === null || !(domEvent instanceof PointerEvent) || domEvent.pointerId !== state.pointerId)
            return;

        state.lastX = domEvent.clientX;
        state.lastY = domEvent.clientY;

        if (domEvent.target instanceof Element)
            state.lastTarget = domEvent.target;

        if (!state.active) {
            const moved = Math.hypot(domEvent.clientX - state.startX, domEvent.clientY - state.startY);

            if (moved <= SwipeSlop)
                return;

            if (!state.immediate) {
                this.cancelTouchDrag();
                return;
            }

            this.activateTouchDrag(state);
        }

        domEvent.preventDefault();
        state.picture?.move(domEvent.clientX, domEvent.clientY);
        this.autoScrollTouch(state.host, domEvent.clientY);

        const target = hitElementAt(domEvent.clientX, domEvent.clientY, state.lastTarget);
        const view = this.views.read(state.root, state.host);
        const found = target !== null && state.host.contains(target)
            ? placeAmong(state.host, target, domEvent, view.flow, view.rows, view.boxes)
            : null;
        const place = found === null || this.indexOf(state, found.anchor, found.side, view.order) === null ? null : found;
        const offset = place === null ? 0 : lineOffset(view.rows, place, view.flow, view.boxes);

        if (this.marked !== null && this.marked.view === view && samePlace(this.marked.place, place) && this.marked.offset === offset)
            return;

        markRowDrop(state.root, place, offset, place === null ? null : view.targets[view.rows.indexOf(place.anchor)]);
        this.marked = { view, place, offset };
    }

    private handleTouchMove(domEvent: TouchEvent): void {
        if (this.touchDrag !== null && (this.touchDrag.active || this.touchDrag.immediate) && domEvent.cancelable)
            domEvent.preventDefault();
    }

    private handlePointerEnd(domEvent: Event, commit: boolean): void {
        this.release();

        const state = this.touchDrag;

        if (state === null || (domEvent instanceof PointerEvent && domEvent.pointerId !== state.pointerId))
            return;

        if (!state.active) {
            this.cancelTouchDrag();
            return;
        }

        const point = domEvent instanceof PointerEvent ? { clientX: domEvent.clientX, clientY: domEvent.clientY } : { clientX: state.lastX, clientY: state.lastY };
        const fallback = domEvent instanceof PointerEvent && domEvent.target instanceof Element ? domEvent.target : state.lastTarget;
        const target = hitElementAt(point.clientX, point.clientY, fallback);
        const place = commit && target !== null && state.host.contains(target)
            ? placeAmong(state.host, target, point, flowOf(state.root), shownRows(state.host))
            : null;
        const index = place === null ? null : this.indexOf(state, place.anchor, place.side);

        this.cancelTouchDrag();
        swallowReleaseClick();

        if (commit && index !== null)
            raiseItemMove(state.row, index);
    }

    private cancelTouchDrag(): void {
        const state = this.touchDrag;

        if (state === null)
            return;

        this.touchDrag = null;

        if (state.holdTimer !== 0)
            window.clearTimeout(state.holdTimer);

        state.picture?.finish();

        if (state.active) {
            clearDragMarks(state.root, RowDraggingClass);
            markRowDrop(state.root, null);
            this.dropView();
        }
    }

    private autoScrollTouch(host: HTMLElement, clientY: number): void {
        const scroll = readHostScroll(host);

        if (scroll.height <= 0 || scroll.contentHeight <= scroll.height)
            return;

        const minTop = minHostScrollTop(host);
        const topEdge = viewportTop(host);
        const bottomEdge = topEdge + scroll.height;

        if (clientY < topEdge + AutoScrollBand && scroll.top > minTop) {
            scrollHostTo(host, Math.max(minTop, scroll.top - AutoScrollStep));
            this.dropView();
        }
        else if (clientY > bottomEdge - AutoScrollBand && scroll.top + scroll.height < scroll.contentHeight) {
            scrollHostTo(host, scroll.top + AutoScrollStep);
            this.dropView();
        }
    }

    /** Takes back the draggable a press gave, when the gesture that needed it is over. */
    private release(): void {
        if (this.lifted !== null && this.drag === null) {
            this.lifted.draggable = false;
            this.lifted = null;
        }
    }

    /**
     * The nearest row an element stands in, where its host's rows may be lifted and the row allows it: moved among them while no sort
     * orders them, or offered to another host whenever the host names a kind, sorted or not.
     */
    private liftableRow(target: Element): Lift | null {
        // The nearest row of any host, a tree's included: a press in a nested list's row is that list's, not the row around it.
        const row = target.closest<HTMLElement>(SelectionRowSelector);
        const host = row?.parentElement ?? null;
        const root = host?.closest<HTMLElement>(SelectionRootSelector) ?? null;

        if (row === null || host === null || root === null || !row.matches(RowSelector) || !host.hasAttribute(ItemsHostAttribute))
            return null;

        if (isInert(root) || !isLiftable(row))
            return null;

        const moves = root.hasAttribute(RowsDraggableAttribute) && !this.isSorted(root, host);

        return moves || root.hasAttribute(DragKindAttribute) ? { root, row, moves } : null;
    }

    /** Whether a sort orders the host's rows now: a drop would be put back by it, so no row moves. */
    private isSorted(root: HTMLElement, host: HTMLElement): boolean {
        const componentId = findOwningComponentId(root);

        if (this.services === undefined || componentId === null)
            return false;

        return getActiveSorts(this.services.metadata.getItemsFilterSortMetadata(componentId), this.services.state, readItemsQuery(host)).length > 0;
    }

    private handleDragStart(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const found = this.liftableRow(domEvent.target);
        const host = found?.row.parentElement ?? null;
        const box = found === null ? null : rowBox(found.row);

        // A drag from inside a row that is not the row's own lift — a picture, a link, a control's text — is left to it.
        if (found === null || host === null || box === null || domEvent.target !== box)
            return;

        // Held for a drag that only offers the rows too: its marks come off and its lift is given back as it ends.
        this.drag = { ...found, host };

        // The chosen rows a drag to another host carries fade with the dragged one; among its own rows only the dragged one moves.
        const items = offeredItems(found.root, host, carriedRows(found.row, shownRows(host)));
        const companions = (items?.rows ?? []).filter(row => row !== found.row).map(row => rowBox(row) ?? row);

        // On the box: a wrap's row has none of its own for the ghost's fade to show on.
        // Table rows and wide or gripped vertical stack rows lift a compact pill so the full-width drop line stays uncovered.
        markDragStart(domEvent, found.root, box, RowDraggingClass, rowKey(found.row), companions, allowedEffect(items, found.moves), rowPictureSource(found.root, found.row, box));
        beginItemsDrag(domEvent, items, () => this.endDrag());
        this.dropView();
    }

    /** Over a row of the dragged row's host, or its empty room past the last: the drop is taken and the side it lands on marked. */
    private handleDragOver(domEvent: Event): void {
        const drag = this.ownDrag(domEvent);

        if (drag === null || !(domEvent instanceof DragEvent) || !(domEvent.target instanceof Element))
            return;

        const view = this.views.read(drag.root, drag.host);
        const found = placeAmong(drag.host, domEvent.target, domEvent, view.flow, view.rows, view.boxes);
        const place = found === null || this.indexOf(drag, found.anchor, found.side, view.order) === null ? null : found;
        const offset = place === null ? 0 : lineOffset(view.rows, place, view.flow, view.boxes);

        domEvent.preventDefault();

        if (domEvent.dataTransfer !== null)
            domEvent.dataTransfer.dropEffect = "move";

        // The place the last dragover marked: the mark stands, and the root is not searched for marks to take off.
        if (this.marked !== null && this.marked.view === view && samePlace(this.marked.place, place) && this.marked.offset === offset)
            return;

        markRowDrop(drag.root, place, offset, place === null ? null : view.targets[view.rows.indexOf(place.anchor)]);
        this.marked = { view, place, offset };
    }

    /** Lets go of the host as read and of the mark made on it: the next dragover reads and marks afresh. */
    private dropView(): void {
        this.views.drop();
        this.marked = null;
    }

    /** The drag in the air where it moves among its own host's rows and the event stands over them; null otherwise. */
    private ownDrag(domEvent: Event): Drag | null {
        const drag = this.drag;

        return drag !== null && drag.moves && domEvent.target instanceof Element && drag.host.contains(domEvent.target) ? drag : null;
    }

    /**
     * The index the dragged row takes beside the anchor, or null where it would not move or the anchor is another group's; in `order`
     * where the caller read it already.
     */
    private indexOf(drag: Pick<Drag, "host" | "row">, anchor: HTMLElement, side: DropSide, order?: readonly string[]): number | null {
        if (groupOf(anchor) !== groupOf(drag.row))
            return null;

        const index = movedIndex(order ?? rowOrder(drag.host, this.services?.keysOf), rowKey(drag.row), rowKey(anchor), side);

        return index === null ? null : index + windowOffset(drag.host);
    }

    /** Leaving the host altogether clears the mark; a move between its rows is followed by a dragover that marks the next place. */
    private handleDragLeave(domEvent: Event): void {
        const drag = this.drag;

        if (drag !== null && domEvent instanceof DragEvent && leftAltogether(domEvent, drag.host)) {
            // Taken off: a dragover back in reads the host and marks afresh.
            markRowDrop(drag.root, null);
            this.dropView();
        }
    }

    private handleDrop(domEvent: Event): void {
        const drag = this.ownDrag(domEvent);

        if (drag === null || !(domEvent instanceof DragEvent) || !(domEvent.target instanceof Element))
            return;

        domEvent.preventDefault();

        const place = placeAmong(drag.host, domEvent.target, domEvent, flowOf(drag.root), shownRows(drag.host));
        const index = place === null ? null : this.indexOf(drag, place.anchor, place.side);

        this.endDrag();

        if (index !== null)
            raiseItemMove(drag.row, index);
    }

    private endDrag(): void {
        const drag = this.drag;

        this.drag = null;
        this.dropView();
        this.release();

        if (drag === null)
            return;

        clearDragMarks(drag.root, RowDraggingClass);
        markRowDrop(drag.root, null);
    }

    /**
     * Alt with an arrow moves the keyboard's row one place past the row drawn beside it, as a drop there would: Up and Down in a list,
     * Left and Right too where the rows run across; in a wrap Up and Down move it a line, to the place under or over it.
     */
    private handleKeyDown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || !domEvent.altKey || !isPlainKey(domEvent, { alt: true }))
            return;

        if (!KeyMoves.has(domEvent.key) || !(domEvent.target instanceof Element))
            return;

        const found = hostKeyTarget(domEvent);

        if (found === null || !found.root.matches(KeyboardRowsRootSelector))
            return;

        const host = hostOf(found.root);
        const flow = host === null ? null : flowOf(found.root);
        const across = domEvent.key === "ArrowLeft" || domEvent.key === "ArrowRight";

        // Left and Right are the browser's Back and Forward in a list running down.
        if (host === null || flow === null || (across && !flow.across))
            return;

        const rows = shownRows(host);
        const current = focusedRow(rows);

        if (current === null || this.liftableRow(current)?.moves !== true)
            return;

        // Taken whether or not the row moves: at an end the keys do nothing rather than walk the cursor or leave the page.
        domEvent.preventDefault();

        const forward = domEvent.key === "ArrowDown" || domEvent.key === "ArrowRight";
        const anchor = !across && found.root.matches(WrapRootSelector)
            ? lineNeighbour(rows, current, forward)
            : rows[rows.indexOf(current) + (forward ? 1 : -1)] ?? null;
        const index = anchor === null ? null : this.indexOf({ host, row: current }, anchor, forward ? "after" : "before");

        if (index === null)
            return;

        raiseItemMove(current, index);
        announceMoved(index + 1, readWindowNumber(host, WindowTotalAttribute) ?? windowOffset(host) + rowOrder(host, this.services?.keysOf).length);
    }
}

/** A host's rows as a dragover reads them: how they run, the rows drawn with their boxes, and every key in the collection's order. */
type RowsView = {
    readonly host: Element;
    readonly flow: Flow;
    readonly rows: readonly HTMLElement[];
    readonly targets: readonly HTMLElement[];
    readonly boxes: readonly DOMRect[];
    readonly order: readonly string[];
};

/**
 * The host a drag stands over, read once while it stands still: dragover comes some twenty times a second, and over a long list each
 * reading is a pass over every row. Read again for another host, or once a change in it or a scroll moved what was read; a drop reads
 * it afresh, since what it raises moves a row.
 */
export class RowsViewCache {
    private readonly keysOf: ((host: Element) => readonly string[] | null) | undefined;
    private view: RowsView | null = null;

    // Rows put in or taken out, a filter or a regroup, a spacer resized for rows a virtualized host holds undrawn (an insert above the
    // view moves every row and changes no row); never the drop's own mark, an attribute and a style on a row.
    private readonly changes = typeof MutationObserver === "function" ? trackObserver(new MutationObserver(records => this.hear(records))) : null;

    public constructor(root: ParentNode, keysOf?: (host: Element) => readonly string[] | null) {
        this.keysOf = keysOf;

        // A scroll moves every box read.
        listen(root, "scroll", () => this.drop(), { capture: true, passive: true });
    }

    /** The host's rows as last read, or as they stand where the host is another or something moved them since. */
    public read(root: Element, host: Element): RowsView {
        if (this.view !== null && this.view.host === host)
            return this.view;

        this.drop();

        const rows = shownRows(host);
        const targets = rows.map(row => rowBox(row) ?? row);

        this.view = { host, flow: flowOf(root), rows, targets, boxes: targets.map(target => target.getBoundingClientRect()), order: rowOrder(host, this.keysOf) };
        this.changes?.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", GroupAttribute, "style"] });

        return this.view;
    }

    /** Lets go of what was read: the next reading reads the host as it stands. */
    public drop(): void {
        this.view = null;
        this.changes?.disconnect();
    }

    private hear(records: readonly MutationRecord[]): void {
        if (records.some(movesRows))
            this.drop();
    }
}

/** Whether a change moves the rows a reading holds: any but a style written on something other than a spacer, as the drop's mark is. */
function movesRows(record: MutationRecord): boolean {
    return record.attributeName !== "style" || (record.target instanceof Element && record.target.hasAttribute(WindowSpacerAttribute));
}

/**
 * The index the row keyed `key` takes in `order` — every key, in the collection's order — once it is put on `side` of the row keyed
 * `anchor`; null where it stays where it is or either key is not there.
 */
export function movedIndex(order: readonly string[], key: string, anchor: string, side: DropSide): number | null {
    const from = order.indexOf(key);

    if (from < 0 || key === anchor)
        return null;

    const index = insertIndex(order.filter(candidate => candidate !== key), anchor, side);

    return index === from ? null : index;
}

/** The index a row put on `side` of the row keyed `anchor` takes in `order`, which does not hold it; null where the anchor is not there. */
export function insertIndex(order: readonly string[], anchor: string, side: DropSide): number | null {
    const at = order.indexOf(anchor);

    return at < 0 ? null : side === "before" ? at : at + 1;
}

/**
 * The row a pointer is over among a host's rows, or the nearest one off them, and the side of it a dragged row lands on — one place
 * between two rows of a line, whichever of them the pointer is over or the gap between them. `boxes`, where given, are the rows' as read.
 */
export function placeAmong(host: Element, target: Element, point: { readonly clientX: number; readonly clientY: number }, flow: Flow, rows: readonly HTMLElement[], boxes?: readonly DOMRect[]): Place | null {
    // The host's own group header is no row to land beside, nor the room past the last.
    if (target.closest(`[${GroupHeaderAttribute}]`)?.parentElement === host)
        return null;

    let over = target.closest<HTMLElement>(SelectionRowSelector);

    // A row of a list nested in one of the host's rows stands for that row.
    while (over !== null && over.parentElement !== host)
        over = over.parentElement?.closest<HTMLElement>(SelectionRowSelector) ?? null;

    // Off the rows — in the gap a spacing leaves between two as much as in the room past the last — the nearest row: read as past
    // the last row, the gap beside the dragged row flashed the line at the list's end.
    over ??= nearestRow(rows, point, boxes);

    if (over === null)
        return null;

    const overIndex = rows.indexOf(over);
    const rect = (overIndex >= 0 ? boxes?.[overIndex] : undefined) ?? (rowBox(over) ?? over).getBoundingClientRect();
    const beforeMiddle = flow.across ? point.clientX < rect.left + rect.width / 2 : point.clientY < rect.top + rect.height / 2;

    if (!beforeMiddle)
        return { anchor: over, side: "after" };

    // Before a row is after the one drawn ahead of it, where that one stands in its group and on its line: one place, one line.
    const previousIndex = overIndex - 1;
    const previous = previousIndex >= 0 ? rows[previousIndex] : undefined;

    return previous !== undefined && sameRun(previous, over, flow, boxes?.[previousIndex], rect) ? { anchor: previous, side: "after" } : { anchor: over, side: "before" };
}

/** Every item's key in the collection's order: the values a virtualized host holds, the source order of a host holding its rows. */
function rowOrder(host: Element, keysOf?: (host: Element) => readonly string[] | null): string[] {
    switch (resolveHostMode(host)) {
        case "virtualized":
            return [...(keysOf?.(host) ?? getRealItemElements(host).map(rowKey))];
        case "windowed":
            // The window's rows stand in the query's order; the offset places them in the whole.
            return getRealItemElements(host).map(rowKey);
        default:
            return getSourceOrder(host, getRealItemElements(host)).map(rowKey);
    }
}

/** The grip a row is lifted by alone, where its host drags by grips and shows it; null where the whole row lifts (a wrapped tile's). */
function shownGrip(root: HTMLElement, row: HTMLElement): HTMLElement | null {
    const grip = root.hasAttribute(RowsDragHandleAttribute) ? row.querySelector<HTMLElement>(`:scope > .${RowGripClass}`) : null;

    return grip !== null && grip.getClientRects().length > 0 ? grip : null;
}

/** Whether a press there lifts a row with no grip: anywhere of the row's own, not a control in it nor a part it is never dragged by. */
function liftsWhole(target: Element, row: HTMLElement): boolean {
    return ownControlOf(target, row) === null && target.closest(`[${NoRowDragAttribute}]`) === null;
}

/** The group a row stands in, the one with no header for a row with none; every row of an ungrouped view is in the same. */
function groupOf(row: Element): string {
    return row.getAttribute(GroupAttribute) ?? "";
}

/** How the host's rows run, read off its root. */
function flowOf(root: Element): Flow {
    return { across: root.matches(`.${OrientationHorizontalClass}, .${ItemsViewWrapClass}`) };
}

/** Whether two places are the same, or both none. */
function samePlace(first: Place | null, second: Place | null): boolean {
    return first === second || (first !== null && second !== null && first.anchor === second.anchor && first.side === second.side);
}

/** Whether two rows drawn one after the other share a place between them: in one group and, across, on one line. */
function sameRun(first: HTMLElement, second: HTMLElement, flow: Flow, firstBox?: DOMRect, secondBox?: DOMRect): boolean {
    if (groupOf(first) !== groupOf(second))
        return false;

    if (!flow.across)
        return true;

    const a = firstBox ?? (rowBox(first) ?? first).getBoundingClientRect();
    const b = secondBox ?? (rowBox(second) ?? second).getBoundingClientRect();

    return a.top < b.bottom && b.top < a.bottom;
}

/**
 * How far out from the marked edge the line's middle stands: half the gap to the row beyond it, so the line sits in the middle of a
 * spacing and on the edge with none; with no row beyond (the list's ends, a group's), a pixel in, so the line stays inside the row.
 */
export function lineOffset(rows: readonly HTMLElement[], place: Place, flow: Flow, boxes?: readonly DOMRect[]): number {
    const index = place.side === "after" ? rows.indexOf(place.anchor) : -1;
    const next = index >= 0 ? rows[index + 1] : undefined;

    if (next === undefined)
        return -1;

    const box = boxes?.[index] ?? (rowBox(place.anchor) ?? place.anchor).getBoundingClientRect();
    const beyond = boxes?.[index + 1] ?? (rowBox(next) ?? next).getBoundingClientRect();

    if (!sameRun(place.anchor, next, flow, box, beyond))
        return -1;

    const gap = flow.across ? beyond.left - box.right : beyond.top - box.bottom;

    return Math.max(gap, 0) / 2;
}

/**
 * The sub-part lifted as a compact drag pill so an opaque full-width row copy never hides the drop line: a table row's leading
 * `[role="rowheader"]` or visible data cell (in visual column order), or a vertical stack row's template root when dragged by a grip or
 * wider than a card column (`CompactStackRowWidth`). Narrow cards, wrapped tiles and horizontal rows carry their whole box.
 */
function rowPictureSource(root: HTMLElement, row: HTMLElement, box: HTMLElement): HTMLElement | undefined {
    if (row.classList.contains(TableRowClass))
        return tableRowPictureSource(root, row);

    if (!row.classList.contains(ItemsViewItemClass) || flowOf(root).across)
        return undefined;

    if (!root.hasAttribute(RowsDragHandleAttribute) && box.getBoundingClientRect().width <= CompactStackRowWidth)
        return undefined;

    const content = row.querySelector<HTMLElement>(`:scope > [${ComponentIdAttribute}]`);

    return content !== null && content !== box && hasNonEmptyBox(content) ? content : undefined;
}

function tableRowPictureSource(root: Element, row: HTMLElement): HTMLElement | undefined {
    const layout = readColumnLayout(root);
    let header: HTMLElement | null = null;
    let headerPlace = Number.POSITIVE_INFINITY;
    let data: HTMLElement | null = null;
    let dataPlace = Number.POSITIVE_INFINITY;

    for (const child of row.children) {
        if (!(child instanceof HTMLElement) || !child.hasAttribute(TableColumnAttribute))
            continue;

        if (child.hasAttribute(NoRowDragAttribute) || child.hasAttribute(TableSelectAttribute) || child.hasAttribute(TableCellHiddenAttribute))
            continue;

        const index = Number(child.getAttribute(TableColumnAttribute));

        if (Number.isInteger(index) && layout.isHidden(index))
            continue;

        if (!isShownCell(child))
            continue;

        const place = Number.isInteger(index) ? layout.place(index) : Number.POSITIVE_INFINITY;

        if (child.getAttribute("role") === "rowheader") {
            if (header === null || place < headerPlace) {
                header = child;
                headerPlace = place;
            }
        }
        else if (data === null || place < dataPlace) {
            data = child;
            dataPlace = place;
        }
    }

    const cell = header ?? data;

    return cell === null ? undefined : primaryCellContent(cell);
}

function isShownCell(cell: HTMLElement): boolean {
    if (cell.getClientRects().length === 0)
        return false;

    return typeof getComputedStyle !== "function" || getComputedStyle(cell).visibility !== "hidden";
}

function primaryCellContent(cell: HTMLElement): HTMLElement {
    let sole: HTMLElement | null = null;

    for (const child of cell.children) {
        if (!(child instanceof HTMLElement) || child.querySelector(`[${ValidationMessageAttribute}]`) !== null)
            continue;

        if (sole !== null)
            return cell;

        sole = child;
    }

    return sole !== null && hasNonEmptyBox(sole) ? sole : cell;
}

function hasNonEmptyBox(element: HTMLElement): boolean {
    if (element.getClientRects().length === 0)
        return false;

    const rect = element.getBoundingClientRect();

    return rect.width > 0 && rect.height > 0;
}

/** The row whose box stands nearest the point, the first of two as near; null with none. `boxes`, where given, are the rows' as read. */
function nearestRow(rows: readonly HTMLElement[], point: { readonly clientX: number; readonly clientY: number }, boxes?: readonly DOMRect[]): HTMLElement | null {
    let nearest: HTMLElement | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rect = boxes?.[i] ?? (rowBox(row) ?? row).getBoundingClientRect();
        const dx = Math.max(rect.left - point.clientX, 0, point.clientX - rect.right);
        const dy = Math.max(rect.top - point.clientY, 0, point.clientY - rect.bottom);
        const distance = dx * dx + dy * dy;

        if (distance < nearestDistance) {
            nearest = row;
            nearestDistance = distance;
        }
    }

    return nearest;
}

/** The host's rows a reader sees, in the order they are drawn: a row a filter hid or a fold took is no place to land beside. */
export function shownRows(host: Element): HTMLElement[] {
    return getRealItemElements(host).filter((row): row is HTMLElement => row instanceof HTMLElement && row.matches(SelectionRowSelector) && rowBox(row) !== null);
}

/** Marks the side of the row the dragged one lands on, on the row's box, and takes the mark off every other row of the root. */
export function markRowDrop(root: HTMLElement, place: Place | null, offset = 0, targetBox?: HTMLElement | null): void {
    const box = place === null ? null : (targetBox ?? rowBox(place.anchor));

    for (const marked of root.querySelectorAll<HTMLElement>(`[${RowDropAttribute}]`)) {
        if (marked !== box) {
            marked.removeAttribute(RowDropAttribute);
            marked.style.removeProperty(RowDropOffsetVariable);
        }
    }

    if (box === null || place === null)
        return;

    if (box.getAttribute(RowDropAttribute) !== place.side)
        box.setAttribute(RowDropAttribute, place.side);

    const value = `${offset}px`;

    if (box.style.getPropertyValue(RowDropOffsetVariable) !== value)
        box.style.setProperty(RowDropOffsetVariable, value);
}

/** Takes the dragged mark off a row and off the box a wrap draws it by: read off the row, as a detached row has no box to find. */
export function unmarkDraggedRow(row: Element): void {
    row.classList.remove(RowDraggingClass);
    row.querySelector(`:scope > [${ComponentIdAttribute}]`)?.classList.remove(RowDraggingClass);
}

function hasContextMenu(row: Element, root: Element): boolean {
    if (row.hasAttribute(NoContextMenuAttribute))
        return false;

    for (let current: Element | null = row; current !== null; current = current.parentElement) {
        if (current.hasAttribute(ContextMenuAttribute) || current.hasAttribute(ContextMenuUseAttribute) || current.hasAttribute(ContextMenuLaterAttribute))
            return true;

        if (current === root)
            break;
    }

    return false;
}

function hitElementAt(clientX: number, clientY: number, fallback: Element): Element | null {
    if (typeof document !== "undefined" && typeof document.elementFromPoint === "function")
        return document.elementFromPoint(clientX, clientY) ?? fallback;

    return fallback;
}
