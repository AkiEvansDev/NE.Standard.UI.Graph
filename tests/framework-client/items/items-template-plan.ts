// Pre-compiled structural and binding plan per `HTMLTemplateElement`, resolving bound nodes, owning component roots, and operation
// targets via direct child-index paths once before `fillRow` mutates nested `ItemsHost` subtrees.

import {
    BindingAttributePrefix, CardHeaderEmptyClass, ComponentIdAttribute, ComponentKeyAttribute, ComponentSelector, ContentFillsAttribute,
    ItemsHostAttribute, MenuGroupAttribute, MenuHoldsCurrentAttribute, MenuHostClass, MenuIconsAttribute, MenuSurfaceAttribute,
    RootAttribute, RowIdleAttribute, WordsAttribute
} from "../addressing/dom-attributes.ts";
import { readComponentId } from "../addressing/dom-registry.ts";
import { resolveOperationElements } from "../addressing/operation-targets.ts";
import type { ConverterRegistry } from "../extensions/converters.ts";
import { isNullishValue, toDomString } from "../extensions/value-readers.ts";
import { getBindingParameterKind, getDomOperationKind, getIdValue } from "../metadata/metadata-index.ts";
import type { MetadataIndex, WebDomOperation, WebRenderBindingMetadata, WebRenderPropertyDefinitionMetadata } from "../metadata/metadata-index.ts";
import { getClassFamily } from "../rendering/web-dom-converters.ts";
import { getCompiledBindingTemplate } from "./binding-template-evaluator.ts";
import type { CompiledBindingTemplate, ItemStackEntry } from "./binding-template-evaluator.ts";

type CompiledOperationTarget = {
    readonly operation: WebDomOperation;
    readonly targetIndex: number;
    readonly mayDetach: boolean;
};

type StaticResolvedOperation = {
    readonly operation: WebDomOperation;
    readonly templateTarget: Element;
    readonly targetIndex: number;
    readonly ownerComponentIndex: number;
};

type PriorSelectorMutations = {
    readonly mutatedClasses: Set<string>;
    readonly mutatedClassFamilies: ((className: string) => boolean)[];
    mutatesAllClasses: boolean;
    mutatesStructure: boolean;
};

type CompiledTemplateBindingEntry = {
    readonly binding: WebRenderBindingMetadata;
    readonly bindingId: number;
    readonly componentId: number;
    readonly definition: WebRenderPropertyDefinitionMetadata;
    readonly itemScoped: boolean;
    readonly compiledTemplate: CompiledBindingTemplate | null;
    readonly translatable: boolean;
    readonly elementIndex: number;
    readonly componentRootIndex: number;
    readonly mayDetach: boolean;
    readonly drawnRowScopeIds: readonly number[];
    readonly operations: readonly CompiledOperationTarget[];
    readonly skipsInitialNull: boolean;
};

export type CompiledTemplatePlan = {
    readonly rootComponentId: number;
    readonly paths: readonly (readonly number[])[];
    readonly entries: readonly CompiledTemplateBindingEntry[];
};

// Strict 8-operation allowlist eligible for skipping `null` writes on freshly cloned item-template instances when verified against the
// template prototype element (no `convertsNull`, no `fallbackValue`, and no `classFamily`).
const SafeInitialNullOperations = new Set<string>([
    "Text",
    "Markup",
    "Attribute",
    "ToggleAttribute",
    "Class",
    "ToggleClass",
    "Style",
    "Data"
]);

const ClassTokenPattern = /\.([A-Za-z0-9_-]+)/g;
const NonStructuralCustomOperations = new Set<string>([
    "tooltip-name",
    "default-words",
    "form-owner",
    "card-header-shown",
    "row-idle",
    "content-fills",
    "menu-current",
    "menu-icons",
    "menu-surface"
]);

