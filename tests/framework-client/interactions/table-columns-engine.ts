// A table's columns sized, hidden and ordered by the viewer: client-only state, laid over the authored order as a permutation.

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ColumnLimitsAttribute, DragHandleStartClass, HasSurfaceColorAttribute, ScrollXAlwaysClass, ScrollXAutoClass, SelectionAttribute, SurfaceFilledClass, SurfaceTintedClass, TableCaptionClass, TableCellClass, TableCellHiddenAttribute, TableCellLastAttribute, TableCellPinnedClass, TableClass, TableColumnAttribute, TableDraggingAttribute, TableDropAttribute, TableFixedAttribute, TableHeaderCellClass, TableHeaderCellPinnedClass, TableHiddenAttribute, TableHostClass, TableLastAttribute, TableReorderableClass, TableReorderingAttribute, TableResizerClass, TableRowClass, TableScrollbarAttribute, TableScrollClass as ScrollClass, TableSelectAllAttribute, TableUnpinnedAttribute, TreeNodeWrapperClass, writeAttribute } from "../addressing/dom-attributes.ts";
import { onTierChange } from "../rendering/responsive-tier.ts";
import { OnceWarner } from "../metadata/logger.ts";
import { listen, registerRuntimeCleanup, withoutRuntimeCleanup } from "../runtime/cleanup-scope.ts";
import { ClientStore } from "../state/client-store.ts";
import { observeComponents } from "./dom-mutations.ts";
import { isInert } from "./interactive-state.ts";
import { isPlainKey } from "./keyboard-shortcut.ts";
import { announceMoved } from "./live-announcer.ts";
import { bigStep, formatGridTracks, moveTableColumn, parseGridTrackLimits, parseGridTracks, zeroTracks } from "./grid-tracks.ts";
import type { GridTrack, GridTrackLimit } from "./grid-tracks.ts";
import { showPointerDragPicture } from "./drag-picture.ts";
import { PointerDrag, swallowReleaseClick } from "./pointer-drag.ts";
import { SwipeSlop } from "./swipe-follow.ts";
import { trackInnerPointer } from "./surface-press-engine.ts";
import { addsTableParts, captionHandle, changesHostRows, clearDropMarks, columnSizes, columnsInOrder, columnsOf, countPinnedTableColumns, hiddenByAuthor, isArrangementOf, leadsWithGrip, middleOf, OrderVariablePrefix, placesOf, readSidewaysEmptyViewport, readStickyRowHeights, readTablePinLayout, removesTable, scrollOfTable, setStyleProperty, stampColumnIndices, writeSidewaysEmptyViewport, writeStickyRowHeights, writeTablePinLayout } from "./table-column-layout.ts";
import type { Column, ColumnState, TablePinLayout } from "./table-column-layout.ts";

export { hiddenByAuthor, leadsWithGrip };

const ScrollSelector = `:scope > .${ScrollClass}`;
const ResizerSelector = `.${TableResizerClass}`;
const SpanningDetailSelector = `[role="gridcell"][aria-colspan]:not([${TableColumnAttribute}])`;
const HostSelector = `${ScrollSelector} > .${TableHostClass}`;

/** The authored track list (the renderer's variable) and the viewer's, which the stylesheet reads over it. */
const AuthoredVariable = "--ui-table-columns";
const SizedVariable = "--ui-table-sized-columns";

/** The column indices ui-table.less has rules for; a column past them is written on its own cells, which the boot patch cannot paint. */
const StyledColumns = 64;

/** The viewer's widths, hidden columns and order, and the boot patch that paints all three before the runtime runs. */
const ColumnsSlot = "columns";
const HiddenSlot = "hidden";
const OrderSlot = "order";
const LayoutSlot = "layout";

// Narrower than this and a column is a line; the authored floor wins when it is higher.
const MinimumWidth = 32;
const Step = 16;

/** The viewer's own word on a column, by key: hidden or shown, over whatever the author said. */
type HiddenChoices = Record<string, boolean>;

/** What a dragged column knows: where the press began, the places along the row a drop may take, and the one it would take now. */
type ReorderContext = {
    readonly table: HTMLElement;
    readonly cell: HTMLElement;
    readonly index: number;
    readonly origin: { readonly x: number; readonly y: number };
    readonly touch: boolean;
    readonly places: readonly Column[];
    /** The middle of each place's caption as the press found it, and the box scrolling the captions with how far it stood then. */
    readonly middles: readonly number[];
    readonly scroll: HTMLElement | null;
    readonly scrolledAt: number;
    readonly from: number;
    lifted: boolean;
    picture: { move(x: number, y: number): void; finish(): void } | null;
    target: number;
};

/** What a handle knows about its table when a gesture starts. */
type ResizeContext = {
    readonly table: HTMLElement;
    readonly index: number;
    /** The next column that is not hidden, which the handle's column trades width with. */
    readonly after: number;
    readonly tracks: readonly GridTrack[];
    readonly sizes: readonly number[];
    readonly limits: readonly GridTrackLimit[];
    readonly hidden: ReadonlySet<number>;
    /** The viewer's widths as the gesture found them, null for the authored: what Escape mid-drag puts back. */
    readonly before: GridTrack[] | null;
};

export type TableColumnsEngineOptions = {
    readonly root?: ParentNode;
};

/** A table's columns as a package reaches them: whether each is hidden, and the viewer's word on it. */
export type TableColumns = {
    isColumnHidden(table: Element, key: string): boolean;
    setColumnHidden(table: Element, key: string, hidden: boolean | null): void;
    columnOrder(table: Element): string[];
};

