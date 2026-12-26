// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import type { AddressResolver, BoundElement, ResolvedPropertyAddress } from "../addressing/address-resolver.ts";
import { ownMarkedElements, resolveOperationElements } from "../addressing/operation-targets.ts";
import { ComponentKeyAttribute, ComponentSelector, IntoAttributePrefix, ValueBindingAttribute, toKebabCase } from "../addressing/dom-attributes.ts";
import { readComponentId, resolveWritableBinding } from "../addressing/dom-registry.ts";
import { closestLogical, collectDynamicParameters, logicalParentOf, readParameterCount, trimTrailingWildcardParameters } from "../addressing/dynamic-parameters.ts";
import { clearElementValue } from "../extensions/value-readers.ts";
import type { ConverterRegistry } from "../extensions/converters.ts";
import { getBindingParameterKind, getIdValue, rowKeysText } from "../metadata/metadata-index.ts";
import type { WebDomOperation, WebRenderBindingMetadata, WebRenderPropertyReferenceMetadata } from "../metadata/metadata-index.ts";
import { shownValue } from "../rendering/client-strings.ts";
import { isAuthorText, isPhrase } from "../rendering/words.ts";
import { logDebug, logError, logWarn } from "../metadata/logger.ts";
import type { PropertyStateRow, PropertyStateStore, PropertyValueChange, PropertyValueChangeHandler } from "../state/property-state-store.ts";
import type { DomOperationRegistry } from "./dom-operation-registry.ts";
import type { ValueBindingEngine } from "./value-binding-engine.ts";
import { markupWords, readsMarkup } from "../rendering/shown-words.ts";
import type { MarkupWords } from "../rendering/shown-words.ts";

export type { PropertyValueChange, PropertyValueChangeHandler } from "../state/property-state-store.ts";

type PatchExtensions = {
    readonly converters: Pick<ConverterRegistry, "convert">;
};

/** The value engine's word on a field a push lands on: whether it holds an edit, and whether it keeps this push out (docs/VALUES.md §3). */
type HeldFields = Pick<ValueBindingEngine, "isHeld" | "holdsPush"> & {
    notePushed?(element: Element): void;
};

const NoHeldFields: HeldFields = { isHeld: () => false, holdsPush: () => false };

export class PropertyPatchEngine {
    private readonly addressResolver: AddressResolver;
    private readonly operations: DomOperationRegistry;
    private readonly extensions: PatchExtensions;
    private readonly state: PropertyStateStore;
    private readonly valueChangeHandlers = new Set<PropertyValueChangeHandler>();
    private readonly deferredNotifications = new Set<string>();

    // The value engine's, set once it exists: it is built after this engine, which half the page's engines need first.
    private held: HeldFields = NoHeldFields;
    private restoring = false;

    // Fields rather than parameter properties, which a type-stripping loader cannot run.
    public constructor(addressResolver: AddressResolver, operations: DomOperationRegistry, extensions: PatchExtensions, state: PropertyStateStore) {
        this.addressResolver = addressResolver;
        this.operations = operations;
        this.extensions = extensions;
        this.state = state;
    }

    /** Names the elements a pushed value must not be written into: fields holding an edit the server has not taken yet (docs/VALUES.md §4). */
    public setHeldTargets(held: HeldFields): void {
        this.held = held;
    }

    /** Whether a pushed value is kept out of the element: a field's edit still unsent or unanswered. */
    public isHeldTarget(target: Element): boolean {
        return this.held.isHeld(target);
    }

    public addValueChangeHandler(handler: PropertyValueChangeHandler): () => void {
        this.valueChangeHandlers.add(handler);

        return () => this.valueChangeHandlers.delete(handler);
    }

