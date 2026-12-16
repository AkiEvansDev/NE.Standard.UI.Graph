// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ComponentIdAttribute, ComponentSelector, ValueEndAttribute, ValueKindAttribute } from "../addressing/dom-attributes.ts";
import { findOwningComponentId } from "../addressing/dom-registry.ts";
import { resolveValueHolder } from "../extensions/value-readers.ts";
import type { ValueReaderRegistry } from "../extensions/value-readers.ts";
import { isInert, isReadOnly } from "../interactions/interactive-state.ts";
import { getIdValue } from "../metadata/metadata-index.ts";
import type { MetadataIndex, WebRenderPropertyReferenceMetadata } from "../metadata/metadata-index.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import type { PropertyPatchEngine, PropertyValueChange } from "./property-patch-engine.ts";
import { ValueSyncEventNames } from "./value-binding-engine.ts";

export type ReactiveSourceCallback = (change: PropertyValueChange) => void;

/** The property a period's end field holds; every other field of the component writes any of its other sources. */
const EndValuePropertyName = "EndValue";

export type ReactiveSourceEdits = {
    readonly root: ParentNode;
    /** Reads a field the reader edited, as its binding would send it. */
    readonly valueReaders: Pick<ValueReaderRegistry, "readBound">;
    /** Reads custom/plugin values (such as canonical `NumberInputEngine` values) ahead of `valueReaders.readBound`. */
    readonly readValue?: (element: Element) => unknown;
    /** Whether the page refuses a field's value before it commits (`ValidationEngine.refusesBounds`). */
    readonly refuses?: (element: Element) => boolean;
    /** Names a source's property, so a period's two fields each record their own end; left out, a field records every source. */
    readonly metadata?: Pick<MetadataIndex, "getPropertyDefinition">;
};

/** Tells a watcher its source changed: by a push or an interaction through the patch engine, or by the reader's own edit. */
export class ReactiveSourceRegistry {
    private readonly watchers = new Map<string, Set<ReactiveSourceCallback>>();
    private readonly sourcesByComponent = new Map<number, WebRenderPropertyReferenceMetadata[]>();
    private readonly propertyPatchEngine: PropertyPatchEngine;
    private readonly edits: ReactiveSourceEdits | undefined;

    public constructor(propertyPatchEngine: PropertyPatchEngine, edits?: ReactiveSourceEdits) {
        this.propertyPatchEngine = propertyPatchEngine;
        this.edits = edits;
        propertyPatchEngine.addValueChangeHandler(change => this.notify(change));

        if (edits === undefined)
            return;

        for (const eventName of ValueSyncEventNames)
            listen(edits.root, eventName, domEvent => this.applyEditedValue(domEvent, edits), true);
    }

    public watch(source: WebRenderPropertyReferenceMetadata, callback: ReactiveSourceCallback): () => void {
        const componentId = getIdValue(source.componentId);
        const key = createSourceKey(componentId, source.propertyId);
        let callbacks = this.watchers.get(key);

        if (callbacks === undefined) {
            callbacks = new Set();
            this.watchers.set(key, callbacks);

            const sources = this.sourcesByComponent.get(componentId) ?? [];

            sources.push(source);
            this.sourcesByComponent.set(componentId, sources);
            this.recordShownValue(source);
        }

        callbacks.add(callback);

        return () => {
            callbacks?.delete(callback);
        };
    }

    /** Records the authored shown value of any watched source inside `scope` (a dialog mounted after initial boot) not yet in state. */
    public recordShownValuesIn(scope: ParentNode): void {
        if (this.edits === undefined || this.sourcesByComponent.size === 0)
            return;

        for (const [componentId, sources] of this.sourcesByComponent) {
            const component = scope.querySelector(`[${ComponentIdAttribute}="${componentId}"]`);

            if (component === null)
                continue;

            for (const source of sources) {
                if (this.propertyPatchEngine.hasRecordedValue(source, []))
                    continue;

                const holder = isEndSource(source, this.edits.metadata) ? component.querySelector(`[${ValueEndAttribute}]`) : resolveValueHolder(component);

                if (holder !== null)
                    this.propertyPatchEngine.recordValue(source, [], this.readFieldValue(holder, this.edits));
            }
        }
    }

    /**
     * Records the value a watched source's field shows as the page opens, as an edit of it is recorded: a field set at authoring time
     * and bound to nothing is never pushed, so a rule reading it — a list's filter — would read no value until the reader edits it.
     * A bound source's value arrives with the page's snapshot over it, the same.
     */
    private recordShownValue(source: WebRenderPropertyReferenceMetadata): void {
        if (this.propertyPatchEngine.hasRecordedValue(source, []))
            return;

        const component = this.edits?.root.querySelector(`[${ComponentIdAttribute}="${getIdValue(source.componentId)}"]`) ?? null;
        const holder = component === null ? null : isEndSource(source, this.edits?.metadata) ? component.querySelector(`[${ValueEndAttribute}]`) : resolveValueHolder(component);

        if (this.edits !== undefined && holder !== null)
            this.propertyPatchEngine.recordValue(source, [], this.readFieldValue(holder, this.edits));
    }

    /**
     * Records the reader's edit of a watched source and tells its watchers alone, without overwriting the confirmed server baseline in
     * `PropertyStateStore`. Not a patch: the edit is never pushed back (docs/VALUES.md §3), and a patch would reach every value-change
     * handler — the interaction engine, which hears the edit itself, would run the field's interactions a second time.
     */
    private applyEditedValue(domEvent: Event, edits: ReactiveSourceEdits): void {
        if (!(domEvent.target instanceof Element))
            return;

        if (domEvent.type === "change" && (isReadOnly(domEvent.target) || isInert(domEvent.target)))
            return;

        const target = resolveEditedTarget(domEvent.target);
        const componentId = findOwningComponentId(target);
        const sources = componentId === null ? undefined : this.sourcesByComponent.get(componentId);

        if (sources === undefined)
            return;

        if (domEvent.type === "change" && edits.refuses?.(target) === true)
            return;

        const value = this.readFieldValue(target, edits);
        const end = domEvent.target.hasAttribute(ValueEndAttribute);

        for (const source of sources) {
            // A range's start is no source of its end's rule, nor its end of the start's: a band filters by both at once.
            if (edits.metadata !== undefined && isEndSource(source, edits.metadata) !== end)
                continue;

            const change = this.propertyPatchEngine.recordEditedValue(source, [], value);

            if (change !== null)
                this.notify(change);
        }
    }

    private readFieldValue(element: Element, edits: ReactiveSourceEdits): unknown {
        return edits.readValue !== undefined ? edits.readValue(element) : edits.valueReaders.readBound(element);
    }

    private notify(change: PropertyValueChange): void {
        const key = createSourceKey(getIdValue(change.reference.componentId), change.reference.propertyId);
        const callbacks = this.watchers.get(key);

        if (callbacks === undefined)
            return;

        for (const callback of callbacks)
            callback(change);
    }
}

function resolveEditedTarget(target: Element): Element {
    if (typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement && target.type === "radio") {
        const group = target.closest(ComponentSelector);

        if (group?.getAttribute(ValueKindAttribute) === "checked-radio")
            return group;
    }

    return target;
}

/** Whether a source is a period's end, which its end field holds; unknown without the metadata, it is not. */
function isEndSource(source: WebRenderPropertyReferenceMetadata, metadata: ReactiveSourceEdits["metadata"]): boolean {
    return metadata?.getPropertyDefinition(source.propertyId)?.propertyName === EndValuePropertyName;
}

function createSourceKey(componentId: number, propertyId: string): string {
    return `${componentId}:${propertyId}`;
}
