// The three-level scrollable calendar (`days`, `months`, `years`) shared by a date/date-time input's popup and an in-place
// `CalendarComponent`. The engine that drives both surfaces is `temporal-picker-engine.ts`; the clock columns live in `temporal-time-dial.ts`.

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { TemporalBufferAttribute, TemporalCentredAttribute, TemporalDayAttribute, TemporalFirstDayAttribute, TemporalInputCalendarScrollClass, TemporalInputClass, TemporalInputDayClass, TemporalInputMonthClass, TemporalInputYearClass, TemporalNavAttribute } from "../addressing/dom-attributes.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { localDate, pad } from "../rendering/temporal-format.ts";
import type { TemporalCulturePack } from "../rendering/temporal-format.ts";
import { focusAsLastInput } from "./popup-focus.ts";
import { applyRovingTabIndex } from "./roving-focus.ts";
import { clampToRange, defaultMoment, isDayOffered, isRange, parseCanonical, readDayOffer, readPeriodDistance, readValue, readValueOf, toCanonical, writeValueOf } from "./temporal-dom.ts";
import type { DayOffer } from "./temporal-dom.ts";
import { chooseDay as choosePeriodDay, isChosenPeriodSpanning, isWithinChosenPeriod, isWithinPeriod, startOfDay, withTime } from "./temporal-range.ts";
import type { Period, PeriodChoice, PeriodEnd } from "./temporal-range.ts";

const DayColumns = 7;
const VisibleDayRows = 6;
const VisibleDayCount = DayColumns * VisibleDayRows;
const BufferDayRows = 6;

// Both the month and decade grids lay out four columns across four visible rows, filling the exact height of the day pane.
const GridColumns = 4;
const VisibleGridRows = 4;
const VisibleGridCount = GridColumns * VisibleGridRows;
const BufferGridRows = 3;

const MinCalendarYear = 1;
const MaxCalendarYear = 9999;

/** How far an arrow walks past the days the grid disables before it gives up and stays: a year of steps. */
const OfferSearchSteps = 366;

export type CalendarPane = "days" | "months" | "years";

export type CalendarState = {
    /** The active month whose name, year or decade the header reads, apart from the value so paging chooses nothing. */
    view: Date;
    /** Top visible row's start in each pane's continuous tape: a week's first day, a 4-month tertile (`Jan`/`May`/`Sep`), a 4-year row (`y ≡ 2 mod 4`). */
    topWeek: Date;
    topMonth: Date;
    topYear: number;
    pane: CalendarPane;

    focusedDay: Date | null;
    focusedMonth: Date | null;
    focusedYear: number | null;

    /** Which end of a period the clock edits; a single value is always its start. */
    activeEnd: PeriodEnd;
    /** The day under the pointer while an end is being chosen, for the span drawn ahead of the click. */
    hoverDay: Date | null;
    /** Whether the next press on the calendar sets the period's end rather than starting from its start. */
    choosingEnd: boolean;
    /** Remembers the end's time of day across a two-click range re-pick after the first click clears `EndValue`. */
    endTime: Date | null;
};

/** A grid's browsing state as it starts: on the month of its value, or of today held inside its bounds. */
export function createCalendarState(root: HTMLElement): CalendarState {
    const value = readValue(root);
    const month = startOfMonth(value ?? clampToRange(root, new Date()));

    return {
        view: month,
        topWeek: startOfGrid(month, readFirstDay(root)),
        topMonth: localDate(month.getFullYear(), 0, 1),
        topYear: yearRowStart(decadeStartOf(month.getFullYear())),
        pane: "days",
        focusedDay: value,
        focusedMonth: month,
        focusedYear: month.getFullYear(),
        activeEnd: "start",
        hoverDay: null,
        choosingEnd: false,
        endTime: isRange(root) ? readValueOf(root, true) : null
    };
}

/** Aligns every pane's visible top row and roving anchors onto `month`'s opening page. */
export function anchorCalendarToMonth(root: HTMLElement, state: CalendarState, month: Date): void {
    const start = startOfMonth(month);

    state.view = start;
    state.topWeek = startOfGrid(start, readFirstDay(root));
    state.topMonth = localDate(start.getFullYear(), 0, 1);
    state.topYear = yearRowStart(decadeStartOf(start.getFullYear()));
    state.focusedMonth = start;
    state.focusedYear = start.getFullYear();
}

/** The Win11-style header (title flush-left, vertical previous/next buttons flush-right) and the active scrollable pane. */
export function renderCalendar(root: HTMLElement, state: CalendarState, culture: TemporalCulturePack, value: Date | null): HTMLElement {
    const calendar = element("div", `${TemporalInputClass}__calendar`);
    const header = element("div", `${TemporalInputClass}__calendar-header`);
    const offer = readCalendarOffer(root, state);

    const label = navButton("pane", headerTitle(state, culture));
    label.classList.add(`${TemporalInputClass}__calendar-label`);
    setCalendarDisabled(label, state.pane === "years");

    const previous = navButton("previous", "", headerArrowLabel(state.pane, false));
    setCalendarDisabled(previous, turnedView(offer, state, -1) === null);

    const next = navButton("next", "", headerArrowLabel(state.pane, true));
    setCalendarDisabled(next, turnedView(offer, state, 1) === null);

    header.append(label, previous, next);
    calendar.append(header);

    if (state.pane === "days")
        calendar.append(renderDayPane(root, state, culture, value, offer));
    else if (state.pane === "months")
        calendar.append(renderMonthPane(state, culture, offer));
    else
        calendar.append(renderYearPane(state, offer));

    return calendar;
}

function headerTitle(state: CalendarState, culture: TemporalCulturePack): string {
    if (state.pane === "days")
        return `${culture.monthNames[state.view.getMonth()]} ${state.view.getFullYear()}`;

    if (state.pane === "months")
        return String(state.view.getFullYear());

    const decade = decadeStartOf(state.view.getFullYear());

    return `${decade}–${Math.min(MaxCalendarYear, decade + 9)}`;
}

function headerArrowLabel(pane: CalendarPane, next: boolean): string {
    if (pane === "days")
        return clientStrings.text(next ? "ui.picker.month.next" : "ui.picker.month.previous");

    if (pane === "months")
        return clientStrings.text(next ? "ui.picker.year.next" : "ui.picker.year.previous");

    return clientStrings.text(next ? "ui.picker.decade.next" : "ui.picker.decade.previous");
}

/**
 * The days a press may choose now: the root's offer, less the days too near a period's start while the press sets its end, and while
 * it sets the start the days too near Max for any end to fit.
 */
