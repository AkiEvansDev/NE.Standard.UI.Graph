// Choosing rows in an items view, a table or a tree by click or key; the tree walks its own rows, since its arrows also fold. A
// table acting as a grid walks its cells as well (row-cursor.ts). How a gesture changes the chosen set is `row-selection.ts`'s.

// `.ts` on the value imports: `node --test` runs this module directly.
import { ActionBarClass, ItemsHostAttribute, ItemsViewWrapClass, NoRowOpenAttribute, NoRowSelectAttribute, OrientationHorizontalClass, PopupRoleSelector, RowFocusAttribute, RowPressEventName, RowsRemoveAttribute, SelectedKeyAttribute, SelectedKeysAttribute, SelectionAttribute, TableClass, TableScrollClass, TabOutAttribute, UnremovableAttribute, UnselectableAttribute, WindowMoreAfterAttribute, WindowMoreBeforeAttribute, WindowPagedAttribute, WindowPendingAttribute, WindowSpacerAttribute, WindowTotalAttribute } from "../addressing/dom-attributes.ts";
import { readWindowFlag, readWindowNumber, resolveHostMode, windowOffset } from "../addressing/items-host-mode.ts";
import { readHostScroll, scrollHostTo } from "../addressing/items-viewport.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { isFieldKey } from "./caret-fields.ts";
import { observeComponents, observeMutations } from "./dom-mutations.ts";
import { ControlSelector, isOwnControlOf, ownControlOf, ownPressControlsOf, soleControlOf } from "./own-control.ts";
import { bringBackToTabOrder, takeOutOfTabOrder } from "./tab-out.ts";
import { FocusableSelector, firstFocusable, focusAsLastInput, isPointerLast, markPointerFocus } from "./popup-focus.ts";
import { isInert, isItemDisabled, isItemRefused } from "./interactive-state.ts";
import { isPlainKey } from "./keyboard-shortcut.ts";
import type { RowAxis } from "./row-cursor.ts";
import { cellAcrossLines, cellAlongRow, cellOf, claimCellKey, columnCellOf, cursorCellOf, cursorColumnOf, cursorFocusTarget, dispatchRowEvent, enterRowCursor, focusedRow, hostKeyTarget, isRowKey, isSpanningCell, keepRovingStop, lastSpanningCell, litRow, resolveRowTarget, rovesFocus, rowFocusElement, setRowFocus, waitingCursorKey, walksCells } from "./row-cursor.ts";
import {
    chooseBoxRange, chooseRow, choosesOnEnter, ensureAnchor, gestureOf, hostOf, itemSelection, KeyboardRowsRootSelector as KeyboardRootSelector, keyGestureOf, markSelectedRows, PlainGesture,
    ownRows, registerChoosableKeysReader, rowBox, rowKey, selectedRows, SelectionRootSelector as RootSelector, SelectionRowSelector as ItemSelector, setAnchor
} from "./row-selection.ts";
import type { HeldRange, SelectionGesture } from "./row-selection.ts";
import { applyHeaderStops, enterHeader, handleHeaderKey, headerTableOf } from "./table-header-group.ts";
import { canChooseTableRow, ownTableSelectAll, tableBoxTarget, tableSelectCellRow } from "./table-selection-boxes.ts";
import { typeAheadCharacter } from "./type-ahead.ts";

// The keys besides the arrows this engine answers; any other passes without the rows being read.
const ActionKeys = new Set([" ", "Enter", "Delete"]);

const TableRootSelector = `.${TableClass}`;

// The keys a grid's cursor cell answers before its rows do, a typed character besides.
const CellKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", "F2", " "]);

// A host's own boxes: its rows' host and a table's scrolling box, either of which may be the element that scrolls.
const HostBoxSelector = `:scope > [${ItemsHostAttribute}], :scope > .${TableScrollClass}, :scope > .${TableScrollClass} > [${ItemsHostAttribute}]`;

// Any element inside a row that catches native pointer-press focus itself before the host box or the list root can.
const MouseFocusableSelector = "button:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), textarea:not(:disabled), a[href], summary, [contenteditable=''], [contenteditable='true'], [tabindex]:not(:disabled)";

// What `soleControlOf` and `stepRowControls` read inside a row; mutations touching none of these leave the row's stops as they stand.
const RowStopCandidateSelector = `${ControlSelector}, ${FocusableSelector}, [${TabOutAttribute}]`;

/** A virtualized host's rows past the drawn ones: the keys its rules show, in order, a Shift range over them, and one drawn on demand. */
export type HeldRows = {
    shownKeysOf(host: Element): readonly string[] | null;
    choosableKeysOf?(host: Element): readonly string[] | null;
    rangeKeysOf(host: Element, from: string, to: string): readonly string[] | null;
    reveal(host: Element, key: string, edge: "start" | "end" | "nearest"): Element | null;
};

export type ItemsSelectionEngineOptions = {
    readonly root?: ParentNode;
    /** Without it a virtualized host is walked over its drawn rows alone — a test's host. */
    readonly rows?: HeldRows;
};

/** The end of a windowed host's collection Home or End is reaching, its window still on its way. */
type WindowEnd = "first" | "last";

export class ItemsSelectionEngine {
    private readonly root: ParentNode;
    private readonly rows: HeldRows | undefined;

    // The host boxes the press under way took out of the focus's way (handlePointerDown).
    private pressedBoxes: HTMLElement[] = [];

    // The roots whose Home or End waits for a window holding that end (reachWindowEnd), until it is drawn or another key comes.
    private readonly windowEnds = new WeakMap<HTMLElement, WindowEnd>();

