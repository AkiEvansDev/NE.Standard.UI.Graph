// A press on a field box's own empty space — its padding, or the gap a caption inside leaves before a value sized to its text —
// focuses the box's text field with the caret at the end, so the box answers as one field wherever it is pressed.

import { EventBoundaryAttribute, FieldClass, InputHeaderClass, InputHeaderRowClass, NumberInputClass, PopupRoleSelector, TemporalInputClass, TextAreaClass, TextInputClass } from "../addressing/dom-attributes.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { isCaretField } from "./caret-fields.ts";
import { isInert, isReadOnly } from "./interactive-state.ts";
import { FieldBoxSelector, NativeControlSelector } from "./own-control.ts";

// What inside a box is a control of its own (a stepper, a clear, a picker's toggle), or a popup one of its actions opened (a flyout,
// a split button's list): its press stays its own, and the field keeps the caret the reader left there for an insertion.
const OwnPartSelector = `${NativeControlSelector}, [tabindex], [contenteditable], ${PopupRoleSelector}, [${EventBoundaryAttribute}]`;
// The box's text field: the framework's field class on a caret input or a multi-line field.
const FieldSelector = `:scope > input.${FieldClass}, :scope > textarea.${FieldClass}`;
const FieldRootSelector = `.${TextInputClass}, .${TextAreaClass}, .${NumberInputClass}, .${TemporalInputClass}`;
const HeaderSelector = `:is(${FieldRootSelector}) > .${InputHeaderClass}, :is(${FieldRootSelector}) > .${InputHeaderRowClass} > .${InputHeaderClass}`;

export type FieldBoxPressEngineOptions = {
    readonly root?: ParentNode;
};

export class FieldBoxPressEngine {
    public constructor(options: FieldBoxPressEngineOptions = {}) {
        const root = options.root ?? document;

        listen(root, "pointerdown", domEvent => this.handlePointerDown(domEvent as PointerEvent));
    }

    private handlePointerDown(domEvent: PointerEvent): void {
        if (domEvent.defaultPrevented || domEvent.button !== 0 || !(domEvent.target instanceof Element))
            return;

        const box = domEvent.target.closest(FieldBoxSelector) ?? resolveHeaderBox(domEvent.target);

        if (box === null || (domEvent.target !== box && domEvent.target.closest(OwnPartSelector) !== null))
            return;

        const field = box.querySelector(FieldSelector);

        // A read-only field offers no caret (the file input's names open its picker instead), and an inert one takes no press.
        if (!isCaretField(field) || field.readOnly || isInert(field) || isReadOnly(field))
            return;

        // Taken, or the press would move the focus to the box and begin a selection there.
        domEvent.preventDefault();
        field.focus({ preventScroll: true });

        // An email or a number field keeps no selection a page can set, and throws if asked: its caret stays where the browser puts it.
        if (field.selectionStart === null)
            return;

        const end = field.value.length;

        field.setSelectionRange(end, end);
    }
}

function resolveHeaderBox(target: Element): Element | null {
    if (target.closest("label") !== null)
        return null;

    const root = target.closest(HeaderSelector)?.closest(FieldRootSelector) ?? null;

    if (root === null)
        return null;

    const childField = root.querySelector(`:scope > textarea.${FieldClass}`);

    return childField !== null ? root : root.querySelector(`:scope > :is(${FieldBoxSelector})`);
}