export class TableColumnsEngine {
    private readonly root: ParentNode;
    private readonly store = new ClientStore();
    private readonly restored = new WeakSet<Element>();
    // The widths in force, without the hidden columns' zeros: null for the authored ones.
    private readonly widths = new WeakMap<Element, GridTrack[] | null>();
    // The order in force, by key, without the columns that never move: null for the authored one.
    private readonly orders = new WeakMap<Element, string[] | null>();
    // The viewer's word on hidden columns, read from the store once per table and kept in step with every write to it.
    private readonly hiddenChoices = new WeakMap<Element, HiddenChoices>();
    // Each table's column state as last laid out, and the one last written onto the cells of its columns past the styled ones.
    private readonly columnStates = new WeakMap<Element, ColumnState>();
    private readonly stampedStates = new WeakMap<Element, string>();
    private readonly indexedStates = new WeakMap<Element, string>();
    private readonly classKeys = new WeakMap<Element, string>();
    private readonly resizes: ResizeObserver | null;
    private readonly resizeTargets = new WeakMap<Element, { readonly kind: "table" | "scroll" | "host"; readonly table: HTMLElement; readonly scroll: HTMLElement | null }>();
    private readonly tableResizeElements = new WeakMap<HTMLElement, readonly Element[]>();
    private readonly observedTables = new Set<HTMLElement>();
    private readonly warner = new OnceWarner();
    private readonly drag: PointerDrag<ResizeContext>;
    private readonly reorder: PointerDrag<ReorderContext>;

    public constructor(options: TableColumnsEngineOptions = {}) {
        this.root = options.root ?? document;
        this.resizes = typeof ResizeObserver === "function"
            ? withoutRuntimeCleanup(() => new ResizeObserver(entries => this.handleResizeEntries(entries)))
            : null;

        if (this.resizes !== null)
            registerRuntimeCleanup(() => this.disposeResizes());
        else if (typeof window !== "undefined")
            listen(window, "resize", () => this.handleWindowResizeFallback());

        this.drag = new PointerDrag<ResizeContext>({
            root: this.root,
            resolveHandle: target => target.closest<HTMLElement>(ResizerSelector),
            begin: handle => this.resolveContext(handle),
            coordinate: () => "clientX",
            move: (context, delta) => this.apply(context, delta),
            end: (_, context) => this.remember(context.table),
            cancel: (_, context) => this.putBack(context),
            takenBack: (_, context) => this.putBack(context)
        });

        this.reorder = new PointerDrag<ReorderContext>({
            root: this.root,
            resolveHandle: target => this.resolveCaption(target),
            begin: (handle, point, pointerType) => this.beginReorder(handle, point, pointerType === "touch"),
            coordinate: () => "clientX",
            move: (context, delta, point) => this.aimDrop(context, delta, point),
            end: (handle, context) => this.endReorder(handle, context),
            cancel: (handle, context) => this.cancelReorder(handle, context),
            takenBack: (handle, context) => this.cancelReorder(handle, context)
        });

        listen(this.root, "keydown", domEvent => this.handleKeyDown(domEvent as KeyboardEvent), true);
        listen(this.root, "dblclick", domEvent => this.handleDoubleClick(domEvent), true);

        // The edge overhangs the next caption and is its own caption's child: a package's caption wash stays off under it by this mark.
        // A spanning row detail stands on its own ground inside its row, so the row's hover wash stays off while the pointer is inside it.
        trackInnerPointer(this.root, ["hover", "press"], target => {
            const marked: Element[] = [];
            const caption = target.closest(ResizerSelector)?.parentElement ?? null;

            if (caption !== null)
                marked.push(caption);

            for (let detail = target.closest(SpanningDetailSelector); detail !== null; detail = detail.parentElement?.closest(SpanningDetailSelector) ?? null) {
                const row = detail.parentElement;

                if (row !== null && row.classList.contains(TableRowClass))
                    marked.push(row);
            }

            return marked;
        });

        // A column hidden below a tier comes and goes with the viewport; the stylesheet's own queries judge the same edges.
        onTierChange(() => this.layoutAll());

        this.restoreEach(this.root.querySelectorAll<HTMLElement>(`.${TableClass}`));

        // Rows arriving or leaving can start or end vertical overflow without resizing a fixed-height table under overlay scrollbars.
        // Registered before `addsTableParts` so overflow and sticky pin measurements share one clean layout pass ahead of `aria-colindex` writes.
        observeComponents(this.root, `.${TableClass}`, { childList: true, attributeFilter: ["class", "hidden"], relevant: changesHostRows }, tables => {
            this.markScrollbars(tables);
        });

        // A table arriving is restored; rows arriving bring cells past the styled columns to write; a cell's content brings neither.
        observeComponents(this.root, `.${TableClass}`, {
            childList: true,
            addedOnly: true,
            relevant: mutation => addsTableParts(mutation) || (this.observedTables.size > 0 && removesTable(mutation)),
            removed: () => this.pruneDisconnectedTables()
        }, tables => {
            const restored: HTMLElement[] = [];
            const pins: TablePinLayout[] = [];

            for (const table of tables) {
                if (this.restored.has(table)) {
                    restored.push(table);
                    const pin = this.readPin(table);

                    if (pin !== null)
                        pins.push(pin);
                }
            }

            for (const pin of pins)
                writeTablePinLayout(pin);

            for (const table of restored) {
                this.stampUnstyledColumns(table, true);
                this.indexColumns(table, true);
            }

            this.restoreEach(tables);
        });

        // The sideways-scroll mode decides how a content column is written; only layout-affecting classes on the table root trigger it
        // (ignoring `.ui-table--pinned` self-writes from `writeTablePinLayout` and transient state classes).
        observeComponents(this.root, `.${TableClass}`, { attributeFilter: ["class", SelectionAttribute], relevant: mutation => this.isRelevantTableAttribute(mutation) }, tables => {
            const changed: HTMLElement[] = [];

            for (const table of tables) {
                if (!this.restored.has(table))
                    continue;

                this.classKeys.set(table, tableLayoutClassKey(table));
                changed.push(table);
                this.layoutTracks(table);

                if (this.hasStoredLayout(table))
                    this.rememberBoot(table);
            }

            const pins: TablePinLayout[] = [];

            for (const table of changed) {
                const pin = this.readPin(table);

                if (pin !== null)
                    pins.push(pin);
            }

            for (const pin of pins)
                writeTablePinLayout(pin);

            this.markScrollbars(changed);
        });
    }

