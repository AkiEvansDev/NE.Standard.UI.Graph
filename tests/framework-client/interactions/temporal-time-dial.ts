// The scrolling time columns, period-end switcher and popup footer of `DateInput`, `TimeInput` and `DateTimeInput`.
// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { TemporalCellAttribute, TemporalCentredAttribute, TemporalInputClass, TemporalInputTimeCellClass, TemporalInputTimeColumnClass, TemporalUnitAttribute } from "../addressing/dom-attributes.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { pad } from "../rendering/temporal-format.ts";
import { isSheet } from "./anchored-popup.ts";
import { focusAsLastInput, focusByPointer } from "./popup-focus.ts";
import { isRovingCandidate, resolveRovingTarget } from "./roving-focus.ts";
import { resolveRowTarget } from "./row-cursor.ts";
import { element, navButton, readCalendarOffer, setCalendarDisabled } from "./temporal-calendar.ts";
import type { CalendarState } from "./temporal-calendar.ts";
import { hourLabel, isDayOffered, isMomentNowOffered, isRange, isTimeCellDisabled, isTwelveHour, readCulturePack, readFormat, readMode, readStep, stepFor, toCanonical, unitValue } from "./temporal-dom.ts";
import type { TimeStep, TimeUnit } from "./temporal-dom.ts";

/** Every unit at once, one scrolling column each, scrolled to what is chosen; `end` where the clock sets a period's end. */
export function renderTimePane(picker: HTMLElement, state: CalendarState, value: Date | null, end: boolean): HTMLElement {
    const step = readStep(picker);
    const pane = element("div", `${TemporalInputClass}__time`);
    const columns = element("div", `${TemporalInputClass}__time-columns`);

    if (isRange(picker) && readMode(picker) === "date-time")
        pane.append(renderPeriodEnds(state));

    for (const unit of timeUnits(step))
        columns.append(renderTimeColumn(picker, unit, stepFor(step, unit), value, end));

    pane.append(columns);

    return pane;
}

function timeUnits(step: TimeStep): TimeUnit[] {
    if (step.unit === "second")
        return ["hour", "minute", "second"];

    return step.unit === "hour" ? ["hour"] : ["hour", "minute"];
}

function renderTimeColumn(picker: HTMLElement, unit: TimeUnit, increment: number, value: Date | null, end: boolean): HTMLElement {
    const column = element("div", TemporalInputTimeColumnClass);

    column.setAttribute(TemporalUnitAttribute, unit);
    column.setAttribute("role", "listbox");
    column.setAttribute("aria-label", clientStrings.text(unit === "hour" ? "ui.picker.hours" : unit === "minute" ? "ui.picker.minutes" : "ui.picker.seconds"));

    const count = unit === "hour" ? 24 : 60;
    const current = value === null ? null : unitValue(value, unit);
    // The hours are counted as the field's format counts them; a cell's value stays the hour of the day.
    const twelveHour = unit === "hour" && isTwelveHour(readFormat(picker));
    const culture = readCulturePack(picker);
    let roving: HTMLButtonElement | null = null;

    for (let candidate = 0; candidate < count; candidate += increment) {
        const cell = element("button", TemporalInputTimeCellClass);

        cell.type = "button";
        cell.tabIndex = -1;
        cell.textContent = unit === "hour" ? hourLabel(candidate, twelveHour, culture) : pad(candidate);
        cell.setAttribute(TemporalCellAttribute, String(candidate));
        // A column is a list of readings with one chosen, the keyboard moving between them: its entries are options, each saying
        // whether it is the chosen one, as a button with `aria-selected` could not.
        cell.setAttribute("role", "option");
        cell.setAttribute("aria-selected", candidate === current ? "true" : "false");

        if (candidate === current)
            cell.classList.add(`${TemporalInputTimeCellClass}--selected`);

        if (isTimeCellDisabled(picker, unit, candidate, value, end))
            setCalendarDisabled(cell, true);
        else if (roving === null || candidate === current)
            roving = cell;

        column.append(cell);
    }

    // One tab stop per column, on what that column has chosen.
    if (roving !== null)
        roving.tabIndex = 0;

    return column;
}

