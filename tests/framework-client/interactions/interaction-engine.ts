// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ValueEndAttribute } from "../addressing/dom-attributes.ts";
import { findOwningComponentId, isPopoverToggle, resolveWritableBinding, ValueSyncEventNames } from "../addressing/dom-registry.ts";
import type { DomRegistry, EffectRunner } from "../addressing/dom-registry.ts";
import { collectEnclosingItemHosts, matchesDynamicParameters, sharesItemHosts } from "../addressing/dynamic-parameters.ts";
import { isComponentValueTarget, resolveEditedValueElement } from "../extensions/value-readers.ts";
import type { ValueReaderRegistry } from "../extensions/value-readers.ts";
import { getIdValue, getInteractionActionKind, isRowsOwn, rowKeysText } from "../metadata/metadata-index.ts";
import type {
    ClientEffect,
    ClientEffectTarget,
    DialogClientEffect,
    IdValue,
    InsertTextClientEffect,
    MetadataIndex,
    TargetedClientEffect,
    WebRenderInteractionMetadata,
    WebRenderPropertyReferenceMetadata
} from "../metadata/metadata-index.ts";
import { logWarn } from "../metadata/logger.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import type { PropertyPatchTarget, PropertyValueChange } from "../state/property-state-store.ts";
import { areValuesEqual } from "../state/value-equality.ts";
import { isCaretField } from "./caret-fields.ts";
import { isInert, isReadOnly } from "./interactive-state.ts";
import { focusedElement, handFocusOnIfHidden } from "./focus-handoff.ts";
import type { InteractionEvaluator } from "./interaction-evaluator.ts";
import type { InteractionIndex } from "./interaction-index.ts";

export type InteractionEventContext = {
    readonly name: string;
    readonly componentId: number;
    readonly dynamicParameters: readonly unknown[];
    readonly domEvent: Event;
};

export type InteractionEngineOptions = {
    readonly root?: ParentNode;
    readonly effects: EffectRunner;
    readonly dom: DomRegistry;
    readonly metadata: Pick<MetadataIndex, "getBindingById">;
    /** Reads a field the reader edited, as its binding would send it. */
    readonly valueReaders: Pick<ValueReaderRegistry, "readBound">;
    /** Where a value an event interaction wrote goes next: to the server, when the property is bound to write back. */
    readonly writeBack?: (target: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown) => void;
};

/** What a field the reader edits drives: the interactions reading it, and the row it stands in. */
type EditedSource = {
    readonly interactions: readonly WebRenderInteractionMetadata[];
    readonly dynamicParameters: readonly unknown[];
};

export class InteractionEngine {
    private readonly index: InteractionIndex;
    private readonly propertyPatchEngine: PropertyPatchTarget;
    private readonly evaluator: InteractionEvaluator;
    private readonly options: InteractionEngineOptions;
    private applyDepth = 0;

    // The value each source's rules last ran for, by source and row. A debounced field raises `change` at the reader's pause and the
    // browser raises its own when the reader leaves, with the same value: one edit, run once. A push moving the source resets it,
    // so the reader typing the old value again after it still runs.
    private readonly heard = new Map<string, unknown>();

    // The fields the reader moved since the last frame: a slider raises an input per step, and the copies reading it follow once a frame.
    private readonly moved = new Set<Element>();
    private frameRequested = false;

    // Fields rather than parameter properties, which a type-stripping loader cannot run.
    public constructor(index: InteractionIndex, propertyPatchEngine: PropertyPatchTarget, evaluator: InteractionEvaluator, options: InteractionEngineOptions) {
        this.index = index;
        this.propertyPatchEngine = propertyPatchEngine;
        this.evaluator = evaluator;
        this.options = options;
        this.propertyPatchEngine.addValueChangeHandler(change => this.applyPropertyInteractions(change));

        // The reader's own edit is never pushed back (docs/VALUES.md §3), so a rule reading the field hears it here, as it happens.
        const root = options.root ?? document;

        for (const eventName of ValueSyncEventNames)
            listen(root, eventName, domEvent => this.applyEditedValue(domEvent), true);

        // Caret fields preview local SetProperty rules on input (IME composition included); CopyValue previews once per animation frame.
        if (index.hasCopyValues === true || index.hasPropertyRules === true)
            listen(root, "input", domEvent => this.handleInput(domEvent), true);
    }