    // The row whose selection checkbox was just Shift-clicked, consumed on the checkbox's immediate `change` event.
    private lastBoxShift: HTMLElement | null = null;

    // Rows whose own controls and Tab stops have already been settled, so appending rows does not re-measure untouched ones.
    private readonly preparedRows = new WeakSet<HTMLElement>();

    public constructor(options: ItemsSelectionEngineOptions = {}) {
        this.root = options.root ?? document;
        this.rows = options.rows;

        registerChoosableKeysReader(this.root, this.rows === undefined ? undefined : host => this.heldChoosableKeysOf(host));

        this.applyAll(this.root.querySelectorAll<HTMLElement>(RootSelector));

        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "change", domEvent => this.handleTableBoxChange(domEvent), true);
        listen(this.root, "dblclick", domEvent => this.handleDoubleClick(domEvent), true);
        listen(this.root, "keydown", domEvent => this.handleKeyDown(domEvent as KeyboardEvent), true);
        listen(this.root, "focusin", domEvent => this.handleFocusIn(domEvent));
        listen(this.root, "pointerdown", domEvent => this.handlePointerDown(domEvent), true);
        // A press's focus lands at its mousedown, which a finger's tap raises after its pointerup; a drag or a scroll cancels the pointer,
        // and a finger held for the context menu raises no mouse events at all.
        listen(this.root, "mouseup", () => this.restoreBoxes(), true);
        listen(this.root, "pointercancel", () => this.restoreBoxes(), true);
        listen(this.root, "contextmenu", () => this.restoreBoxes(), true);

        // Rows put in, taken out or changed within: only added or control-mutated rows have their controls measured and Tab-stepped.
        observeMutations(this.root, { childList: true }, records => this.handleChildMutations(records));

        // A pushed or chosen key and a switched mode change which rows are marked, never a Tab stop: an arrow in a long list re-marks its
        // rows alone, and asks nothing of their controls. A window read ending, for the end Home or End waits for.
        observeComponents(
            this.root,
            RootSelector,
            { attributeFilter: [SelectionAttribute, SelectedKeyAttribute, SelectedKeysAttribute, WindowPendingAttribute] },
            roots => {
                for (const root of roots)
                    this.remark(root);
            }
        );

        // A class is how a filter hides a row, which changes what the header box over a table's checkboxes counts; a row's refusal flips
        // as its item's `CanSelect` does.
        observeComponents(
            this.root,
            TableRootSelector,
            { attributeFilter: [UnselectableAttribute, "class"] },
            tables => {
                for (const table of tables)
                    markSelectedRows(table, ownRows(table));
            }
        );