export function readCalendarOffer(root: HTMLElement, state: CalendarState): DayOffer {
    const choosingEnd = isRange(root) && state.choosingEnd;

    return readDayOffer(root, choosingEnd ? readValueOf(root, false) : null, isRange(root) && !choosingEnd);
}

/**
 * The view a header arrow lands on — the adjacent month, year, or decade — held inside Min/Max; null where the whole target period
 * lies outside them, so no page past the bounds is reached.
 */
function turnedView(offer: DayOffer, state: CalendarState, direction: number): Date | null {
    if (state.pane === "years") {
        const decade = decadeStartOf(state.view.getFullYear()) + (direction * 10);

        if (!isDecadeWithinBounds(offer, decade))
            return null;

        const targetYear = Math.min(MaxCalendarYear, Math.max(MinCalendarYear, decade + (state.view.getFullYear() % 10)));

        return clampMonth(offer, localDate(targetYear, state.view.getMonth(), 1));
    }

    const months = state.pane === "months";
    const targetYear = state.view.getFullYear() + (direction * (months ? 1 : 0));

    if (months && (targetYear < MinCalendarYear || targetYear > MaxCalendarYear))
        return null;

    const target = addMonths(state.view, direction * (months ? 12 : 1));

    if (target.getFullYear() < MinCalendarYear || target.getFullYear() > MaxCalendarYear)
        return null;

    return isWithinBounds(offer, periodKey(target, months ? 4 : 7)) ? clampMonth(offer, target) : null;
}

function isDecadeWithinBounds(offer: DayOffer, decadeStart: number): boolean {
    const end = Math.min(MaxCalendarYear, decadeStart + 9);
    const start = Math.max(MinCalendarYear, decadeStart);

    if (start > MaxCalendarYear || end < MinCalendarYear || start > end)
        return false;

    const minYear = offer.min === null ? null : Number(offer.min.slice(0, 4));
    const maxYear = offer.max === null ? null : Number(offer.max.slice(0, 4));

    return (minYear === null || end >= minYear) && (maxYear === null || start <= maxYear);
}

/** A month (`yyyy-MM`) or a year (`yyyy`) as text, which orders as they do and as the bounds' days do. */
function periodKey(value: Date, length: number): string {
    return toCanonical(value, "date").slice(0, length);
}

function yearKey(year: number): string {
    return String(year).padStart(4, "0");
}

/** Whether any day of a month or a year, by its key, lies inside Min/Max. */
function isWithinBounds(offer: DayOffer, key: string): boolean {
    return (offer.min === null || key >= offer.min.slice(0, key.length))
        && (offer.max === null || key <= offer.max.slice(0, key.length));
}

/** A month held inside Min/Max: before the first bound's month it is that month, past the last it is the last's. */
function clampMonth(offer: DayOffer, month: Date): Date {
    const clampedYear = Math.min(MaxCalendarYear, Math.max(MinCalendarYear, month.getFullYear()));
    const safeMonth = clampedYear === month.getFullYear() ? month : localDate(clampedYear, month.getMonth(), 1);
    const key = periodKey(safeMonth, 7);
    const bound = offer.min !== null && key < offer.min.slice(0, 7) ? offer.min : offer.max !== null && key > offer.max.slice(0, 7) ? offer.max : null;
    const day = bound === null ? null : parseCanonical(bound, "date");

    return day === null ? safeMonth : startOfMonth(day);
}

function renderDayPane(root: HTMLElement, state: CalendarState, culture: TemporalCulturePack, value: Date | null, offer: DayOffer): HTMLElement {
    const firstDay = readFirstDay(root);
    const weekdays = element("div", `${TemporalInputClass}__weekdays`);

    for (let offset = 0; offset < DayColumns; offset++) {
        const weekday = element("span", `${TemporalInputClass}__weekday`);
        weekday.textContent = culture.abbreviatedDayNames[(firstDay + offset) % DayColumns];
        weekdays.append(weekday);
    }

    const bounds = dayWeekBounds(offer, firstDay);
    const topWeek = clampDate(state.topWeek, bounds.min, bounds.max);
    state.topWeek = topWeek;

    const firstWeek = clampDate(addDays(topWeek, -BufferDayRows * DayColumns), bounds.min, bounds.max);
    const lastTopWeek = clampDate(addDays(topWeek, BufferDayRows * DayColumns), bounds.min, bounds.max);
    const totalWeeks = Math.round((startOfDay(lastTopWeek).getTime() - startOfDay(firstWeek).getTime()) / 86_400_000 / DayColumns) + VisibleDayRows;
    const visibleOffset = Math.round((startOfDay(topWeek).getTime() - startOfDay(firstWeek).getTime()) / 86_400_000);

    const grid = element("div", `${TemporalInputClass}__days`);
    const today = startOfDay(new Date());
    const range = isRange(root);
    const periodStart = range ? readValueOf(root, false) : value;
    const periodEnd = range ? readValueOf(root, true) : null;
    const spans = range && isChosenPeriodSpanning({ start: periodStart, end: periodEnd });
    const totalCells = totalWeeks * DayColumns;

    for (let index = 0; index < totalCells; index++) {
        const day = addDays(firstWeek, index);
        const canonical = toCanonical(day, "date");
        const cell = element("button", TemporalInputDayClass);
        const buffered = index < visibleOffset || index >= visibleOffset + VisibleDayCount;

        cell.type = "button";
        cell.tabIndex = -1;
        cell.textContent = String(day.getDate());
        cell.setAttribute(TemporalDayAttribute, canonical);

        if (buffered) {
            cell.setAttribute(TemporalBufferAttribute, "");
            cell.setAttribute("aria-hidden", "true");
        }

        if (day.getMonth() !== state.view.getMonth() || day.getFullYear() !== state.view.getFullYear())
            cell.classList.add(`${TemporalInputDayClass}--outside`);

        if (isSameDay(day, today)) {
            cell.classList.add(`${TemporalInputDayClass}--today`);
            cell.setAttribute("aria-current", "date");
        }

        if (offer.marked.has(canonical))
            cell.classList.add(`${TemporalInputDayClass}--marked`);

        const isStart = periodStart !== null && isSameDay(day, periodStart);
        const isEnd = periodEnd !== null && isSameDay(day, periodEnd);

        // The days are buttons, so a chosen one says so as a toggle does — `aria-selected` belongs to an option or a grid cell, and a
        // reader passes it over on a button. A period's ends name which they are; the days between follow from the two.
        cell.setAttribute("aria-pressed", isStart || isEnd ? "true" : "false");

        if (isStart || isEnd)
            cell.classList.add(`${TemporalInputDayClass}--selected`);

        if (spans && isStart)
            cell.classList.add(`${TemporalInputDayClass}--period-start`);

        if (spans && isEnd)
            cell.classList.add(`${TemporalInputDayClass}--period-end`);

        if (range && (isStart || isEnd))
            cell.setAttribute("aria-description", clientStrings.text(isStart ? "ui.picker.start" : "ui.picker.end"));

        if (isWithinChosenPeriod(day, { start: periodStart, end: periodEnd }))
            cell.classList.add(`${TemporalInputDayClass}--within`);

        if (!isDayOffered(offer, canonical) || day.getFullYear() < MinCalendarYear || day.getFullYear() > MaxCalendarYear)
            setCalendarDisabled(cell, true);

        grid.append(cell);
    }

    const scroll = element("div", TemporalInputCalendarScrollClass);
    scroll.append(grid);

    const pane = element("div", `${TemporalInputClass}__calendar-pane`);
    pane.append(weekdays, scroll);

    return pane;
}