export function compileTemplatePlan(
    templateRoot: Element,
    metadata: MetadataIndex,
    converters: Pick<ConverterRegistry, "convert">,
    componentSelector: (componentId: number) => string,
    isOverriddenOperation?: (kind: string) => boolean
): CompiledTemplatePlan {
    const rootComponentId = readComponentId(templateRoot);
    const paths: (readonly number[])[] = [[]];
    const indexByElement = new Map<Element, number>([[templateRoot, 0]]);
    const claimedChannels = new Set<string>();
    const mutationsByComponent = new Map<number, PriorSelectorMutations>();
    const entries: CompiledTemplateBindingEntry[] = [];
    let hasPriorStructuralMutation = false;

    const indexElement = (target: Element): number => {
        const existing = indexByElement.get(target);

        if (existing !== undefined)
            return existing;

        const path = childPathFrom(templateRoot, target);

        if (path === null)
            return -1;

        const nextIndex = paths.length;

        paths.push(path);
        indexByElement.set(target, nextIndex);

        return nextIndex;
    };

    if (templateRoot.classList.contains(CardHeaderEmptyClass)) {
        claimedChannels.add(`el:0:class:${CardHeaderEmptyClass}`);
        claimedChannels.add("el:0:class:any");
    }

    for (const emptyHeader of templateRoot.querySelectorAll(`.${CardHeaderEmptyClass}`)) {
        const headerIndex = indexElement(emptyHeader);

        if (headerIndex >= 0) {
            claimedChannels.add(`el:${headerIndex}:class:${CardHeaderEmptyClass}`);
            claimedChannels.add(`el:${headerIndex}:class:any`);
        }
    }

    const getOrCreateMutations = (componentIndex: number): PriorSelectorMutations => {
        let existing = mutationsByComponent.get(componentIndex);

        if (existing === undefined) {
            existing = {
                mutatedClasses: new Set<string>(),
                mutatedClassFamilies: [],
                mutatesAllClasses: false,
                mutatesStructure: false
            };
            mutationsByComponent.set(componentIndex, existing);
        }

        return existing;
    };

    const noteOperationMutations = (
        operation: WebDomOperation,
        componentRoot: Element,
        componentRootIndex: number,
        ownerComponentIndex: number
    ): void => {
        const kind = resolveBuiltInOperationKind(operation.kind, isOverriddenOperation);

        if (recordPriorSelectorMutation(operation, kind, getOrCreateMutations(componentRootIndex)))
            hasPriorStructuralMutation = true;

        if (ownerComponentIndex >= 0 && ownerComponentIndex !== componentRootIndex)
            recordPriorSelectorMutation(operation, kind, getOrCreateMutations(ownerComponentIndex));

        if (kind === "card-header-shown") {
            const headerOwner = componentRoot.parentElement?.parentElement?.closest(ComponentSelector) ?? null;

            if (headerOwner !== null && templateRoot.contains(headerOwner)) {
                const headerOwnerIndex = indexElement(headerOwner);

                if (headerOwnerIndex >= 0 && headerOwnerIndex !== componentRootIndex)
                    getOrCreateMutations(headerOwnerIndex).mutatedClasses.add(CardHeaderEmptyClass);
            }
        }
    };

    const walker = document.createTreeWalker(templateRoot, NodeFilter.SHOW_ELEMENT);

    for (let current: Node | null = templateRoot; current !== null; current = walker.nextNode()) {
        if (!(current instanceof Element))
            continue;

        const attributes = current.attributes;

        for (let attrIndex = 0; attrIndex < attributes.length; attrIndex++) {
            const attribute = attributes[attrIndex];

            if (!attribute.name.startsWith(BindingAttributePrefix))
                continue;

            const rawId = Number(attribute.value);
            const binding = Number.isInteger(rawId) && rawId > 0 ? metadata.getBindingById(rawId) : undefined;

            if (binding === undefined)
                continue;

            const definition = metadata.getPropertyDefinition(binding.propertyId);

            if (definition === undefined)
                continue;

            const elementIndex = indexElement(current);

            if (elementIndex < 0)
                continue;

            const bindingId = getIdValue(binding.bindingId);
            const componentId = getIdValue(binding.componentId);
            const itemScoped = typeof binding.itemTemplate === "string";
            const compiledTemplate = itemScoped ? getCompiledBindingTemplate(binding) : null;
            const translatable = metadata.isTranslatable(binding);
            const mayDetach = hasPriorStructuralMutation || (current !== templateRoot && current.closest(`[${ItemsHostAttribute}]`) !== null);
            const drawnRowScopeIds = collectDrawnRowScopeIds(current, binding);
            const componentRoot = current.closest<Element>(componentSelector(componentId));
            const componentRootIndex = componentRoot === null ? -1 : indexElement(componentRoot);

            if (componentRoot === null || componentRootIndex < 0) {
                entries.push({
                    binding,
                    bindingId,
                    componentId,
                    definition,
                    itemScoped,
                    compiledTemplate,
                    translatable,
                    elementIndex,
                    componentRootIndex: -1,
                    mayDetach,
                    drawnRowScopeIds,
                    operations: [],
                    skipsInitialNull: false
                });
                continue;
            }

            const operations: CompiledOperationTarget[] = [];
            const staticOperations: StaticResolvedOperation[] = [];
            const dynamicOperations: WebDomOperation[] = [];

            for (const operation of definition.operations) {
                const rawTarget = operation.target;
                const trimmedTarget = rawTarget === null || rawTarget === undefined ? "" : rawTarget.trim();
                let staticTarget: Element | null = null;
                let staticTargetIndex = -1;

                if (trimmedTarget.length === 0) {
                    staticTarget = current;
                    staticTargetIndex = elementIndex;
                }
                else if (rawTarget === "root") {
                    staticTarget = componentRoot;
                    staticTargetIndex = componentRootIndex;
                }
                else if (!isSelectorStateDependent(trimmedTarget, componentRoot, templateRoot, indexByElement, mutationsByComponent)) {
                    const prototypeTarget = resolveOperationElements(componentRoot, operation, () => [current])[0] ?? null;

                    if (prototypeTarget !== null) {
                        const candidateIndex = indexElement(prototypeTarget);

                        if (candidateIndex >= 0) {
                            staticTarget = prototypeTarget;
                            staticTargetIndex = candidateIndex;
                        }
                    }
                }

                if (staticTarget === null || staticTargetIndex < 0) {
                    operations.push({ operation, targetIndex: -1, mayDetach: false });
                    dynamicOperations.push(operation);
                    noteOperationMutations(operation, componentRoot, componentRootIndex, -1);
                    continue;
                }

                const targetMayDetach = hasPriorStructuralMutation || (staticTarget !== templateRoot && staticTarget.closest(`[${ItemsHostAttribute}]`) !== null);
                const ownerComponent = staticTarget.closest(ComponentSelector);
                const ownerComponentIndex = ownerComponent === null ? componentRootIndex : indexElement(ownerComponent);

                operations.push({ operation, targetIndex: staticTargetIndex, mayDetach: targetMayDetach });
                staticOperations.push({
                    operation,
                    templateTarget: staticTarget,
                    targetIndex: staticTargetIndex,
                    ownerComponentIndex: ownerComponentIndex >= 0 ? ownerComponentIndex : componentRootIndex
                });
                noteOperationMutations(operation, componentRoot, componentRootIndex, ownerComponentIndex);
            }

            const skipsInitialNull = dynamicOperations.length === 0
                && canSkipInitialNull(binding, itemScoped, staticOperations, componentRootIndex, converters, claimedChannels, isOverriddenOperation);
            const claimContext: ChannelClaimContext = {
                templateRoot,
                componentRoot,
                componentRootIndex,
                indexElement,
                claimedChannels,
                isOverriddenOperation
            };

            claimStaticOperationChannels(staticOperations, claimContext);
            claimDynamicOperationChannels(dynamicOperations, claimContext);

            entries.push({
                binding,
                bindingId,
                componentId,
                definition,
                itemScoped,
                compiledTemplate,
                translatable,
                elementIndex,
                componentRootIndex,
                mayDetach,
                drawnRowScopeIds,
                operations,
                skipsInitialNull
            });
        }
    }

    return { rootComponentId, paths, entries };
}