        // The cursor moved by any engine, a removal or a redraw: the controls of the row it left leave the Tab order, the new row's join it.
        observeMutations(this.root, { attributes: true, attributeFilter: [RowFocusAttribute] }, records => this.followCursor(records));
    }

    private applyAll(roots: Iterable<HTMLElement>): void {
        const keyboardRoots: { readonly root: HTMLElement; readonly rows: readonly HTMLElement[] }[] = [];

        for (const root of roots) {
            const rows = this.writeSelectionAndStops(root);

            if (rows !== null)
                keyboardRoots.push({ root, rows });
        }

        const controlsByRoot = keyboardRoots.map(({ rows }) => rows.map(row => soleControlOf(row)));

        for (let i = 0; i < keyboardRoots.length; i++) {
            const { root, rows } = keyboardRoots[i];

            this.writePreparedRowControls(root, rows, controlsByRoot[i]);
            this.settleWindowEnd(root, rows);
        }
    }

    /**
     * Marks the chosen rows from whichever keys the mode reads; the root is a tab stop from the renderer, whatever the mode, and the
     * host's one. A row that is one control (a tile that is a button) is pressed through the cursor, and a part of a row that answers a
     * press itself (a grid's chevron or checkbox) is reached by the row's keys, so neither is a stop of its own — but for a wrap list's
     * tile that is the host's stop, its cursor row's focus; a table's header is reached from its rows.
     */
    private apply(root: HTMLElement): void {
        const rows = this.writeSelectionAndStops(root);

        if (rows === null)
            return;

        this.prepareRowControls(root, rows);
        this.settleWindowEnd(root, rows);
    }

    private writeSelectionAndStops(root: HTMLElement): HTMLElement[] | null {
        syncSelectionModeMarks(root);

        const rows = ownRows(root);

        markSelectedRows(root, rows);

        // The browser makes a scrolling box with no stop inside it a stop of its own.
        for (const box of root.querySelectorAll<HTMLElement>(HostBoxSelector))
            leaveTabOrder(box);

        if (!root.matches(KeyboardRootSelector))
            return null;

        keepRovingStop(root, rows);

        if (root.matches(TableRootSelector))
            applyHeaderStops(root);

        return rows;
    }

    private handleChildMutations(records: readonly MutationRecord[]): void {
        const fullRoots = new Set<HTMLElement>();
        const rowListRoots = new Set<HTMLElement>();
        const dirtyRowsByRoot = new Map<HTMLElement, Set<HTMLElement>>();

        for (const mutation of records) {
            const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;

            if (target === null)
                continue;

            const added = mutation.addedNodes;
            const removed = mutation.removedNodes;
            const nodeCount = (added?.length ?? 0) + (removed?.length ?? 0);

            if (added !== undefined && added.length > 0)
                collectAddedRoots(added, fullRoots);

            const ownerRoot = target.closest<HTMLElement>(RootSelector);

            if (ownerRoot === null) {
                if (nodeCount === 0) {
                    for (const found of target.querySelectorAll<HTMLElement>(RootSelector))
                        fullRoots.add(found);
                }

                continue;
            }

            if (fullRoots.has(ownerRoot))
                continue;

            if (target.hasAttribute(ItemsHostAttribute)) {
                if (nodeCount > 0 && areOnlyHostSpacerOrTemplateNodes(added, removed))
                    continue;

                rowListRoots.add(ownerRoot);
                continue;
            }

            const row = target.closest<HTMLElement>(ItemSelector);

            if (row !== null && row.closest(RootSelector) === ownerRoot) {
                if (nodeCount > 0 && containsOwnRowNodes(added, removed, ownerRoot)) {
                    rowListRoots.add(ownerRoot);
                    continue;
                }

                if (nodeCount > 0 && isIgnoredRowMutation(added, removed, target, row, ownerRoot))
                    continue;

                let dirty = dirtyRowsByRoot.get(ownerRoot);

                if (dirty === undefined) {
                    dirty = new Set();
                    dirtyRowsByRoot.set(ownerRoot, dirty);
                }

                dirty.add(row);
                continue;
            }

            fullRoots.add(ownerRoot);
        }

        for (const root of fullRoots) {
            rowListRoots.delete(root);
            dirtyRowsByRoot.delete(root);
            this.apply(root);
        }

        for (const root of rowListRoots) {
            const dirty = dirtyRowsByRoot.get(root);

            dirtyRowsByRoot.delete(root);
            this.applyRowListChange(root, dirty);
        }

        for (const [root, dirty] of dirtyRowsByRoot)
            this.applyDirtyRows(root, dirty);
    }

    private applyRowListChange(root: HTMLElement, dirty: ReadonlySet<HTMLElement> | undefined): void {
        syncSelectionModeMarks(root);

        const rows = ownRows(root);

        markSelectedRows(root, rows);

        for (const box of root.querySelectorAll<HTMLElement>(HostBoxSelector))
            leaveTabOrder(box);

        if (!root.matches(KeyboardRootSelector))
            return;

        keepRovingStop(root, rows);

        if (root.matches(TableRootSelector))
            applyHeaderStops(root);

        const toPrepare = rows.filter(row => !this.preparedRows.has(row) || row.hasAttribute(RowFocusAttribute) || dirty?.has(row) === true);

        if (toPrepare.length > 0)
            this.prepareRowControls(root, toPrepare);

        this.settleWindowEnd(root, rows);
    }

    private applyDirtyRows(root: HTMLElement, dirty: ReadonlySet<HTMLElement>): void {
        const connected = [...dirty].filter(row => row.isConnected && row.closest(RootSelector) === root);

        if (connected.length === 0)
            return;

        if (root.matches(TableRootSelector)) {
            const rows = ownRows(root);

            markSelectedRows(root, rows);

            if (root.matches(KeyboardRootSelector)) {
                keepRovingStop(root, rows);
                this.prepareRowControls(root, connected);
            }

            return;
        }

        if (!root.matches(KeyboardRootSelector))
            return;

        if (rovesFocus(root))
            keepRovingStop(root, ownRows(root));

        this.prepareRowControls(root, connected);
    }

    private prepareRowControls(root: HTMLElement, rows: readonly HTMLElement[]): void {
        // Every row's one control read before any row is written: whether a control is drawn reads the layout, which a tabindex
        // written in between would have the browser work out again once a row.
        const soleControls = rows.map(row => soleControlOf(row));

        this.writePreparedRowControls(root, rows, soleControls);
    }

    private writePreparedRowControls(root: HTMLElement, rows: readonly HTMLElement[], soleControls: readonly (HTMLElement | null)[]): void {
        const stop = cursorFocusTarget(root);

        for (const [index, row] of rows.entries()) {
            const control = soleControls[index];

            if (control !== null && control !== stop)
                leaveTabOrder(control);

            for (const own of ownPressControlsOf(row))
                leaveTabOrder(own);

            stepRowControls(root, row, row.hasAttribute(RowFocusAttribute));
            this.preparedRows.add(row);
        }
    }

    /**
     * Lands the cursor on the end Home or End asked a windowed host for, once a window holding it is drawn and no read is under way;
     * a source that cannot count has no end to wait for, so the first window read after the scroll is the end there is.
     */
    private settleWindowEnd(root: HTMLElement, rows: readonly HTMLElement[]): void {
        const end = this.windowEnds.get(root);
        const host = end === undefined ? null : hostOf(root);

        if (end === undefined || host === null || host.hasAttribute(WindowPendingAttribute))
            return;

        const counts = readWindowNumber(host, WindowTotalAttribute) !== null;
        const reached = end === "first"
            ? windowOffset(host) === 0 && !readWindowFlag(host, WindowMoreBeforeAttribute)
            : !readWindowFlag(host, WindowMoreAfterAttribute);

        if (counts && !reached)
            return;

        this.windowEnds.delete(root);

        const target = resolveRowTarget(end === "first" ? "Home" : "End", rows, null, axisOf(root));

        if (target === null)
            return;

        setRowFocus(root, rows, target);

        if (root.getAttribute(SelectionAttribute) === "one")
            chooseRow(root, rows, target, PlainGesture);
    }

    /** Marks the chosen rows again and lands an end the keyboard waits for: `apply` less the Tab order, which no key or mode moves. */
    private remark(root: HTMLElement): void {
        syncSelectionModeMarks(root);

        const rows = ownRows(root);

        markSelectedRows(root, rows);
        this.settleWindowEnd(root, rows);
    }

    private handleClick(domEvent: Event): void {
        const box = tableBoxTarget(domEvent);

        if (box !== null)
            this.lastBoxShift = box.row !== null && (domEvent as MouseEvent).shiftKey === true ? box.row : null;

        const resolved = this.resolveRow(domEvent, RootSelector);

        if (resolved === null)
            return;

        const { root, item } = resolved;
        const rows = ownRows(root);

        // The cursor follows the pointer so the arrows carry on from the clicked row, a grid's from its cell; the host takes the focus, as
        // a file manager's list does — marked first: a press that began on a row's control and was let go beside it took the focus off
        // the host, and focused back unmarked the row flashed the keyboard's wash.
        setRowFocus(root, rows, item, domEvent.target instanceof Element ? cellOf(item, domEvent.target) : null);
        focusAsLastInput(cursorFocusTarget(root));

        // A host choosing by a control of its own (a grid's checkboxes) leaves the click; its keyboard's Shift ranges from the clicked row.
        if (root.hasAttribute(NoRowSelectAttribute)) {
            setAnchor(root, item);
            return;
        }

        // A row that refuses to be chosen leaves the click to whatever else the row does.
        if (chooseRow(root, rows, item, gestureOf(domEvent as MouseEvent), this.heldRange(root)))
            domEvent.preventDefault();
    }

    /** The row a press landed in and the host that owns it: a list nested in another's row must not choose the outer one. */
    private resolveRow(domEvent: Event, rootSelector: string): { readonly root: HTMLElement; readonly item: HTMLElement } | null {
        if (!(domEvent.target instanceof Element))
            return null;

        const item = domEvent.target.closest<HTMLElement>(ItemSelector);
        const root = item?.closest<HTMLElement>(RootSelector) ?? null;

        if (item === null || root === null || item.closest(RootSelector) !== root || !root.matches(rootSelector) || isInert(root))
            return null;

        return ownControlOf(domEvent.target, item) === null && !isItemDisabled(item) ? { root, item } : null;
    }

    /** A Shift range over a virtualized host's rows drawn or not, so a range to its far end takes every row between; none in a test's host. */
    private heldRange(root: HTMLElement): HeldRange | undefined {
        const rows = this.rows;
        const host = hostOf(root);

        return rows === undefined || host === null ? undefined : (from, to) => rows.rangeKeysOf(host, from, to);
    }

    private heldChoosableKeysOf(host: Element): readonly string[] | null {
        if (this.rows === undefined)
            return null;

        return this.rows.choosableKeysOf !== undefined ? this.rows.choosableKeysOf(host) : this.rows.shownKeysOf(host);
    }

    /** Answers a click on a row's or the header's checkbox in a table's selection column. */
    private handleTableBoxChange(domEvent: Event): void {
        const target = tableBoxTarget(domEvent);

        if (target === null)
            return;

        const shift = target.row !== null && this.lastBoxShift === target.row;

        this.lastBoxShift = null;

        const rows = ownRows(target.table);

        if (target.row === null) {
            const host = hostOf(target.table);
            const held = host === null ? null : this.heldChoosableKeysOf(host);

            if (held !== null)
                itemSelection.setSelectedKeys(target.table, held, target.checked);
            else
                itemSelection.setSelected(target.table, rows.filter(canChooseTableRow), target.checked);
        } else if (shift) {
            chooseBoxRange(target.table, rows, target.row, target.checked, this.heldRange(target.table));
        } else {
            itemSelection.toggle(target.row);
        }

        markSelectedRows(target.table, rows);
    }

    /** Opens a row double-clicked anywhere but on its own controls, as Enter does, unless the cell edits on a double click. */
    private handleDoubleClick(domEvent: Event): void {
        const resolved = this.resolveRow(domEvent, KeyboardRootSelector);

        if (resolved === null || (domEvent.target instanceof Element && resolved.item.contains(domEvent.target.closest(`[${NoRowOpenAttribute}]`))))
            return;

        domEvent.preventDefault();
        dispatchRowEvent(resolved.item, "open");
    }

    private handleKeyDown(domEvent: Event): void {
        // Alt with an arrow moves the row itself where the host's rows move (items-reorder-engine.ts), never the cursor.
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || domEvent.altKey || !(domEvent.target instanceof Element) || isFieldKey(domEvent))
            return;

        // A table's header is a group of its own, walked by its own keys and left by Down for the rows.
        const header = headerTableOf(domEvent.target);

        if (header !== null && !isInert(header)) {
            if (handleHeaderKey(domEvent, header, column => this.enterRows(header, column)))
                domEvent.preventDefault();

            return;
        }

        // The nearest host of any kind, so a tree in a list's row keeps its arrows; a key in a row's control or the host's chrome is theirs.
        const found = hostKeyTarget(domEvent);

        if (found === null)
            return;

        const { root } = found;

        if (!root.matches(KeyboardRootSelector) || isInert(root))
            return;

        if (walksCells(root) && isCellKey(domEvent) && this.handleCellKey(root, domEvent))
            return;

        const axis = axisOf(root);

        if (!ActionKeys.has(domEvent.key) && !isRowKey(domEvent.key, axis))
            return;

        // Any key the rows answer lets go of an end the keyboard was waiting for.
        this.windowEnds.delete(root);

        if (this.reachWindowEnd(root, domEvent)) {
            domEvent.preventDefault();
            return;
        }

        this.bringRowsIn(root, domEvent.key);

        const rows = ownRows(root);
        const current = focusedRow(rows);
        const next = resolveRowTarget(domEvent.key, rows, litRow(rows), axis);

        if (next !== null) {
            domEvent.preventDefault();
            // Up from the row below lands on a grid row's last line: the detail spanning it, where one is open.
            setRowFocus(root, rows, next, domEvent.key === "ArrowUp" && !domEvent.shiftKey && walksCells(root) ? lastSpanningCell(next) : null);

            chooseOnMove(root, rows, current, next, keyGestureOf(root, domEvent), this.heldRange(root));
            return;
        }

        // Up past the first row, or in a table with no row to stand on, goes to its header, as the grid pattern's Up from a top cell does.
        if (domEvent.key === "ArrowUp" && isPlainKey(domEvent, { alt: true }) && root.matches(TableRootSelector) && enterHeader(root, cursorColumnOf(root))) {
            domEvent.preventDefault();
            return;
        }

        if (current === null || isItemDisabled(current))
            return;

        // A row that is one control is pressed through the cursor, as a listbox of buttons is.
        const control = soleControlOf(current);

        switch (domEvent.key) {
            case " ":
                spaceRow(root, rows, current, control);
                break;
            case "Enter":
                enterRow(root, rows, current, control);
                break;
            case "Delete":
                if (!removeRows(root, rows, current))
                    return;

                break;
            default:
                return;
        }

        domEvent.preventDefault();
    }

    /**
     * A key on a grid's cursor cell: Left and Right, and Home and End, along the row; Up and Down between a row's lines (its cells, and a
     * detail spanning it); Enter, F2 and a typed character on the cell (`actOnCell`). False for a key the rows answer: Up and Down past
     * the row's lines, Ctrl with Home or End for the first or last row, Shift extending the choice, Space choosing the row.
     */
    private handleCellKey(root: HTMLElement, domEvent: KeyboardEvent): boolean {
        this.bringCursorRowIn(root);

        const rows = ownRows(root);
        const row = litRow(rows);

        if (row === null || isItemDisabled(row))
            return false;

        const cell = cursorCellOf(row);
        const plain = isPlainKey(domEvent, { alt: true });

        switch (domEvent.key) {
            case "ArrowLeft":
            case "ArrowRight":
            case "Home":
            case "End": {
                if (!plain)
                    return false;

                const target = cellAlongRow(root, row, cell, domEvent.key);

                if (target !== null)
                    setRowFocus(root, rows, row, target);

                // At the row's end too: the box must not scroll for a key the cursor spent.
                domEvent.preventDefault();

                return true;
            }
            case "ArrowDown":
            case "ArrowUp": {
                const target = plain ? cellAcrossLines(root, row, cell, domEvent.key === "ArrowDown") : null;

                if (target === null)
                    return false;

                domEvent.preventDefault();
                setRowFocus(root, rows, row, target);

                return true;
            }
            default:
                return cell !== null && actOnCell(cell, domEvent);
        }
    }

    /**
     * Home and End in a windowed host whose window does not hold that end of its collection: the host scrolls there, which reads the
     * window, and the cursor lands on the end row once it is drawn (`settleWindowEnd`). False where the drawn rows hold the end.
     */
    private reachWindowEnd(root: HTMLElement, domEvent: KeyboardEvent): boolean {
        const host = domEvent.key === "Home" || domEvent.key === "End" ? hostOf(root) : null;

        // A page stands on its own: its ends are the page's.
        if (host === null || resolveHostMode(host) !== "windowed" || host.hasAttribute(WindowPagedAttribute))
            return false;

        const first = domEvent.key === "Home";
        const held = first ? windowOffset(host) === 0 && !readWindowFlag(host, WindowMoreBeforeAttribute) : !readWindowFlag(host, WindowMoreAfterAttribute);

        if (held)
            return false;

        this.windowEnds.set(root, first ? "first" : "last");
        scrollHostTo(host, first ? 0 : readHostScroll(host).contentHeight);

        return true;
    }

    /**
     * In a virtualized host, draws the rows a key acts on before the walk reads them: the collection's first or last for Home and End,
     * a page past the cursor's row for the page keys, and the cursor's own row where it scrolled away.
     */
    private bringRowsIn(root: HTMLElement, key: string): void {
        const rows = this.rows;
        const host = rows === undefined ? null : hostOf(root);

        if (rows === undefined || host === null)
            return;

        const waiting = waitingCursorKey(root);

        switch (key) {
            case "Home":
            case "End": {
                // Read for these keys alone: the arrows of a key held down are not to copy a list of thousands each.
                const keys = rows.shownKeysOf(host);

                if (keys !== null && keys.length > 0)
                    rows.reveal(host, key === "Home" ? keys[0] : keys[keys.length - 1], "nearest");

                return;
            }
            case "PageDown":
            case "PageUp": {
                const lit = waiting === null ? litRow(ownRows(root)) : null;
                const current = waiting ?? (lit === null ? null : rowKey(lit));

                // The cursor's row at the far edge first, so the page the walk measures is drawn beyond it.
                if (current !== null)
                    rows.reveal(host, current, key === "PageDown" ? "start" : "end");

                return;
            }
            default:
                this.bringCursorRowIn(root);
        }
    }

    /** Draws a virtualized host's cursor row again where it scrolled out of view, for a key that acts on it. */
    private bringCursorRowIn(root: HTMLElement): void {
        const host = this.rows === undefined ? null : hostOf(root);
        const waiting = waitingCursorKey(root);

        if (host !== null && waiting !== null)
            this.rows?.reveal(host, waiting, "nearest");
    }

    /**
     * Down from a table's header: the keyboard back on the table, on the row it stood on, else the first, as an arrow puts it there — a
     * grid's in the column of the caption it left, `column`.
     */
    private enterRows(table: HTMLElement, column: string | null): void {
        const rows = ownRows(table);
        const row = litRow(rows) ?? resolveRowTarget("ArrowDown", rows, null, "vertical");

        table.focus({ preventScroll: true });

        if (row === null)
            return;

        setRowFocus(table, rows, row, columnCellOf(row, column));

        if (table.getAttribute(SelectionAttribute) === "one")
            chooseRow(table, rows, row, PlainGesture);
    }

    /**
     * A host's own box focused all the same (by a script, or a browser focusing a scrolling box by itself) hands the keyboard to the root;
     * the root reached from the keyboard shows its cursor at once; a control of a row taking the focus — pressed, or reached by Tab —
     * brings the cursor to its row, whose controls are the Tab order's.
     */
    private handleFocusIn(domEvent: Event): void {
        const box = domEvent.target instanceof HTMLElement && domEvent.target.matches(`[${ItemsHostAttribute}], .${TableScrollClass}`) ? domEvent.target : null;
        const root = box?.closest<HTMLElement>(RootSelector) ?? null;

        if (box !== null && root !== null && [...root.querySelectorAll(HostBoxSelector)].includes(box)) {
            focusAsLastInput(root);
            return;
        }

        if (domEvent.target instanceof HTMLElement && domEvent.target.matches(RootSelector) && domEvent.target.matches(KeyboardRootSelector) && !isInert(domEvent.target)) {
            // A roving host's root holds the focus only on its way to the cursor's row, the host's Tab stop.
            const stop = cursorFocusTarget(domEvent.target);

            if (stop !== domEvent.target)
                focusAsLastInput(stop);
            // A press places the cursor on the row it lands on, or leaves none on the host's plain parts.
            else if (!isPointerLast())
                enterRowCursor(domEvent.target, ownRows(domEvent.target));

            return;
        }

        const row = domEvent.target instanceof Element ? domEvent.target.closest<HTMLElement>(ItemSelector) : null;
        const owner = row?.closest<HTMLElement>(RootSelector) ?? null;

        if (row === null || owner === null || row.hasAttribute(RowFocusAttribute) || !owner.matches(KeyboardRootSelector))
            return;

        // A roving host's row taking the focus itself (a press on it, a wrap's on its tile) brings the cursor, as a control of the row does.
        if (!(rovesFocus(owner) && domEvent.target === rowFocusElement(owner, row)) && ownControlOf(domEvent.target, row) === null)
            return;

        // The browser brings a focused control into view itself.
        setRowFocus(owner, ownRows(owner), row, domEvent.target instanceof Element ? cellOf(row, domEvent.target) : null, false);
    }

    /**
     * A press in a host's own boxes focuses the root, not them: a box is focusable (`tabindex="-1"`, see `apply`) only to stay out of
     * the Tab order, and focused by the press it handed the focus back to the root mid-press, which cancelled the browser's drag of a
     * row and flashed the keyboard's wash on the cursor's row. The boxes are focusable again once the press's focus has landed.
     */
    private handlePointerDown(domEvent: Event): void {
        this.restoreBoxes();

        const target = domEvent.target instanceof Element ? domEvent.target : null;
        const root = target?.closest<HTMLElement>(RootSelector) ?? null;

        if (target === null || root === null)
            return;

        // A roving host's press focuses the row it lands on, a wrap's tile, which wears the mark as the root does.
        const candidateRow = target.closest<HTMLElement>(ItemSelector);
        const itemRow = candidateRow !== null && candidateRow.closest(RootSelector) === root ? candidateRow : null;
        const stop = itemRow !== null && rovesFocus(root) ? rowFocusElement(root, itemRow) : null;
        const focusTarget = target.closest<HTMLElement>(MouseFocusableSelector);

        // A press inside a row's own focusable control lands there natively without reaching the host box or the list root, so toggling
        // root/host attributes would only invalidate styles across every row in the list.
        if (itemRow !== null && focusTarget !== null && focusTarget !== itemRow && focusTarget !== stop && itemRow.contains(focusTarget))
            return;

        // A roving row that already carries a tabindex catches the native press itself inside the host box, never focusing the box or root.
        if (stop !== null && stop.hasAttribute("tabindex")) {
            if (document.activeElement !== stop)
                markPointerFocus(stop, true);

            return;
        }

        // The pointer's mark before the press's focus: the browser reads the style as the focus moves, ahead of the focus event, and a
        // root coming back from elsewhere drew the keyboard's wash on its last cursor row for that read, which then faded out. A root
        // focused already is marked by the press itself (`notePress`), ahead of the click that moves its cursor.
        if (document.activeElement !== root)
            markPointerFocus(root, true);

        if (stop !== null && document.activeElement !== stop)
            markPointerFocus(stop, true);

        for (const box of root.querySelectorAll<HTMLElement>(HostBoxSelector)) {
            if (box.contains(target) && box.getAttribute("tabindex") === "-1") {
                box.removeAttribute("tabindex");
                this.pressedBoxes.push(box);
            }
        }
    }

    /** Puts the boxes a press took out of the focus's way back where `apply` keeps them. */
    private restoreBoxes(): void {
        for (const box of this.pressedBoxes)
            leaveTabOrder(box);

        this.pressedBoxes = [];
    }

    /** Keeps the Tab order on the cursor's row as the mark moves, in a host whose keyboard walks its rows. */
    private followCursor(records: readonly MutationRecord[]): void {
        for (const record of records) {
            const row = record.target;

            if (!(row instanceof HTMLElement) || !row.matches(ItemSelector))
                continue;

            const root = row.closest<HTMLElement>(RootSelector);

            if (root !== null && root.matches(KeyboardRootSelector))
                stepRowControls(root, row, row.hasAttribute(RowFocusAttribute));
        }
    }
}

