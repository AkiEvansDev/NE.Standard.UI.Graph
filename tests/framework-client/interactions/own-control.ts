// A control of its own inside a row or a clickable surface: a press or key in it is the control's, never the row's or the surface's.
// One list for both, naming the framework's popups, field boxes and a row's grip beside native tags, since a select's option is a div,
// not a <select>; a clickable surface's wash and press stay off such a control by it (surface-press-engine.ts).

import { ActionBarClass, ColorInputRowClass, ContextMenuTriggerAttribute, FieldBoxClass, FileInputRowClass, ListTriggerClass, NoRowOpenAttribute, NumberInputRowClass, PopupRoleSelector, RowGripClass, TemporalInputRowClass, TextInputRowClass } from "../addressing/dom-attributes.ts";

// The box a field draws around its input and its marks: `@ui-input-field-state` in styles/mixins/field.less, which a new field shape joins too.
export const FieldBoxSelector = `.${TextInputRowClass}, .${NumberInputRowClass}, .${TemporalInputRowClass}, .${FileInputRowClass}, .${ColorInputRowClass}, .${ListTriggerClass}, .${FieldBoxClass}`;

/** The native controls, a button-like element and an editable region: what every list of a part's own controls starts from. */
export const NativeControlSelector = "button, a, input, select, textarea, label, summary, [role='button'], [contenteditable=''], [contenteditable='true']";

export const ControlSelector = `${NativeControlSelector}, ${FieldBoxSelector}, ${PopupRoleSelector}, .${RowGripClass}`;

/** What presses like a button: the one kind of control a row may be as a whole. */
const PressableSelector = "button, a, summary, [role='button']";

/**
 * The one control a row is — a tile that is a button — or null for a row with none, with several, or with one that is not pressed (a
 * field). Its grip, a popup it holds (its right-click menu), that menu's action bar, a part that answers a press itself (a grid's
 * chevron or checkbox, `data-ui-no-row-open`) and a control it hides are not what the row is, nor is anything inside the control itself.
 */
export function soleControlOf(row: Element): HTMLElement | null {
    const candidates: Element[] = [];

    for (const control of row.querySelectorAll(ControlSelector)) {
        if (control.classList.contains(RowGripClass) || control.hasAttribute(ContextMenuTriggerAttribute) || !isOwnControlOf(row, control) || isOwnPress(row, control) || candidates.some(outer => outer.contains(control)))
            continue;

        candidates.push(control);
    }

    // Rows holding only fields (inputs, selects, sliders) or no own pressable control can never resolve to a sole button, so skip
    // `getClientRects()` instead of forcing a synchronous layout pass across newly mounted form panels and drawers.
    if (candidates.length === 0 || !candidates.some(candidate => candidate instanceof HTMLElement && candidate.matches(PressableSelector)))
        return null;

    const controls: Element[] = [];
    let drawn: boolean | undefined;

    for (const control of candidates) {
        drawn ??= row.getClientRects().length > 0;

        if (drawn && control.getClientRects().length === 0)
            continue;

        controls.push(control);

        if (controls.length > 1)
            return null;
    }

    const sole = controls[0];

    return sole instanceof HTMLElement && sole.matches(PressableSelector) ? sole : null;
}

/** The controls standing in the parts of a row that answer a press themselves (a grid's chevron, its checkbox): the row's keys reach them. */
export function ownPressControlsOf(row: Element): HTMLElement[] {
    const controls: HTMLElement[] = [];

    for (const control of row.querySelectorAll<HTMLElement>(NativeControlSelector)) {
        if (isOwnPress(row, control) && isOwnControlOf(row, control))
            controls.push(control);
    }

    return controls;
}

/** Whether the control stands in a part of the row that answers a press itself rather than standing for the row. */
function isOwnPress(row: Element, control: Element): boolean {
    const part = control.closest(`[${NoRowOpenAttribute}]`);

    return part !== null && part !== row && row.contains(part);
}

/**
 * Whether a control found inside a row or a surface is one of its own: not in a popup it holds (its right-click menu), nor in that
 * menu's action bar, which comes and goes with the pointer.
 */
export function isOwnControlOf(container: Element, control: Element): boolean {
    const popup = control.closest(PopupRoleSelector);

    return (popup === null || !container.contains(popup)) && control.closest(`.${ActionBarClass}`) === null;
}

/** The control of the row's own the event landed on, or null when the press or the key is the row's. */
export function ownControlOf(target: EventTarget | null, row: Element): Element | null {
    if (!(target instanceof Element))
        return null;

    const own = target.closest(ControlSelector);

    return own !== null && own !== row && row.contains(own) ? own : null;
}
