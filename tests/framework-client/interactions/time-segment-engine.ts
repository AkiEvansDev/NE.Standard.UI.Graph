// TimeInput edits its value in place, as one focusable span per clock unit, which cannot produce an invalid value.

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { TemporalInputClass, TemporalInputSegmentClass, TemporalInputSegmentEmptyClass, TemporalInputSegmentLiteralClass, TemporalInputSegmentsClass, TemporalSegmentAttribute, TemporalSegmentsOfAttribute, TemporalStepDirectionAttribute, writeAttribute } from "../addressing/dom-attributes.ts";
import { componentParts } from "../addressing/dom-registry.ts";
import { clockHour12, formatTemporal, pad, walkTemporalPattern } from "../rendering/temporal-format.ts";
import type { TemporalCulturePack } from "../rendering/temporal-format.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import type { PropertyPatchTarget } from "../state/property-state-store.ts";
import { PickerAttributes, clampToRange, defaultMoment, holdPeriodEnd, isEndPart, orderPeriod, readCulturePack, readFormat, readMode, readStep, readValueOf, stepFor, unitValue, withUnit, writeValueOf } from "./temporal-dom.ts";
import type { TimeUnit } from "./temporal-dom.ts";
import { observeComponents } from "./dom-mutations.ts";
import { isInert, isReadOnly } from "./interactive-state.ts";
import { isPlainKey } from "./keyboard-shortcut.ts";
import { resolveRovingTarget } from "./roving-focus.ts";
import { turnWheel, wheelPixels } from "./wheel-notches.ts";

const EmptyText = "--";

// The steps a key takes on a segment, as on a number field: an arrow one, a page key ten.
const SegmentSteps: ReadonlyMap<string, number> = new Map([["ArrowUp", 1], ["ArrowDown", -1], ["PageUp", 10], ["PageDown", -10]]);

/** `hour12` is the same underlying hour, read and written through a 12-hour dial with a meridiem beside it. */
type SegmentUnit = TimeUnit | "hour12" | "meridiem";

type Part =
    /** `formatted` separates a date token, which the shared formatter renders, from a plain separator. */
    | { readonly kind: "literal"; readonly token: string; readonly formatted: boolean }
    | { readonly kind: "segment"; readonly unit: SegmentUnit; readonly width: number };

/** The digits typed into the focused segment so far. Cleared whenever focus or unit moves. */
type EditState = { unit: SegmentUnit | null; end: boolean; buffer: string };

export type TimeSegmentEngineOptions = {
    readonly root?: ParentNode;
    readonly propertyPatchEngine?: PropertyPatchTarget;
};

export class TimeSegmentEngine {
    private readonly options: TimeSegmentEngineOptions;
    private readonly root: ParentNode;
    private readonly edits = new WeakMap<HTMLElement, EditState>();
    // How far the wheel has turned over the focused segment since its last step.
    private wheelTurn = 0;
    // Listened on the focused segment alone: a non-passive wheel listener on the document would hold every scroll of the page for the main thread.
    private readonly onWheel = (domEvent: WheelEvent): void => this.handleWheel(domEvent);

    public constructor(options: TimeSegmentEngineOptions = {}) {
        this.options = options;
        this.root = options.root ?? document;

        this.applyAll(this.root.querySelectorAll<HTMLElement>(`.${TemporalInputClass}`));

        // The components the patch landed on, not every one the id addresses: a package's clone of a template is patched alone.
        this.options.propertyPatchEngine?.addValueChangeHandler(change => {
            this.applyAll(componentParts(change.components, `.${TemporalInputClass}`));
        });

        // Min/Max change nothing drawn, but a patched format changes which segments exist at all, and newly mounted surfaces bring fresh roots.
        observeComponents(
            this.root,
            `.${TemporalInputClass}`,
            {
                childList: true,
                addedOnly: true,
                attributeFilter: [...PickerAttributes],
                relevant: mutation => mutation.type !== "childList" || !(mutation.target instanceof Element && mutation.target.closest(`.${TemporalInputClass}`) !== null)
            },
            roots => this.applyAll(roots)
        );

        listen(this.root, "change", domEvent => this.handleValueChange(domEvent));
        listen(this.root, "keydown", domEvent => this.handleKeydown(domEvent as KeyboardEvent), true);
        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "focusin", domEvent => this.handleFocusIn(domEvent), true);
        listen(this.root, "focusout", domEvent => this.handleFocusOut(domEvent as FocusEvent), true);