function renderMonthPane(state: CalendarState, culture: TemporalCulturePack, offer: DayOffer): HTMLElement {
    const bounds = monthRowBounds(offer);
    const topMonth = clampDate(monthRowStart(state.topMonth), bounds.min, bounds.max);
    state.topMonth = topMonth;

    const firstMonth = clampDate(addMonths(topMonth, -BufferGridRows * GridColumns), bounds.min, bounds.max);
    const lastTopMonth = clampDate(addMonths(topMonth, BufferGridRows * GridColumns), bounds.min, bounds.max);
    const totalMonths = monthDiff(firstMonth, lastTopMonth) + VisibleGridCount;
    const visibleOffset = monthDiff(firstMonth, topMonth);
    const activeYear = state.view.getFullYear();
    const activeMonth = state.view.getMonth();

    const grid = element("div", `${TemporalInputClass}__months`);

    for (let index = 0; index < totalMonths; index++) {
        const current = addMonths(firstMonth, index);
        const year = current.getFullYear();
        const month = current.getMonth();
        const key = `${yearKey(year)}-${pad(month + 1)}`;
        const cell = element("button", TemporalInputMonthClass);
        const buffered = index < visibleOffset || index >= visibleOffset + VisibleGridCount;

        cell.type = "button";
        cell.tabIndex = -1;
        cell.textContent = culture.abbreviatedMonthNames[month];
        cell.setAttribute(TemporalNavAttribute, `month:${key}`);

        if (buffered) {
            cell.setAttribute(TemporalBufferAttribute, "");
            cell.setAttribute("aria-hidden", "true");
        }

        if (year !== activeYear)
            cell.classList.add(`${TemporalInputMonthClass}--outside`);

        if (year === activeYear && month === activeMonth) {
            cell.classList.add(`${TemporalInputMonthClass}--selected`);
            cell.setAttribute("aria-current", "true");
        }

        if (year < MinCalendarYear || year > MaxCalendarYear || !isWithinBounds(offer, key))
            setCalendarDisabled(cell, true);

        grid.append(cell);
    }

    const scroll = element("div", TemporalInputCalendarScrollClass);
    scroll.append(grid);

    const pane = element("div", `${TemporalInputClass}__calendar-pane`);
    pane.append(scroll);

    return pane;
}

function renderYearPane(state: CalendarState, offer: DayOffer): HTMLElement {
    const bounds = yearRowBounds(offer);
    const topYear = Math.min(bounds.max, Math.max(bounds.min, yearRowStart(state.topYear)));
    state.topYear = topYear;

    const firstYear = Math.min(bounds.max, Math.max(bounds.min, topYear - (BufferGridRows * GridColumns)));
    const lastTopYear = Math.min(bounds.max, Math.max(bounds.min, topYear + (BufferGridRows * GridColumns)));
    const totalYears = (lastTopYear - firstYear) + VisibleGridCount;
    const visibleOffset = topYear - firstYear;
    const activeYear = state.view.getFullYear();
    const decadeStart = decadeStartOf(activeYear);
    const decadeEnd = decadeStart + 9;

    const grid = element("div", `${TemporalInputClass}__years`);

    for (let index = 0; index < totalYears; index++) {
        const year = firstYear + index;
        const cell = element("button", TemporalInputYearClass);
        const buffered = index < visibleOffset || index >= visibleOffset + VisibleGridCount;
        const validYear = year >= MinCalendarYear && year <= MaxCalendarYear;

        cell.type = "button";
        cell.tabIndex = -1;
        cell.textContent = validYear ? String(year) : "";
        cell.setAttribute(TemporalNavAttribute, `year:${year}`);

        if (buffered) {
            cell.setAttribute(TemporalBufferAttribute, "");
            cell.setAttribute("aria-hidden", "true");
        }

        if (year < decadeStart || year > decadeEnd)
            cell.classList.add(`${TemporalInputYearClass}--outside`);

        if (year === activeYear) {
            cell.classList.add(`${TemporalInputYearClass}--selected`);
            cell.setAttribute("aria-current", "true");
        }

        if (!validYear || !isWithinBounds(offer, yearKey(year)))
            setCalendarDisabled(cell, true);

        grid.append(cell);
    }

    const scroll = element("div", TemporalInputCalendarScrollClass);
    scroll.append(grid);

    const pane = element("div", `${TemporalInputClass}__calendar-pane`);
    pane.append(scroll);

    return pane;
}

/** Parks the active calendar scroll container on the first non-buffer row so both buffer halves sit off-screen without scroll jitter. */
export function parkCalendarScroll(surface: ParentNode): void {
    const scroll = surface.querySelector<HTMLElement>(`.${TemporalInputCalendarScrollClass}`);

    if (scroll === null || !(scroll.clientHeight > 0))
        return;

    const cells = [...(scroll.firstElementChild?.children ?? [])] as HTMLElement[];
    const firstCell = cells[0] ?? null;
    const firstVisible = cells.find(cell => !cell.hasAttribute(TemporalBufferAttribute)) ?? null;

    if (firstCell === null || firstVisible === null)
        return;

    scroll.scrollTop = Math.max(0, firstVisible.getBoundingClientRect().top - firstCell.getBoundingClientRect().top);
    scroll.setAttribute(TemporalCentredAttribute, String(scroll.scrollTop));
}

