import { MetadataAttribute, MetadataRefAttribute } from "../addressing/dom-attributes.ts";
import type {
    AuthorText,
    ClientEffect,
    Phrase,
    WebBindingMode,
    WebDomOperation,
    WebInteractionActionKind,
    WebInteractionOperator,
    WebInteractionSourceKind,
    WebRenderBindingMetadata,
    WebRenderBindingParameterKind,
    WebRenderBindingParameterMetadata,
    WebRenderEventMetadata,
    WebRenderInteractionMetadata,
    WebRenderItemValue,
    WebRenderItemValuesMetadata,
    WebRenderItemsFilterSortMetadata,
    WebRenderItemsTemplateMetadata,
    WebRenderPropertyDefinitionMetadata,
    WebRenderPropertyReferenceMetadata,
    WebRenderValidationMessageTargetMetadata,
    WebRenderValidationMetadata,
    WebRenderWordMetadata,
    WebUIMetadata,
    WebValidationSeverity,
    WebValidationTrigger,
    WebValueCondition
} from "../metadata/metadata-types.ts";

const MetadataSelector = `script[type='application/json'][${MetadataAttribute}]`;
const MaxCachedBaselines = 64;

const baselineCache = new Map<string, WebUIMetadata>();
const inFlightBaselines = new Map<string, Promise<WebUIMetadata>>();

type CompactParameterTuple = readonly [number, (number | null)?, unknown?];
type CompactOperationTuple = readonly [number, number?, number?, number?, number?, number?, number?];
type CompactPropertyDefinitionTuple = readonly [number, number, number, readonly CompactOperationTuple[], number?];
type CompactBindingTuple = readonly [number, number, number, number?, number?, number?, number?, number?, unknown?];
type CompactEventTuple = readonly [number, number, number, number?, number?];
type CompactPropertyReferenceTuple = readonly [number, number, number?];
type CompactSourceEventTuple = readonly [number, number, unknown?];
type CompactInteractionTuple = readonly [
    number,
    number,
    number,
    (CompactPropertyReferenceTuple | null)?,
    (CompactSourceEventTuple | null)?,
    (CompactPropertyReferenceTuple | null)?,
    unknown?,
    unknown?,
    unknown?,
    unknown?
];
type CompactValidationTuple = readonly [number, number, number, number, number, AuthorText | Phrase, unknown?, (number | null)?];
type CompactValidationTargetTuple = readonly [number, number, number];
type CompactExposedPropertyTuple = readonly [number, number, number?];
type CompactItemValuesTuple = readonly [number, readonly WebRenderItemValue[], (readonly unknown[])?];
type CompactWordTuple = readonly [number, number, number | Phrase, (readonly unknown[])?];

type CompactMetadataPayload = {
    readonly v: 2;
    readonly s?: readonly string[];
    readonly d?: readonly (readonly number[])[];
    readonly p?: readonly (readonly CompactParameterTuple[])[];
    readonly pd?: readonly CompactPropertyDefinitionTuple[];
    readonly b?: readonly CompactBindingTuple[];
    readonly e?: readonly CompactEventTuple[];
    readonly ix?: readonly CompactInteractionTuple[];
    readonly vl?: readonly CompactValidationTuple[];
    readonly vt?: readonly CompactValidationTargetTuple[];
    readonly ep?: readonly CompactExposedPropertyTuple[];
    readonly it?: readonly WebRenderItemsTemplateMetadata[];
    readonly fs?: readonly WebRenderItemsFilterSortMetadata[];
    readonly iv?: readonly CompactItemValuesTuple[];
    readonly w?: readonly CompactWordTuple[];
    readonly compileWarnings?: readonly string[] | null;
    readonly ct?: readonly string[] | null;
};

export function readWebUIMetadata(documentRoot: ParentNode = document): WebUIMetadata {
    const script = documentRoot.querySelector<HTMLScriptElement>(MetadataSelector);

    if (script === null)
        return createEmptyMetadata();

    return parseWebUIMetadataJson(script.textContent?.trim() ?? "");
}