/** Resolves all unique bound elements, component roots, and operation targets on `cloneRoot` ahead of `fillRow` mutations. */
export function resolvePlanNodes(cloneRoot: Element, paths: readonly (readonly number[])[]): (Element | undefined)[] {
    const nodes = new Array<Element | undefined>(paths.length);

    nodes[0] = cloneRoot;

    for (let i = 1; i < paths.length; i++) {
        const path = paths[i];
        let current: Element | undefined = cloneRoot;

        for (let step = 0; step < path.length && current !== undefined; step++)
            current = current.children[path[step]];

        nodes[i] = current;
    }

    return nodes;
}

/** Whether `entry` targets a scope belonging to a server-drawn row inside the template that is absent from `stack`. */
export function entryReadsDrawnRow(drawnRowScopeIds: readonly number[], stack: readonly ItemStackEntry[]): boolean {
    for (let i = 0; i < drawnRowScopeIds.length; i++) {
        const scopeId = drawnRowScopeIds[i];
        let found = false;

        for (let j = stack.length - 1; j >= 0; j--) {
            if (stack[j].scopeComponentId === scopeId) {
                found = true;
                break;
            }
        }

        if (!found)
            return true;
    }

    return false;
}

function collectDrawnRowScopeIds(element: Element, binding: WebRenderBindingMetadata): readonly number[] {
    const parameters = binding.itemTemplateParameters;

    if (parameters === null || parameters === undefined || parameters.length === 0)
        return [];

    let ids: number[] | null = null;

    for (const parameter of parameters) {
        if (getBindingParameterKind(parameter.kind) !== "Dynamic")
            continue;

        const componentId = getIdValue(parameter.componentId);

        if (componentId <= 0)
            continue;

        const scopeRoot = element.closest(`[${ComponentIdAttribute}="${componentId}"]`);

        if (scopeRoot !== null && (scopeRoot.hasAttribute(ComponentKeyAttribute) || scopeRoot.parentElement?.hasAttribute(ComponentKeyAttribute) === true)) {
            ids ??= [];
            ids.push(componentId);
        }
    }

    return ids ?? [];
}