/** Reads how many rows a native touch/trackpad scroll moved past the parked anchor; 0 when already parked. */
export function readScrolledCalendarRows(scroll: HTMLElement, pane: CalendarPane): number {
    if (!(scroll.clientHeight > 0))
        return 0;

    const parked = Number(scroll.getAttribute(TemporalCentredAttribute));

    if (Number.isFinite(parked) && Math.abs(scroll.scrollTop - parked) <= 1)
        return 0;

    const columns = pane === "days" ? DayColumns : GridColumns;
    const cells = scroll.firstElementChild?.children;

    if (cells === undefined || cells.length <= columns)
        return 0;

    const first = cells[0] as HTMLElement;
    const nextRow = cells[columns] as HTMLElement;
    const pitch = nextRow.getBoundingClientRect().top - first.getBoundingClientRect().top;

    if (!(pitch > 0))
        return 0;

    const origin = Number.isFinite(parked) ? parked : 0;

    return Math.round((scroll.scrollTop - origin) / pitch);
}

/** Steps the active pane's visible window by `rows` rows (`±1` per wheel notch), updating the header's month/year/decade; false at a bound. */
export function stepCalendarRows(root: HTMLElement, state: CalendarState, rows: number): boolean {
    if (rows === 0)
        return false;

    const offer = readDayOffer(root);

    if (state.pane === "days") {
        const firstDay = readFirstDay(root);
        const bounds = dayWeekBounds(offer, firstDay);
        const nextTop = clampDate(addDays(state.topWeek, rows * DayColumns), bounds.min, bounds.max);

        if (isSameDay(nextTop, state.topWeek))
            return false;

        state.topWeek = nextTop;
        state.view = clampMonth(offer, dominantMonthInWindow(nextTop));

        if (state.focusedDay !== null)
            state.focusedDay = keepDayInWindow(readCalendarOffer(root, state), state.focusedDay, nextTop);

        return true;
    }

    if (state.pane === "months") {
        const bounds = monthRowBounds(offer);
        const nextTop = clampDate(addMonths(monthRowStart(state.topMonth), rows * GridColumns), bounds.min, bounds.max);

        if (monthDiff(state.topMonth, nextTop) === 0)
            return false;

        state.topMonth = nextTop;

        const year = dominantYearInMonths(nextTop);
        state.view = clampMonth(offer, localDate(year, state.view.getMonth(), 1));
        state.focusedMonth = keepMonthInWindow(offer, state.focusedMonth ?? state.view, nextTop);

        return true;
    }

    const bounds = yearRowBounds(offer);
    const nextTop = Math.min(bounds.max, Math.max(bounds.min, yearRowStart(state.topYear) + (rows * GridColumns)));

    if (nextTop === state.topYear)
        return false;

    state.topYear = nextTop;

    const decade = dominantDecadeInYears(nextTop);
    const targetYear = Math.min(MaxCalendarYear, Math.max(MinCalendarYear, decade + (state.view.getFullYear() % 10)));
    state.view = clampMonth(offer, localDate(targetYear, state.view.getMonth(), 1));
    state.focusedYear = keepYearInWindow(offer, state.focusedYear ?? state.view.getFullYear(), nextTop);

    return true;
}

function dominantMonthInWindow(topWeek: Date): Date {
    const counts = new Map<string, { readonly month: Date; count: number }>();

    for (let offset = 0; offset < VisibleDayCount; offset++) {
        const day = addDays(topWeek, offset);
        const key = `${day.getFullYear()}-${day.getMonth()}`;
        const entry = counts.get(key);

        if (entry === undefined)
            counts.set(key, { month: localDate(day.getFullYear(), day.getMonth(), 1), count: 1 });
        else
            entry.count++;
    }

    // Row 2's middle day breaks an exact 21/21 February split deterministically.
    let best = startOfMonth(addDays(topWeek, 17));
    let bestCount = -1;

    for (const entry of counts.values()) {
        if (entry.count > bestCount) {
            best = entry.month;
            bestCount = entry.count;
        }
    }

    return best;
}

function dominantYearInMonths(topMonth: Date): number {
    // Jan row -> 12 in Y, 4 in Y+1 (Y); May row -> 8 in Y, 8 in Y+1 (row 1 is Sep Y -> Y); Sep row -> 4 in Y, 12 in Y+1 (Y+1).
    return addMonths(topMonth, 7).getFullYear();
}

function dominantDecadeInYears(topYear: number): number {
    const counts = new Map<number, number>();

    for (let offset = 0; offset < VisibleGridCount; offset++) {
        const decade = decadeStartOf(topYear + offset);
        counts.set(decade, (counts.get(decade) ?? 0) + 1);
    }

    let best = decadeStartOf(topYear + 7);
    let bestCount = -1;

    for (const [decade, count] of counts) {
        if (count > bestCount) {
            best = decade;
            bestCount = count;
        }
    }

    return best;
}

function keepDayInWindow(offer: DayOffer, day: Date, topWeek: Date): Date {
    const end = addDays(topWeek, VisibleDayCount - 1);
    let next = day;

    while (startOfDay(next).getTime() < startOfDay(topWeek).getTime())
        next = addDays(next, DayColumns);

    while (startOfDay(next).getTime() > startOfDay(end).getTime())
        next = addDays(next, -DayColumns);

    return clampDay(offer, next);
}

function keepMonthInWindow(offer: DayOffer, month: Date, topMonth: Date): Date {
    let next = startOfMonth(month);
    const end = addMonths(topMonth, VisibleGridCount - 1);

    while (monthDiff(topMonth, next) < 0)
        next = addMonths(next, GridColumns);

    while (monthDiff(end, next) > 0)
        next = addMonths(next, -GridColumns);

    return clampMonth(offer, next);
}

function keepYearInWindow(offer: DayOffer, year: number, topYear: number): number {
    let next = year;

    while (next < topYear)
        next += GridColumns;

    while (next > topYear + VisibleGridCount - 1)
        next -= GridColumns;

    return clampYear(offer, next);
}

/**
 * Pages the grid or switches its pane, which chooses nothing: browsing state stays apart from the value. False for an action that belongs
 * to the popup's footer.
 */
