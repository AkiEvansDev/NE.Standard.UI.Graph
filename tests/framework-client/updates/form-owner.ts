// The browser's own form a field with a FormId joins (`form="ui-form-<id>"`), so a password manager and autofill read each form
// apart. The shell writes a hidden form per FormId the view names; this points a field whose FormId is bound at its form, making
// the form where the page has none, syncs composed fields' companion inputs, and drops forms no remaining field or template names.
// Nothing here submits or validates: the framework's form is still `data-ui-form-id`.

import { ComponentSelector, cssAttributeValue, FormsHolderAttribute } from "../addressing/dom-attributes.ts";

/** The operation's kind, as `WebForms.OwnerOperationKind` spells it on the server. */
export const FormOwnerOperationKind = "form-owner";

const FormElementIdPrefix = "ui-form-";
const ExcludedCompanionTypes = new Set(["checkbox", "file", "radio"]);

/** The id of the hidden form `formId` stands for, as `WebForms.ElementId` writes it: an id holds no whitespace, so each is `_`. */
export function formElementId(formId: string): string {
    return FormElementIdPrefix + formId.replace(/[ \t\n\f\r]/g, "_");
}

/** Points `target` (and any companion inputs of its component) at the form of `formId`, or puts them back in the page's form. */
export function writeFormOwner(target: Element, formId: unknown): void {
    const previousId = target.getAttribute("form");
    const nextId = typeof formId === "string" && formId.trim().length > 0 ? formElementId(formId) : null;

    if (nextId !== null)
        ensureForm(nextId);

    setOrClearForm(target, nextId);
    syncCompanionInputs(target, nextId);

    if (previousId !== null && previousId !== nextId)
        pruneFormIfUnused(previousId);
}

/**
 * Makes the forms the fields under `scope` point at and the page does not hold: a FormId bound to the controller or drawn into a
 * client row, where the page lacks its hidden form.
 */
export function ensureFormOwners(scope: ParentNode): void {
    if (typeof document === "undefined" || document.body === null)
        return;

    if (scope instanceof Element)
        ensureFieldForm(scope);

    for (const field of scope.querySelectorAll("[form]"))
        ensureFieldForm(field);
}

/** Removes hidden `<form>` elements in `[data-ui-forms]` that no connected field or unmounted `<template>` still references. */
export function pruneUnusedFormOwners(): void {
    if (typeof document === "undefined" || document.body === null)
        return;

    const holder = document.body.querySelector(`[${FormsHolderAttribute}]`);

    if (holder === null)
        return;

    for (const form of [...holder.querySelectorAll("form")]) {
        const id = form.getAttribute("id");

        if (id !== null && id.startsWith(FormElementIdPrefix) && !isFormReferenced(id))
            form.remove();
    }
}

function setOrClearForm(field: Element, id: string | null): void {
    if (id === null) {
        if (field.hasAttribute("form"))
            field.removeAttribute("form");

        return;
    }

    if (field.getAttribute("form") !== id)
        field.setAttribute("form", id);
}

function syncCompanionInputs(target: Element, id: string | null): void {
    const owner = target.closest(ComponentSelector);

    if (owner === null)
        return;

    for (const field of owner.querySelectorAll("input, textarea")) {
        if (field !== target && field.closest(ComponentSelector) === owner && isCompanionInput(field))
            setOrClearForm(field, id);
    }
}

function isCompanionInput(field: Element): boolean {
    if (field.localName === "textarea")
        return true;

    const inputType = (field.getAttribute("type") ?? "text").toLowerCase();

    return !ExcludedCompanionTypes.has(inputType);
}

function ensureFieldForm(field: Element): void {
    const id = field.getAttribute("form");

    if (id !== null && id.startsWith(FormElementIdPrefix))
        ensureForm(id);
}

function pruneFormIfUnused(id: string): void {
    if (!id.startsWith(FormElementIdPrefix) || typeof document === "undefined" || document.body === null)
        return;

    const holder = document.body.querySelector(`[${FormsHolderAttribute}]`);

    if (holder === null || isFormReferenced(id))
        return;

    holder.querySelector(`form[id="${cssAttributeValue(id)}"]`)?.remove();
}

function isFormReferenced(id: string): boolean {
    return isFormReferencedInScope(document.body, `[form="${cssAttributeValue(id)}"]`);
}

function isFormReferencedInScope(scope: ParentNode, selector: string): boolean {
    if (scope.querySelector(selector) !== null)
        return true;

    for (const template of scope.querySelectorAll("template")) {
        if (template.content !== undefined && "querySelector" in template.content && isFormReferencedInScope(template.content, selector))
            return true;
    }

    return false;
}

function ensureForm(id: string): void {
    if (typeof document === "undefined" || document.body === null)
        return;

    const holder = formsHolder();

    if (holder.querySelector(`form[id="${cssAttributeValue(id)}"]`) !== null)
        return;

    // As the shell writes one: a submission is a no-op of `dialog`, never a navigation, and the browser's own checks stay off.
    const form = document.createElement("form");

    form.setAttribute("id", id);
    form.setAttribute("method", "dialog");
    form.setAttribute("novalidate", "");
    holder.appendChild(form);
}

function formsHolder(): Element {
    const holder = document.body.querySelector(`[${FormsHolderAttribute}]`);

    if (holder !== null)
        return holder;

    // Beside the root, as the shell writes it: a form may not stand inside the root's form.
    const created = document.createElement("div");

    created.setAttribute(FormsHolderAttribute, "");
    created.setAttribute("hidden", "");

    return document.body.appendChild(created);
}