/**
 * Leaves in the Tab order only the controls of the row the cursor is on, so a host of many rows with buttons is one stop and the lit
 * row's, not one per button; a control taken out keeps the tabindex it had, given back as the cursor comes to its row. A list nested in
 * the row is one control here, its own rows its own host's.
 */
function stepRowControls(root: HTMLElement, row: HTMLElement, cursor: boolean): void {
    if (cursor) {
        for (const control of row.querySelectorAll<HTMLElement>(`[${TabOutAttribute}]`)) {
            if (control.parentElement?.closest(RootSelector) === root)
                bringBackToTabOrder(control);
        }

        return;
    }

    for (const control of row.querySelectorAll<HTMLElement>(FocusableSelector)) {
        if (control.tabIndex >= 0 && control.parentElement?.closest(RootSelector) === root && isOwnControlOf(row, control))
            takeOutOfTabOrder(control);
    }
}

/** Takes an element out of the Tab order, focusable still; written only when it changes, so an observer is not woken for nothing. */
function leaveTabOrder(element: HTMLElement): void {
    if (element.getAttribute("tabindex") !== "-1")
        element.setAttribute("tabindex", "-1");
}

function isCellKey(domEvent: KeyboardEvent): boolean {
    return CellKeys.has(domEvent.key) || typeAheadCharacter(domEvent) !== null;
}