        // Before the click below, and only to keep focus where it is — see handleStepperPress.
        listen(this.root, "mousedown", domEvent => this.handleStepperPress(domEvent), true);
    }

    private applyAll(roots: Iterable<HTMLElement>): void {
        for (const root of roots) {
            if (readMode(root) !== "time")
                continue;

            this.applySegments(root);
        }
    }

    /** Rebuilds the spans only when their format changed; otherwise rewrites their text in place, so focus survives typing. */
    private applySegments(root: HTMLElement): void {
        // One clock, or a period's two: each container edits its own end.
        for (const container of root.querySelectorAll<HTMLElement>(`.${TemporalInputSegmentsClass}`))
            this.applyContainer(root, container);
    }

    private applyContainer(root: HTMLElement, container: HTMLElement): void {
        const format = readFormat(root);
        const culture = readCulturePack(root);
        const value = readValueOf(root, isEndPart(container));

        if (container.getAttribute(TemporalSegmentsOfAttribute) !== format) {
            container.replaceChildren(...parseParts(format).map(part => createPart(part)));
            container.setAttribute(TemporalSegmentsOfAttribute, format);
        }

        for (const element of container.children) {
            if (!(element instanceof HTMLElement))
                continue;

            const unit = element.getAttribute(TemporalSegmentAttribute);

            if (unit === null) {
                const literalText = renderLiteral(element.dataset.token ?? "", element.dataset.formatted !== undefined, value, culture);

                if (element.textContent !== literalText)
                    element.textContent = literalText;

                continue;
            }

            const width = Number(element.dataset.width ?? "2");
            const segmentText = renderSegment(unit as SegmentUnit, width, value, culture);

            if (element.textContent !== segmentText)
                element.textContent = segmentText;

            element.classList.toggle(TemporalInputSegmentEmptyClass, value === null);
            // A read-only clock stays in the tab order and readable, as a read-only field does; every key is refused.
            const nextTabIndex = isInert(root) ? -1 : 0;

            if (element.tabIndex !== nextTabIndex)
                element.tabIndex = nextTabIndex;

            writeAria(element, unit as SegmentUnit, value, isReadOnly(root));
        }
    }

    private handleValueChange(domEvent: Event): void {
        if (!(domEvent.target instanceof HTMLInputElement))
            return;

        const root = domEvent.target.closest<HTMLElement>(`.${TemporalInputClass}`);

        if (root !== null && readMode(root) === "time")
            this.applySegments(root);
    }

    private handleKeydown(domEvent: Event): void {
        // Shift is a meridiem's capital; any other chord is the browser's (Alt+Left its Back, Ctrl+digit a tab).
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || !isPlainKey(domEvent, { shift: true }))
            return;

        const segment = editableSegment(domEvent.target);

        if (segment === null)
            return;

        const root = segment.closest<HTMLElement>(`.${TemporalInputClass}`)!;
        const unit = segment.getAttribute(TemporalSegmentAttribute) as SegmentUnit;
        const end = endOf(segment);

        const step = SegmentSteps.get(domEvent.key);

        if (step !== undefined) {
            domEvent.preventDefault();
            this.resetBuffer(root);
            this.applyStep(root, unit, step, end);
            return;
        }

        if (domEvent.key === "ArrowLeft" || domEvent.key === "ArrowRight" || domEvent.key === "Home" || domEvent.key === "End") {
            domEvent.preventDefault();
            this.resetBuffer(root);
            moveFocus(root, segment, domEvent.key);
            return;
        }

        if (domEvent.key === "Backspace" || domEvent.key === "Delete") {
            domEvent.preventDefault();
            this.resetBuffer(root, false);
            writeValueOf(root, null, end);
            this.applySegments(root);
            return;
        }

        if (unit === "meridiem") {
            const meridiem = matchMeridiem(domEvent.key, readCulturePack(root));

            if (meridiem !== null) {
                domEvent.preventDefault();
                this.applyMeridiem(root, meridiem, end);
            }

            return;
        }

        if (domEvent.key.length === 1 && domEvent.key >= "0" && domEvent.key <= "9") {
            domEvent.preventDefault();
            this.applyDigit(root, segment, unit, domEvent.key, end);
        }
    }

    /** Only the focused segment takes the wheel, or scrolling the page over a form would change values in passing. */
    private handleFocusIn(domEvent: Event): void {
        const segment = editableSegment(domEvent.target);

        if (segment === null)
            return;

        this.wheelTurn = 0;
        segment.addEventListener("wheel", this.onWheel, { passive: false });
    }

    private handleWheel(domEvent: WheelEvent): void {
        const segment = editableSegment(domEvent.currentTarget);

        if (segment === null || segment !== document.activeElement || domEvent.deltaY === 0)
            return;

        domEvent.preventDefault();

        const { steps, carried } = turnWheel(this.wheelTurn, wheelPixels(domEvent).y);

        this.wheelTurn = carried;

        if (steps === 0)
            return;

        const root = segment.closest<HTMLElement>(`.${TemporalInputClass}`)!;

        this.resetBuffer(root);

        // Turned up is a step up; each notch is a step, so a trackpad's glide steps as far as a wheel turned as far would.
        for (let step = 0; step < Math.abs(steps); step++)
            this.applyStep(root, segment.getAttribute(TemporalSegmentAttribute) as SegmentUnit, steps < 0 ? 1 : -1, endOf(segment));
    }

    /** Keeps the focused segment focused while the stepper is pressed, so the click below still knows which unit to step. */
    private handleStepperPress(domEvent: Event): void {
        if (domEvent.target instanceof Element && domEvent.target.closest(`[${TemporalStepDirectionAttribute}]`) !== null)
            domEvent.preventDefault();
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const stepper = domEvent.target.closest<HTMLElement>(`[${TemporalStepDirectionAttribute}]`);

        if (stepper === null)
            return;

        const root = stepper.closest<HTMLElement>(`.${TemporalInputClass}`);

        if (root === null || isReadOnly(root) || isInert(root))
            return;

        domEvent.preventDefault();

        // The stepper drives whichever segment has focus, and adopts the first one when nothing does.
        const segment = focusedSegment(root) ?? root.querySelector<HTMLElement>(`.${TemporalInputSegmentClass}`);

        if (segment === null)
            return;

        segment.focus();
        this.resetBuffer(root);
        this.applyStep(root, segment.getAttribute(TemporalSegmentAttribute) as SegmentUnit, stepper.getAttribute(TemporalStepDirectionAttribute) === "up" ? 1 : -1, endOf(segment));
    }

    private handleFocusOut(domEvent: Event): void {
        const segment = domEvent.target instanceof Element ? domEvent.target.closest<HTMLElement>(`.${TemporalInputSegmentClass}`) : null;

        if (segment === null)
            return;

        segment.removeEventListener("wheel", this.onWheel);

        const root = segment.closest<HTMLElement>(`.${TemporalInputClass}`);

        if (root !== null)
            this.resetBuffer(root);
    }

    private applyStep(root: HTMLElement, unit: SegmentUnit, steps: number, end: boolean): void {
        // Held inside Min and Max as every other step is; a typed A or P, as typed digits, may go past them and is refused in words.
        if (unit === "meridiem") {
            const current = readValueOf(root, end);
            const meridiem = current !== null && current.getHours() >= 12 ? "am" : "pm";

            this.write(root, clampToRange(root, withMeridiem(this.baseValue(root, end), meridiem), end), end, true);
            return;
        }

        const base = this.baseValue(root, end);
        const clock = clockUnit(unit);
        const increment = stepFor(readStep(root), clock) * steps;
        const limit = clock === "hour" ? 24 : 60;
        const next = ((unitValue(base, clock) + increment) % limit + limit) % limit;

        // Held inside Min and Max as a number's step is: a step never goes past them, where typed digits may and are refused in words.
        this.write(root, clampToRange(root, withUnit(base, clock, next), end), end, true);
    }

    private applyDigit(root: HTMLElement, segment: HTMLElement, unit: SegmentUnit, digit: string, end: boolean): void {
        const state = this.editState(root);
        const max = unit === "hour" ? 23 : unit === "hour12" ? 12 : 59;
        const minimum = unit === "hour12" ? 1 : 0;

        let typed = (state.unit === unit && state.end === end ? state.buffer : "") + digit;

        // A digit that cannot extend what is there starts the segment over: "9" then "5" in an hour means hour 5.
        if (Number(typed) > max)
            typed = digit;

        const numeric = Number(typed);
        const complete = typed.length >= 2 || numeric * 10 > max;

        state.unit = unit;
        state.end = end;
        state.buffer = complete ? "" : typed;

        if (numeric >= minimum) {
            const base = this.baseValue(root, end);

            this.write(root, unit === "hour12"
                ? withUnit(base, "hour", toHour24(numeric, base.getHours() >= 12))
                : withUnit(base, clockUnit(unit), numeric), end, false, complete);
        }

        if (complete)
            moveFocus(root, segment, "ArrowRight");
    }

    private applyMeridiem(root: HTMLElement, meridiem: "am" | "pm", end: boolean): void {
        this.write(root, withMeridiem(this.baseValue(root, end), meridiem), end);
    }

    /** The value edits start from. An empty control seeds the whole clock from now, then edits one unit. */
    private baseValue(root: HTMLElement, end: boolean): Date {
        return readValueOf(root, end) ?? defaultMoment(root, end);
    }

    private write(root: HTMLElement, value: Date, end: boolean, bounded = false, order = true): void {
        // Under a least distance an end stops that far from the other, as a range slider's handle does; with none, ends stepped past
        // each other swap, so the row never reads as ending before it starts. A step stays inside its end's share of Min and Max past
        // the hold too: a start no later than Max less the distance, so an end still fits. While a two-digit entry is still on its
        // first digit ("1" on the way to "15"), neither runs yet, or the half-typed "01:00" would swap the ends before "5" arrives.
        const held = order ? holdPeriodEnd(root, value, end) : value;

        writeValueOf(root, bounded ? clampToRange(root, held, end) : held, end);

        if (order)
            orderPeriod(root);

        this.applySegments(root);
    }

    private editState(root: HTMLElement): EditState {
        let state = this.edits.get(root);

        if (state === undefined) {
            state = { unit: null, end: false, buffer: "" };
            this.edits.set(root, state);
        }

        return state;
    }

    private resetBuffer(root: HTMLElement, order = true): void {
        const state = this.editState(root);
        const pending = state.buffer.length > 0;
        const end = state.end;

        state.unit = null;
        state.buffer = "";

        if (pending && order) {
            const current = readValueOf(root, end);

            if (current !== null)
                writeValueOf(root, holdPeriodEnd(root, current, end), end);

            orderPeriod(root);
            this.applySegments(root);
        }
    }
}