    public applyPropertyValue(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown, local: boolean, forceNotify = false): void {
        const resolvedAddresses = this.addressResolver.resolveProperties(reference, dynamicParameters);
        // The words the value shows, looked up once, here; the state below keeps the value itself, so a switch can look it up again.
        const shown = this.shownValue(reference, value);
        // Only a phrase reads otherwise where its words are markup, its arguments escaped; every other value is one value everywhere.
        const markup = markupWords(value, this.extensions.converters);
        let held = false;

        if (resolvedAddresses.length === 0) {
            // Reported only for a component on the page (a template's has no element yet); an item-scoped patch names every variant
            // reading the property, and those not drawing this row are no fault.
            if (this.addressResolver.hasRenderedComponent(reference)) {
                const details = { reference, dynamicParameters, value, local };

                if (dynamicParameters.length > 0 && typeof (reference as WebRenderBindingMetadata).itemTemplate === "string")
                    logDebug("item-scoped property address names a template variant that does not draw this row.", details);
                else
                    logWarn("property address could not be resolved.", details);
            }
        }
        else {
            // Converted once per operation, not per address: every instance shares one property definition.
            for (const operation of resolvedAddresses[0].definition.operations) {
                const convertedValue = this.extensions.converters.convert(operation.converter, shown);

                for (const resolved of resolvedAddresses) {
                    const targets = this.addressResolver.resolveOperationTargets(resolved, operation);

                    if (targets.length === 0) {
                        if (operation.optional !== true) {
                            logWarn("property operation target was not found.", {
                                reference,
                                operation
                            });
                        }

                        continue;
                    }

                    for (const target of targets) {
                        // Still recorded in the state below, so going back to the server's value finds the latest one.
                        if (!local && !this.restoring && this.holdsProperty(target, reference.propertyId, value)) {
                            held = true;
                            continue;
                        }

                        this.applyOperation(resolved, operation, target, shown, convertedValue, markup, local);

                        if (!local && !this.restoring)
                            this.held.notePushed?.(target);
                    }
                }
            }
        }

        const notificationKey = deferredNotificationKey(reference, dynamicParameters);
        const changed = this.state.set(reference, dynamicParameters, value, () => rowsOf(resolvedAddresses[0]?.component, dynamicParameters));

        // A held element hears nothing while held, or its editor would overwrite the reader's value; remember to notify if that value lands later.
        if (held) {
            this.deferredNotifications.add(notificationKey);
            return;
        }

        const deferred = this.deferredNotifications.delete(notificationKey);

        if (!changed && !deferred && !this.restoring && !forceNotify)
            return;

        this.notifyValueChanged({
            reference,
            propertyName: resolvedAddresses[0]?.propertyName ?? this.addressResolver.getPropertyName(reference.propertyId) ?? "",
            dynamicParameters,
            value: shown,
            local,
            components: resolvedAddresses.map(resolved => resolved.component)
        });
    }

    private shownValue(reference: WebRenderPropertyReferenceMetadata, value: unknown): unknown {
        return shownValue(value, () => this.addressResolver.isTranslatable(reference));
    }

    /** Whether this push is the held edit: only the bound value; an element held with no binding holds every property. */
    private holdsProperty(target: Element, propertyId: string, value: unknown): boolean {
        const bindingId = target.getAttribute(ValueBindingAttribute);

        if (bindingId === null)
            return this.held.isHeld(target);

        const binding = this.addressResolver.getBindingById(Number(bindingId));

        // A read-only pushed mid-edit must still land.
        if (binding !== undefined && binding.propertyId !== propertyId)
            return false;

        return this.held.holdsPush(target, value);
    }

    /**
     * Writes the shown value through one operation onto `target` — a phrase's words as inline markup reads them where the target reads
     * markup (`markup`, null for any other value).
     */
    private applyOperation(resolved: ResolvedPropertyAddress, operation: WebDomOperation, target: Element, shown: unknown, convertedValue: unknown, markup: MarkupWords | null, local: boolean): void {
        if (markup !== null && readsMarkup(operation, target))
            this.operations.apply({ resolved, operation, target, value: markup.value, convertedValue: markup.convertedFor(operation), local });
        else
            this.operations.apply({ resolved, operation, target, value: shown, convertedValue, local });
    }

    /** Whether a value is already recorded in state for `reference` and `dynamicParameters`. */
    public hasRecordedValue(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): boolean {
        return this.state.has(reference, dynamicParameters);
    }

    /**
     * Records a value the page already shows — one it sent, or the reader's edit — as the property's latest, telling no handler: the
     * server echoes none, and its old value pushed later would read as no change. The change it made, or null where the state held it.
     */
    public recordValue(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown): PropertyValueChange | null {
        const resolvedAddresses = this.addressResolver.resolveProperties(reference, dynamicParameters);

        this.deferredNotifications.delete(deferredNotificationKey(reference, dynamicParameters));

        if (!this.state.set(reference, dynamicParameters, value, () => rowsOf(resolvedAddresses[0]?.component, dynamicParameters)))
            return null;

        return {
            reference,
            propertyName: resolvedAddresses[0]?.propertyName ?? this.addressResolver.getPropertyName(reference.propertyId) ?? "",
            dynamicParameters,
            value: this.shownValue(reference, value),
            local: true,
            components: resolvedAddresses.map(resolved => resolved.component)
        };
    }

