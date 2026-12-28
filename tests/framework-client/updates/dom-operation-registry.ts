// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import type { ResolvedPropertyAddress } from "../addressing/address-resolver.ts";
import { isAwaitingDeferredAssets } from "../addressing/deferred-surface.ts";
import { AutolinksAttribute, PlainTextAttribute, TooltipAttribute, TooltipImageAttribute, TooltipImagePlacementAttribute, TooltipPlacementAttribute, TooltipTitleAttribute, writeAttribute } from "../addressing/dom-attributes.ts";
import { isNullishValue, toDomString } from "../extensions/value-readers.ts";
import { getDomOperationKind, getValueCondition } from "../metadata/metadata-index.ts";
import type { WebDomOperation, WebDomOperationKind, WebValueCondition } from "../metadata/metadata-index.ts";
import { toIconClassName } from "../rendering/icon-value.ts";
import { applyInlineMarkup } from "../rendering/inline-markup.ts";
import { getClassFamily } from "../rendering/web-dom-converters.ts";
import { forgetWords } from "../rendering/client-strings.ts";
import { logError, logWarn } from "../metadata/logger.ts";
import { CardHeaderShownOperationKind, writeCardHeaderShown } from "./card-header.ts";
import { ContentFillsOperationKind, writeContentFills } from "./content-fills.ts";
import { DefaultWordsOperationKind, FallbackNameOperationKind, writeDefaultWords, writeFallbackName } from "./default-words.ts";
import { FormOwnerOperationKind, writeFormOwner } from "./form-owner.ts";
import { IconStandInOperationKind, writeIconStandIn } from "../rendering/icon-stand-in.ts";
import { MenuCurrentOperationKind, writeMenuCurrent } from "../rendering/menu-current.ts";
import { MenuIconsOperationKind, writeMenuIcons } from "../rendering/menu-icons.ts";
import { MenuSurfaceOperationKind, writeMenuSurface } from "./menu-surface.ts";
import { RowIdleOperationKind, writeRowIdle } from "../rendering/row-idle.ts";
import { syncStyleHook } from "../rendering/style-hooks.ts";
import { updateTooltip } from "../interactions/tooltip-engine.ts";
import { TooltipNameOperationKind, writeTooltipName } from "./tooltip-name.ts";

export type DomOperationContext = {
    readonly resolved: ResolvedPropertyAddress;
    readonly operation: WebDomOperation;
    readonly target: Element;
    readonly value: unknown;
    readonly convertedValue: unknown;
    readonly local: boolean;
};

export type DomOperationHandler = (context: DomOperationContext) => void;

export type DomOperationRegistration = {
    readonly kind: WebDomOperationKind;
    readonly handler: DomOperationHandler;
};

// What each class operation last wrote. A class the server painted is not here, so a first write clears its converter's family
// (getClassFamily) instead: the old class would stand beside the new one, and whichever the stylesheet ranks later would win.
const classOperationState = new WeakMap<Element, Map<string, string>>();
const attributeOperationState = new WeakMap<Element, Map<string, Set<string>>>();

export class DomOperationRegistry {
    private readonly handlers = new Map<string, DomOperationHandler>();
    private readonly overriddenDefaults = new Set<string>();
    private readonly pendingHydration: DomOperationContext[] = [];
    private isRegisteringDefaults = false;
    private hydrating = false;
    private version = 0;

    public constructor() {
        this.registerDefaults();
    }

    public get revision(): number {
        return this.version;
    }

    public beginHydration(): void {
        this.hydrating = true;
    }

    public endHydration(): void {
        this.hydrating = false;

        for (const context of this.pendingHydration.splice(0))
            this.apply(context);
    }

    public isOverriddenDefault(kind: string): boolean {
        return this.overriddenDefaults.has(kind);
    }

    public register(kind: WebDomOperationKind, handler: DomOperationHandler): void {
        const normalizedKind = getDomOperationKind(kind);

        if (!this.isRegisteringDefaults && this.handlers.has(normalizedKind))
            this.overriddenDefaults.add(normalizedKind);

        this.handlers.set(normalizedKind, handler);

        if (!this.isRegisteringDefaults)
            this.version++;
    }

    public apply(context: DomOperationContext): void {
        const operationKind = getDomOperationKind(context.operation.kind);
        const handler = this.handlers.get(operationKind);

        if (handler === undefined) {
            if (this.hydrating) {
                this.pendingHydration.push(context);
                return;
            }

            if (isAwaitingDeferredAssets(context.target))
                return;

            logWarn("DOM operation kind is not supported.", {
                kind: context.operation.kind,
                operation: context.operation
            });
            return;
        }

        // One operation that throws (a package's, or one missing its name) is logged and passed over: the property's other operations
        // and targets are still written, and the patch still records the value.
        try {
            handler(context);
        }
        catch (error) {
            logError("a DOM operation failed.", { kind: context.operation.kind, operation: context.operation, error });
        }
    }