export async function loadWebUIMetadataAsync(
    documentRoot: ParentNode = document,
    signal?: AbortSignal,
    fetcher: typeof fetch = fetch
): Promise<WebUIMetadata> {
    const script = documentRoot.querySelector<HTMLScriptElement>(MetadataSelector);

    if (script === null)
        return createEmptyMetadata();

    const refHref = script.getAttribute(MetadataRefAttribute)?.trim() ?? "";
    const inlineDelta = parseWebUIMetadataJson(script.textContent?.trim() ?? "");

    if (refHref.length === 0)
        return inlineDelta;

    const resolvedUrl = resolveBaselineUrl(refHref);
    const cached = baselineCache.get(resolvedUrl);

    if (cached !== undefined) {
        touchBaselineCache(resolvedUrl, cached);
        return mergeWebUIMetadata(cached, inlineDelta);
    }

    const baseline = await fetchBaselineAsync(resolvedUrl, signal, fetcher);

    return mergeWebUIMetadata(baseline, inlineDelta);
}

export function parseWebUIMetadataJson(text: string): WebUIMetadata {
    if (text.length === 0 || text === "{}")
        return createEmptyMetadata();

    const parsed = JSON.parse(text) as Partial<WebUIMetadata> | CompactMetadataPayload;

    if (isCompactPayload(parsed))
        return decodeCompactMetadata(parsed);

    return {
        propertyDefinitions: parsed.propertyDefinitions ?? [],
        bindings: parsed.bindings ?? [],
        events: parsed.events ?? [],
        interactions: parsed.interactions ?? [],
        validations: parsed.validations ?? [],
        validationTargets: parsed.validationTargets ?? [],
        exposedProperties: parsed.exposedProperties ?? [],
        items: parsed.items ?? [],
        itemsFilterSort: parsed.itemsFilterSort ?? [],
        itemValues: parsed.itemValues ?? [],
        words: parsed.words ?? [],
        compileWarnings: parsed.compileWarnings ?? [],
        componentTypes: parsed.componentTypes ?? null
    };
}

export function mergeWebUIMetadata(baseline: WebUIMetadata, delta: WebUIMetadata): WebUIMetadata {
    const hasDeltaProps = delta.propertyDefinitions.length > 0;
    const hasDeltaItems = (delta.itemValues?.length ?? 0) > 0;
    const hasDeltaWords = (delta.words?.length ?? 0) > 0;

    if (!hasDeltaProps && !hasDeltaItems && !hasDeltaWords)
        return baseline;

    return {
        ...baseline,
        propertyDefinitions: hasDeltaProps
            ? [...baseline.propertyDefinitions, ...delta.propertyDefinitions]
            : baseline.propertyDefinitions,
        itemValues: hasDeltaItems
            ? [...(baseline.itemValues ?? []), ...(delta.itemValues ?? [])]
            : baseline.itemValues,
        words: hasDeltaWords
            ? [...(baseline.words ?? []), ...(delta.words ?? [])]
            : baseline.words
    };
}

export function clearMetadataBaselineCache(): void {
    baselineCache.clear();
    inFlightBaselines.clear();
}

function resolveBaselineUrl(href: string): string {
    if (typeof window !== "undefined" && typeof window.location?.href === "string" && window.location.href.startsWith("http")) {
        try {
            return new URL(href, window.location.href).href;
        }
        catch {
            return href;
        }
    }

    return href;
}

function touchBaselineCache(url: string, metadata: WebUIMetadata): void {
    baselineCache.delete(url);
    baselineCache.set(url, metadata);

    while (baselineCache.size > MaxCachedBaselines) {
        const oldest = baselineCache.keys().next().value;

        if (oldest === undefined)
            break;

        baselineCache.delete(oldest);
    }
}