    /** Records an unconfirmed local edit on a watched source without mutating the confirmed server baseline. */
    public recordEditedValue(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown): PropertyValueChange | null {
        const resolvedAddresses = this.addressResolver.resolveProperties(reference, dynamicParameters);

        if (!this.state.setEdited(reference, dynamicParameters, value))
            return null;

        return {
            reference,
            propertyName: resolvedAddresses[0]?.propertyName ?? this.addressResolver.getPropertyName(reference.propertyId) ?? "",
            dynamicParameters,
            value: this.shownValue(reference, value),
            local: true,
            components: resolvedAddresses.map(resolved => resolved.component)
        };
    }

    /**
     * Replays recorded server values onto components just mounted from an inert dialog template, notifying derived UI engines.
     */
    public replayComponents(componentIds: ReadonlySet<number>): void {
        if (componentIds.size === 0)
            return;

        for (const entry of [...this.state.entries()]) {
            if (componentIds.has(getIdValue(entry.reference.componentId)))
                this.applyPropertyValue(entry.reference, entry.dynamicParameters, entry.value, false, true);
        }
    }

    /**
     * Writes every recorded translatable value again in the table's language — only those `only` names, where given; the state is
     * unchanged, so no handler hears it.
     */
    public rewriteWords(only?: (value: unknown) => boolean, beforeFirstMatch?: () => void): void {
        let notified = false;

        for (const entry of [...this.state.entries()]) {
            const value = entry.value;
            // An author's text as a whole value reads as the plain string it stands for (`shownValue`).
            const translatable = typeof value === "string" || isAuthorText(value)
                ? this.addressResolver.isTranslatable(entry.reference)
                : isPhrase(value);

            if (translatable && (only === undefined || only(value))) {
                if (!notified) {
                    notified = true;
                    beforeFirstMatch?.();
                }

                this.applyPropertyValue(entry.reference, entry.dynamicParameters, value, false);
            }
        }
    }

    /** Writes a rendered value (a key or a phrase) on one component element in the table's language; unrecorded, since only its words changed. */
    public rewriteStatic(component: Element, reference: WebRenderPropertyReferenceMetadata, value: unknown): void {
        const resolved = this.addressResolver.resolvePropertyOn(component, reference);

        if (resolved === null)
            return;

        // The element the render marked for the value: the component's own, never a component's inside it of the same property.
        const marked = `[${IntoAttributePrefix}${toKebabCase(resolved.propertyName)}]`;

        this.applyOperations(resolved, value, this.shownValue(reference, value), operation => resolveOperationElements(component, operation, () => ownMarkedElements(component, marked)));
    }

    /** Writes a value's shown words on one component, every operation converted once, onto the targets `targetsOf` names for it. */
    private applyOperations(resolved: ResolvedPropertyAddress, value: unknown, shown: unknown, targetsOf: (operation: WebDomOperation) => Iterable<Element>): void {
        const markup = markupWords(value, this.extensions.converters);

        for (const operation of resolved.definition.operations) {
            const convertedValue = this.extensions.converters.convert(operation.converter, shown);

            for (const target of targetsOf(operation))
                this.applyOperation(resolved, operation, target, shown, convertedValue, markup, true);
        }
    }

    /**
     * Applies a property to one component element, not every element its id addresses: a part a package drew and keeps in step. Given
     * a bound element, it lands where a push of that binding does, and on the element (a text input's value on its input, not its label).
     */
    public applyToComponent(component: Element, reference: WebRenderPropertyReferenceMetadata, value: unknown, bound?: BoundElement): boolean {
        const resolved = this.addressResolver.resolvePropertyOn(component, reference, bound);

        if (resolved === null)
            return false;

        // Local, and not recorded: the state a push restores from is the id's, not the element's.
        const shown = this.shownValue(reference, value);

        this.applyOperations(resolved, value, shown, operation => this.addressResolver.resolveOperationTargets(resolved, operation));

        this.notifyValueChanged({ reference, propertyName: resolved.propertyName, dynamicParameters: [], value: shown, local: true, components: [component] });
        return true;
    }

    /**
     * Writes an element's bound value as a push would, on its component alone: through `data-ui-bind-value`, or the binding named;
     * false where no binding writes the element.
     */
    public writeBoundValue(element: Element, value: unknown, bindingId = Number(element.getAttribute(ValueBindingAttribute))): boolean {
        const binding = this.addressResolver.getBindingById(bindingId);
        const component = closestLogical(element, ComponentSelector);

        if (binding === undefined || component === null)
            return false;

        return this.applyToComponent(component, { componentId: binding.componentId, propertyId: binding.propertyId }, value, { bindingId, element });
    }