    public hasEvent(name: string): boolean {
        return this.index.hasEvent(name);
    }

    public hasEventForComponent(name: string, componentId: number): boolean {
        return this.index.hasEventForComponent(name, componentId);
    }

    public applyEvent(context: InteractionEventContext): void {
        const interactions = this.index.getEventInteractions(context.componentId, context.name);
        const source = context.domEvent?.target instanceof Element ? context.domEvent.target : null;

        for (const interaction of interactions) {
            if (isRowsOwn(interaction, context.dynamicParameters))
                this.applyInteraction(interaction, context.dynamicParameters, true, true, source);
        }
    }

    /**
     * Whether the event, raised in this row, is a row's own interaction's — one menu entry's press given an effect of its own — which
     * the page runs in place of the command the event carries for every other row.
     */
    public takesRowEvent(name: string, componentId: number, dynamicParameters: readonly unknown[]): boolean {
        for (const interaction of this.index.getEventInteractions(componentId, name)) {
            if (hasRowKey(interaction) && isRowsOwn(interaction, dynamicParameters))
                return true;
        }

        return false;
    }

    /** Runs the rules reading the field the reader changed, with the value it now holds; a bound field is sent on by the value engine. */
    private applyEditedValue(domEvent: Event): void {
        if (!(domEvent.target instanceof Element) || isPopoverToggle(domEvent))
            return;

        const target = resolveEditedValueElement(domEvent.target);

        if (isInert(target) || (domEvent.type === "change" && isReadOnly(target)))
            return;

        const edited = this.resolveEdited(target);

        if (edited === null)
            return;

        const value = this.options.valueReaders.readBound(target);
        const key = sourceKey(edited.interactions[0].source, edited.dynamicParameters);

        if (this.heard.has(key) && areValuesEqual(this.heard.get(key), value))
            return;

        this.heard.set(key, value);

        // Written back where the target binds so: the page changed that state itself, as an event interaction does.
        for (const interaction of edited.interactions)
            this.applyInteraction(interaction, edited.dynamicParameters, true, value);
    }

    /** The interactions reading a field the reader edits, and the row it stands in; none for a field no rule reads. */
    private resolveEdited(field: Element): EditedSource | null {
        const resolved = this.options.dom.resolveNearestComponent(field, () => true);

        if (resolved === null)
            return null;

        const writable = resolveWritableBinding(field, this.options.metadata);
        let interactions: readonly WebRenderInteractionMetadata[];

        if (writable === null) {
            if (!isComponentValueTarget(field, resolved.element))
                return null;

            interactions = field.hasAttribute(ValueEndAttribute) ? this.index.getEndValueInteractions(resolved.componentId) : this.index.getValueInteractions(resolved.componentId);
        }
        else if (writable.binding === undefined) {
            return null;
        }
        else {
            interactions = this.index.getPropertyInteractions(getIdValue(writable.binding.componentId), writable.binding.propertyId);
        }

        return interactions.length === 0 ? null : { interactions, dynamicParameters: resolved.dynamicParameters };
    }

    private handleInput(domEvent: Event): void {
        if (domEvent.target instanceof Element && (isInert(domEvent.target) || isReadOnly(domEvent.target)))
            return;

        if (this.index.hasPropertyRules === true && isCaretField(domEvent.target))
            this.applyCaretPreview(domEvent.target);

        if (this.index.hasCopyValues === true)
            this.queueMoved(domEvent);
    }

    /** Evaluates local property rules on a caret field as the reader types without writing back or firing effects before commit. */
    private applyCaretPreview(field: HTMLInputElement | HTMLTextAreaElement): void {
        const edited = this.resolveEdited(field);

        if (edited === null)
            return;

        const value = this.options.valueReaders.readBound(field);

        for (const interaction of edited.interactions) {
            if (getInteractionActionKind(interaction.actionKind) === "SetProperty" && isValidTarget(interaction.target))
                this.writeTarget(interaction.target, edited.dynamicParameters, this.evaluator.evaluate(interaction, value), true);
        }
    }

    private queueMoved(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        this.moved.add(resolveEditedValueElement(domEvent.target));

        if (this.frameRequested)
            return;

        this.frameRequested = true;
        requestAnimationFrame(this.applyMoved);
    }