/**
 * Enter, F2, Space or a typed character on a grid's cursor cell: first offered to a package that edits the cell (`ui-cell-key`; never
 * Space, which chooses the row); then Enter and Space press the cell's one control (a detail's chevron, a row's button), and F2 — or
 * Enter on a cell spanning the row, a detail — moves the focus to the cell's first control, which Escape or Enter in a field hands back.
 * False where the key is the row's: Enter and Space on a cell with nothing of its own, and a character no package took.
 */
function actOnCell(cell: HTMLElement, domEvent: KeyboardEvent): boolean {
    const key = domEvent.key;
    const typed = typeAheadCharacter(domEvent) !== null;
    const plain = isPlainKey(domEvent, { shift: true });

    if (!typed && (!plain || (key !== "Enter" && key !== "F2" && key !== " ")))
        return false;

    if (key !== " " && claimCellKey(cell, domEvent))
        return true;

    // Enter on the cursor's box cell turns its box, as Space does, rather than raising the row's open: the cell is the box's.
    const boxRow = key === "Enter" ? tableSelectCellRow(cell) : null;

    if (boxRow !== null) {
        domEvent.preventDefault();
        itemSelection.toggle(boxRow);
        return true;
    }

    const control = soleControlOf(cell);

    if (control !== null && (key === "Enter" || key === " ")) {
        domEvent.preventDefault();
        control.click();
        return true;
    }

    if (key !== "F2" && (key !== "Enter" || !isSpanningCell(cell)))
        return false;

    const first = firstFocusable(cell);

    if (first === null)
        return false;

    domEvent.preventDefault();
    first.focus();

    return true;
}

