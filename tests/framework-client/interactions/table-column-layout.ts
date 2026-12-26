// Where a table's columns stand and which are hidden, as the columns engine (table-columns-engine.ts) writes it on the table's root —
// read here by whatever walks the columns as the viewer sees them, the keyboard's cell cursor (row-cursor.ts), with no engine to ask —
// and said to a screen reader on the cells, whose tree follows the markup rather than the stylesheet's order.

// `.ts` on the value import: `node --test` loads this module as it is.
import { DragHandleStartClass, DragKindAttribute, EmptyPlaceholderAttribute, RowsDraggableAttribute, RowsDragHandleAttribute, ScrollXAlwaysClass, ScrollXAutoClass, TableClass, TableColumnAttribute, TableColumnKeyAttribute, TableDropAttribute, TableFixedAttribute, TableHeaderCellClass, TableHeaderCellPinnedClass, TableHeaderClass, TableHiddenAttribute, TableHideBelowAttribute, TableHostClass, TablePinnedClass, TableResizerClass, TableRowClass, TableScrollClass as ScrollClass, TableStartsHiddenAttribute, TableUnpinnedAttribute, writeAttribute } from "../addressing/dom-attributes.ts";
import { currentResponsiveTier, responsiveTiers } from "../rendering/responsive-tier.ts";
import type { ResponsiveTier } from "../rendering/responsive-tier.ts";
import { pinOffsets } from "./grid-tracks.ts";

/** Where the viewer put each column, one variable per column, which the stylesheet hands its cells as `order`. */
export const OrderVariablePrefix = "--ui-table-order-";

const ScrollSelector = `:scope > .${ScrollClass}`;
const ResizerSelector = `.${TableResizerClass}`;
const HeaderCellSelector = `${ScrollSelector} > .${TableHeaderClass} > .${TableHeaderCellClass}`;
const TablePartSelector = `.${TableClass}, .${TableRowClass}, [${TableColumnAttribute}]`;
const StickyTopVariable = "--ui-table-sticky-top";
const StickyBottomVariable = "--ui-table-sticky-bottom";
const ViewportWidthVariable = "--ui-table-viewport-width";
const EmptyPlaceholderSelector = `:scope > [${EmptyPlaceholderAttribute}]`;
const PinVariablePrefix = "--ui-table-pin-";
const PinEdgeVariable = "--ui-table-pin-edge";
// Past 56 % of the scroll box, sticky columns crowd out the scrolling data columns on narrow viewports.
const MaxPinnedViewportShare = 0.56;

/** Where the columns stand, which are hidden and which ends the row, as the last layout left them. */
export type ColumnState = {
    readonly places: readonly number[];
    readonly hidden: ReadonlySet<number>;
    readonly last: number;
};

/** One column as the header describes it. */
export type Column = {
    readonly index: number;
    readonly key: string;
    readonly hideBelow: ResponsiveTier | null;
    /** The author starts the column hidden at every width. */
    readonly startsHidden: boolean;
    /** A pinned column and one the control owns keep the places they were written in: no drag moves them, and none is dropped among them. */
    readonly anchored: boolean;
    readonly cell: HTMLElement;
};

/** A table's columns as its layout stands: where an authored index stands along the row, and whether it is hidden. */
export type ColumnLayout = {
    place(index: number): number;
    isHidden(index: number): boolean;
};

/** The table's column layout as it stands now, read once for a walk over its cells. */
export function readColumnLayout(table: Element): ColumnLayout {
    const hidden = new Set((table.getAttribute(TableHiddenAttribute) ?? "").split(" ").filter(name => name.length > 0));
    const style = table instanceof HTMLElement ? table.style : null;

    return {
        place: index => {
            const written = style?.getPropertyValue(`${OrderVariablePrefix}${index}`).trim() ?? "";

            return written.length === 0 ? index : Number(written);
        },
        isHidden: index => hidden.has(String(index))
    };
}

/** A column's cells — its caption and every row's, not a caption's resizer — and a cell spanning its row (a grid's detail). */
const ColumnCellSelector = `[${TableColumnAttribute}]:not(.${TableResizerClass})`;
const SpanningCellSelector = `.${TableRowClass} > [aria-colspan]:not([${TableColumnAttribute}])`;