export function navigateCalendar(root: HTMLElement, state: CalendarState, action: string): boolean {
    const offer = readDayOffer(root);

    if (action.startsWith("year:")) {
        const year = Number(action.slice("year:".length));

        if (Number.isInteger(year) && year >= MinCalendarYear && year <= MaxCalendarYear && isWithinBounds(offer, yearKey(year))) {
            const preferredMonth = (state.focusedMonth ?? state.view).getMonth();
            const target = clampMonth(offer, localDate(year, preferredMonth, 1));

            state.view = target;
            state.topMonth = localDate(year, 0, 1);
            state.focusedMonth = target;
            state.focusedYear = year;
            state.pane = "months";
        }

        return true;
    }

    if (action.startsWith("month:")) {
        const raw = action.slice("month:".length);
        const month = raw.includes("-")
            ? parseCanonical(`${raw}-01`, "date")
            : localDate(state.view.getFullYear(), Number(raw), 1);

        if (month !== null && isWithinBounds(offer, periodKey(month, 7))) {
            const start = startOfMonth(month);

            state.view = start;
            state.topWeek = startOfGrid(start, readFirstDay(root));
            state.focusedMonth = start;
            state.focusedYear = start.getFullYear();
            state.pane = "days";
            // The days open on the day the keyboard was on, in the month chosen: not the first day on offer.
            state.focusedDay = clampDay(readCalendarOffer(root, state), sameDayIn(start, state.focusedDay ?? readValue(root) ?? clampToRange(root, new Date())));
        }

        return true;
    }

    switch (action) {
        case "previous":
        case "next": {
            const target = turnedView(offer, state, action === "next" ? 1 : -1);

            if (target !== null) {
                state.view = target;

                if (state.pane === "days") {
                    state.topWeek = startOfGrid(target, readFirstDay(root));
                } else if (state.pane === "months") {
                    state.topMonth = localDate(target.getFullYear(), 0, 1);
                    state.focusedMonth = target;
                } else {
                    state.topYear = yearRowStart(decadeStartOf(target.getFullYear()));
                    state.focusedYear = target.getFullYear();
                }
            }

            return true;
        }
        case "pane":
            if (state.pane === "days") {
                state.pane = "months";
                state.topMonth = localDate(state.view.getFullYear(), 0, 1);
                state.focusedMonth = startOfMonth(state.view);
                return true;
            }

            if (state.pane === "months") {
                state.pane = "years";
                state.topYear = yearRowStart(decadeStartOf(state.view.getFullYear()));
                state.focusedYear = state.view.getFullYear();
                return true;
            }

            return false;
        case "end:start": {
            state.activeEnd = "start";
            state.choosingEnd = false;

            const start = readValueOf(root, false);

            if (start !== null) {
                state.focusedDay = start;

                if (!isDayInVisibleWindow(start, state.topWeek))
                    anchorCalendarToMonth(root, state, start);
            }

            return true;
        }
        case "end:end": {
            const start = readValueOf(root, false);
            const end = readValueOf(root, true);
            const target = end ?? start;

            state.activeEnd = "end";
            state.choosingEnd = start !== null;

            if (target !== null) {
                state.focusedDay = target;

                if (!isDayInVisibleWindow(target, state.topWeek))
                    anchorCalendarToMonth(root, state, target);
            }

            return true;
        }
        default:
            return false;
    }
}

function isDayInVisibleWindow(day: Date, topWeek: Date): boolean {
    const target = startOfDay(day).getTime();

    return target >= startOfDay(topWeek).getTime() && target <= startOfDay(addDays(topWeek, VisibleDayCount - 1)).getTime();
}

/**
 * Writes the day a press or a key chose — a single value at the time of day it held, or one end of a period — and turns the grid to
 * it; the caller draws the grid again. A moment is held inside Min and Max: the bound's day at an earlier time is the bound.
 */
export function chooseCalendarDay(root: HTMLElement, state: CalendarState, day: Date): void {
    if (isRange(root)) {
        choosePeriodEnd(root, state, day);
        return;
    }

    const next = clampToRange(root, withTime(day, readValue(root) ?? defaultMoment(root)));
    const sameActiveMonth = next.getFullYear() === state.view.getFullYear() && next.getMonth() === state.view.getMonth();

    state.focusedDay = next;

    // A day picked from the fringe of the grid belongs to the month beside it, and the grid turns to that month.
    if (!sameActiveMonth || !isDayInVisibleWindow(next, state.topWeek))
        anchorCalendarToMonth(root, state, next);

    writeValueOf(root, next, false);
}

/**
 * One calendar for both ends: the first click sets the start and clears any previous end, the second sets the end, and the clock edits
 * whichever was set last; a least distance holds a new end that far past the start.
 */
function choosePeriodEnd(root: HTMLElement, state: CalendarState, day: Date): void {
    const existingEnd = readValueOf(root, true);

    if (existingEnd !== null)
        state.endTime = existingEnd;

    const apart = readPeriodDistance(root);
    const active: PeriodEnd = state.choosingEnd ? "end" : "start";
    const choice = choosePeriodDay({ start: readValueOf(root, false), end: existingEnd ?? state.endTime }, active, withTime(day, defaultMoment(root)), apart);
    const held = holdInBounds(root, choice);
    const target = (choice.complete ? (held.end ?? held.start) : held.start) ?? day;

    if (choice.complete && held.end !== null)
        state.endTime = held.end;

    state.focusedDay = choice.complete ? (held.end ?? held.start) : held.start;
    state.activeEnd = choice.complete ? "end" : "start";
    state.choosingEnd = !choice.complete;
    state.hoverDay = null;

    // Keep the scrolled cross-month window put while every chosen end stands inside it; otherwise turn to the chosen day's month.
    const startFits = held.start === null || isDayInVisibleWindow(held.start, state.topWeek);
    const endFits = held.end === null || isDayInVisibleWindow(held.end, state.topWeek);

    if (startFits && endFits && isDayInVisibleWindow(target, state.topWeek))
        state.view = clampMonth(readDayOffer(root), dominantMonthInWindow(state.topWeek));
    else
        anchorCalendarToMonth(root, state, target);

    // The end first: writing a start past the old end would show an inverted period for a change set.
    writeValueOf(root, held.end, true);
    writeValueOf(root, held.start, false);
}

/**
 * A press's period held inside Min and Max, as the clock's choices are: only the end the press set moves, while a start choice leaves
 * the end empty until the second press completes the span.
 */
function holdInBounds(root: HTMLElement, choice: PeriodChoice): Period {
    if (choice.complete)
        return { start: choice.start, end: choice.end === null ? null : clampToRange(root, choice.end, true) };

    return { start: choice.start === null ? null : clampToRange(root, choice.start), end: null };
}

/**
 * The day a key moves the keyboard to. An arrow walks on past the days the grid disables to the next one on offer, and stays where it
 * is when there is none within a year; the page keys and Home and End land where they point, held inside Min/Max.
 */