/**
 * A cursor the keyboard moved, on any host, a tree's too: on a single-choice host it chooses, like a file list; with many, Shift extends
 * the range from the anchor, or from where the cursor stood.
 */
export function chooseOnMove(root: HTMLElement, rows: readonly HTMLElement[], from: HTMLElement | null, next: HTMLElement, gesture: SelectionGesture, heldRange?: HeldRange): void {
    if (root.getAttribute(SelectionAttribute) !== "one" && !gesture.shift)
        return;

    if (gesture.shift)
        ensureAnchor(root, from);

    chooseRow(root, rows, next, gesture, heldRange);
}

/** Space on the cursor's row of any host: toggles it and leaves the rest as they are; a host that chooses nothing presses it. */
export function spaceRow(root: HTMLElement, rows: readonly HTMLElement[], row: HTMLElement, control: HTMLElement | null): void {
    if (!chooseRow(root, rows, row, { shift: false, ctrl: true }))
        pressRow(row, control);
}

/**
 * Delete on the cursor's row of any host: only a removal the application wired is raised, the chosen group together; the controller
 * decides each. False when nothing is removable, the key then the page's.
 */
export function removeRows(root: HTMLElement, rows: readonly HTMLElement[], row: HTMLElement): boolean {
    if (!root.hasAttribute(RowsRemoveAttribute))
        return false;

    const removable = removableRows(rows, row);

    for (const each of removable)
        dispatchRowEvent(each, "remove");

    return removable.length > 0;
}