function childPathFrom(root: Element, target: Element): readonly number[] | null {
    const steps: number[] = [];
    let current: Element | null = target;

    while (current !== null && current !== root) {
        const parent: Element | null = current.parentElement;

        if (parent === null)
            return null;

        const siblings = parent.children;
        let index = -1;

        for (let i = 0; i < siblings.length; i++) {
            if (siblings[i] === current) {
                index = i;
                break;
            }
        }

        if (index < 0)
            return null;

        steps.push(index);
        current = parent;
    }

    if (current !== root)
        return null;

    steps.reverse();

    return steps;
}

function isSelectorStateDependent(
    selector: string,
    componentRoot: Element,
    templateRoot: Element,
    indexByElement: ReadonlyMap<Element, number>,
    mutationsByComponent: ReadonlyMap<number, PriorSelectorMutations>
): boolean {
    if (selector.includes("[") || selector.includes(":") || selector.includes("#") || selector.includes("\\") || selector.includes("+") || selector.includes("~"))
        return true;

    const hasClassSelector = selector.includes(".");
    let classTokens: readonly string[] | null = null;

    for (let scope: Element | null = componentRoot; scope !== null;) {
        const scopeIndex = indexByElement.get(scope);
        const mutations = scopeIndex === undefined ? undefined : mutationsByComponent.get(scopeIndex);

        if (mutations !== undefined) {
            if (mutations.mutatesStructure)
                return true;

            if (hasClassSelector) {
                if (mutations.mutatesAllClasses)
                    return true;

                classTokens ??= extractClassTokens(selector);

                for (let i = 0; i < classTokens.length; i++) {
                    const className = classTokens[i];

                    if (mutations.mutatedClasses.has(className))
                        return true;

                    for (let j = 0; j < mutations.mutatedClassFamilies.length; j++) {
                        if (mutations.mutatedClassFamilies[j](className))
                            return true;
                    }
                }
            }
        }

        if (scope === templateRoot)
            break;

        const nextScope: Element | null = scope.parentElement?.closest(ComponentSelector) ?? null;

        if (nextScope === null || !templateRoot.contains(nextScope))
            break;

        scope = nextScope;
    }

    return false;
}

function extractClassTokens(selector: string): readonly string[] {
    const tokens: string[] = [];

    ClassTokenPattern.lastIndex = 0;

    for (let match = ClassTokenPattern.exec(selector); match !== null; match = ClassTokenPattern.exec(selector))
        tokens.push(match[1]);

    return tokens;
}

function resolveBuiltInOperationKind(rawKind: WebDomOperation["kind"], isOverriddenOperation?: (kind: string) => boolean): string {
    const kind = getDomOperationKind(rawKind);

    return isOverriddenOperation?.(kind) === true ? "" : kind;
}