    /** The copies reading each field moved since the last frame, from the value it holds now. */
    private readonly applyMoved = (): void => {
        this.frameRequested = false;

        for (const field of this.moved) {
            const edited = field.isConnected && !isInert(field) && !isReadOnly(field) ? this.resolveEdited(field) : null;

            if (edited === null)
                continue;

            const value = this.options.valueReaders.readBound(field);

            for (const interaction of edited.interactions) {
                // A preview only, never written back: the field's own commit sends the value once the reader lets go.
                if (getInteractionActionKind(interaction.actionKind) === "CopyValue" && isValidTarget(interaction.target))
                    this.writeTarget(interaction.target, edited.dynamicParameters, copiedValue(interaction, value), true);
            }
        }

        this.moved.clear();
    };

    private applyPropertyInteractions(change: PropertyValueChange): void {
        if (this.applyDepth > 8) {
            logWarn("interaction chain depth limit exceeded.", {
                componentId: getIdValue(change.reference.componentId),
                propertyId: change.reference.propertyId
            });

            return;
        }

        const interactions = this.index.getPropertyInteractions(
            getIdValue(change.reference.componentId),
            change.reference.propertyId
        );

        // Only a source the reader edited before: its rules ran for the pushed value too. A row only ever pushed records nothing, so the
        // map holds what the reader touched, not every row a list draws.
        const key = interactions.length > 0 ? sourceKey(change.reference, change.dynamicParameters) : null;

        if (key !== null && this.heard.has(key))
            this.heard.set(key, change.value);

        for (const interaction of interactions)
            this.applyInteraction(interaction, change.dynamicParameters, false, change.value, change.components[0] ?? null);
    }

    private applyInteraction(
        interaction: WebRenderInteractionMetadata,
        dynamicParameters: readonly unknown[],
        local: boolean,
        sourceValue: unknown,
        source: Element | null = null
    ): void {
        const actionKind = getInteractionActionKind(interaction.actionKind);

        if (actionKind === "Effect") {
            this.applyEffectInteraction(interaction, dynamicParameters, sourceValue, source);
            return;
        }

        const target = interaction.target;

        if (!isValidTarget(target))
            return;

        const nextValue = actionKind === "CopyValue" ? copiedValue(interaction, sourceValue) : this.evaluator.evaluate(interaction, sourceValue);
        const targetParameters = projectTargetParameters(getIdValue(target.componentId), dynamicParameters, source, this.options.dom, target.dynamicParameterComponentIds);

        if (targetParameters === null)
            return;

        this.writeTarget(target, targetParameters, nextValue, local);

        // Only what an event wrote: a property-sourced interaction answering a server change must not echo it back.
        if (local)
            this.options.writeBack?.(target, targetParameters, nextValue);
    }

    private writeTarget(target: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown, local: boolean): void {
        // A write hiding what holds the focus (a message's × collapsing the message) hands the focus on rather than drop it to the body.
        const focused = focusedElement();

        this.applyDepth++;

        try {
            this.propertyPatchEngine.applyPropertyValue(target, dynamicParameters, value, local);
        }
        finally {
            this.applyDepth--;
        }

        if (focused !== null)
            handFocusOnIfHidden(focused);
    }

    /** Runs the client effect a command would have returned, without the round trip. */
    private applyEffectInteraction(
        interaction: WebRenderInteractionMetadata,
        dynamicParameters: readonly unknown[],
        sourceValue: unknown,
        source: Element | null = null
    ): void {
        const effect = interaction.effect;

        if (effect === null || effect === undefined) {
            logWarn("effect interaction carries no effect.", interaction);
            return;
        }

        // Fires only while the condition holds; falseValue has no meaning for an effect.
        if (this.evaluator.matches(interaction, sourceValue)) {
            const sourceId = getIdValue(interaction.sourceEvent?.componentId);
            const resolvedSource = (effect as InsertTextClientEffect).itemValue === true && sourceId > 0
                ? this.options.dom.findComponent(sourceId, dynamicParameters) ?? source
                : source;

            this.options.effects.apply({
                effect: withScopeParameters(effect, dynamicParameters, resolvedSource, this.options.dom),
                dom: this.options.dom,
                row: dynamicParameters,
                ...(resolvedSource === null ? {} : { source: resolvedSource })
            });
        }
    }
}

function hasRowKey(interaction: WebRenderInteractionMetadata): boolean {
    const rowKey = interaction.sourceEvent?.rowKey;

    return rowKey !== null && rowKey !== undefined;
}

