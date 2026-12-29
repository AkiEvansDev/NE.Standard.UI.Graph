// With extensions: the node test runner loads this module as is.
import { ComponentKeyAttribute, ComponentParameterCountAttribute, GroupAnchorAttribute, ItemsHostAttribute } from "./dom-attributes.ts";
import { logWarn } from "../metadata/logger.ts";

const logicalParents = new WeakMap<Element, Element>();

/** Gives a portaled element (an expanded field or its moved header action) the logical parent it left behind in the page's tree. */
export function setLogicalParent(element: Element, parent: Element | null): void {
    if (parent === null)
        logicalParents.delete(element);
    else
        logicalParents.set(element, parent);
}

/** The element's logical parent when portaled, else its DOM `parentElement`. */
export function logicalParentOf(element: Element): Element | null {
    return logicalParents.get(element) ?? element.parentElement ?? null;
}

/** `element.closest(selector)` walking across `logicalParentOf` boundaries when a subtree is portaled into a modal overlay. */
export function closestLogical<TElement extends Element = Element>(element: Element, selector: string): TElement | null {
    let current: Element | null | undefined = element;

    while (current !== null && current !== undefined) {
        if (!logicalParents.has(current) && current.parentElement === undefined)
            return typeof current.closest === "function" ? current.closest<TElement>(selector) : null;

        const matched = typeof current.matches === "function"
            ? current.matches(selector)
            : typeof current.closest === "function" && current.closest(selector) === current;

        if (matched)
            return current as TElement;

        current = logicalParentOf(current);
    }

    return null;
}

export function readParameterCount(element: Element): number {
    return readNumberAttribute(element, ComponentParameterCountAttribute);
}

export type EnclosingRowEntry = {
    readonly row: Element;
    readonly itemsHost: Element | null;
    readonly key: string;
};

/** Every deduplicated enclosing row from `element` up to the root, outermost first (one entry per enclosing `[data-ui-items-host]`). */
export function collectEnclosingRowEntries(element: Element): EnclosingRowEntry[] {
    const entries: EnclosingRowEntry[] = [];
    let current: Element | null = element;
    let host: Element | null = null;

    while (current !== null) {
        const parameter = readDynamicParameter(current);

        if (parameter !== undefined) {
            const own = closestLogical(current, ItemsHostSelector);

            if (own === null || own !== host)
                entries.push({ row: current, itemsHost: own, key: String(parameter) });

            host = own;
        }

        current = logicalParentOf(current);
    }

    entries.reverse();
    return entries;
}

/** Every enclosing items-host element from `element` up to the root, outermost first. */
export function collectEnclosingItemHosts(element: Element): Element[] {
    const hosts: Element[] = [];

    for (const entry of collectEnclosingRowEntries(element)) {
        if (entry.itemsHost !== null)
            hosts.push(entry.itemsHost);
    }

    return hosts;
}

/** Whether `target` stands under the same outer `depth` `[data-ui-items-host]` containers as `sourceHosts`. */
export function sharesItemHosts(target: Element, sourceHosts: readonly Element[], depth: number): boolean {
    if (depth === 0)
        return true;

    const targetHosts = collectEnclosingItemHosts(target);

    if (targetHosts.length < depth)
        return false;

    for (let i = 0; i < depth; i++) {
        if (targetHosts[i] !== sourceHosts[i])
            return false;
    }

    return true;
}

/** Every enclosing row key from `element` up to the root of its current DOM or `<template>` fragment, outermost first. */
export function collectEnclosingParameters(element: Element): unknown[] {
    return collectEnclosingRowEntries(element).map(entry => entry.key);
}

export function collectDynamicParameters(element: Element, expectedCount: number): unknown[] {
    if (expectedCount <= 0)
        return [];

    const parameters: unknown[] = [];
    let current: Element | null = element;
    let host: Element | null = null;

    while (current !== null && parameters.length < expectedCount) {
        const parameter = readDynamicParameter(current);

        if (parameter !== undefined) {
            const own = closestLogical(current, ItemsHostSelector);

            if (own === null || own !== host)
                parameters.push(parameter);

            host = own;
        }

        current = logicalParentOf(current);
    }

    parameters.reverse();

    if (parameters.length !== expectedCount) {
        logWarn("dynamic parameter count mismatch.", {
            expectedCount,
            actualCount: parameters.length,
            element
        });
    }

    return parameters;
}