async function fetchBaselineAsync(url: string, signal: AbortSignal | undefined, fetcher: typeof fetch): Promise<WebUIMetadata> {
    if (signal === undefined) {
        const shared = inFlightBaselines.get(url);

        if (shared !== undefined)
            return shared;
    }

    const request = (async (): Promise<WebUIMetadata> => {
        const response = await fetcher(url, {
            method: "GET",
            mode: "cors",
            credentials: "include",
            signal
        });

        if (!response.ok)
            throw new Error(`Failed to fetch view metadata '${url}' (${response.status}).`);

        const text = await response.text();
        const decoded = parseWebUIMetadataJson(text);

        touchBaselineCache(url, decoded);
        return decoded;
    })();

    if (signal === undefined) {
        inFlightBaselines.set(url, request);

        try {
            return await request;
        }
        finally {
            if (inFlightBaselines.get(url) === request)
                inFlightBaselines.delete(url);
        }
    }

    return request;
}

function isCompactPayload(value: Partial<WebUIMetadata> | CompactMetadataPayload): value is CompactMetadataPayload {
    return (value as { readonly v?: unknown }).v === 2;
}

function decodeCompactMetadata(payload: CompactMetadataPayload): WebUIMetadata {
    const strings = payload.s ?? [];
    const dynamicIds = payload.d ?? [];
    const parameterLists: readonly (readonly WebRenderBindingParameterMetadata[])[] = (payload.p ?? []).map(list =>
        list.map(tuple => decodeParameter(strings, tuple))
    );

    return {
        propertyDefinitions: (payload.pd ?? []).map(tuple => decodePropertyDefinition(strings, tuple)),
        bindings: (payload.b ?? []).map(tuple => decodeBinding(strings, dynamicIds, parameterLists, tuple)),
        events: (payload.e ?? []).map(tuple => decodeEvent(strings, dynamicIds, tuple)),
        interactions: (payload.ix ?? []).map(tuple => decodeInteraction(strings, dynamicIds, tuple)),
        validations: (payload.vl ?? []).map(tuple => decodeValidation(strings, tuple)),
        validationTargets: (payload.vt ?? []).map(tuple => decodeValidationTarget(strings, tuple)),
        exposedProperties: (payload.ep ?? []).map(tuple => decodeExposedProperty(strings, tuple)),
        items: payload.it ?? [],
        itemsFilterSort: payload.fs ?? [],
        itemValues: (payload.iv ?? []).map(decodeItemValues),
        words: (payload.w ?? []).map(tuple => decodeWord(strings, tuple)),
        compileWarnings: payload.compileWarnings ?? [],
        componentTypes: payload.ct ?? null
    };
}

function decodeParameter(strings: readonly string[], tuple: CompactParameterTuple): WebRenderBindingParameterMetadata {
    const parameter: {
        kind: WebRenderBindingParameterKind;
        componentId?: number;
        value?: unknown;
    } = {
        kind: strings[tuple[0]] as WebRenderBindingParameterKind
    };

    if (tuple.length > 1 && tuple[1] !== null && tuple[1] !== undefined)
        parameter.componentId = tuple[1];

    if (tuple.length > 2)
        parameter.value = tuple[2];

    return parameter;
}

function decodePropertyDefinition(strings: readonly string[], tuple: CompactPropertyDefinitionTuple): WebRenderPropertyDefinitionMetadata {
    const definition: {
        propertyId: string;
        componentTypeKey: string;
        propertyName: string;
        operations: readonly WebDomOperation[];
        translatable?: boolean;
    } = {
        propertyId: strings[tuple[0]],
        componentTypeKey: strings[tuple[1]],
        propertyName: strings[tuple[2]],
        operations: tuple[3].map(operation => decodeOperation(strings, operation))
    };

    if (tuple.length > 4 && tuple[4] === 1)
        definition.translatable = true;

    return definition;
}

