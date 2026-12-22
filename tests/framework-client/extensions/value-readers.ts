import {
    BindingAttributePrefix,
    ComponentSelector,
    FirstVisibleKeyAttribute,
    FirstVisibleKeyValueKind,
    FlyoutOpenClass,
    ItemsQueryAttribute,
    ItemsQueryValueKind,
    LastVisibleKeyAttribute,
    LastVisibleKeyValueKind,
    PaneLayoutAttribute,
    RadioBindValueIdAttribute,
    RadioValueAttribute,
    SelectedKeyAttribute,
    SelectedKeysAttribute,
    SplitterPositionAttribute,
    TabCaptionAttribute,
    TabPinnedAttribute,
    TabsSelectedAttribute,
    TextRenamedTitleAttribute,
    TreeDropTargetAttribute,
    TreeTitleAttribute,
    TrimInputAttribute,
    ValueBindingAttribute,
    ValueEndAttribute,
    ValueHolderAttribute,
    ValueKindAttribute
} from "../addressing/dom-attributes.ts";
import { logWarn } from "../metadata/logger.ts";

const TriggerTokenPadGlobalPattern = /\u2009/g;

/** Thin space (`U+2009`, ~2px inline pad per side) wrapped around each completed trigger token so its pill has balanced horizontal air. */
export const TriggerTokenPad = "\u2009";

/** Strips synthetic inline-pill padding (`U+2009`) so bound server values hold the plain text. */
export function stripTriggerTokenPadding(value: string): string {
    return value.includes(TriggerTokenPad) ? value.replace(TriggerTokenPadGlobalPattern, "") : value;
}

/** A splitter's position as written on it (`data-ui-splitter-position`): a share from 0 to 1, or null for none or text that is not one. */
export function parseShare(text: string | null): number | null {
    const share = text === null || text.length === 0 ? Number.NaN : Number(text);

    return share >= 0 && share <= 1 ? share : null;
}

export function toDomString(value: unknown): string {
    if (value === null || value === undefined)
        return "";

    if (typeof value === "string")
        return value;

    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
        return String(value);

    return JSON.stringify(value);
}

export function isNullishValue(value: unknown): boolean {
    return value === null || value === undefined;
}

/** Reads the value an element holds, for the kind named by its `data-ui-value-kind`. */
export type ValueReader = (element: Element) => unknown;

/** A value read as the framework reads it: by the kind an element names, by what it is, or off a root's value holder. */
export type ValueReading = {
    read(element: Element): unknown;
    /** Holds an element's value as the reader's until it is sent: a value the server pushes meanwhile is not written into it. */
    hold(element: Element): void;
    /** Lets a held value go, and puts the server's latest value back into the element. */
    release(element: Element): void;
    /** Writes a value into a bound element the way its binding writes a push, on that element's component alone. */
    write(element: Element, value: unknown): boolean;
    /** Resolves once the value the element's component sent last has been answered and its changes applied; at once with none in flight. */
    whenSettled(element: Element): Promise<void>;
    /** Whether a field refuses the value it holds by its own bounds and format, as the server would; a field the reader cannot change refuses nothing. */
    isRefused(element: Element): boolean;
};

export type ValueReaderRegistration = {
    readonly kind: string;
    readonly read: ValueReader;
};

/** Readers by kind; an element naming no kind is read by what it is. */
export class ValueReaderRegistry {
    private readonly readers = new Map<string, ValueReader>();

    public constructor(registrations?: Iterable<ValueReaderRegistration>) {
        for (const registration of BuiltInValueReaders)
            this.register(registration);

        for (const registration of registrations ?? [])
            this.register(registration);
    }

    public register(registration: ValueReaderRegistration): void {
        this.readers.set(registration.kind, registration.read);
    }

    public read(element: Element): unknown {
        const kind = element.getAttribute(ValueKindAttribute);

        if (kind === null)
            return readNativeValue(element);

        const reader = this.readers.get(kind);

        if (reader === undefined) {
            logWarn("value reader: no reader registered for this kind.", { kind });
            return null;
        }

        return reader(element);
    }

    /** The value as the binding wants it: trimmed where the component asked for that. */
    public readBound(element: Element): unknown {
        const value = this.read(element);

        return typeof value === "string" && element.hasAttribute(TrimInputAttribute)
            ? value.trim()
            : value;
    }

    /** The value of whatever is given: a field's own element, or a component's root, whose value may sit on an element inside it. */
    public readHeld(element: Element): unknown {
        const holder = resolveValueHolder(element);

        return holder === null ? null : this.read(holder);
    }
}

function readNativeValue(element: Element): unknown {
    if (element instanceof HTMLInputElement) {
        switch (element.type) {
            case "checkbox":
                return element.checked;
            case "number":
            case "range":
                return element.value.trim().length === 0 ? null : Number(element.value);
            default:
                return stripTriggerTokenPadding(element.value);
        }
    }

    if (element instanceof HTMLTextAreaElement)
        return stripTriggerTokenPadding(element.value);

    if (element instanceof HTMLSelectElement)
        return element.value;

    if (element instanceof HTMLDetailsElement)
        return element.open;

    return null;
}