    private disposeResizes(): void {
        this.resizes?.disconnect();
        this.observedTables.clear();
    }

    private isRelevantTableAttribute(mutation: MutationRecord): boolean {
        if (!(mutation.target instanceof Element) || !mutation.target.classList.contains(TableClass))
            return false;

        if (mutation.attributeName !== "class")
            return true;

        if (!this.restored.has(mutation.target))
            return false;

        const nextKey = tableLayoutClassKey(mutation.target);

        if (this.classKeys.get(mutation.target) === nextKey)
            return false;

        this.classKeys.set(mutation.target, nextKey);
        return true;
    }

    private observeTableResizes(table: HTMLElement, scroll: HTMLElement | null, host: HTMLElement | null): void {
        if (this.observedTables.has(table))
            return;

        this.observedTables.add(table);

        const elements: Element[] = [table];

        this.observeResizeTarget(table, { kind: "table", table, scroll });

        if (scroll !== null) {
            elements.push(scroll);
            this.observeResizeTarget(scroll, { kind: "scroll", table, scroll });
        }

        if (host !== null) {
            elements.push(host);
            this.observeResizeTarget(host, { kind: "host", table, scroll });
        }

        this.tableResizeElements.set(table, elements);
    }

    private unobserveTable(table: HTMLElement): void {
        this.observedTables.delete(table);

        const elements = this.tableResizeElements.get(table);

        if (elements !== undefined) {
            this.tableResizeElements.delete(table);

            for (const element of elements) {
                this.resizeTargets.delete(element);
                this.resizes?.unobserve(element);
            }
        }
    }

    private pruneDisconnectedTables(): void {
        for (const table of [...this.observedTables]) {
            if (!table.isConnected)
                this.unobserveTable(table);
        }
    }

    private observeResizeTarget(element: Element, info: { readonly kind: "table" | "scroll" | "host"; readonly table: HTMLElement; readonly scroll: HTMLElement | null }): void {
        this.resizeTargets.set(element, info);
        this.resizes?.observe(element);
    }

    private handleResizeEntries(entries: readonly ResizeObserverEntry[]): void {
        const needPin = new Set<HTMLElement>();
        const needSticky = new Set<HTMLElement>();
        const needScrollbar = new Set<HTMLElement>();

        for (const entry of entries) {
            const target = entry.target;
            const info = this.resizeTargets.get(target);

            if (info === undefined) {
                this.resizes?.unobserve(target);
                continue;
            }

            if (!info.table.isConnected) {
                this.unobserveTable(info.table);
                continue;
            }

            if (!target.isConnected) {
                this.resizeTargets.delete(target);
                this.resizes?.unobserve(target);
                continue;
            }

            if (info.kind === "table") {
                needPin.add(info.table);
            }
            else if (info.kind === "scroll") {
                if (info.scroll !== null)
                    needSticky.add(info.scroll);

                needScrollbar.add(info.table);
            }
            else {
                needScrollbar.add(info.table);
            }
        }

        this.applyBatchedResizeLayout(needPin, needSticky, needScrollbar);
    }

    private handleWindowResizeFallback(): void {
        const needPin = new Set<HTMLElement>();
        const needSticky = new Set<HTMLElement>();
        const needScrollbar = new Set<HTMLElement>();

        for (const table of [...this.observedTables]) {
            if (!table.isConnected) {
                this.observedTables.delete(table);
                continue;
            }

            const scroll = scrollOfTable(table);

            needPin.add(table);
            needScrollbar.add(table);

            if (scroll !== null)
                needSticky.add(scroll);
        }

        this.applyBatchedResizeLayout(needPin, needSticky, needScrollbar);
    }

    /** Reads all geometry across resized tables first, then writes pin offsets, sticky heights and scrollbar marks without interleaved reflows. */
    private applyBatchedResizeLayout(needPin: ReadonlySet<HTMLElement>, needSticky: ReadonlySet<HTMLElement>, needScrollbar: ReadonlySet<HTMLElement>): void {
        const pins: TablePinLayout[] = [];

        for (const table of needPin) {
            const pin = this.readPin(table);

            if (pin !== null)
                pins.push(pin);
        }

        const stickies: { readonly scroll: HTMLElement; readonly heights: { readonly top: number; readonly bottom: number } }[] = [];

        for (const scroll of needSticky)
            stickies.push({ scroll, heights: readStickyRowHeights(scroll) });

        const scrollbars: { readonly table: HTMLElement; readonly overflows: boolean | null; readonly emptyViewport: { readonly placeholder: HTMLElement; readonly width: number } | null }[] = [];

        for (const table of needScrollbar) {
            const scroll = scrollOfTable(table);

            scrollbars.push({
                table,
                overflows: this.readsScrollbarOverflow(table),
                emptyViewport: readSidewaysEmptyViewport(table, scroll)
            });
        }

        for (const pin of pins)
            writeTablePinLayout(pin);

        for (const { scroll, heights } of stickies)
            writeStickyRowHeights(scroll, heights);

        for (const { table, overflows, emptyViewport } of scrollbars) {
            this.writeScrollbarMark(table, overflows);
            writeSidewaysEmptyViewport(emptyViewport);
        }
    }