function parseParts(format: string): Part[] {
    const parts: Part[] = [];

    walkTemporalPattern(format, (token, index) => {
        parts.push(token === null ? { kind: "literal", token: format[index], formatted: false } : toPart(token));
    });

    return parts;
}

function toPart(token: string): Part {
    switch (token) {
        case "HH": return { kind: "segment", unit: "hour", width: 2 };
        case "H": return { kind: "segment", unit: "hour", width: 1 };
        case "hh": return { kind: "segment", unit: "hour12", width: 2 };
        case "h": return { kind: "segment", unit: "hour12", width: 1 };
        case "mm": return { kind: "segment", unit: "minute", width: 2 };
        case "m": return { kind: "segment", unit: "minute", width: 1 };
        case "ss": return { kind: "segment", unit: "second", width: 2 };
        case "s": return { kind: "segment", unit: "second", width: 1 };
        case "tt": return { kind: "segment", unit: "meridiem", width: 0 };
        // A date token is not editable here, so it rides along as text the shared formatter renders.
        default: return { kind: "literal", token, formatted: true };
    }
}

function createPart(part: Part): HTMLElement {
    if (part.kind === "literal") {
        const literal = document.createElement("span");

        literal.className = TemporalInputSegmentLiteralClass;
        literal.dataset.token = part.token;

        if (part.formatted)
            literal.dataset.formatted = "";

        return literal;
    }

    const segment = document.createElement("span");

    segment.className = TemporalInputSegmentClass;
    segment.tabIndex = 0;
    segment.setAttribute("role", "spinbutton");
    segment.setAttribute(TemporalSegmentAttribute, part.unit);
    segment.dataset.width = String(part.width);
    describeSegment(segment, part.unit);

    return segment;
}