function recordPriorSelectorMutation(operation: WebDomOperation, kind: string, mutations: PriorSelectorMutations): boolean {
    switch (kind) {
        case "Data":
        case "Text":
        case "Style":
            return false;

        case "Property": {
            const propName = operation.name?.trim().toLowerCase() ?? "";

            if (propName === "value" || propName === "checked")
                return false;

            if (propName === "classname") {
                mutations.mutatesAllClasses = true;
                return false;
            }

            if (propName === "innerhtml" || propName === "outerhtml") {
                mutations.mutatesStructure = true;
                return true;
            }

            return false;
        }

        case "Attribute":
        case "RemoveAttribute":
        case "ToggleAttribute":
            if ((operation.name?.trim().toLowerCase() ?? "") === "class")
                mutations.mutatesAllClasses = true;
            return false;

        case "Class": {
            const family = getClassFamily(operation.converter ?? "");

            if (family === undefined)
                mutations.mutatesAllClasses = true;
            else if (!mutations.mutatedClassFamilies.includes(family))
                mutations.mutatedClassFamilies.push(family);
            return false;
        }

        case "ToggleClass": {
            const className = operation.name?.trim() ?? "";

            if (className.length > 0)
                mutations.mutatedClasses.add(className);

            const converterName = operation.converter?.trim() ?? "";

            if (converterName.length > 0) {
                const family = getClassFamily(converterName);

                if (family === undefined)
                    mutations.mutatesAllClasses = true;
                else if (!mutations.mutatedClassFamilies.includes(family))
                    mutations.mutatedClassFamilies.push(family);
            }
            return false;
        }

        case "card-header-shown":
            mutations.mutatedClasses.add(CardHeaderEmptyClass);
            return false;

        default:
            if (NonStructuralCustomOperations.has(kind))
                return false;

            mutations.mutatesStructure = true;
            return kind === "Markup" || kind !== "icon-stand-in";
    }
}

type ChannelClaimContext = {
    readonly templateRoot: Element;
    readonly componentRoot: Element;
    readonly componentRootIndex: number;
    readonly indexElement: (target: Element) => number;
    readonly claimedChannels: Set<string>;
    readonly isOverriddenOperation?: (kind: string) => boolean;
};

function canSkipInitialNull(
    binding: WebRenderBindingMetadata,
    itemScoped: boolean,
    operations: readonly StaticResolvedOperation[],
    componentRootIndex: number,
    converters: Pick<ConverterRegistry, "convert">,
    claimedChannels: ReadonlySet<string>,
    isOverriddenOperation?: (kind: string) => boolean
): boolean {
    if (!itemScoped || (binding.fallbackValue !== undefined && binding.fallbackValue !== null))
        return false;

    for (const { operation, templateTarget, targetIndex, ownerComponentIndex } of operations) {
        if (collidesWithClaimedChannel(operation, targetIndex, ownerComponentIndex, componentRootIndex, claimedChannels, isOverriddenOperation)
            || !isOperationNullNoOpOnClone(operation, templateTarget, converters, isOverriddenOperation)) {
            return false;
        }
    }

    return true;
}

function collidesWithClaimedChannel(
    operation: WebDomOperation,
    targetIndex: number,
    ownerComponentIndex: number,
    componentRootIndex: number,
    claimedChannels: ReadonlySet<string>,
    isOverriddenOperation?: (kind: string) => boolean
): boolean {
    if (collidesWithScope(operation, `el:${targetIndex}`, claimedChannels, isOverriddenOperation))
        return true;

    if (componentRootIndex >= 0 && collidesWithScope(operation, `comp:${componentRootIndex}`, claimedChannels, isOverriddenOperation))
        return true;

    return ownerComponentIndex >= 0
        && ownerComponentIndex !== componentRootIndex
        && collidesWithScope(operation, `comp:${ownerComponentIndex}`, claimedChannels, isOverriddenOperation);
}