    private restoreEach(tables: Iterable<HTMLElement>): void {
        const added: HTMLElement[] = [];

        for (const table of tables) {
            const firstRestore = !this.restored.has(table);

            if (!firstRestore && this.observedTables.has(table))
                continue;

            const scroll = table.querySelector<HTMLElement>(ScrollSelector);
            const host = table.querySelector<HTMLElement>(HostSelector);

            if (firstRestore) {
                this.restored.add(table);
                this.classKeys.set(table, tableLayoutClassKey(table));
                this.restore(table);
                this.layoutTracks(table);
                unfenceOuterRowWashes(table, scroll);
            }

            added.push(table);
            this.observeTableResizes(table, scroll, host);
        }

        const pins: TablePinLayout[] = [];

        for (const table of added) {
            const pin = this.readPin(table);

            if (pin !== null)
                pins.push(pin);
        }

        for (const pin of pins)
            writeTablePinLayout(pin);

        this.markScrollbars(added);
    }

    /** Reads the viewer's widths and order, if the table still has the columns they were kept for; anything else forgets them. */
    private restore(table: HTMLElement): void {
        const columns = this.columnsOf(table);
        const stored = this.store.read(table, ColumnsSlot);
        const parsed = stored === null ? null : parseGridTracks(stored);

        if (parsed !== null && parsed.length !== columns.length) {
            this.store.write(table, ColumnsSlot, null);
            this.store.writeBoot(table, LayoutSlot, null);
            this.widths.set(table, null);
        }
        else
            this.widths.set(table, parsed);

        const order = this.store.readJson<string[]>(table, OrderSlot);

        // An order kept for other columns says nothing about these: it is the whole set in one arrangement or it is nothing.
        if (order !== null && !isArrangementOf(order, columns)) {
            this.store.write(table, OrderSlot, null);
            this.orders.set(table, null);
            return;
        }

        this.orders.set(table, order);
    }

    /** Names on each root whether its vertical scroller overflows and pins any sideways empty placeholder, reading all scrollers before writing. */
    private markScrollbars(tables: Iterable<HTMLElement>): void {
        const list = [...tables];

        if (list.length === 0)
            return;

        const overflows = list.map(table => this.readsScrollbarOverflow(table));
        const emptyViewports = list.map(table => readSidewaysEmptyViewport(table, scrollOfTable(table)));

        for (let i = 0; i < list.length; i++) {
            this.writeScrollbarMark(list[i], overflows[i]);
            writeSidewaysEmptyViewport(emptyViewports[i]);
        }
    }

    private readsScrollbarOverflow(table: HTMLElement): boolean | null {
        const sideways = table.classList.contains(ScrollXAutoClass) || table.classList.contains(ScrollXAlwaysClass);
        const scroll = scrollOfTable(table);
        let scroller: HTMLElement | null = sideways ? scroll : null;

        if (!sideways && scroll !== null) {
            for (const child of scroll.children) {
                if (child instanceof HTMLElement && child.classList.contains(TableHostClass)) {
                    scroller = child;
                    break;
                }
            }
        }

        if (scroller === null)
            return null;

        // Overflow, not the host's box: once marked, the host keeps the gutter whether a scrollbar stands in it or not.
        const overflowY = getComputedStyle(scroller).overflowY;

        return overflowY === "scroll" || (overflowY === "auto" && scroller.scrollHeight > scroller.clientHeight);
    }

    private writeScrollbarMark(table: HTMLElement, overflows: boolean | null): void {
        if (overflows !== null && table.hasAttribute(TableScrollbarAttribute) !== overflows)
            table.toggleAttribute(TableScrollbarAttribute, overflows);
    }

    private layoutAll(): void {
        const tables = [...this.root.querySelectorAll<HTMLElement>(`.${TableClass}`)];

        for (const table of tables)
            this.layoutTracks(table);

        for (const table of tables)
            this.pin(table);
    }

    /** Writes the tracks in force, names hidden/last columns, and updates sticky pin offsets. */
    private layout(table: HTMLElement): void {
        this.layoutTracks(table);
        this.pin(table);
    }