    /** Puts an element's bound value back to what the server last pushed, or clears one it never pushed: a draft let go of. */
    public restoreBoundValue(element: Element, dynamicParameters: readonly unknown[]): void {
        const binding = resolveWritableBinding(element, this.addressResolver)?.binding
            ?? this.addressResolver.getBindingById(Number(element.getAttribute(ValueBindingAttribute)));

        if (binding === undefined)
            return;

        const reference: WebRenderPropertyReferenceMetadata = { componentId: binding.componentId, propertyId: binding.propertyId };
        this.state.clearEdited(reference, dynamicParameters);

        const confirmedParameters = this.state.hasConfirmed(reference, dynamicParameters)
            ? dynamicParameters
            : resolvePushedBindingParameters(binding, dynamicParameters);

        if (confirmedParameters === null || !this.state.hasConfirmed(reference, confirmedParameters)) {
            clearElementValue(element);
            this.deferredNotifications.delete(deferredNotificationKey(reference, dynamicParameters));
            const resolvedAddresses = this.addressResolver.resolveProperties(reference, dynamicParameters);

            this.notifyValueChanged({
                reference,
                propertyName: resolvedAddresses[0]?.propertyName ?? this.addressResolver.getPropertyName(reference.propertyId) ?? "",
                dynamicParameters,
                value: undefined,
                local: false,
                components: resolvedAddresses.map(resolved => resolved.component)
            });

            return;
        }

        // A restore is the reader letting the edit go, so it is written even into a field that holds one.
        this.restoring = true;

        try {
            this.applyPropertyValue(reference, dynamicParameters, this.state.getConfirmed(reference, confirmedParameters), false);
        }
        finally {
            this.restoring = false;
        }
    }

    private notifyValueChanged(change: PropertyValueChange): void {
        // One handler that throws is logged and passed over: the others still hear the change, and the patch still lands.
        for (const handler of this.valueChangeHandlers) {
            try {
                handler(change);
            }
            catch (error) {
                logError("a value-change handler failed.", { change, error });
            }
        }
    }
}

function deferredNotificationKey(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[]): string {
    return `${getIdValue(reference.componentId)}:${reference.propertyId}:${rowKeysText(dynamicParameters)}`;
}

function resolvePushedBindingParameters(binding: WebRenderBindingMetadata, dynamicParameters: readonly unknown[]): readonly unknown[] | null {
    const parameters = binding.itemTemplateParameters ?? [];

    if (parameters.length === 0)
        return [];

    const resolved: unknown[] = [];
    let keyIndex = 0;

    for (const parameter of parameters) {
        const kind = getBindingParameterKind(parameter.kind);

        if (kind === "Dynamic") {
            if (keyIndex >= dynamicParameters.length)
                return null;

            resolved.push(dynamicParameters[keyIndex++]);
        }
        else if (kind === "Scope") {
            if (keyIndex >= dynamicParameters.length)
                return null;

            resolved.push(null);
            keyIndex++;
        }
    }

    return resolved;
}

/** The owning rows of a property entry, innermost first: root entries own none, and prefix/wildcard pushes skip unaddressed inner depths. */
function rowsOf(element: Element | undefined, dynamicParameters: readonly unknown[]): PropertyStateRow[] {
    if (element === undefined || dynamicParameters.length === 0)
        return [];

    const enclosing: PropertyStateRow[] = [];
    let row = closestLogical(element, `[${ComponentKeyAttribute}]`);

    while (row !== null) {
        const parent = logicalParentOf(row);
        const owner = parent === null ? null : closestLogical(parent, ComponentSelector);
        const host = owner === null ? 0 : readComponentId(owner);
        const key = row.getAttribute(ComponentKeyAttribute);

        if (owner !== null && host > 0 && key !== null)
            enclosing.push({ host, hostParameters: collectDynamicParameters(owner, readParameterCount(owner)), key });

        row = parent === null ? null : closestLogical(parent, `[${ComponentKeyAttribute}]`);
    }

    enclosing.reverse();

    const rows: PropertyStateRow[] = [];
    const limit = Math.min(enclosing.length, dynamicParameters.length);

    for (let depth = limit - 1; depth >= 0; depth--) {
        if (dynamicParameters[depth] === null || dynamicParameters[depth] === undefined)
            continue;

        const entry = enclosing[depth];
        const expectedHostParameters = trimTrailingWildcardParameters(dynamicParameters.slice(0, depth));
        const hostParameters = expectedHostParameters.length < entry.hostParameters.length
            ? expectedHostParameters
            : entry.hostParameters;

        rows.push(hostParameters === entry.hostParameters ? entry : { host: entry.host, hostParameters, key: entry.key });
    }

    return rows;
}