function collidesWithScope(
    operation: WebDomOperation,
    scopePrefix: string,
    claimedChannels: ReadonlySet<string>,
    isOverriddenOperation?: (kind: string) => boolean
): boolean {
    if (claimedChannels.has(`${scopePrefix}:*`))
        return true;

    const kind = resolveBuiltInOperationKind(operation.kind, isOverriddenOperation);
    const trimmedName = (operation.name ?? "").trim();
    const lowerName = trimmedName.toLowerCase();
    const styleName = trimmedName.startsWith("--") ? trimmedName : lowerName;

    switch (kind) {
        case "Data":
            return false;

        case "Text":
        case "Markup":
            return claimedChannels.has(`${scopePrefix}:text`);

        case "Attribute":
        case "ToggleAttribute":
            return claimedChannels.has(`${scopePrefix}:attr:${lowerName}`)
                || (lowerName === "class" && (claimedChannels.has(`${scopePrefix}:class:*`) || claimedChannels.has(`${scopePrefix}:class:any`)))
                || (lowerName === "style" && (claimedChannels.has(`${scopePrefix}:style:*`) || claimedChannels.has(`${scopePrefix}:style:any`)));

        case "Class":
            return claimedChannels.has(`${scopePrefix}:attr:class`)
                || claimedChannels.has(`${scopePrefix}:class:*`);

        case "ToggleClass":
            return claimedChannels.has(`${scopePrefix}:attr:class`)
                || claimedChannels.has(`${scopePrefix}:class:*`)
                || claimedChannels.has(`${scopePrefix}:class:${trimmedName}`);

        case "Style":
            return claimedChannels.has(`${scopePrefix}:attr:style`)
                || claimedChannels.has(`${scopePrefix}:style:*`)
                || claimedChannels.has(`${scopePrefix}:style:${styleName}`);

        default:
            return true;
    }
}

function claimStaticOperationChannels(operations: readonly StaticResolvedOperation[], context: ChannelClaimContext): void {
    for (const { operation, templateTarget, targetIndex, ownerComponentIndex } of operations)
        claimOperationChannel(operation, `el:${targetIndex}`, templateTarget, ownerComponentIndex, context);
}

function claimDynamicOperationChannels(operations: readonly WebDomOperation[], context: ChannelClaimContext): void {
    if (context.componentRootIndex < 0)
        return;

    const scopePrefix = `comp:${context.componentRootIndex}`;

    for (const operation of operations)
        claimOperationChannel(operation, scopePrefix, null, context.componentRootIndex, context);
}

function claimAttributeChannel(scopePrefix: string, lowerName: string, claimedChannels: Set<string>): void {
    if (lowerName.length === 0) {
        claimedChannels.add(`${scopePrefix}:*`);
        return;
    }

    claimedChannels.add(`${scopePrefix}:attr:${lowerName}`);

    if (lowerName === "class")
        claimedChannels.add(`${scopePrefix}:class:*`);
    else if (lowerName === "style")
        claimedChannels.add(`${scopePrefix}:style:*`);
}