/** "Start" and "End": which end of a period the clock columns edit (on a date-time popup or a phone's time sheet). */
export function renderPeriodEnds(state: CalendarState): HTMLElement {
    const endActive = state.activeEnd === "end";
    const ends = element("div", `${TemporalInputClass}__period-ends`);
    const startButton = navButton("end:start", clientStrings.text("ui.picker.start"));
    const endButton = navButton("end:end", clientStrings.text("ui.picker.end"));

    startButton.setAttribute("aria-pressed", endActive ? "false" : "true");
    endButton.setAttribute("aria-pressed", endActive ? "true" : "false");
    startButton.classList.toggle(`${TemporalInputClass}__nav--selected`, !endActive);
    endButton.classList.toggle(`${TemporalInputClass}__nav--selected`, endActive);
    ends.append(startButton, endButton);

    return ends;
}

/** Runs the clock to the calendar's remaining height when side by side; stacked on a phone sheet, the sheet's dial rows size it. */
export function fitTimeColumns(popup: HTMLElement): void {
    const calendar = popup.querySelector<HTMLElement>(`.${TemporalInputClass}__calendar`);
    const columns = popup.querySelector<HTMLElement>(`.${TemporalInputClass}__time-columns`);

    if (columns === null)
        return;

    if (isSheet(popup) || calendar === null || !(calendar.clientHeight > 0)) {
        columns.style.removeProperty("max-height");
        return;
    }

    const ends = popup.querySelector<HTMLElement>(`.${TemporalInputClass}__time > .${TemporalInputClass}__period-ends`);
    const reserved = ends !== null && ends.offsetHeight > 0 ? ends.offsetHeight + 4 : 0;

    columns.style.maxHeight = `${Math.max(0, calendar.clientHeight - reserved)}px`;
}

/** Pads each column so any reading can reach the middle, then scrolls the chosen one there. */
export function centreTimeColumns(root: ParentNode): void {
    for (const column of root.querySelectorAll<HTMLElement>(`.${TemporalInputTimeColumnClass}`)) {
        const selected = column.querySelector<HTMLElement>(`.${TemporalInputTimeCellClass}--selected`) ?? column.firstElementChild;

        if (!(selected instanceof HTMLElement))
            continue;

        const padding = Math.max(0, (column.clientHeight - selected.getBoundingClientRect().height) / 2);

        column.style.paddingTop = `${padding}px`;
        column.style.paddingBottom = `${padding}px`;

        centreCell(column, selected);
        column.setAttribute(TemporalCentredAttribute, String(column.scrollTop));
    }
}

/** One cell brought to the middle of its column, measured against the column's own box rather than offsetTop. */
function centreCell(column: HTMLElement, cell: HTMLElement): void {
    const box = cell.getBoundingClientRect();

    column.scrollTop += box.top - column.getBoundingClientRect().top - ((column.clientHeight - box.height) / 2);
}

/** The reading a column has brought to its middle. */
export function centredTimeCell(column: HTMLElement): HTMLElement | null {
    const middle = column.getBoundingClientRect().top + (column.clientHeight / 2);
    let closest: HTMLElement | null = null;
    let distance = Number.POSITIVE_INFINITY;

    for (const cell of column.querySelectorAll<HTMLElement>(`.${TemporalInputTimeCellClass}`)) {
        const box = cell.getBoundingClientRect();
        const offset = Math.abs(box.top + (box.height / 2) - middle);

        if (offset < distance) {
            distance = offset;
            closest = cell;
        }
    }

    return closest;
}

/** Which clock column holds focus, read before a rebuild throws its cells away. */
export function activeTimeUnit(surface: HTMLElement): string | null {
    const active = document.activeElement;

    if (!(active instanceof HTMLElement) || !surface.contains(active) || !active.classList.contains(TemporalInputTimeCellClass))
        return null;

    return active.closest<HTMLElement>(`.${TemporalInputTimeColumnClass}`)?.getAttribute(TemporalUnitAttribute) ?? null;
}

export function restoreTimeFocus(popup: HTMLElement, unit: string | null): void {
    if (unit === null)
        return;

    const column = popup.querySelector<HTMLElement>(`.${TemporalInputTimeColumnClass}[${TemporalUnitAttribute}="${unit}"]`);
    const cell = column?.querySelector<HTMLElement>(`.${TemporalInputTimeCellClass}--selected`) ?? null;

    if (cell !== null)
        focusAsLastInput(cell);
}