    /** Writes the tracks in force and names on the root which columns are hidden, where each stands and which ends the row. */
    private layoutTracks(table: HTMLElement): void {
        const columns = this.columnsOf(table);
        const hidden = this.hiddenOf(table, columns);
        const places = this.placesOf(table, columns);
        const order = columnsInOrder(places);
        const widths = this.widths.get(table) ?? null;
        const arranged = places.some((place, index) => place !== index);
        // Scrolling sideways, a content column fits its content: `auto` leaves an ellipsis cell nothing, and the table never scrolls.
        const wide = table.classList.contains(ScrollXAutoClass) || table.classList.contains(ScrollXAlwaysClass);

        if (widths === null && hidden.size === 0 && !arranged && !wide)
            setStyleProperty(table, SizedVariable, null);
        else {
            const tracks = widths ?? this.authoredTracks(table);

            if (tracks !== null) {
                const sized = zeroTracks(tracks, hidden);

                setStyleProperty(table, SizedVariable, formatGridTracks(order.map(index => sized[index]), wide ? "minmax(max-content, auto)" : "auto"));
            }
        }

        for (let index = 0; index < places.length; index++)
            setStyleProperty(table, `${OrderVariablePrefix}${index}`, arranged ? String(places[index]) : null);

        const names = [...hidden].sort((a, b) => a - b).join(" ");

        writeAttribute(table, TableHiddenAttribute, names.length === 0 ? null : names);

        // The last place nothing hides — not the last header cell nor the last index once the viewer moved or hid a column.
        const last = [...order].reverse().find(index => !hidden.has(index));

        if (last === undefined)
            table.removeAttribute(TableLastAttribute);
        else if (table.getAttribute(TableLastAttribute) !== String(last))
            table.setAttribute(TableLastAttribute, String(last));

        this.columnStates.set(table, { places, hidden, last: last ?? -1 });
        this.stampUnstyledColumns(table, false);
        this.indexColumns(table, false);

        // A column the viewer may move is a control the keyboard reaches through the header's group, not the Tab order; one the table
        // already made a stop keeps what it has.
        if (table.classList.contains(TableReorderableClass)) {
            for (const column of columns) {
                if (!column.anchored && !column.cell.hasAttribute("tabindex"))
                    column.cell.setAttribute("tabindex", "-1");
            }
        }
    }

    /** Writes onto every cell of a column past the styled ones its place, and whether it is hidden or ends the row. */
    private stampUnstyledColumns(table: HTMLElement, rowsArrived: boolean): void {
        const state = this.columnStates.get(table);

        if (state === undefined || state.places.length <= StyledColumns)
            return;

        const signature = `${state.places.join(",")}|${[...state.hidden].join(",")}|${state.last}`;

        // A resize lays out on every pointer move; rows arriving were never written.
        if (!rowsArrived && this.stampedStates.get(table) === signature)
            return;

        this.stampedStates.set(table, signature);

        for (const cell of table.querySelectorAll<HTMLElement>(`[${TableColumnAttribute}]`)) {
            const index = Number(cell.getAttribute(TableColumnAttribute));

            // A nested table's cells are its own to write.
            if (!(index >= StyledColumns) || cell.closest(`.${TableClass}`) !== table)
                continue;

            cell.style.order = String(state.places[index] ?? index);
            cell.toggleAttribute(TableCellHiddenAttribute, state.hidden.has(index));
            cell.toggleAttribute(TableCellLastAttribute, index === state.last);
        }
    }

    /** Writes where each cell stands among the columns shown; rows arriving under the same layout are written alone. */
    private indexColumns(table: HTMLElement, rowsArrived: boolean): void {
        const state = this.columnStates.get(table);

        if (state === undefined)
            return;

        const signature = `${state.places.join(",")}|${[...state.hidden].join(",")}`;
        const same = this.indexedStates.get(table) === signature;

        if (same && !rowsArrived)
            return;

        this.indexedStates.set(table, signature);
        stampColumnIndices(table, columnsInOrder(state.places), state.hidden, same);
    }

    private columnsOf(table: HTMLElement): Column[] {
        return columnsOf(table);
    }

    private placesOf(table: HTMLElement, columns: readonly Column[]): number[] {
        return placesOf(columns, this.orders.get(table) ?? null);
    }

    /** The indices hidden now: the viewer's word where there is one, else the author's — hidden outright, or by a tier against the viewport's. */
    private hiddenOf(table: HTMLElement, columns: readonly Column[] = this.columnsOf(table)): Set<number> {
        const choices = this.choicesOf(table);
        const hidden = new Set<number>();

        for (const column of columns) {
            if (column.cell.hasAttribute(TableSelectAllAttribute)) {
                if (table.getAttribute(SelectionAttribute) !== "many")
                    hidden.add(column.index);

                continue;
            }

            if (choices[column.key] ?? hiddenByAuthor(column))
                hidden.add(column.index);
        }

        return hidden;
    }

    private choicesOf(table: HTMLElement): HiddenChoices {
        let choices = this.hiddenChoices.get(table);

        if (choices === undefined) {
            choices = this.store.readJson<HiddenChoices>(table, HiddenSlot) ?? {};
            this.hiddenChoices.set(table, choices);
        }

        return choices;
    }

    private authoredTracks(table: HTMLElement): GridTrack[] | null {
        const template = table.style.getPropertyValue(AuthoredVariable).trim();
        const parsed = template.length === 0 ? null : parseGridTracks(template);

        if (parsed === null)
            this.warner.warn(table, "the table's track list could not be read.", { template });

        return parsed;
    }

    /** Whether the column keyed `key` is hidden now, by the viewer's word or the author's. */
    public isColumnHidden(table: Element, key: string): boolean {
        if (!(table instanceof HTMLElement))
            return false;

        const columns = this.columnsOf(table);
        const column = columns.find(candidate => candidate.key === key);

        return column !== undefined && this.hiddenOf(table, columns).has(column.index);
    }

    /** Sets the viewer's word on a column — hidden, shown, or null for the author's — kept in the browser like the widths. */
    public setColumnHidden(table: Element, key: string, hidden: boolean | null): void {
        if (!(table instanceof HTMLElement))
            return;

        const choices = { ...this.choicesOf(table) };
        const column = this.columnsOf(table).find(candidate => candidate.key === key);

        // A word the author says anyway is not kept, so the column still gives way on a narrower screen.
        if (hidden === null || (column !== undefined && hidden === hiddenByAuthor(column)))
            delete choices[key];
        else
            choices[key] = hidden;

        this.hiddenChoices.set(table, choices);
        this.store.writeJson(table, HiddenSlot, Object.keys(choices).length === 0 ? null : choices);
        this.layout(table);
        this.rememberBoot(table);
    }