/**
 * Enter on the cursor's row of any host, a tree's too: the keyboard's click and double click. It chooses where the host chooses on
 * Enter — a chosen group under the cursor stands, since Delete reads that same group —, presses the row, and opens it unless the press
 * was the row's one control's.
 */
export function enterRow(root: HTMLElement, rows: readonly HTMLElement[], row: HTMLElement, control: HTMLElement | null): void {
    if (choosesOnEnter(root) && !selectedRows(rows).includes(row))
        chooseRow(root, rows, row, PlainGesture);

    pressRow(row, control);

    if (control === null)
        dispatchRowEvent(row, "open");
}

/**
 * The row's click from the keyboard: its one control pressed, else the row's own click command raised — through an event only the
 * event pipeline hears, so no engine that reads a pointer's click (a detail's toggle, a popup's dismissal) takes it for one.
 */
export function pressRow(row: HTMLElement, control: HTMLElement | null): void {
    if (control === null)
        dispatchRowEvent(row, RowPressEventName);
    else
        control.click();
}

/** How the host's rows lie for the arrows: a wrap in lines whatever its orientation, a horizontal list both ways, the rest up and down. */
function axisOf(root: HTMLElement): RowAxis {
    if (root.matches(`.${ItemsViewWrapClass}`))
        return "grid";

    return root.matches(`.${OrientationHorizontalClass}`) ? "both" : "vertical";
}

