// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { getIdValue, getInteractionActionKind, getInteractionSourceKind, normalizeEventName } from "../metadata/metadata-index.ts";
import type { MetadataIndex, WebRenderInteractionMetadata } from "../metadata/metadata-index.ts";

/** The property an input's value is: the one `data-ui-bind-value` names when it is bound. */
const ValuePropertyName = "Value";
/** The property a period's end field holds (`data-ui-value-end`). */
const EndValuePropertyName = "EndValue";
/** A toggle button's value (`aria-pressed`): it has no Value, so a rule on an unbound one's pressed state reads this. */
const PressedPropertyName = "Pressed";
/** A strip's or a list's chosen key (`data-ui-selected-key`): a rule on an unbound one reads this. */
const SelectedKeyPropertyName = "SelectedKey";

export class InteractionIndex {
    private readonly eventNames = new Set<string>();
    private readonly eventComponentIdsByName = new Map<string, Set<number>>();
    private readonly eventInteractions = new Map<string, WebRenderInteractionMetadata[]>();
    private readonly propertyInteractions = new Map<string, WebRenderInteractionMetadata[]>();
    private readonly valueInteractions = new Map<number, WebRenderInteractionMetadata[]>();
    private readonly endValueInteractions = new Map<number, WebRenderInteractionMetadata[]>();
    private readonly metadata: MetadataIndex;
    private copiesValues = false;
    private setsProperties = false;

    public constructor(metadata: MetadataIndex) {
        this.metadata = metadata;

        for (const interaction of metadata.metadata.interactions)
            this.addInteraction(interaction);
    }

    /** Whether any interaction copies a value, which is previewed once a frame while the reader drags or types. */
    public get hasCopyValues(): boolean {
        return this.copiesValues;
    }

    /** Whether any interaction sets a target property, which caret fields also evaluate live on input. */
    public get hasPropertyRules(): boolean {
        return this.setsProperties;
    }

    public hasEvent(eventName: string): boolean {
        return this.eventNames.has(normalizeEventName(eventName));
    }

    public getSourceEventNames(): ReadonlySet<string> {
        const names = new Set<string>();

        for (const name of this.eventNames) {
            if (!isLifecycleEventName(name))
                names.add(name);
        }

        return names;
    }

    public hasEventForComponent(eventName: string, componentId: number): boolean {
        return this.eventComponentIdsByName.get(normalizeEventName(eventName))?.has(componentId) === true;
    }

    public getEventInteractions(componentId: number, eventName: string): readonly WebRenderInteractionMetadata[] {
        return this.eventInteractions.get(createEventKey(componentId, eventName)) ?? [];
    }

    public getPropertyInteractions(componentId: number, propertyId: string): readonly WebRenderInteractionMetadata[] {
        return this.propertyInteractions.get(createPropertyKey(componentId, propertyId)) ?? [];
    }

    /** The interactions reading a component's value: what an edit of an unbound field, which names no property, changes. */
    public getValueInteractions(componentId: number): readonly WebRenderInteractionMetadata[] {
        return this.valueInteractions.get(componentId) ?? [];
    }

    /** The interactions reading a period's end: what an edit of its unbound end field changes. */
    public getEndValueInteractions(componentId: number): readonly WebRenderInteractionMetadata[] {
        return this.endValueInteractions.get(componentId) ?? [];
    }

    private addInteraction(interaction: WebRenderInteractionMetadata): void {
        if (isEventInteraction(interaction)) {
            const componentId = getIdValue(interaction.sourceEvent?.componentId);
            const eventName = normalizeEventName(interaction.sourceEvent?.eventName);

            if (componentId > 0 && eventName.length > 0) {
                this.eventNames.add(eventName);

                let componentIds = this.eventComponentIdsByName.get(eventName);

                if (componentIds === undefined) {
                    componentIds = new Set<number>();
                    this.eventComponentIdsByName.set(eventName, componentIds);
                }

                componentIds.add(componentId);

                let bucket = this.eventInteractions.get(createEventKey(componentId, eventName));

                if (bucket === undefined) {
                    bucket = [];
                    this.eventInteractions.set(createEventKey(componentId, eventName), bucket);
                }

                bucket.push(interaction);
            }

            return;
        }

        if (isPropertyInteraction(interaction)) {
            const componentId = getIdValue(interaction.source?.componentId);
            const propertyId = interaction.source?.propertyId ?? "";

            if (componentId > 0 && propertyId.length > 0) {
                let bucket = this.propertyInteractions.get(createPropertyKey(componentId, propertyId));

                if (bucket === undefined) {
                    bucket = [];
                    this.propertyInteractions.set(createPropertyKey(componentId, propertyId), bucket);
                }

                bucket.push(interaction);

                const actionKind = getInteractionActionKind(interaction.actionKind);

                if (actionKind === "CopyValue")
                    this.copiesValues = true;
                else if (actionKind === "SetProperty")
                    this.setsProperties = true;

                const propertyName = this.metadata.getPropertyDefinition(propertyId)?.propertyName;
                const byField = propertyName === ValuePropertyName || propertyName === PressedPropertyName || propertyName === SelectedKeyPropertyName ? this.valueInteractions : propertyName === EndValuePropertyName ? this.endValueInteractions : null;

                if (byField !== null) {
                    const values = byField.get(componentId) ?? [];

                    values.push(interaction);
                    byField.set(componentId, values);
                }
            }
        }
    }
}

function isEventInteraction(interaction: WebRenderInteractionMetadata): boolean {
    return getInteractionSourceKind(interaction.sourceKind) === "Event";
}

function isPropertyInteraction(interaction: WebRenderInteractionMetadata): boolean {
    return getInteractionSourceKind(interaction.sourceKind) === "Property";
}

function isLifecycleEventName(eventName: string): boolean {
    return eventName.startsWith("before-") || eventName.startsWith("after-");
}

function createEventKey(componentId: number, eventName: string): string {
    return `${componentId}:${normalizeEventName(eventName)}`;
}

function createPropertyKey(componentId: number, propertyId: string): string {
    return `${componentId}:${propertyId}`;
}