    /** Every column's key in the order the viewer sees, for a package's own chrome such as a chooser. */
    public columnOrder(table: Element): string[] {
        if (!(table instanceof HTMLElement))
            return [];

        const columns = this.columnsOf(table);
        const byIndex = new Map(columns.map(column => [column.index, column]));

        return columnsInOrder(this.placesOf(table, columns)).map(index => byIndex.get(index)?.key ?? "").filter(key => key.length > 0);
    }

    /** Reads sticky pin layout when the table has pinned columns; returns null to fast-skip unpinned tables. */
    private readPin(table: HTMLElement): TablePinLayout | null {
        if (countPinnedTableColumns(table) === 0 && !table.hasAttribute(TableUnpinnedAttribute))
            return null;

        return readTablePinLayout(table);
    }

    /** Writes where each pinned column after the first sticks: the laid-out widths before it, read after every change to them. */
    private pin(table: HTMLElement): void {
        const pin = this.readPin(table);

        if (pin !== null)
            writeTablePinLayout(pin);
    }

    private handleKeyDown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || !(domEvent.target instanceof Element))
            return;

        // Alt with an arrow moves the thing, as a row's or a node's does.
        if (domEvent.altKey && isPlainKey(domEvent, { alt: true }) && (domEvent.key === "ArrowLeft" || domEvent.key === "ArrowRight")) {
            this.stepColumn(domEvent, domEvent.key === "ArrowLeft" ? -1 : 1);
            return;
        }

        // The handle itself, or Shift with an arrow on its caption: the header's keyboard stands on the captions (table-header-group.ts).
        const own = domEvent.target.closest<HTMLElement>(ResizerSelector);
        const handle = own ?? (domEvent.shiftKey ? captionHandle(domEvent.target) : null);

        if (handle === null || this.drag.active || !isPlainKey(domEvent, { shift: own === null }))
            return;

        // The double-click's twin: Enter on the handle, and on its caption — whose Enter is its sort — Shift with Backspace, the sizing
        // chord's "take it back".
        if ((own !== null && domEvent.key === "Enter") || (own === null && domEvent.key === "Backspace")) {
            domEvent.preventDefault();
            this.reset(handle);
            return;
        }

        const page = domEvent.key === "PageUp" || domEvent.key === "PageDown";

        if (!page && domEvent.key !== "ArrowLeft" && domEvent.key !== "ArrowRight")
            return;

        const context = this.resolveContext(handle);

        if (context === null)
            return;

        // PageUp widens, as it raises a range's value.
        const size = page ? bigStep(Step, context.sizes.reduce((total, width) => total + width, 0)) : Step;

        domEvent.preventDefault();

        if (this.apply(context, domEvent.key === "ArrowRight" || domEvent.key === "PageUp" ? size : -size))
            this.remember(context.table);
    }

    /**
     * Alt and an arrow on a draggable caption moves its column one place, the keyboard staying on the caption; taken at the row's end
     * too, where it moves nothing, or Alt+Left would take the page back.
     */
    private stepColumn(domEvent: KeyboardEvent, step: number): void {
        const cell = domEvent.target instanceof Element ? this.resolveCaption(domEvent.target) : null;
        const table = cell?.closest<HTMLElement>(`.${TableClass}`) ?? null;

        if (cell === null || table === null || isInert(table) || this.reorder.active)
            return;

        const movable = this.movableColumns(table);
        const index = Number(cell.getAttribute(TableColumnAttribute));
        const from = movable.findIndex(column => column.index === index);
        const to = from + step;

        if (from < 0)
            return;

        domEvent.preventDefault();

        if (to < 0 || to >= movable.length)
            return;

        // A step to the right lands before the column after the one it passes, which is the end of the row when there is none.
        this.moveColumn(table, index, step < 0 ? movable[to].index : movable[to + 1]?.index ?? null);
        cell.focus({ preventScroll: true });

        // Where it stands among the columns shown, as a reader counts them across the row.
        const state = this.columnStates.get(table);

        if (state !== undefined) {
            const shown = columnsInOrder(state.places).filter(column => !state.hidden.has(column));

            announceMoved(shown.indexOf(index) + 1, shown.length);
        }
    }

    private handleDoubleClick(domEvent: Event): void {
        const handle = domEvent.target instanceof Element ? domEvent.target.closest<HTMLElement>(ResizerSelector) : null;

        if (handle !== null)
            this.reset(handle);
    }

    /** Puts the authored widths back and forgets the viewer's. */
    private reset(handle: HTMLElement): void {
        const table = handle.closest<HTMLElement>(`.${TableClass}`);

        if (table === null || isInert(table))
            return;

        this.widths.set(table, null);
        this.layout(table);
        this.remember(table);
    }

    /** Moves the boundary after the column `delta` pixels from where the gesture began, within both columns' bounds; answers whether anything moved. */
    private apply(context: ResizeContext, delta: number): boolean {
        const moved = moveTableColumn(context.tracks, context.sizes, context.index, context.after, context.limits, context.hidden, MinimumWidth, delta);

        if (moved === null)
            return false;

        this.widths.set(context.table, moved);
        this.layout(context.table);

        return true;
    }

    /** Escape mid-drag: the widths the drag found, nothing kept. */
    private putBack(context: ResizeContext): void {
        this.widths.set(context.table, context.before);
        this.layout(context.table);
    }

    /** Keeps the widths, and the boot patch that paints them and the hidden columns before the next page's first frame. */
    private remember(table: HTMLElement): void {
        const widths = this.widths.get(table) ?? null;

        this.store.write(table, ColumnsSlot, widths === null ? null : formatGridTracks(widths), null);
        this.rememberBoot(table);
    }

    private hasStoredLayout(table: HTMLElement): boolean {
        return (this.widths.get(table) ?? null) !== null || (this.orders.get(table) ?? null) !== null || Object.keys(this.choicesOf(table)).length > 0;
    }

    private rememberBoot(table: HTMLElement): void {
        const template = table.style.getPropertyValue(SizedVariable).trim();
        const hidden = table.getAttribute(TableHiddenAttribute);
        const styles: Record<string, string> = {};

        if (template.length > 0)
            styles[SizedVariable] = template;

        // The viewer's order is painted before the first frame too, or the row would draw twice.
        for (const name of table.style) {
            if (name.startsWith(OrderVariablePrefix))
                styles[name] = table.style.getPropertyValue(name);
        }

        if (Object.keys(styles).length === 0 && hidden === null) {
            this.store.writeBoot(table, LayoutSlot, null);
            return;
        }

        this.store.writeBoot(table, LayoutSlot, { styles, attributes: { [TableHiddenAttribute]: hidden, [TableLastAttribute]: table.getAttribute(TableLastAttribute) } });
    }

    /** Everything a gesture needs, read afresh: the widths in force, their laid-out sizes, the column the handle sizes and the visible one after it. */
    private resolveContext(handle: HTMLElement): ResizeContext | null {
        const table = handle.closest<HTMLElement>(`.${TableClass}`);

        if (table === null || isInert(table))
            return null;

        const before = this.widths.get(table) ?? null;
        const widths = before ?? this.authoredTracks(table);

        if (widths === null)
            return null;

        const limits = parseGridTrackLimits(table.getAttribute(ColumnLimitsAttribute));
        const columns = this.columnsOf(table);
        const places = this.placesOf(table, columns);
        const sizes = columnSizes(table, places).filter(size => Number.isFinite(size));
        const index = Number(handle.getAttribute(TableColumnAttribute));
        const hidden = this.hiddenOf(table, columns);
        const order = columnsInOrder(places);
        // The column the handle trades width with is the next one along the row as the viewer sees it, not the next index.
        let place = (places[index] ?? -1) + 1;

        while (place < order.length && hidden.has(order[place]))
            place++;

        const after = place < order.length ? order[place] : -1;

        // The last visible column's edge is the table's own; it has no neighbour to trade width with.
        if (!Number.isInteger(index) || index < 0 || after < 0 || sizes.length < widths.length) {
            this.warner.warn(table, "the handle's column could not be found in its table.", { index, tracks: widths.length, sizes: sizes.length });
            return null;
        }

        return { table, index, after, tracks: widths, sizes, limits, hidden, before };
    }

    /** The caption a press landed on, if its column is one the viewer may drag; not the handle at its edge. */
    private resolveCaption(target: Element): HTMLElement | null {
        const cell = target.closest<HTMLElement>(`.${TableHeaderCellClass}`);
        const table = cell?.closest<HTMLElement>(`.${TableClass}`) ?? null;

        if (cell === null || table === null || isInert(table) || !table.classList.contains(TableReorderableClass) || target.closest(ResizerSelector) !== null)
            return null;

        return cell.classList.contains(TableHeaderCellPinnedClass) || cell.hasAttribute(TableFixedAttribute) ? null : cell;
    }

    /** The places a drop may take and where the dragged column starts from. */
    private beginReorder(cell: HTMLElement, origin: { readonly x: number; readonly y: number }, touch: boolean): ReorderContext | null {
        const table = cell.closest<HTMLElement>(`.${TableClass}`);
        const index = Number(cell.getAttribute(TableColumnAttribute));

        if (table === null || !Number.isInteger(index))
            return null;

        const places = this.movableColumns(table);
        const from = places.findIndex(column => column.index === index);

        // One column that moves is a column with nowhere to go.
        if (from < 0 || places.length < 2)
            return null;

        // Measured once: a move compares the pointer with them rather than reading every caption's box again.
        const middles = places.map(middleOf);
        const scroll = table.querySelector<HTMLElement>(ScrollSelector);

        return { table, cell, index, origin, touch, places, middles, scroll, scrolledAt: scroll?.scrollLeft ?? 0, from, lifted: false, picture: null, target: from };
    }

    /** The columns the viewer may drag, in view and in the order they stand. */
    private movableColumns(table: HTMLElement): Column[] {
        const columns = this.columnsOf(table);
        const hidden = this.hiddenOf(table, columns);
        const byIndex = new Map(columns.map(column => [column.index, column]));
        const movable: Column[] = [];

        for (const index of columnsInOrder(this.placesOf(table, columns))) {
            const column = byIndex.get(index);

            if (column !== undefined && !column.anchored && !hidden.has(index))
                movable.push(column);
        }

        return movable;
    }

    /** Aims the drop by how many column middles the pointer has passed along the row, and marks the edge it would take. */
    private aimDrop(context: ReorderContext, delta: number, point: { readonly x: number; readonly y: number }): void {
        if (!context.lifted) {
            if (Math.abs(delta) < SwipeSlop)
                return;

            context.lifted = true;
            context.picture = showColumnPicture(context.cell, context.origin.x, context.origin.y, context.touch);
            context.table.setAttribute(TableReorderingAttribute, "");
            context.cell.setAttribute(TableDraggingAttribute, "");
        }

        context.picture?.move(point.x, point.y);

        // The captions scrolled sideways since the press stand that much further back.
        const at = context.origin.x + delta + ((context.scroll?.scrollLeft ?? 0) - context.scrolledAt);
        let passed = 0;

        while (passed < context.middles.length && at > context.middles[passed])
            passed++;

        const target = Math.min(Math.max(passed > context.from ? passed - 1 : passed, 0), context.places.length - 1);

        if (target === context.target)
            return;

        context.target = target;
        clearDropMarks(context.table);

        if (target === context.from)
            return;

        const rest = context.places.filter((_, place) => place !== context.from);
        const before = rest[context.target];

        if (before !== undefined)
            before.cell.setAttribute(TableDropAttribute, "before");
        else
            rest[rest.length - 1].cell.setAttribute(TableDropAttribute, "after");
    }

    private endReorder(cell: HTMLElement, context: ReorderContext): void {
        const lifted = context.lifted;

        this.cancelReorder(cell, context);

        // A drag that lifted a column is no press of the caption it ended over, which a grid would sort by — even when brought back home.
        if (lifted)
            swallowReleaseClick();

        if (!lifted || context.target === context.from)
            return;

        const rest = context.places.filter((_, place) => place !== context.from);

        this.moveColumn(context.table, context.index, rest[context.target]?.index ?? null);
    }

    private cancelReorder(cell: HTMLElement, context: ReorderContext): void {
        context.picture?.finish();
        context.picture = null;
        cell.removeAttribute(TableDraggingAttribute);
        context.table.removeAttribute(TableReorderingAttribute);
        clearDropMarks(context.table);
    }

    /** Puts the column before the one at `before`, or at the row's end, and keeps the whole order by key. */
    private moveColumn(table: HTMLElement, index: number, before: number | null): void {
        const columns = this.columnsOf(table);
        const byIndex = new Map(columns.map(column => [column.index, column]));
        const movable = columnsInOrder(this.placesOf(table, columns)).filter(place => byIndex.get(place)?.anchored === false);
        const from = movable.indexOf(index);

        if (from < 0)
            return;

        movable.splice(from, 1);

        const at = before === null ? -1 : movable.indexOf(before);

        movable.splice(at < 0 ? movable.length : at, 0, index);

        const arranged: string[] = [];
        let slot = 0;

        // Anchored columns go back into their authored places, so a stored order always reads as one.
        for (let place = 0; place < columns.length; place++) {
            const anchored = byIndex.get(place);

            arranged.push(anchored?.anchored === true ? anchored.key : byIndex.get(movable[slot++])?.key ?? "");
        }

        const authored = arranged.every((key, place) => key === byIndex.get(place)?.key);

        this.orders.set(table, authored ? null : arranged);
        this.store.write(table, OrderSlot, authored ? null : JSON.stringify(arranged));
        this.layout(table);
        this.rememberBoot(table);
    }
}