/** What a copy writes: the source's value, or the target's authored one (`falseValue`) while the source holds nothing or blank text. */
function copiedValue(interaction: WebRenderInteractionMetadata, value: unknown): unknown {
    const blank = value === null || value === undefined || (typeof value === "string" && value.trim().length === 0);

    return blank && interaction.falseValue !== undefined ? interaction.falseValue : value;
}

/**
 * Supplies the row an effect authored in an item template could not name at compile time: as many of its keys as the target stands
 * in, so a row's press still reaches a field outside the list (an emoji panel's tile inserting into the composer beside it).
 */
function withScopeParameters(effect: ClientEffect, dynamicParameters: readonly unknown[], source: Element | null, dom: Pick<DomRegistry, "findComponent">): ClientEffect {
    if (dynamicParameters.length === 0)
        return effect;

    const target = (effect as TargetedClientEffect).target;

    if (target !== undefined) {
        const scopedTarget = scopeComponentAddress(target, dynamicParameters, source, dom);

        return scopedTarget === target ? effect : { ...effect, target: scopedTarget };
    }

    const dialogSource = "source" in effect ? (effect as DialogClientEffect).source : undefined;

    if (dialogSource !== undefined) {
        const scopedSource = scopeComponentAddress(dialogSource, dynamicParameters, source, dom);

        return scopedSource === dialogSource ? effect : { ...effect, source: scopedSource };
    }

    return effect;
}

function scopeComponentAddress(address: ClientEffectTarget, dynamicParameters: readonly unknown[], source: Element | null, dom: Pick<DomRegistry, "findComponent">): ClientEffectTarget {
    if ((address.dynamicParameters?.length ?? 0) > 0)
        return address;

    const componentId = getIdValue(address.id);
    const projected = projectTargetParameters(componentId, dynamicParameters, source, dom);

    if (projected !== null)
        return projected.length === 0 ? address : { ...address, dynamicParameters: projected };

    return source !== null ? { ...address, id: 0 } : { ...address, dynamicParameters };
}

function projectTargetParameters(
    componentId: number,
    dynamicParameters: readonly unknown[],
    source: Element | null,
    dom: Pick<DomRegistry, "findComponent">,
    expectedHostIds?: readonly IdValue[]
): readonly unknown[] | null {
    if (dynamicParameters.length === 0 || componentId <= 0)
        return dynamicParameters;

    const sourceHosts = source !== null ? collectEnclosingItemHosts(source) : null;
    const maxDepth = sourceHosts !== null ? Math.min(dynamicParameters.length, sourceHosts.length) : dynamicParameters.length;

    for (let depth = maxDepth; depth >= 0; depth--) {
        const scope = dynamicParameters.slice(0, depth);
        const element = dom.findComponent(componentId, scope);

        // Rowless, `findComponent` answers a templated component by its first row too: only one standing in no row is the target.
        if (element !== null && matchesDynamicParameters(element, scope) && (sourceHosts === null || sharesItemHosts(element, sourceHosts, depth)))
            return scope;
    }

    if (dom.findComponent(componentId, []) !== null)
        return null;

    if (expectedHostIds !== undefined) {
        if (expectedHostIds.length > dynamicParameters.length)
            return null;

        if (sourceHosts !== null) {
            if (expectedHostIds.length > sourceHosts.length)
                return null;

            for (let i = 0; i < expectedHostIds.length; i++) {
                const expectedHostId = getIdValue(expectedHostIds[i]);
                const actualHostId = findOwningComponentId(sourceHosts[i]) ?? 0;

                if (expectedHostId > 0 && actualHostId > 0 && expectedHostId !== actualHostId)
                    return null;
            }
        }

        return dynamicParameters.slice(0, expectedHostIds.length);
    }

    if (sourceHosts === null)
        return dynamicParameters;

    return dynamicParameters.slice(0, maxDepth);
}

/** A source and its row, the row's parameters as text: a key sent as a number and read off the DOM as digits is one row. */
function sourceKey(source: WebRenderPropertyReferenceMetadata | null | undefined, dynamicParameters: readonly unknown[]): string {
    return JSON.stringify([getIdValue(source?.componentId), source?.propertyId ?? ""]) + rowKeysText(dynamicParameters);
}

function isValidTarget(target: WebRenderPropertyReferenceMetadata | null | undefined): target is WebRenderPropertyReferenceMetadata {
    return target !== null && target !== undefined && target.propertyId.length > 0;
}