function decodeOperation(strings: readonly string[], tuple: CompactOperationTuple): WebDomOperation {
    const operation: {
        kind: string;
        target?: string;
        name?: string;
        converter?: string;
        condition?: WebValueCondition;
        value?: string;
        optional?: boolean;
        convertsNull?: boolean;
    } = {
        kind: strings[tuple[0]]
    };

    if (tuple.length > 1 && tuple[1] !== undefined && tuple[1] >= 0)
        operation.target = strings[tuple[1]];
    if (tuple.length > 2 && tuple[2] !== undefined && tuple[2] >= 0)
        operation.name = strings[tuple[2]];
    if (tuple.length > 3 && tuple[3] !== undefined && tuple[3] >= 0)
        operation.converter = strings[tuple[3]];
    if (tuple.length > 4 && tuple[4] !== undefined && tuple[4] >= 0)
        operation.condition = strings[tuple[4]] as WebValueCondition;
    if (tuple.length > 5 && tuple[5] !== undefined && tuple[5] >= 0)
        operation.value = strings[tuple[5]];

    const flags = tuple.length > 6 && tuple[6] !== undefined ? tuple[6] : 0;

    if ((flags & 1) !== 0)
        operation.optional = true;
    if ((flags & 2) !== 0)
        operation.convertsNull = true;

    return operation;
}

function decodeBinding(
    strings: readonly string[],
    dynamicIds: readonly (readonly number[])[],
    parameterLists: readonly (readonly WebRenderBindingParameterMetadata[])[],
    tuple: CompactBindingTuple
): WebRenderBindingMetadata {
    const binding: {
        bindingId: number;
        componentId: number;
        propertyId: string;
        mode?: WebBindingMode;
        dynamicParameterComponentIds?: readonly number[];
        itemTemplate?: string;
        itemTemplateParameters?: readonly WebRenderBindingParameterMetadata[];
        optional?: boolean;
        fallbackValue?: unknown;
        content?: boolean;
    } = {
        bindingId: tuple[0],
        componentId: tuple[1],
        propertyId: strings[tuple[2]]
    };

    if (tuple.length > 3 && tuple[3] !== undefined && tuple[3] >= 0)
        binding.mode = strings[tuple[3]] as WebBindingMode;

    const flags = tuple.length > 4 && tuple[4] !== undefined ? tuple[4] : 0;

    if (tuple.length > 5 && tuple[5] !== undefined && tuple[5] >= 0)
        binding.dynamicParameterComponentIds = dynamicIds[tuple[5]];
    if (tuple.length > 6 && tuple[6] !== undefined && tuple[6] >= 0)
        binding.itemTemplate = strings[tuple[6]];
    if (tuple.length > 7 && tuple[7] !== undefined && tuple[7] >= 0)
        binding.itemTemplateParameters = parameterLists[tuple[7]];

    if ((flags & 1) !== 0)
        binding.optional = true;
    if (tuple.length > 8)
        binding.fallbackValue = tuple[8];
    if ((flags & 2) !== 0)
        binding.content = true;

    return binding;
}

function decodeEvent(
    strings: readonly string[],
    dynamicIds: readonly (readonly number[])[],
    tuple: CompactEventTuple
): WebRenderEventMetadata {
    const entry: {
        eventId: number;
        componentId: number;
        eventName: string;
        dynamicParameterComponentIds: readonly number[];
        showsPending?: boolean;
    } = {
        eventId: tuple[0],
        componentId: tuple[1],
        eventName: strings[tuple[2]],
        dynamicParameterComponentIds: tuple.length > 3 && tuple[3] !== undefined && tuple[3] >= 0 ? dynamicIds[tuple[3]] : []
    };

    if (tuple.length > 4 && tuple[4] === 1)
        entry.showsPending = false;

    return entry;
}

function decodeInteraction(
    strings: readonly string[],
    dynamicIds: readonly (readonly number[])[],
    tuple: CompactInteractionTuple
): WebRenderInteractionMetadata {
    return {
        sourceKind: strings[tuple[0]] as WebInteractionSourceKind,
        source: tuple.length > 3 && tuple[3] !== null && tuple[3] !== undefined ? decodePropertyReference(strings, dynamicIds, tuple[3]) : null,
        sourceEvent: tuple.length > 4 && tuple[4] !== null && tuple[4] !== undefined ? decodeSourceEvent(strings, tuple[4]) : null,
        target: tuple.length > 5 && tuple[5] !== null && tuple[5] !== undefined ? decodePropertyReference(strings, dynamicIds, tuple[5]) : null,
        actionKind: strings[tuple[1]] as WebInteractionActionKind,
        effect: (tuple.length > 6 ? (tuple[6] ?? null) : null) as ClientEffect | null,
        operator: strings[tuple[2]] as WebInteractionOperator,
        value: tuple.length > 7 ? (tuple[7] ?? null) : null,
        trueValue: tuple.length > 8 ? (tuple[8] ?? null) : null,
        falseValue: tuple.length > 9 ? (tuple[9] ?? null) : null
    };
}