/**
 * Writes each cell's place among the columns shown (`aria-colindex`, the authored indices in `order` as they stand along the row) and
 * their count on the table (`aria-colcount`), so a moved column announces where it stands; a hidden column's cells carry none, and a
 * cell spanning its row stands first and spans them all. `unwrittenOnly`: the cells that carry no place yet, rows arriving.
 */
export function stampColumnIndices(table: Element, order: readonly number[], hidden: ReadonlySet<number>, unwrittenOnly: boolean): void {
    const positions = new Map<number, string>();

    for (const index of order) {
        if (!hidden.has(index))
            positions.set(index, String(positions.size + 1));
    }

    const count = String(positions.size);
    const unwritten = unwrittenOnly ? ":not([aria-colindex])" : "";

    writeAttribute(table, "aria-colcount", count);

    for (const cell of table.querySelectorAll(`${ColumnCellSelector}${unwritten}, ${SpanningCellSelector}${unwritten}`)) {
        // A nested table's cells are its own to write.
        if (cell.closest(`.${TableClass}`) !== table)
            continue;

        if (!cell.hasAttribute(TableColumnAttribute)) {
            writeAttribute(cell, "aria-colindex", "1");
            writeAttribute(cell, "aria-colspan", count);
            continue;
        }

        const position = positions.get(Number(cell.getAttribute(TableColumnAttribute)));

        if (position === undefined)
            cell.removeAttribute("aria-colindex");
        else
            writeAttribute(cell, "aria-colindex", position);
    }
}

/** The columns as the header describes them: index, key, where the author hides each, and whether it ever moves. */
export function columnsOf(table: HTMLElement): Column[] {
    const columns: Column[] = [];

    for (const cell of table.querySelectorAll<HTMLElement>(HeaderCellSelector)) {
        const index = Number(cell.getAttribute(TableColumnAttribute));
        const tier = cell.getAttribute(TableHideBelowAttribute);
        const anchored = cell.classList.contains(TableHeaderCellPinnedClass) || cell.hasAttribute(TableFixedAttribute);

        if (Number.isInteger(index))
            columns.push({ index, key: cell.getAttribute(TableColumnKeyAttribute) ?? String(index), hideBelow: isTier(tier) ? tier : null, startsHidden: cell.hasAttribute(TableStartsHiddenAttribute), anchored, cell });
    }

    return columns;
}

/** Where each column stands, by authored index: anchored ones keep theirs, the rest fill the gaps in the viewer's order. */
export function placesOf(columns: readonly Column[], order: readonly string[] | null): number[] {
    const places: number[] = [];

    for (const column of columns)
        places[column.index] = column.index;

    if (order === null)
        return places;

    const byKey = new Map(columns.map(column => [column.key, column]));
    const free = columns.filter(column => !column.anchored).map(column => column.index);
    let slot = 0;

    for (const key of order) {
        const column = byKey.get(key);

        if (column !== undefined && !column.anchored)
            places[column.index] = free[slot++];
    }

    return places;
}

/** Direct-child walk for `.ui-table__scroll`, avoiding `:scope >` subtree scans across all rendered rows. */
export function scrollOfTable(table: Element): HTMLElement | null {
    for (const child of table.children) {
        if (child instanceof HTMLElement && child.classList.contains(ScrollClass))
            return child;
    }

    return null;
}

/** Counts `.ui-table__header-cell--pinned` in `O(columns)` without walking row subtrees. */
export function countPinnedTableColumns(table: Element): number {
    return countPinnedHeadersInScroll(scrollOfTable(table));
}

function countPinnedHeadersInScroll(scroll: Element | null): number {
    if (scroll === null)
        return 0;

    for (const child of scroll.children) {
        if (!child.classList.contains(TableHeaderClass))
            continue;

        let count = 0;

        for (const cell of child.children) {
            if (cell.classList.contains(TableHeaderCellPinnedClass))
                count++;
        }

        return count;
    }

    return 0;
}

export type TablePinLayout = {
    readonly table: HTMLElement;
    readonly scroll: HTMLElement | null;
    readonly pinned: number;
    readonly unpinned: boolean;
    readonly pinnedWidth: number;
    readonly offsets: readonly number[];
};