export function moveByKey(root: HTMLElement, state: CalendarState, day: Date, key: string, shift = false): Date | null {
    const step = arrowStep(key);
    const moved = moveDay(day, key, readFirstDay(root), shift);

    if (moved === null)
        return null;

    const offer = readCalendarOffer(root, state);

    if (step === 0)
        return clampDay(offer, moved);

    let candidate = moved;

    for (let walked = 0; walked < OfferSearchSteps; walked++) {
        if (candidate.getFullYear() < MinCalendarYear || candidate.getFullYear() > MaxCalendarYear)
            break;

        if (isDayOffered(offer, toCanonical(candidate, "date")))
            return candidate;

        candidate = addDays(candidate, step);
    }

    return day;
}

/** Scrolls or pages `days` so `focused` stands inside the visible 6-row window after a keyboard move. */
export function revealFocusedDay(root: HTMLElement, state: CalendarState, focused: Date, paged: boolean): void {
    const firstDay = readFirstDay(root);
    const offer = readDayOffer(root);
    const bounds = dayWeekBounds(offer, firstDay);

    state.focusedDay = focused;

    if (paged) {
        state.view = startOfMonth(focused);
        state.topWeek = clampDate(startOfGrid(state.view, firstDay), bounds.min, bounds.max);
        return;
    }

    let topWeek = state.topWeek;

    while (startOfDay(focused).getTime() < startOfDay(topWeek).getTime())
        topWeek = addDays(topWeek, -DayColumns);

    while (startOfDay(focused).getTime() > startOfDay(addDays(topWeek, VisibleDayCount - 1)).getTime())
        topWeek = addDays(topWeek, DayColumns);

    topWeek = clampDate(topWeek, bounds.min, bounds.max);
    state.topWeek = topWeek;
    state.view = focused.getFullYear() === state.view.getFullYear() && focused.getMonth() === state.view.getMonth()
        ? state.view
        : clampMonth(offer, dominantMonthInWindow(topWeek));
}

/** Keyboard roving inside the 4-column `months` tape; scrolls `topMonth` when focus steps out of the 4×4 window. */
export function moveMonthKey(root: HTMLElement, state: CalendarState, cell: HTMLElement, key: string, shift = false): boolean {
    const raw = (cell.getAttribute(TemporalNavAttribute) ?? "").slice("month:".length);
    const current = parseCanonical(`${raw}-01`, "date");

    if (current === null)
        return false;

    const offer = readDayOffer(root);
    const column = current.getMonth() % GridColumns;
    const move = gridKeyStep(key, column, 12, shift ? 120 : 12);

    if (move === null)
        return false;

    let target: Date | null = null;

    if (move.paged) {
        target = clampMonth(offer, addMonths(current, move.offset));
    } else {
        for (let step = 0, candidate = addMonths(current, move.offset); step < 24; step++, candidate = addMonths(candidate, move.step)) {
            if (candidate.getFullYear() < MinCalendarYear || candidate.getFullYear() > MaxCalendarYear)
                break;

            if (!isWithinBounds(offer, periodKey(candidate, 7))) {
                if ((move.step < 0 && offer.min !== null && periodKey(candidate, 7) < offer.min.slice(0, 7))
                    || (move.step > 0 && offer.max !== null && periodKey(candidate, 7) > offer.max.slice(0, 7)))
                    break;

                continue;
            }

            if ((key === "Home" || key === "End") && Math.floor(candidate.getMonth() / GridColumns) !== Math.floor(current.getMonth() / GridColumns))
                break;

            target = startOfMonth(candidate);
            break;
        }
    }

    if (target === null || monthDiff(current, target) === 0)
        return true;

    const bounds = monthRowBounds(offer);
    let topMonth = monthRowStart(state.topMonth);

    if (move.paged) {
        topMonth = localDate(target.getFullYear(), 0, 1);
    } else {
        while (monthDiff(topMonth, target) < 0)
            topMonth = addMonths(topMonth, -GridColumns);

        while (monthDiff(addMonths(topMonth, VisibleGridCount - 1), target) > 0)
            topMonth = addMonths(topMonth, GridColumns);
    }

    state.topMonth = clampDate(topMonth, bounds.min, bounds.max);
    state.focusedMonth = target;
    state.view = clampMonth(offer, localDate(dominantYearInMonths(state.topMonth), state.view.getMonth(), 1));

    return true;
}

/** Keyboard roving inside the 4-column `years` tape; scrolls `topYear` when focus steps out of the 4×4 window. */
export function moveYearKey(root: HTMLElement, state: CalendarState, cell: HTMLElement, key: string, shift = false): boolean {
    const current = Number((cell.getAttribute(TemporalNavAttribute) ?? "").slice("year:".length));

    if (!Number.isInteger(current))
        return false;

    const offer = readDayOffer(root);
    const column = current - yearRowStart(current);
    const move = gridKeyStep(key, column, 10, shift ? 100 : 10);

    if (move === null)
        return false;

    let target: number | null = null;

    if (move.paged) {
        target = clampYear(offer, current + move.offset);
    } else {
        for (let step = 0, candidate = current + move.offset; step < 40; step++, candidate += move.step) {
            if (candidate < MinCalendarYear || candidate > MaxCalendarYear)
                break;

            const keyText = yearKey(candidate);

            if (!isWithinBounds(offer, keyText)) {
                if ((move.step < 0 && offer.min !== null && keyText < offer.min.slice(0, 4))
                    || (move.step > 0 && offer.max !== null && keyText > offer.max.slice(0, 4)))
                    break;

                continue;
            }

            if ((key === "Home" || key === "End") && yearRowStart(candidate) !== yearRowStart(current))
                break;

            target = candidate;
            break;
        }
    }

    if (target === null || target === current)
        return true;

    const bounds = yearRowBounds(offer);
    let topYear = yearRowStart(state.topYear);

    if (move.paged) {
        topYear = yearRowStart(decadeStartOf(target));
    } else {
        while (target < topYear)
            topYear -= GridColumns;

        while (target > topYear + VisibleGridCount - 1)
            topYear += GridColumns;
    }

    state.topYear = Math.min(bounds.max, Math.max(bounds.min, topYear));
    state.focusedYear = target;

    const decade = dominantDecadeInYears(state.topYear);
    const viewYear = Math.min(MaxCalendarYear, Math.max(MinCalendarYear, decade + (state.view.getFullYear() % 10)));
    state.view = clampMonth(offer, localDate(viewYear, state.view.getMonth(), 1));

    return true;
}