    private registerDefaults(): void {
        this.isRegisteringDefaults = true;

        try {
            // Every write is guarded by what the element holds, since an attach replays the whole change set; a text or an attribute a
            // property writes is the property's from then on, so a word the chrome marked there is forgotten.
            this.register("Text", context => writeText(context));

        // An element the render marked as written takes its words as text: the operation is one per type, the mark is the instance's.
        this.register("Markup", context => {
            if (context.target.hasAttribute(PlainTextAttribute)) {
                writeText(context);
                return;
            }

            const raw = isNullishValue(context.convertedValue) ? "" : toDomString(context.convertedValue);

            applyInlineMarkup(context.target, raw.trim().length === 0 ? "" : raw, { autolinks: context.target.hasAttribute(AutolinksAttribute), insideLink: context.target.closest("a") !== null });
            forgetWords(context.target, null);
        });

        this.register("Attribute", context => {
            const name = requireOperationName(context.operation);

            forgetWords(context.target, name);

            // The raw value decides whether the attribute belongs there at all: an empty attribute is not an absent one. An operation
            // that converts null leaves it to its converter, for an attribute the first paint writes for no value.
            if ((context.operation.convertsNull !== true && isNullishValue(context.value)) || isNullishValue(context.convertedValue)) {
                writeAttribute(context.target, name, null);
                notifyTooltipAttribute(context.target, name);
                return;
            }

            writeAttribute(context.target, name, toDomString(context.convertedValue));
            notifyTooltipAttribute(context.target, name);
        });

        this.register("RemoveAttribute", context => {
            const name = requireOperationName(context.operation);

            forgetWords(context.target, name);
            writeAttribute(context.target, name, null);
            notifyTooltipAttribute(context.target, name);
        });

        this.register("ToggleAttribute", context => {
            const name = requireOperationName(context.operation);
            const condition = context.operation.condition ?? "HasValue";
            const enabled = !isNullishValue(context.value) && evaluateCondition(context.value, condition);
            const hasConverter = context.operation.converter !== null && context.operation.converter !== undefined && context.operation.converter.length > 0;
            // A presence flag with no value or converter of its own is written empty, as the first paint writes it.
            const value = context.operation.value ?? (!hasConverter || isNullishValue(context.convertedValue) ? "" : toDomString(context.convertedValue));

            toggleTrackedAttribute(context.target, createClassOperationKey(context), name, enabled, value);
        });

        this.register("Class", context => {
            const enabled = !isNullishValue(context.value) && evaluateCondition(context.value, context.operation.condition ?? "None");
            const className = enabled ? toDomString(context.convertedValue).trim() : "";

            replaceTrackedClass(context.target, createClassOperationKey(context), className, getClassFamily(context.operation.converter ?? ""));
        });

        this.register("ToggleClass", context => {
            const className = requireOperationName(context.operation);
            const enabled = !isNullishValue(context.value) && evaluateCondition(context.value, context.operation.condition ?? "IsTrue");

            context.target.classList.toggle(className, enabled);

            if (context.operation.converter !== null && context.operation.converter !== undefined && context.operation.converter.trim().length > 0) {
                const convertedClassName = enabled ? toDomString(context.convertedValue).trim() : "";

                replaceTrackedClass(context.target, createClassOperationKey(context), convertedClassName, getClassFamily(context.operation.converter));
            }
        });

        this.register("Style", context => {
            const name = requireOperationName(context.operation);
            const htmlElement = context.target as HTMLElement;

            if (isNullishValue(context.value) || isNullishValue(context.convertedValue) || context.convertedValue === "") {
                if (htmlElement.style.getPropertyValue(name).length > 0) {
                    htmlElement.style.removeProperty(name);
                    syncStyleHook(context.target, name);
                }

                return;
            }

            const style = toDomString(context.convertedValue);

            if (htmlElement.style.getPropertyValue(name) !== style) {
                htmlElement.style.setProperty(name, style);
                syncStyleHook(context.target, name);
            }
        });

        this.register("Data", () => { });

        this.register(TooltipNameOperationKind, context => writeTooltipName(context.resolved.component, context.target, requireOperationName(context.operation)));

        this.register(DefaultWordsOperationKind, context => writeDefaultWords(context.target, context.operation, context.convertedValue));

        this.register(FallbackNameOperationKind, context => writeFallbackName(context.resolved.component, context.target, context.operation, context.convertedValue));

        this.register(FormOwnerOperationKind, context => writeFormOwner(context.target, context.value));

        this.register(CardHeaderShownOperationKind, context => writeCardHeaderShown(context.resolved.component));

        this.register(RowIdleOperationKind, context => writeRowIdle(context.target));

        this.register(ContentFillsOperationKind, context => writeContentFills(context.target));

        this.register(MenuCurrentOperationKind, context => writeMenuCurrent(context.target));

        this.register(MenuIconsOperationKind, context => writeMenuIcons(context.resolved.component));

        // The host's mark that shows the icon, owned beside the value's own: a round icon with no value still shows, for its stand-in.
        // Given back only where the stand-in held it, so a mark the first paint wrote for a value is never taken by a shape's patch.
        this.register(IconStandInOperationKind, context => {
            const mark = writeIconStandIn(context.target);

            if (mark !== "keep")
                toggleTrackedAttribute(context.resolved.component, IconStandInOperationKind, requireOperationName(context.operation), mark === "show", "");
        });

        this.register(MenuSurfaceOperationKind, context => writeMenuSurface(context.target));

        this.register("Property", context => {
            const name = requireOperationName(context.operation);
            const target = context.target as unknown as Record<string, unknown>;
            // A field's `value` stringifies what it is given, and an absent fallback reaches here as undefined — the literal word; a box's `checked` is a boolean.
            const value = name === "checked" ? context.convertedValue === true : (isNullishValue(context.convertedValue) ? "" : toDomString(context.convertedValue));

            // Replaying an unchanged value moves the caret to the end on a field the viewer is typing in.
            if (target[name] !== value)
                target[name] = value;
        });
        }
        finally {
            this.isRegisteringDefaults = false;
            this.version = 0;
        }
    }
}