/** Whether `parameters` carries at least one `null` or `undefined` wildcard slot for an enclosing skipped row scope. */
export function hasWildcardDynamicParameter(parameters: readonly unknown[]): boolean {
    for (let i = 0; i < parameters.length; i++) {
        if (parameters[i] === null || parameters[i] === undefined)
            return true;
    }

    return false;
}

/** Whether `actual` begins with `expected`, treating `null` or `undefined` in `expected` as a wildcard matching any concrete row key. */
export function matchesDynamicParameterPrefix(actual: readonly unknown[], expected: readonly unknown[]): boolean {
    if (actual.length < expected.length)
        return false;

    for (let i = 0; i < expected.length; i++) {
        const pattern = expected[i];

        if (pattern !== null && pattern !== undefined && (actual[i] === null || actual[i] === undefined || String(actual[i]) !== String(pattern)))
            return false;
    }

    return true;
}

/** Strips trailing `null` or `undefined` wildcard slots, leaving the owning collection's pushed parameter address. */
export function trimTrailingWildcardParameters(parameters: readonly unknown[]): readonly unknown[] {
    let end = parameters.length;

    while (end > 0 && (parameters[end - 1] === null || parameters[end - 1] === undefined))
        end--;

    return end === parameters.length ? parameters : parameters.slice(0, end);
}

export function matchesDynamicParameters(element: Element, expectedParameters: readonly unknown[]): boolean {
    const actualCount = readParameterCount(element);

    if (actualCount !== expectedParameters.length)
        return false;

    if (actualCount === 0)
        return true;

    const actualParameters = collectDynamicParameters(element, actualCount);

    return actualParameters.length === expectedParameters.length && matchesDynamicParameterPrefix(actualParameters, expectedParameters);
}

/** Whether the element's row keys begin with `expectedParameters`, outermost first, so an outer row addresses copies inside nested lists. */
export function startsWithDynamicParameters(element: Element, expectedParameters: readonly unknown[]): boolean {
    if (expectedParameters.length === 0)
        return true;

    const actualCount = readParameterCount(element);

    if (actualCount < expectedParameters.length)
        return false;

    const actualParameters = collectDynamicParameters(element, actualCount);

    return matchesDynamicParameterPrefix(actualParameters, expectedParameters);
}

/** Whether the element's row keys end with `keys`, innermost last, so one in a template matches its inner part; no keys match all. */
export function endsWithDynamicParameters(element: Element, keys: readonly unknown[]): boolean {
    let index = keys.length - 1;
    let current: Element | null = element;
    let host: Element | null = null;

    while (current !== null && index >= 0) {
        const key = readDynamicParameter(current);

        if (key !== undefined) {
            const own = closestLogical(current, ItemsHostSelector);

            if (own === null || own !== host) {
                const expected = keys[index];

                if (expected !== null && expected !== undefined && key !== String(expected))
                    return false;

                index--;
            }

            host = own;
        }

        current = logicalParentOf(current);
    }

    return index < 0;
}

export function readNumberAttribute(element: Element, name: string): number {
    const value = element.getAttribute(name);

    if (value === null || value.trim().length === 0)
        return 0;

    const result = Number(value);

    return Number.isInteger(result) ? result : 0;
}

// One key per list: a composite's cell and a menu's submenu repeat their row's key inside the row, under the row's own host, which
// a list nested in another's row would read twice (a submenu's list in a row's context menu, looked for under its entry's key twice).
const ItemsHostSelector = `[${ItemsHostAttribute}]`;

// Keys only: every item collection is keyed, so an element with no key introduces no scope; a positional fallback would misaddress.
// A group header stands in the row it is drawn from, as the server renders it.
function readDynamicParameter(element: Element): unknown {
    return element.getAttribute(ComponentKeyAttribute) ?? element.getAttribute(GroupAnchorAttribute) ?? undefined;
}