function gridKeyStep(key: string, column: number, page: number, shiftPage: number): { readonly offset: number; readonly step: number; readonly paged: boolean } | null {
    switch (key) {
        case "ArrowLeft": return { offset: -1, step: -1, paged: false };
        case "ArrowRight": return { offset: 1, step: 1, paged: false };
        case "ArrowUp": return { offset: -GridColumns, step: -GridColumns, paged: false };
        case "ArrowDown": return { offset: GridColumns, step: GridColumns, paged: false };
        case "Home": return { offset: -column, step: 1, paged: false };
        case "End": return { offset: GridColumns - 1 - column, step: -1, paged: false };
        case "PageUp": return { offset: -shiftPage, step: -page, paged: true };
        case "PageDown": return { offset: shiftPage, step: page, paged: true };
        default: return null;
    }
}

/** The day of the month `day` stands on, in `month` — the month's last where it is shorter — at the time of day it had. */
function sameDayIn(month: Date, day: Date): Date {
    const lastDay = localDate(month.getFullYear(), month.getMonth() + 1, 0).getDate();

    return localDate(month.getFullYear(), month.getMonth(), Math.min(day.getDate(), lastDay), day.getHours(), day.getMinutes(), day.getSeconds());
}

/** A day held inside Min/Max, at the time of day it had. */
function clampDay(offer: DayOffer, day: Date): Date {
    const clampedYear = Math.min(MaxCalendarYear, Math.max(MinCalendarYear, day.getFullYear()));
    const safeDay = clampedYear === day.getFullYear() ? day : localDate(clampedYear, day.getMonth(), day.getDate(), day.getHours(), day.getMinutes(), day.getSeconds());
    const canonical = toCanonical(safeDay, "date");
    const bound = offer.min !== null && canonical < offer.min ? offer.min : offer.max !== null && canonical > offer.max ? offer.max : null;
    const held = bound === null ? null : parseCanonical(bound, "date");

    return held === null ? safeDay : withTime(held, safeDay);
}

function clampYear(offer: DayOffer, year: number): number {
    const min = offer.min === null ? MinCalendarYear : Math.max(MinCalendarYear, Number(offer.min.slice(0, 4)));
    const max = offer.max === null ? MaxCalendarYear : Math.min(MaxCalendarYear, Number(offer.max.slice(0, 4)));

    return Math.min(max, Math.max(min, year));
}

function arrowStep(key: string): number {
    switch (key) {
        case "ArrowLeft": return -1;
        case "ArrowRight": return 1;
        case "ArrowUp": return -7;
        case "ArrowDown": return 7;
        default: return 0;
    }
}

/** Home and End are the ends of the row from the culture's first day of the week; with Shift a page key turns a year. */
function moveDay(day: Date, key: string, firstDay: number, shift: boolean): Date | null {
    const column = ((day.getDay() - firstDay) + 7) % 7;

    switch (key) {
        case "ArrowLeft": return addDays(day, -1);
        case "ArrowRight": return addDays(day, 1);
        case "ArrowUp": return addDays(day, -7);
        case "ArrowDown": return addDays(day, 7);
        case "PageUp": return addMonths(day, shift ? -12 : -1);
        case "PageDown": return addMonths(day, shift ? 12 : 1);
        case "Home": return addDays(day, -column);
        case "End": return addDays(day, 6 - column);
        default: return null;
    }
}

function readFirstDay(root: HTMLElement): number {
    const raw = root.getAttribute(TemporalFirstDayAttribute)?.trim() ?? "";

    if (raw.length === 0)
        return 1;

    const firstDay = Number(raw);

    return Number.isInteger(firstDay) && firstDay >= 0 && firstDay <= 6 ? firstDay : 1;
}

/** Puts the active calendar pane's one tab stop inside the visible window, and moves focus there when asked. */
export function applyRovingCalendarFocus(surface: HTMLElement, state: CalendarState, value: Date | null, moveFocus: boolean): void {
    if (state.pane === "days") {
        const allCells = [...surface.querySelectorAll<HTMLButtonElement>(`.${TemporalInputDayClass}`)];
        const visibleCells = allCells.filter(cell => !cell.hasAttribute(TemporalBufferAttribute));

        if (allCells.length === 0)
            return;

        const target = state.focusedDay ?? value ?? new Date();
        const canonical = toCanonical(startOfDay(target), "date");
        const focused = visibleCells.find(cell => cell.getAttribute(TemporalDayAttribute) === canonical && !isCalendarDisabled(cell))
            ?? visibleCells.find(cell => !isCalendarDisabled(cell))
            ?? allCells.find(cell => !isCalendarDisabled(cell));

        if (focused === undefined)
            return;

        applyRovingTabIndex(allCells, focused);

        // A day the pointer chose is focused again as the pointer's, so the grid shows no keyboard mark for it.
        if (moveFocus)
            focusAsLastInput(focused);

        return;
    }

    if (state.pane === "months") {
        const allCells = [...surface.querySelectorAll<HTMLButtonElement>(`.${TemporalInputMonthClass}`)];
        const visibleCells = allCells.filter(cell => !cell.hasAttribute(TemporalBufferAttribute));

        if (allCells.length === 0)
            return;

        const targetMonth = state.focusedMonth ?? state.view;
        const action = `month:${yearKey(targetMonth.getFullYear())}-${pad(targetMonth.getMonth() + 1)}`;
        const focused = visibleCells.find(cell => cell.getAttribute(TemporalNavAttribute) === action && !isCalendarDisabled(cell))
            ?? visibleCells.find(cell => cell.getAttribute("aria-current") === "true" && !isCalendarDisabled(cell))
            ?? visibleCells.find(cell => !isCalendarDisabled(cell))
            ?? allCells.find(cell => !isCalendarDisabled(cell));

        if (focused === undefined)
            return;

        applyRovingTabIndex(allCells, focused);

        if (moveFocus)
            focusAsLastInput(focused);

        return;
    }

    const allCells = [...surface.querySelectorAll<HTMLButtonElement>(`.${TemporalInputYearClass}`)];
    const visibleCells = allCells.filter(cell => !cell.hasAttribute(TemporalBufferAttribute));

    if (allCells.length === 0)
        return;

    const action = `year:${state.focusedYear ?? state.view.getFullYear()}`;
    const focused = visibleCells.find(cell => cell.getAttribute(TemporalNavAttribute) === action && !isCalendarDisabled(cell))
        ?? visibleCells.find(cell => cell.getAttribute("aria-current") === "true" && !isCalendarDisabled(cell))
        ?? visibleCells.find(cell => !isCalendarDisabled(cell))
        ?? allCells.find(cell => !isCalendarDisabled(cell));

    if (focused === undefined)
        return;

    applyRovingTabIndex(allCells, focused);

    if (moveFocus)
        focusAsLastInput(focused);
}