export function renderFooter(root: HTMLElement, state: CalendarState): HTMLElement {
    const mode = readMode(root);
    const footer = element("div", `${TemporalInputClass}__popup-footer`);
    const now = navButton("now", clientStrings.text(mode === "date" ? "ui.picker.today" : "ui.picker.now"));

    setCalendarDisabled(now, !isNowOffered(root, state));
    footer.append(now);
    footer.append(navButton("clear", clientStrings.text("ui.picker.clear")));

    // No choice closes the popup, so every picker has a way to say it is finished.
    footer.append(navButton("done", clientStrings.text("ui.picker.done")));

    return footer;
}

export function isNowOffered(root: HTMLElement, state: CalendarState): boolean {
    return readMode(root) === "date"
        ? isDayOffered(readCalendarOffer(root, state), toCanonical(new Date(), "date"))
        : isMomentNowOffered(root, state.choosingEnd || ((readMode(root) === "time" || readMode(root) === "date-time") && isRange(root) && state.activeEnd === "end"));
}

/** The dial's cell under the pointer takes the keyboard's while a dial cell holds the focus, as a day does in the grid. */
export function followPointerInDial(cell: HTMLElement): void {
    const active = document.activeElement;

    if (active instanceof HTMLElement && active.classList.contains(TemporalInputTimeCellClass))
        focusByPointer(cell);
}

/** Roving focus inside the clock: up and down move within a column, a page key a column's height, left and right move between them. */
export function applyTimeColumnKey(domEvent: KeyboardEvent): void {
    const cell = domEvent.target as HTMLElement;
    const column = cell.closest<HTMLElement>(`.${TemporalInputTimeColumnClass}`);

    if (column === null)
        return;

    const next = domEvent.key === "ArrowLeft" || domEvent.key === "ArrowRight"
        ? siblingColumnCell(column, domEvent.key === "ArrowRight" ? 1 : -1)
        : columnCell(column, cell, domEvent.key);

    if (next === null)
        return;

    domEvent.preventDefault();

    // Focused without scrolling, then brought into its own column by hand, so the page cannot move.
    next.focus({ preventScroll: true });
    scrollCellIntoColumn(next);
}

// No wrap: a column of hours has a top and a bottom.
function columnCell(column: HTMLElement, cell: HTMLElement, key: string): HTMLElement | null {
    const cells = [...column.querySelectorAll<HTMLElement>(`.${TemporalInputTimeCellClass}`)];

    // Page Down and Page Up step a list's page (`resolveRowTarget`), the cells out of bounds not counted; held at the column's ends,
    // where the cursor stays on its cell, the key still spent, so the popup does not scroll instead.
    if (key === "PageUp" || key === "PageDown")
        return resolveRowTarget(key, cells.filter(isRovingCandidate), cell, "vertical") ?? cell;

    return resolveRovingTarget({ key, items: cells, current: cell, axis: "vertical", loop: false });
}

function siblingColumnCell(column: HTMLElement, offset: number): HTMLElement | null {
    const columns = [...column.parentElement?.querySelectorAll<HTMLElement>(`.${TemporalInputTimeColumnClass}`) ?? []];
    const target = columns[columns.indexOf(column) + offset];

    if (target === undefined)
        return null;

    return target.querySelector<HTMLElement>(`.${TemporalInputTimeCellClass}--selected`)
        ?? target.querySelector<HTMLElement>(`.${TemporalInputTimeCellClass}:not([aria-disabled="true"])`);
}

// Brought to the middle rather than merely into view: the middle is where the column reads. Parked there as the engine's own centring
// is, so the scroll's settle chooses nothing: the arrows move the keyboard, as in the day grid, and Enter or Space presses the reading.
function scrollCellIntoColumn(cell: HTMLElement): void {
    const column = cell.closest<HTMLElement>(`.${TemporalInputTimeColumnClass}`);

    if (column === null)
        return;

    centreCell(column, cell);
    column.setAttribute(TemporalCentredAttribute, String(column.scrollTop));
}