/** Reads sticky column widths and scrollport width without mutating attributes or styles. */
export function readTablePinLayout(table: HTMLElement): TablePinLayout {
    const scroll = scrollOfTable(table);
    const pinned = countPinnedHeadersInScroll(scroll);

    if (pinned === 0)
        return { table, scroll, pinned: 0, unpinned: false, pinnedWidth: 0, offsets: [] };

    const sizes = trackSizes(table);
    const available = scroll?.clientWidth ?? 0;
    let pinnedWidth = 0;

    for (let i = 0; i < pinned; i++) {
        const width = sizes[i];

        if (Number.isFinite(width))
            pinnedWidth += width;
    }

    const unpinned = available > 0 && pinnedWidth > available * MaxPinnedViewportShare;
    const offsets = pinned < 2 ? [] : pinOffsets(sizes, pinned);

    return { table, scroll, pinned, unpinned, pinnedWidth, offsets };
}

/** Writes sticky pin attributes and CSS custom properties computed by `readTablePinLayout`. */
export function writeTablePinLayout(layout: TablePinLayout): void {
    const { table, scroll, pinned, unpinned, pinnedWidth, offsets } = layout;

    if (pinned === 0) {
        if (table.hasAttribute(TableUnpinnedAttribute))
            table.removeAttribute(TableUnpinnedAttribute);

        if (scroll !== null)
            setStyleProperty(scroll, PinEdgeVariable, null);

        return;
    }

    if (table.hasAttribute(TableUnpinnedAttribute) !== unpinned)
        table.toggleAttribute(TableUnpinnedAttribute, unpinned);

    if (table.classList.contains(TablePinnedClass) !== !unpinned)
        table.classList.toggle(TablePinnedClass, !unpinned);

    if (scroll !== null)
        setStyleProperty(scroll, PinEdgeVariable, !unpinned && pinnedWidth > 0 ? `${pinnedWidth}px` : null);

    for (let i = 1; i < offsets.length; i++)
        setStyleProperty(table, `${PinVariablePrefix}${i}`, `${offsets[i]}px`);
}

/** Writes where each pinned column after the first sticks, and unpins sticky columns when they exceed the narrow viewport share. */
export function pinTableColumns(table: HTMLElement): void {
    writeTablePinLayout(readTablePinLayout(table));
}

/** Writes or clears an inline CSS property only when its value changes, avoiding redundant subtree style invalidation. */
export function setStyleProperty(element: HTMLElement, name: string, value: string | null): void {
    const current = element.style.getPropertyValue(name);

    if (value === null || value.length === 0) {
        if (current.length > 0)
            element.style.removeProperty(name);

        return;
    }

    if (current !== value)
        element.style.setProperty(name, value);
}

/**
 * The laid-out width of every column's track, read off the box that carries them — in the order they are laid out, which is the
 * viewer's; a start grip's track, which is no column's, left out.
 */
function trackSizes(table: HTMLElement): number[] {
    const scroll = table.querySelector<HTMLElement>(ScrollSelector);
    const sizes = scroll === null ? [] : getComputedStyle(scroll).gridTemplateColumns.split(" ").map(parseFloat);

    return leadsWithGrip(table) ? sizes.slice(1) : sizes;
}

/** The same widths by the column they belong to, which is what every reckoning here is in. */
export function columnSizes(table: HTMLElement, places: readonly number[]): number[] {
    const laid = trackSizes(table);

    return places.map(place => laid[place]);
}

/**
 * Reads the height of the table's own rows above its rows' host (the header) and below it (a package's footer), which stick over the
 * rows in a box scrolling both ways.
 */
export function readStickyRowHeights(scroll: HTMLElement): { readonly top: number; readonly bottom: number } {
    let top = 0;
    let bottom = 0;
    let passed = false;

    for (const child of scroll.children) {
        if (child.matches(`.${TableHostClass}`))
            passed = true;
        else if (!(child instanceof HTMLElement) || child.getAttribute("role") !== "row")
            continue;
        else if (passed)
            bottom += child.offsetHeight;
        else
            top += child.offsetHeight;
    }

    return { top, bottom };
}

/** Writes the measured sticky header/footer padding onto `.ui-table__scroll` (`inherits: false` in `properties.less`). */
export function writeStickyRowHeights(scroll: HTMLElement, heights: { readonly top: number; readonly bottom: number }): void {
    setStyleProperty(scroll, StickyTopVariable, `${heights.top}px`);
    setStyleProperty(scroll, StickyBottomVariable, `${heights.bottom}px`);
}