/** A spinbutton's name and bounds, so a reader hears "hours, 9" rather than an unnamed number. */
function describeSegment(segment: HTMLElement, unit: SegmentUnit): void {
    if (unit === "meridiem") {
        clientStrings.write(segment, "aria-label", "ui.picker.meridiem");
        return;
    }

    const clock = clockUnit(unit);

    clientStrings.write(segment, "aria-label", clock === "hour" ? "ui.picker.hours" : clock === "minute" ? "ui.picker.minutes" : "ui.picker.seconds");
    segment.setAttribute("aria-valuemin", unit === "hour12" ? "1" : "0");
    segment.setAttribute("aria-valuemax", unit === "hour12" ? "12" : unit === "hour" ? "23" : "59");
}

// A separator is its own text; only a date token goes through the formatter, and never a blank one.
function renderLiteral(token: string, formatted: boolean, value: Date | null, culture: TemporalCulturePack): string {
    return formatted && value !== null ? formatTemporal(value, token, culture) : token;
}

function renderSegment(unit: SegmentUnit, width: number, value: Date | null, culture: TemporalCulturePack): string {
    if (value === null)
        return EmptyText;

    if (unit === "meridiem")
        return value.getHours() < 12 ? culture.amDesignator : culture.pmDesignator;

    const raw = unit === "hour12"
        ? clockHour12(value.getHours())
        : unitValue(value, clockUnit(unit));

    return pad(raw, width);
}