function decodePropertyReference(
    strings: readonly string[],
    dynamicIds: readonly (readonly number[])[],
    tuple: CompactPropertyReferenceTuple
): WebRenderPropertyReferenceMetadata {
    return {
        componentId: tuple[0],
        propertyId: strings[tuple[1]],
        dynamicParameterComponentIds: tuple.length > 2 && tuple[2] !== undefined && tuple[2] >= 0 ? dynamicIds[tuple[2]] : []
    };
}

function decodeSourceEvent(strings: readonly string[], tuple: CompactSourceEventTuple): {
    readonly componentId: number;
    readonly eventName: string;
    readonly rowKey?: string | null;
} {
    const sourceEvent: {
        componentId: number;
        eventName: string;
        rowKey?: string | null;
    } = {
        componentId: tuple[0],
        eventName: strings[tuple[1]]
    };

    if (tuple.length > 2)
        sourceEvent.rowKey = tuple[2] as string | null;

    return sourceEvent;
}

function decodeValidation(strings: readonly string[], tuple: CompactValidationTuple): WebRenderValidationMetadata {
    return {
        target: {
            componentId: tuple[0],
            propertyId: strings[tuple[1]]
        },
        trigger: strings[tuple[2]] as WebValidationTrigger,
        operator: strings[tuple[3]] as WebInteractionOperator,
        value: tuple.length > 6 ? (tuple[6] ?? null) : null,
        valueSource: tuple.length > 7 && tuple[7] !== null && tuple[7] !== undefined ? { componentId: tuple[7] } : null,
        severity: strings[tuple[4]] as WebValidationSeverity,
        message: tuple[5]
    };
}

function decodeValidationTarget(strings: readonly string[], tuple: CompactValidationTargetTuple): WebRenderValidationMessageTargetMetadata {
    return {
        componentId: tuple[0],
        message: {
            componentId: tuple[1],
            propertyId: strings[tuple[2]]
        }
    };
}

function decodeExposedProperty(strings: readonly string[], tuple: CompactExposedPropertyTuple): WebRenderPropertyReferenceMetadata {
    const property: {
        componentId: number;
        propertyId: string;
        content?: boolean;
    } = {
        componentId: tuple[0],
        propertyId: strings[tuple[1]]
    };

    if (tuple.length > 2 && tuple[2] === 1)
        property.content = true;

    return property;
}

function decodeItemValues(tuple: CompactItemValuesTuple): WebRenderItemValuesMetadata {
    const entry: {
        componentId: number;
        dynamicParameters?: readonly unknown[];
        items: readonly WebRenderItemValue[];
    } = {
        componentId: tuple[0],
        items: tuple[1]
    };

    if (tuple.length > 2 && tuple[2] !== undefined)
        entry.dynamicParameters = tuple[2];

    return entry;
}

function decodeWord(strings: readonly string[], tuple: CompactWordTuple): WebRenderWordMetadata {
    const word: {
        componentId: number;
        propertyId: string;
        dynamicParameters?: readonly unknown[];
        key: unknown;
    } = {
        componentId: tuple[0],
        propertyId: strings[tuple[1]],
        key: typeof tuple[2] === "number" ? strings[tuple[2]] : tuple[2]
    };

    if (tuple.length > 3 && tuple[3] !== undefined)
        word.dynamicParameters = tuple[3];

    return word;
}

function createEmptyMetadata(): WebUIMetadata {
    return {
        propertyDefinitions: [],
        bindings: [],
        events: [],
        interactions: [],
        validations: [],
        items: [],
        itemsFilterSort: [],
        itemValues: []
    };
}