/** Reads the empty placeholder and visible scrollport width of a sideways-scrolling table, or null when no placeholder is present. */
export function readSidewaysEmptyViewport(table: HTMLElement, scroll: HTMLElement | null): { readonly placeholder: HTMLElement; readonly width: number } | null {
    if (scroll === null)
        return null;

    const host = scroll.querySelector<HTMLElement>(`:scope > .${TableHostClass}`);
    const placeholder = host?.querySelector<HTMLElement>(EmptyPlaceholderSelector) ?? null;

    if (placeholder === null)
        return null;

    const sideways = table.classList.contains(ScrollXAutoClass) || table.classList.contains(ScrollXAlwaysClass);

    return { placeholder, width: sideways ? scroll.clientWidth : 0 };
}

/** Pins a sideways table's empty placeholder to the visible scrollport width (`inherits: false` in `properties.less`). */
export function writeSidewaysEmptyViewport(viewport: { readonly placeholder: HTMLElement; readonly width: number } | null): void {
    if (viewport === null)
        return;

    setStyleProperty(viewport.placeholder, ViewportWidthVariable, viewport.width > 0 ? `${viewport.width}px` : null);
}

/** The resize handle of the caption a key landed on, where it shows; null for a key elsewhere or a column that does not size. */
export function captionHandle(target: Element): HTMLElement | null {
    const handle = target.matches(`.${TableHeaderCellClass}`) ? target.querySelector<HTMLElement>(`:scope > ${ResizerSelector}`) : null;

    return handle !== null && handle.getClientRects().length > 0 ? handle : null;
}

/** Whether the rows' grips stand in a track before the columns' (`DragHandle` at the start, shown): a track no column owns. */
export function leadsWithGrip(table: Element): boolean {
    return (table.hasAttribute(RowsDraggableAttribute) || table.hasAttribute(DragKindAttribute))
        && table.hasAttribute(RowsDragHandleAttribute)
        && table.classList.contains(DragHandleStartClass);
}

/** Whether a record brought a table, a row or a cell: what the columns are laid out over, as opposed to what a cell shows. */
export function addsTableParts(mutation: MutationRecord): boolean {
    for (const node of mutation.addedNodes) {
        if (node instanceof Element && (node.matches(TablePartSelector) || node.querySelector(TablePartSelector) !== null))
            return true;
    }

    return false;
}

/** Whether a record took a table (or an ancestor holding one) off the page. */
export function removesTable(mutation: MutationRecord): boolean {
    for (const node of mutation.removedNodes) {
        if (node instanceof Element && (node.matches(`.${TableClass}`) || node.querySelector(`.${TableClass}`) !== null))
            return true;
    }

    return false;
}

/** Whether a record added or removed a row of a table's host, or changed whether one is shown. */
export function changesHostRows(mutation: MutationRecord): boolean {
    const target = mutation.type === "childList" ? mutation.target : mutation.target.parentElement;

    return target instanceof Element && target.classList.contains(TableHostClass);
}

/** The authored index standing at each place along the row, read off the places every column holds. */
export function columnsInOrder(places: readonly number[]): number[] {
    const order: number[] = [];

    for (let index = 0; index < places.length; index++)
        order[places[index]] = index;

    return order;
}

/** Whether a stored order is these columns in some arrangement: every key once, and no other. */
export function isArrangementOf(order: readonly string[], columns: readonly Column[]): boolean {
    if (order.length !== columns.length)
        return false;

    const keys = new Set(columns.map(column => column.key));

    return order.every(key => keys.delete(key)) && keys.size === 0;
}

/** The middle of a column's header cell, which a drop is measured against. */
export function middleOf(column: Column): number {
    const rect = column.cell.getBoundingClientRect();

    return rect.left + rect.width / 2;
}

export function clearDropMarks(table: HTMLElement): void {
    for (const marked of table.querySelectorAll(`[${TableDropAttribute}]`))
        marked.removeAttribute(TableDropAttribute);
}

/** Whether the author hides the column in the viewport as it is now: at every width, or below its tier. */
export function hiddenByAuthor(column: Pick<Column, "startsHidden" | "hideBelow">): boolean {
    return column.startsHidden || (column.hideBelow !== null && responsiveTiers.indexOf(currentResponsiveTier()) < responsiveTiers.indexOf(column.hideBelow));
}

function isTier(value: string | null): value is ResponsiveTier {
    return value !== null && (responsiveTiers as readonly string[]).includes(value);
}