/** Lifts a compact floating pill carrying the column's caption words (or the header cell when untitled) in 2nd-degree surface ink. */
function tableLayoutClassKey(table: Element): string {
    return `${table.classList.contains(ScrollXAutoClass) ? 1 : 0}${table.classList.contains(ScrollXAlwaysClass) ? 1 : 0}${table.classList.contains(TableReorderableClass) ? 1 : 0}${table.classList.contains(DragHandleStartClass) ? 1 : 0}`;
}

function isOpaqueTableSurface(element: Element): boolean {
    return element.classList.contains(SurfaceFilledClass)
        || element.classList.contains(SurfaceTintedClass)
        || element.hasAttribute(HasSurfaceColorAttribute);
}

/**
 * Lets an enclosing cell or tree node pass `--ui-row-wash` and `--ui-row-cursor-wash` through to a nested transparent table so a sticky
 * sideways header paints the outer hovered/selected row wash without unfencing ordinary cells or `:has()` rules.
 */
function unfenceOuterRowWashes(table: HTMLElement, scroll: HTMLElement | null): void {
    if (scroll !== null && isOpaqueTableSurface(scroll))
        return;

    if (table.parentElement?.classList.contains(TableCellPinnedClass) === true) {
        setStyleProperty(table, "--ui-row-wash", "inherit");
        setStyleProperty(table, "--ui-row-cursor-wash", "inherit");
    }

    for (let current = table.parentElement; current !== null; current = current.parentElement) {
        if (isOpaqueTableSurface(current) || current.classList.contains(ScrollClass))
            return;

        if (current.hasAttribute("aria-colspan") && !current.hasAttribute(TableColumnAttribute))
            return;

        const isUnpinnedCell = current.classList.contains(TableCellClass) && !current.classList.contains(TableCellPinnedClass);
        const isPinnedCellChild = current.parentElement?.classList.contains(TableCellPinnedClass) === true;
        const isTreeNodeSlot = current.classList.contains(TreeNodeWrapperClass);

        if (isUnpinnedCell || isPinnedCellChild || isTreeNodeSlot) {
            setStyleProperty(current, "--ui-row-wash", "inherit");
            setStyleProperty(current, "--ui-row-cursor-wash", "inherit");
        }
    }
}

function showColumnPicture(cell: HTMLElement, clientX: number, clientY: number, touch: boolean): { move(x: number, y: number): void; finish(): void } | null {
    const caption = cell.querySelector<HTMLElement>(`.${TableCaptionClass}`);
    const source = caption !== null && (caption.textContent?.trim().length ?? 0) > 0 ? caption : cell;
    const previousColor = source.style.color;

    try {
        source.style.color = "var(--ui-color-on-surface)";
        return showPointerDragPicture(cell, clientX, clientY, source, touch);
    }
    finally {
        source.style.color = previousColor;
    }
}