/**
 * The rows a Delete on `current` removes: every chosen row that allows it and is shown when `current` is among them, else `current`
 * alone. A chosen row folded away or filtered out stays, as a drag leaves it (`carriedRows`): it would go unseen.
 */
export function removableRows(rows: readonly HTMLElement[], current: HTMLElement): HTMLElement[] {
    const chosen = selectedRows(rows);
    const group = chosen.includes(current) ? chosen.filter(row => row === current || rowBox(row) !== null) : [current];

    // A row chosen before it was disabled stays chosen, but a disabled row is never acted on.
    return group.filter(row => !isItemRefused(row, UnremovableAttribute) && !isItemDisabled(row));
}

function syncSelectionModeMarks(root: HTMLElement): void {
    const many = root.getAttribute(SelectionAttribute) === "many";

    if (many) {
        if (root.getAttribute("aria-multiselectable") !== "true")
            root.setAttribute("aria-multiselectable", "true");
    } else if (root.hasAttribute("aria-multiselectable")) {
        root.removeAttribute("aria-multiselectable");
    }

    if (root.classList.contains(TableClass) && ownTableSelectAll(root) !== null && root.hasAttribute(NoRowSelectAttribute) !== many)
        root.toggleAttribute(NoRowSelectAttribute, many);
}

function collectAddedRoots(nodes: ArrayLike<Node>, roots: Set<HTMLElement>): void {
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];

        if (!(node instanceof Element) || !node.isConnected)
            continue;

        if (node instanceof HTMLElement && node.matches(RootSelector))
            roots.add(node);

        for (const nested of node.querySelectorAll<HTMLElement>(RootSelector))
            roots.add(nested);
    }
}

function areOnlyHostSpacerOrTemplateNodes(added: ArrayLike<Node> | undefined, removed: ArrayLike<Node> | undefined): boolean {
    return everyNode(added, isHostSpacerOrTemplate) && everyNode(removed, isHostSpacerOrTemplate);
}

function isHostSpacerOrTemplate(node: Node): boolean {
    return node instanceof Element && (node.hasAttribute(WindowSpacerAttribute) || node.tagName === "TEMPLATE");
}

function containsOwnRowNodes(added: ArrayLike<Node> | undefined, removed: ArrayLike<Node> | undefined, ownerRoot: HTMLElement): boolean {
    return someNode(added, node => hasRowForRoot(node, ownerRoot)) || someNode(removed, node => hasRowNode(node));
}

function hasRowForRoot(node: Node, ownerRoot: HTMLElement): boolean {
    if (!(node instanceof Element))
        return false;

    if (node.matches(ItemSelector) && node.closest(RootSelector) === ownerRoot)
        return true;

    for (const candidate of node.querySelectorAll(ItemSelector)) {
        if (candidate.closest(RootSelector) === ownerRoot)
            return true;
    }

    return false;
}

function hasRowNode(node: Node): boolean {
    return node instanceof Element && (node.matches(ItemSelector) || node.querySelector(ItemSelector) !== null);
}

function isIgnoredRowMutation(added: ArrayLike<Node> | undefined, removed: ArrayLike<Node> | undefined, target: Element, row: HTMLElement, ownerRoot: HTMLElement): boolean {
    if (isInsideRowOverlay(target, row, ownerRoot))
        return true;

    if (everyNode(added, isOverlayOrTemplateNode) && everyNode(removed, isOverlayOrTemplateNode))
        return true;

    if (target === row || ownControlOf(target, row) !== null)
        return false;

    return everyNode(added, isPlainContentNode) && everyNode(removed, isPlainContentNode);
}

function isInsideRowOverlay(target: Element, row: HTMLElement, ownerRoot: HTMLElement): boolean {
    if (target.closest(`.${ActionBarClass}`) !== null)
        return true;

    const popup = target.closest(PopupRoleSelector);

    return popup !== null && row.contains(popup) && popup.closest(RootSelector) === ownerRoot;
}

function isOverlayOrTemplateNode(node: Node): boolean {
    return node instanceof Element
        && (node.tagName === "TEMPLATE" || node.classList.contains(ActionBarClass) || (node.matches(PopupRoleSelector) && !node.matches(RootSelector)));
}

function isPlainContentNode(node: Node): boolean {
    return !(node instanceof Element) || (!node.matches(RowStopCandidateSelector) && node.querySelector(RowStopCandidateSelector) === null);
}

function everyNode(nodes: ArrayLike<Node> | undefined, predicate: (node: Node) => boolean): boolean {
    if (nodes === undefined)
        return true;

    for (let i = 0; i < nodes.length; i++) {
        if (!predicate(nodes[i]))
            return false;
    }

    return true;
}

function someNode(nodes: ArrayLike<Node> | undefined, predicate: (node: Node) => boolean): boolean {
    if (nodes === undefined)
        return false;

    for (let i = 0; i < nodes.length; i++) {
        if (predicate(nodes[i]))
            return true;
    }

    return false;
}