/** Tints the days a click on the hovered day would take into an unfinished period: from the start up to the pointer, ahead of the click. */
export function applyPeriodPreview(root: HTMLElement, state: CalendarState): void {
    const start = isRange(root) && state.choosingEnd && state.hoverDay !== null && readValueOf(root, true) === null ? readValueOf(root, false) : null;
    const hover = state.hoverDay;
    const previews = start !== null && hover !== null && startOfDay(hover).getTime() > startOfDay(start).getTime() && isDayOffered(readCalendarOffer(root, state), toCanonical(hover, "date"));

    for (const cell of root.querySelectorAll<HTMLElement>(`.${TemporalInputDayClass}`)) {
        const day = parseCanonical(cell.getAttribute(TemporalDayAttribute) ?? "", "date");

        cell.classList.toggle(`${TemporalInputDayClass}--preview`, previews && day !== null && isWithinPeriod(day, start, addDays(hover, 1)));
        cell.classList.toggle(`${TemporalInputDayClass}--preview-start`, previews && day !== null && isSameDay(day, start));
        cell.classList.toggle(`${TemporalInputDayClass}--preview-end`, previews && day !== null && isSameDay(day, hover));
    }
}

/** Which header or footer button holds focus, read before a rebuild throws it away. */
export function activeNavAction(surface: HTMLElement): string | null {
    const active = document.activeElement;

    if (!(active instanceof HTMLElement) || !surface.contains(active))
        return null;

    if (active.classList.contains(TemporalInputMonthClass) || active.classList.contains(TemporalInputYearClass))
        return null;

    return active.getAttribute(TemporalNavAttribute);
}

/** A glyph button says its name through `ariaLabel`; a word button is its own name. */
export function navButton(action: string, label: string, ariaLabel?: string): HTMLButtonElement {
    const button = element("button", `${TemporalInputClass}__nav`);

    button.type = "button";
    button.textContent = label;
    button.setAttribute(TemporalNavAttribute, action);

    if (ariaLabel !== undefined)
        button.setAttribute("aria-label", ariaLabel);

    return button;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
    const created = document.createElement(tag);
    created.className = className;

    return created;
}

export function isCalendarDisabled(element: Element): boolean {
    return element.getAttribute("aria-disabled") === "true";
}

export function setCalendarDisabled(element: Element, disabled: boolean): void {
    if (disabled)
        element.setAttribute("aria-disabled", "true");
    else
        element.removeAttribute("aria-disabled");
}

function startOfMonth(value: Date): Date {
    return localDate(value.getFullYear(), value.getMonth(), 1);
}

function startOfGrid(view: Date, firstDay: number): Date {
    const first = startOfMonth(view);

    return addDays(first, -(((first.getDay() - firstDay) + 7) % 7));
}

function monthRowStart(month: Date): Date {
    return localDate(month.getFullYear(), Math.floor(month.getMonth() / GridColumns) * GridColumns, 1);
}

function decadeStartOf(year: number): number {
    return Math.floor(year / 10) * 10;
}

/** Fixed 4-column timeline parity (`y ≡ 2 mod 4`), so `2020–2029` opens on `2018..2033` and `2030–2039` on `2030..2045`. */
function yearRowStart(year: number): number {
    const remainder = ((year - 2) % GridColumns + GridColumns) % GridColumns;

    return year - remainder;
}

function dayWeekBounds(offer: DayOffer, firstDay: number): { readonly min: Date; readonly max: Date } {
    const minDay = (offer.min === null ? null : parseCanonical(offer.min, "date")) ?? localDate(MinCalendarYear, 0, 1);
    const maxDay = (offer.max === null ? null : parseCanonical(offer.max, "date")) ?? localDate(MaxCalendarYear, 11, 1);
    const min = startOfGrid(startOfMonth(minDay), firstDay);
    const max = startOfGrid(startOfMonth(maxDay), firstDay);

    return startOfDay(max).getTime() < startOfDay(min).getTime() ? { min, max: min } : { min, max };
}

function monthRowBounds(offer: DayOffer): { readonly min: Date; readonly max: Date } {
    const minYear = offer.min === null ? MinCalendarYear : Math.max(MinCalendarYear, Number(offer.min.slice(0, 4)));
    const maxYear = offer.max === null ? MaxCalendarYear : Math.min(MaxCalendarYear, Number(offer.max.slice(0, 4)));
    const min = localDate(minYear, 0, 1);
    const max = localDate(Math.max(minYear, maxYear), 0, 1);

    return { min, max };
}

function yearRowBounds(offer: DayOffer): { readonly min: number; readonly max: number } {
    const minYear = offer.min === null ? MinCalendarYear : Math.max(MinCalendarYear, Number(offer.min.slice(0, 4)));
    const maxYear = offer.max === null ? MaxCalendarYear : Math.min(MaxCalendarYear, Number(offer.max.slice(0, 4)));
    const min = yearRowStart(decadeStartOf(minYear));
    const max = Math.max(min, yearRowStart(decadeStartOf(maxYear)));

    return { min, max };
}

function clampDate(value: Date, min: Date, max: Date): Date {
    const time = startOfDay(value).getTime();

    if (time < startOfDay(min).getTime())
        return min;

    if (time > startOfDay(max).getTime())
        return max;

    return value;
}

function monthDiff(from: Date, to: Date): number {
    return ((to.getFullYear() - from.getFullYear()) * 12) + (to.getMonth() - from.getMonth());
}

function addDays(value: Date, days: number): Date {
    return localDate(value.getFullYear(), value.getMonth(), value.getDate() + days, value.getHours(), value.getMinutes(), value.getSeconds());
}

function addMonths(value: Date, months: number): Date {
    const target = localDate(value.getFullYear(), value.getMonth() + months, 1);
    const lastDay = localDate(target.getFullYear(), target.getMonth() + 1, 0).getDate();

    return localDate(target.getFullYear(), target.getMonth(), Math.min(value.getDate(), lastDay), value.getHours(), value.getMinutes(), value.getSeconds());
}

function isSameDay(left: Date, right: Date): boolean {
    return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}