function claimOperationChannel(
    operation: WebDomOperation,
    scopePrefix: string,
    templateTarget: Element | null,
    ownerComponentIndex: number,
    context: ChannelClaimContext
): void {
    const kind = resolveBuiltInOperationKind(operation.kind, context.isOverriddenOperation);
    const trimmedName = (operation.name ?? "").trim();
    const lowerName = trimmedName.toLowerCase();
    const styleName = trimmedName.startsWith("--") ? trimmedName : lowerName;
    const { claimedChannels, componentRoot, componentRootIndex, templateRoot, indexElement } = context;

    switch (kind) {
        case "Data":
            break;

        case "Property":
            if (lowerName === "value" || lowerName === "checked") {
                claimedChannels.add(`${scopePrefix}:prop:${lowerName}`);
            }
            else if (lowerName === "classname") {
                claimedChannels.add(`${scopePrefix}:attr:class`);
                claimedChannels.add(`${scopePrefix}:class:*`);
                claimedChannels.add(`${scopePrefix}:class:any`);
            }
            else if (lowerName === "textcontent" || lowerName === "innertext") {
                claimedChannels.add(`${scopePrefix}:text`);
            }
            else {
                claimedChannels.add(`${scopePrefix}:*`);
            }
            break;

        case "Text":
        case "Markup":
            claimedChannels.add(`${scopePrefix}:text`);
            break;

        case "Attribute":
        case "RemoveAttribute":
        case "ToggleAttribute":
            claimAttributeChannel(scopePrefix, lowerName, claimedChannels);
            break;

        case "Class":
            claimedChannels.add(`${scopePrefix}:class:*`);
            claimedChannels.add(`${scopePrefix}:class:any`);
            break;

        case "ToggleClass":
            claimedChannels.add(`${scopePrefix}:class:${trimmedName}`);
            claimedChannels.add(`${scopePrefix}:class:any`);
            if ((operation.converter?.trim().length ?? 0) > 0)
                claimedChannels.add(`${scopePrefix}:class:*`);
            break;

        case "Style":
            claimedChannels.add(`${scopePrefix}:style:${styleName}`);
            claimedChannels.add(`${scopePrefix}:style:any`);
            break;

        case "tooltip-name":
            if (lowerName.length === 0) {
                claimedChannels.add(`${scopePrefix}:*`);
            }
            else {
                claimedChannels.add(`${scopePrefix}:attr:${WordsAttribute}`);
                claimAttributeChannel(scopePrefix, lowerName, claimedChannels);
             }
            break;

        case "default-words":
            claimedChannels.add(`${scopePrefix}:attr:${WordsAttribute}`);
            if (operation.name === null || operation.name === undefined)
                claimedChannels.add(`${scopePrefix}:text`);
            else if (lowerName.length === 0)
                claimedChannels.add(`${scopePrefix}:*`);
            else
                claimAttributeChannel(scopePrefix, lowerName, claimedChannels);
            break;

        case "form-owner":
            claimedChannels.add(`${scopePrefix}:attr:form`);
            if (ownerComponentIndex >= 0)
                claimedChannels.add(`comp:${ownerComponentIndex}:attr:form`);
            if (componentRootIndex >= 0)
                claimedChannels.add(`comp:${componentRootIndex}:attr:form`);
            break;

        case "card-header-shown": {
            claimedChannels.add(`${scopePrefix}:class:${CardHeaderEmptyClass}`);
            claimedChannels.add(`${scopePrefix}:class:any`);

            const header = componentRoot.parentElement?.parentElement ?? null;

            if (header !== null && templateRoot.contains(header)) {
                const headerIndex = indexElement(header);

                if (headerIndex >= 0) {
                    claimedChannels.add(`el:${headerIndex}:class:${CardHeaderEmptyClass}`);
                    claimedChannels.add(`el:${headerIndex}:class:any`);
                }

                const headerOwner = header.closest(ComponentSelector);

                if (headerOwner !== null && templateRoot.contains(headerOwner)) {
                    const headerOwnerIndex = indexElement(headerOwner);

                    if (headerOwnerIndex >= 0) {
                        claimedChannels.add(`comp:${headerOwnerIndex}:class:${CardHeaderEmptyClass}`);
                        claimedChannels.add(`comp:${headerOwnerIndex}:class:any`);
                    }
                }
            }
            break;
        }

        case "row-idle": {
            claimedChannels.add(`${scopePrefix}:attr:${RowIdleAttribute}`);

            if (templateTarget !== null) {
                const parent = templateTarget.parentElement;

                if (parent !== null && templateRoot.contains(parent)) {
                    const parentIndex = indexElement(parent);

                    if (parentIndex >= 0)
                        claimedChannels.add(`el:${parentIndex}:attr:${RowIdleAttribute}`);

                    if (!parent.hasAttribute(ComponentIdAttribute) && parent.parentElement !== null && templateRoot.contains(parent.parentElement)) {
                        const grandparentIndex = indexElement(parent.parentElement);

                        if (grandparentIndex >= 0)
                            claimedChannels.add(`el:${grandparentIndex}:attr:${RowIdleAttribute}`);
                    }
                }
            }
            else if (componentRootIndex >= 0) {
                claimedChannels.add(`comp:${componentRootIndex}:attr:${RowIdleAttribute}`);
            }
            break;
        }

        case "content-fills": {
            claimedChannels.add(`${scopePrefix}:attr:${ContentFillsAttribute}`);

            const pageRoot = (templateTarget ?? componentRoot).parentElement?.parentElement ?? null;

            if (pageRoot !== null && pageRoot.hasAttribute(RootAttribute) && templateRoot.contains(pageRoot)) {
                const pageRootIndex = indexElement(pageRoot);

                if (pageRootIndex >= 0)
                    claimedChannels.add(`el:${pageRootIndex}:attr:${ContentFillsAttribute}`);
            }
            break;
        }

        case "menu-current": {
            claimedChannels.add(`${scopePrefix}:attr:${MenuHoldsCurrentAttribute}`);

            const start = templateTarget ?? componentRoot;

            for (let group = start.closest(`[${MenuGroupAttribute}]`); group !== null && templateRoot.contains(group); group = group.parentElement?.closest(`[${MenuGroupAttribute}]`) ?? null) {
                const groupIndex = indexElement(group);

                if (groupIndex >= 0)
                    claimedChannels.add(`el:${groupIndex}:attr:${MenuHoldsCurrentAttribute}`);
            }

            if (templateTarget === null && componentRootIndex >= 0)
                claimedChannels.add(`comp:${componentRootIndex}:attr:${MenuHoldsCurrentAttribute}`);
            break;
        }

        case "menu-icons": {
            claimedChannels.add(`${scopePrefix}:attr:${MenuIconsAttribute}`);

            const host = componentRoot.closest(`.${MenuHostClass}`);

            if (host !== null && templateRoot.contains(host)) {
                const hostIndex = indexElement(host);

                if (hostIndex >= 0)
                    claimedChannels.add(`el:${hostIndex}:attr:${MenuIconsAttribute}`);
            }
            break;
        }

        case "menu-surface": {
            claimedChannels.add(`${scopePrefix}:attr:${MenuSurfaceAttribute}`);

            const popup = (templateTarget ?? componentRoot).parentElement;

            if (popup !== null && templateRoot.contains(popup)) {
                const popupIndex = indexElement(popup);

                if (popupIndex >= 0)
                    claimedChannels.add(`el:${popupIndex}:attr:${MenuSurfaceAttribute}`);
            }
            break;
        }

        default:
            claimedChannels.add(`${scopePrefix}:*`);
            if (componentRootIndex >= 0)
                claimedChannels.add(`comp:${componentRootIndex}:*`);
            break;
    }
}