const NativeValueSelector = "input, textarea, select, details";

/** The element a component keeps its value on: the one given if it names a kind or is a field, else its value holder. */
export function resolveValueHolder(element: Element): Element | null {
    if (element.hasAttribute(ValueKindAttribute) || element.matches(NativeValueSelector))
        return element;

    return element.querySelector(`[${ValueHolderAttribute}]`) ?? element.querySelector(`[${ValueKindAttribute}], ${NativeValueSelector}`);
}

/** Maps a native radio input inside a `checked-radio` group to the group root that owns the group's value. */
export function resolveEditedValueElement(target: Element): Element {
    if (typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement && target.type === "radio") {
        const group = target.closest(ComponentSelector);

        if (group?.getAttribute(ValueKindAttribute) === "checked-radio")
            return group;
    }

    return target;
}

/** Whether `target` is a value carrier of `component` rather than a popup or auxiliary inner control (such as a select's search box). */
export function isComponentValueTarget(target: Element, component: Element): boolean {
    return target.hasAttribute(ValueEndAttribute)
        || target.hasAttribute(ValueKindAttribute)
        || target.hasAttribute(ValueBindingAttribute)
        || target.hasAttribute(RadioBindValueIdAttribute)
        || target.getAttributeNames().some(name => name.startsWith(BindingAttributePrefix))
        || resolveValueHolder(component) === target;
}

// The kind names are WebValueKinds on the server; the attributes each reads are written by the engine named.
const BuiltInValueReaders: readonly ValueReaderRegistration[] = [
    // flyout-interaction-engine.ts
    { kind: "flyout-open", read: element => element.classList.contains(FlyoutOpenClass) },
    // grid-splitter-engine.ts: the share before the bar, none for the authored tracks
    { kind: "splitter-position", read: element => parseShare(element.getAttribute(SplitterPositionAttribute)) },
    // pane-container-engine.ts: the panes' names in the order of their places
    { kind: "pane-layout", read: element => element.getAttribute(PaneLayoutAttribute) },
    // tabs-engine.ts and tabs-view-engine.ts
    { kind: "tabs-selected", read: element => element.getAttribute(TabsSelectedAttribute) },
    // tabs-view-engine.ts: the order on the tab's root, the caption on its label
    { kind: "tab-caption", read: element => element.getAttribute(TabCaptionAttribute) },
    // tabs-view-engine.ts: the tab menu's pin, on the tab's pin
    { kind: "tab-pinned", read: element => element.hasAttribute(TabPinnedAttribute) },
    // text-rename-engine.ts: the title an inline rename wrote, on the text component's root
    { kind: "text-title", read: element => element.getAttribute(TextRenamedTitleAttribute) },
    // tree-engine.ts: the title a rename wrote, on the node's root
    { kind: "tree-title", read: element => element.getAttribute(TreeTitleAttribute) },
    { kind: "tree-drop-target", read: element => element.getAttribute(TreeDropTargetAttribute) ?? "" },
    // items-selection-engine.ts: the one key on the root, the JSON list on the host
    { kind: "selected-key", read: element => element.getAttribute(SelectedKeyAttribute) },
    { kind: "selected-keys", read: element => readJsonAttribute(element, SelectedKeysAttribute) },
    // the query element every items component renders: the viewer's terms, as an engine wrote them
    { kind: ItemsQueryValueKind, read: element => readJsonAttribute(element, ItemsQueryAttribute) },
    // visible-key-engine.ts: the key of the row at an items view's top or foot, none for a list with no rows
    { kind: FirstVisibleKeyValueKind, read: element => element.getAttribute(FirstVisibleKeyAttribute) },
    { kind: LastVisibleKeyValueKind, read: element => element.getAttribute(LastVisibleKeyAttribute) },
    // radio-group-sync-engine.ts
    { kind: "checked-radio", read: element => element.querySelector<HTMLInputElement>("input[type=\"radio\"]:checked")?.value ?? null },
    // toggle-button-engine.ts
    { kind: "pressed", read: element => element.getAttribute("aria-pressed") === "true" }
];

/** The list itself, not its text: the engine keeps it serialized only because an attribute is text. */
function readJsonAttribute(element: Element, name: string): unknown {
    const text = element.getAttribute(name);

    if (text === null || text.length === 0)
        return null;

    try {
        return JSON.parse(text) as unknown;
    }
    catch {
        logWarn("value reader: attribute is not valid JSON.", { name });
        return null;
    }
}

export function clearElementValue(element: Element): void {
    if (element.getAttribute(ValueKindAttribute) === "checked-radio") {
        element.removeAttribute(RadioValueAttribute);

        for (const radio of element.querySelectorAll<HTMLInputElement>("input[type=\"radio\"]"))
            radio.checked = false;

        return;
    }

    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
        element.checked = false;
        return;
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
        element.value = "";
}