/** Writes the value as the element's text, guarded by what it holds; a word the chrome marked there is the property's from then on. */
function writeText(context: DomOperationContext): void {
    const raw = toDomString(context.convertedValue);
    const text = raw.trim().length === 0 ? "" : raw;

    if (context.target.textContent !== text)
        context.target.textContent = text;

    forgetWords(context.target, null);
}

function evaluateCondition(value: unknown, condition: WebValueCondition): boolean {
    switch (getValueCondition(condition)) {
        case "None":
            return true;
        case "HasValue":
            return !isNullishValue(value);
        case "HasText":
            return typeof value === "string"
                ? value.trim().length > 0
                : !isNullishValue(value) && String(value).trim().length > 0;
        case "IsTrue":
            return value === true;
        case "IsFalse":
            return value === false;
        case "DrawsIcon":
            return toIconClassName(value).length > 0;
        default:
            return !isNullishValue(value);
    }
}

// An attribute two properties both assert stays until neither wants it.
function toggleTrackedAttribute(element: Element, key: string, name: string, enabled: boolean, value: string): void {
    let state = attributeOperationState.get(element);

    if (state === undefined) {
        state = new Map<string, Set<string>>();
        attributeOperationState.set(element, state);
    }

    let owners = state.get(name);

    if (owners === undefined) {
        owners = new Set<string>();
        state.set(name, owners);
    }

    if (enabled) {
        owners.add(key);
        writeAttribute(element, name, value);
        return;
    }

    owners.delete(key);

    if (owners.size === 0) {
        writeAttribute(element, name, null);
    }
}

function replaceTrackedClass(element: Element, key: string, nextClass: string, family?: (className: string) => boolean): void {
    let state = classOperationState.get(element);

    if (state === undefined) {
        state = new Map<string, string>();
        classOperationState.set(element, state);
    }

    const previousClass = state.get(key);

    if (previousClass === undefined && family !== undefined) {
        for (const className of Array.from(element.classList)) {
            if (className !== nextClass && family(className))
                element.classList.remove(className);
        }
    }

    // The same class again would be a remove and an add: two mutations and a restyle to end where it began.
    if (previousClass === nextClass) {
        if (nextClass.length > 0 && !element.classList.contains(nextClass))
            element.classList.add(nextClass);

        return;
    }

    if (previousClass !== undefined && previousClass.length > 0)
        element.classList.remove(previousClass);

    if (nextClass.length === 0) {
        state.delete(key);
        return;
    }

    element.classList.add(nextClass);
    state.set(key, nextClass);
}

function createClassOperationKey(context: DomOperationContext): string {
    return `${context.resolved.componentId}:${context.resolved.propertyId}:${context.operation.kind}:${context.operation.name ?? ""}:${context.operation.converter ?? ""}`;
}

function requireOperationName(operation: WebDomOperation): string {
    const name = operation.name;

    if (name === null || name === undefined || name.trim().length === 0)
        throw new Error(`Operation '${operation.kind}' requires a name.`);

    return name;
}

function notifyTooltipAttribute(target: Element, name: string): void {
    if (name === TooltipAttribute || name === TooltipTitleAttribute || name === TooltipImageAttribute || name === TooltipImagePlacementAttribute || name === TooltipPlacementAttribute)
        updateTooltip(target);
}