function isBlankNullishConversion(converters: Pick<ConverterRegistry, "convert">, converterName: string | null | undefined): boolean {
    const convertedNull = converters.convert(converterName, null);

    if (!isNullishValue(convertedNull) && toDomString(convertedNull).trim().length > 0)
        return false;

    const convertedUndefined = converters.convert(converterName, undefined);

    return isNullishValue(convertedUndefined) || toDomString(convertedUndefined).trim().length === 0;
}

function isOperationNullNoOpOnClone(
    operation: WebDomOperation,
    templateTarget: Element,
    converters: Pick<ConverterRegistry, "convert">,
    isOverriddenOperation?: (kind: string) => boolean
): boolean {
    if (operation.convertsNull === true)
        return false;

    const kind = resolveBuiltInOperationKind(operation.kind, isOverriddenOperation);

    if (!SafeInitialNullOperations.has(kind))
        return false;

    const name = typeof operation.name === "string" ? operation.name.trim() : "";
    const hasName = name.length > 0;
    const converterName = operation.converter?.trim() ?? "";

    switch (kind) {
        case "Data":
            return true;

        case "Text":
            return !templateTarget.hasAttribute(WordsAttribute)
                && templateTarget.textContent === ""
                && isBlankNullishConversion(converters, operation.converter);

        case "Markup":
            return !templateTarget.hasAttribute(WordsAttribute)
                && templateTarget.textContent === ""
                && templateTarget.firstElementChild === null
                && isBlankNullishConversion(converters, operation.converter);

        case "Attribute":
            return hasName && !templateTarget.hasAttribute(WordsAttribute) && !templateTarget.hasAttribute(name);

        case "ToggleAttribute":
            return hasName && !templateTarget.hasAttribute(name);

        case "Class":
            return getClassFamily(operation.converter ?? "") === undefined;

        case "ToggleClass":
            return hasName
                && !templateTarget.classList.contains(name)
                && (converterName.length === 0 || getClassFamily(operation.converter ?? "") === undefined);

        case "Style": {
            const style = (templateTarget as HTMLElement).style;

            return hasName
                && typeof style?.getPropertyValue === "function"
                && style.getPropertyValue(name).length === 0;
        }

        default:
            return false;
    }
}