function writeAria(segment: HTMLElement, unit: SegmentUnit, value: Date | null, readOnly: boolean): void {
    writeAttribute(segment, "aria-readonly", readOnly ? "true" : null);
    // A 12-hour dial reads its own number, not the 24-hour hour beneath it.
    writeAttribute(segment, "aria-valuenow", unit === "meridiem" || value === null ? null : String(unit === "hour12" ? clockHour12(value.getHours()) : unitValue(value, clockUnit(unit))));
}

/** Whether a segment belongs to the period's end clock rather than its start. */
function endOf(segment: HTMLElement): boolean {
    return isEndPart(segment.closest(`.${TemporalInputSegmentsClass}`));
}

function editableSegment(target: EventTarget | null): HTMLElement | null {
    const segment = target instanceof Element ? target.closest<HTMLElement>(`.${TemporalInputSegmentClass}`) : null;

    if (segment === null)
        return null;

    const root = segment.closest<HTMLElement>(`.${TemporalInputClass}`);

    return root === null || isReadOnly(root) || isInert(root) ? null : segment;
}

function focusedSegment(root: HTMLElement): HTMLElement | null {
    return document.activeElement instanceof HTMLElement && document.activeElement.closest(`.${TemporalInputClass}`) === root
        ? document.activeElement.closest<HTMLElement>(`.${TemporalInputSegmentClass}`)
        : null;
}

function moveFocus(root: HTMLElement, segment: HTMLElement, key: string): void {
    const segments = [...root.querySelectorAll<HTMLElement>(`.${TemporalInputSegmentClass}`)];

    resolveRovingTarget({ key, items: segments, current: segment, axis: "horizontal", loop: false })?.focus();
}

function matchMeridiem(key: string, culture: TemporalCulturePack): "am" | "pm" | null {
    const typed = key.toLowerCase();

    if (typed.length !== 1)
        return null;

    if (typed === "a" || typed === culture.amDesignator.charAt(0).toLowerCase())
        return "am";

    if (typed === "p" || typed === culture.pmDesignator.charAt(0).toLowerCase())
        return "pm";

    return null;
}

function clockUnit(unit: SegmentUnit): TimeUnit {
    return unit === "hour12" || unit === "meridiem" ? "hour" : unit;
}

/** A moment moved to the half of the day `meridiem` names, its 12-hour reading kept. */
function withMeridiem(value: Date, meridiem: "am" | "pm"): Date {
    return withUnit(value, "hour", toHour24(clockHour12(value.getHours()), meridiem === "pm"));
}

function toHour24(hour12: number, pm: boolean): number {
    const base = hour12 % 12;

    return pm ? base + 12 : base;
}
