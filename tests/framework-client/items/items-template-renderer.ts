// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import {
    BindingAttributePrefix, ComponentIdAttribute, ComponentKeyAttribute, GroupAttribute, ItemsHostAttribute, NoContextMenuAttribute, UndraggableAttribute, UnremovableAttribute,
    UnrenamableAttribute, UnselectableAttribute, cssAttributeValue, toKebabCase
} from "../addressing/dom-attributes.ts";
import type { ResolvedPropertyAddress } from "../addressing/address-resolver.ts";
import { resolveOperationElements } from "../addressing/operation-targets.ts";
import { readComponentId } from "../addressing/dom-registry.ts";
import type { ConverterRegistry } from "../extensions/converters.ts";
import type { RowDecoratorRegistry } from "./row-decorators.ts";
import { getBindingParameterKind, getIdValue } from "../metadata/metadata-index.ts";
import type { MetadataIndex, WebDomOperation, WebRenderBindingMetadata, WebRenderItemsTemplateMetadata } from "../metadata/metadata-index.ts";
import { shownValue } from "../rendering/client-strings.ts";
import { holdsMoment, holdsPageWritten } from "../rendering/words.ts";
import { logWarn } from "../metadata/logger.ts";
import type { PropertyStateStore } from "../state/property-state-store.ts";
import { markupWords, readsMarkup } from "../rendering/shown-words.ts";
import {
    evaluateCompiledBindingTemplate, getCompiledBindingTemplate, isContentItem, readItemPropertyPath, readsDrawnRow, resolveItemPropertyKey, tryReadCollectionItem, tryReadItemProperty, tryWriteCollectionItem
} from "./binding-template-evaluator.ts";
import type { ItemStackEntry, ItemValueStep } from "./binding-template-evaluator.ts";
import { forgetItemSearchText } from "./items-filter-sort.ts";
import { compileTemplatePlan, entryReadsDrawnRow, resolvePlanNodes } from "./items-template-plan.ts";
import type { CompiledTemplatePlan } from "./items-template-plan.ts";
import type { ItemsTemplateRegistry } from "./items-template-registry.ts";

type TemplateExtensions = {
    readonly converters: Pick<ConverterRegistry, "convert"> & { readonly revision?: number };
    readonly rowDecorators: Pick<RowDecoratorRegistry, "get">;
};

type TemplateOperations = {
    readonly revision?: number;
    isOverriddenDefault?(kind: string): boolean;
    apply(context: {
        readonly resolved: ResolvedPropertyAddress;
        readonly operation: WebDomOperation;
        readonly target: Element;
        readonly value: unknown;
        readonly convertedValue: unknown;
        readonly local?: boolean;
    }): void;
};

export class ItemsTemplateRenderer {
    // Fields rather than parameter properties, which a type-stripping loader cannot run.
    private readonly metadata: MetadataIndex;
    private readonly templates: ItemsTemplateRegistry;
    private readonly extensions: TemplateExtensions;
    private readonly operations: TemplateOperations;
    private readonly state: PropertyStateStore;

    // Keyed by each rendered item's own root element, so a scope is found by walking the DOM upwards.
    private readonly itemStackByRoot = new WeakMap<Element, ItemStackEntry>();

    // Keyed by component-items host element (plus host id fallback for clones made after `setComponentItems`), so each instance keeps its own scope.
    private readonly componentItemsByHost = new WeakMap<Element, ReadonlyMap<string, ItemStackEntry>>();
    private readonly componentItemsByHostId = new Map<number, ReadonlyMap<string, ItemStackEntry>>();

    // Warned once per binding, not per row: most items leave a row's abilities unset, and one line is what a typo needs.
    private readonly unresolved = new Set<number>();

    // The item-scoped bindings whose value is looked up as a key, with their elements' selector and innermost dynamic scope id.
    private translatableRowBindings: readonly (readonly [binding: WebRenderBindingMetadata, selector: string, scopeComponentId: number])[] | null = null;

    // The item scope component ids whose registered or mutated items have ever carried a page-written value (`UIMoment`, `UIFileSize`).
    private readonly pageWrittenScopes = new Set<number>();
    private hasUnscopedPageWritten = false;

    // What a row built from its template is given before its bindings: the collections its hosts share with every row's copy.
    private fillRow: ((row: Element) => void) | null = null;

    // A component root's selector by its id, built once rather than for every bound element of every row.
    private readonly componentSelectors = new Map<number, string>();

    // Compiled structural and binding plan per HTMLTemplateElement, avoiding per-row TreeWalker, closest(), and null no-op writes.
    private templatePlans = new WeakMap<HTMLTemplateElement, CompiledTemplatePlan>();
    private convertersRevision = -1;
    private operationsRevision = -1;

    public constructor(metadata: MetadataIndex, templates: ItemsTemplateRegistry, extensions: TemplateExtensions, operations: TemplateOperations, state: PropertyStateStore) {
        this.metadata = metadata;
        this.templates = templates;
        this.extensions = extensions;
        this.operations = operations;
        this.state = state;
    }

    public renderItem(itemsViewComponentId: number, item: unknown, key: string, ancestors: readonly ItemStackEntry[] = []): Element | null {
        const variantKey = this.resolveVariantKey(itemsViewComponentId, item);
        const template = this.templates.getTemplate(itemsViewComponentId, variantKey);

        if (template === undefined) {
            logWarn("item template was not found.", { itemsViewComponentId, variantKey });
            return null;
        }

        const content = this.renderFromTemplate(template, item, ancestors);

        if (content === null)
            return null;

        // The wrapper carries what a component's markup puts around an item but its template cannot.
        const itemsTemplate = this.metadata.getItemsTemplateMetadata(itemsViewComponentId);
        const root = itemsTemplate?.itemWrapperElementName
            ? wrapItemContent(content, itemsTemplate.itemWrapperElementName, itemsTemplate.itemWrapperClassName ?? null, itemsTemplate.itemWrapperRole ?? null)
            : content;

        // The scope moves to the wrapper rather than being copied: two entries on one chain would stack the item twice.
        if (root !== content)
            this.moveItemScope(content, root);

        applyItemParameterAttributes(root, key, item);

        const decoratorKind = itemsTemplate?.rowDecorator ?? null;

        if (decoratorKind !== null && decoratorKind.length > 0)
            this.decorateRow(decoratorKind, root, item, key, itemsViewComponentId, ancestors);

        return root;
    }

    /** The component's own half of a row, after its template: each space-separated decorator its metadata names. */
    public decorateRow(kind: string, row: Element, item: unknown, key: string, componentId: number, ancestors: readonly ItemStackEntry[]): void {
        for (const token of kind.split(" ")) {
            if (token.length === 0)
                continue;

            const decorator = this.extensions.rowDecorators.get(token);

            if (decorator === undefined) {
                logWarn("row decorator is not registered.", { kind: token, componentId });
                continue;
            }

            decorator({ row, item, key, componentId, ancestors, templates: this.templates, renderer: this });
        }
    }

    private moveItemScope(from: Element, to: Element): void {
        const entry = this.itemStackByRoot.get(from);

        if (entry === undefined)
            return;

        this.itemStackByRoot.delete(from);
        this.itemStackByRoot.set(to, entry);
    }

    public getItemValue(root: Element): unknown {
        return this.resolveScopeEntry(root)?.item;
    }

    /** The scope an element opens, if it is an item root at all. */
    public getItemScope(root: Element): ItemStackEntry | undefined {
        return this.resolveScopeEntry(root);
    }

    /** Registers a server-rendered item, which never passed through renderItem and so has no entry yet. */
    public registerItemScope(root: Element, scopeComponentId: number, item: unknown): void {
        this.itemStackByRoot.set(root, { scopeComponentId, item });
        this.notePageWritten(scopeComponentId, item);
    }

    /** Remembers the item scopes written onto a component-items host so both the instance and clones of an enclosing template resolve them. */
    public rememberComponentItems(hostOrComponentId: Element | number, itemsByKey: ReadonlyMap<string, ItemStackEntry>, componentId?: number): void {
        for (const entry of itemsByKey.values())
            this.notePageWritten(entry.scopeComponentId, entry.item);

        if (typeof hostOrComponentId === "number") {
            if (hostOrComponentId > 0)
                this.componentItemsByHostId.set(hostOrComponentId, itemsByKey);

            return;
        }

        this.componentItemsByHost.set(hostOrComponentId, itemsByKey);

        const resolvedId = componentId ?? readComponentId(hostOrComponentId.closest(`[${ComponentIdAttribute}]`) ?? hostOrComponentId);

        if (resolvedId > 0)
            this.componentItemsByHostId.set(resolvedId, itemsByKey);
    }

    private resolveScopeEntry(element: Element): ItemStackEntry | undefined {
        const direct = this.itemStackByRoot.get(element);

        if (direct !== undefined)
            return direct;

        const host = element.parentElement;

        if (host?.hasAttribute(ItemsHostAttribute) !== true)
            return undefined;

        const key = element.getAttribute(ComponentKeyAttribute);

        if (key === null || key.length === 0)
            return undefined;

        const hostItems = this.componentItemsByHost.get(host);
        let remembered: ItemStackEntry | undefined;

        if (hostItems !== undefined) {
            remembered = hostItems.get(key);
        }
        else {
            const owner = host.closest<Element>(`[${ComponentIdAttribute}]`);
            const hostId = owner === null ? 0 : readComponentId(owner);
            remembered = hostId > 0 ? this.componentItemsByHostId.get(hostId)?.get(key) : undefined;
        }

        if (remembered !== undefined)
            this.itemStackByRoot.set(element, remembered);

        return remembered;
    }

    /** Keeps the cached item in step with a live patch; an empty path means the binding addresses the item itself. */
    public updateItemValue(root: Element, path: readonly ItemValueStep[], value: unknown): void {
        const entry = this.resolveScopeEntry(root);

        if (entry === undefined)
            return;

        this.notePageWritten(entry.scopeComponentId, value);

        const item = writeItemValuePath(entry.item, path, value);

        if (item !== entry.item) {
            this.itemStackByRoot.set(root, { scopeComponentId: entry.scopeComponentId, item });

            for (const child of root.children) {
                if (!child.hasAttribute(ComponentKeyAttribute))
                    continue;

                const slotRoot = child.firstElementChild;
                const slotEntry = slotRoot === null ? undefined : this.itemStackByRoot.get(slotRoot);

                if (slotRoot !== null && slotEntry !== undefined)
                    this.itemStackByRoot.set(slotRoot, { scopeComponentId: slotEntry.scopeComponentId, item });
            }
        }
    }

    /** Clones one template and populates it; the composite renderer calls this once per content slot. */
    public renderFromTemplate(template: HTMLTemplateElement, item: unknown, ancestors: readonly ItemStackEntry[] = []): Element | null {
        const templateRoot = template.content.firstElementChild;

        if (templateRoot === null) {
            logWarn("template is empty.", { item });
            return null;
        }

        const fragment = template.content.cloneNode(true) as DocumentFragment;
        const root = fragment.firstElementChild;

        if (root === null) {
            logWarn("template is empty.", { item });
            return null;
        }

        const plan = this.getOrCompileTemplatePlan(template, templateRoot);
        // Keyed by the template root's own component id, which is what a Dynamic binding parameter names.
        const ownEntry: ItemStackEntry = { scopeComponentId: plan.rootComponentId, item };
        // Resolve bound elements and targets via child-index paths BEFORE `fillRow` replaces nested `ItemsHost` children.
        const nodes = resolvePlanNodes(root, plan.paths);

        this.itemStackByRoot.set(root, ownEntry);
        this.notePageWritten(plan.rootComponentId, item);
        this.fillRow?.(root);
        this.executeTemplatePlan(plan, root, nodes, ancestors.length === 0 ? [ownEntry] : [...ancestors, ownEntry]);

        return root;
    }

    /**
     * Clones a part of a row drawn after the row — its menu, drawn when it is wanted (`row-menus.ts`) — and populates it against the
     * item scopes `within` stands in, as it was populated when it was cloned with its row; the part opens no scope of its own.
     */
    public renderPart(template: HTMLTemplateElement, within: Element): Element | null {
        const templateRoot = template.content.firstElementChild;

        if (templateRoot === null) {
            logWarn("template is empty.", { template });
            return null;
        }

        const root = (template.content.cloneNode(true) as DocumentFragment).firstElementChild;

        if (root === null) {
            logWarn("template is empty.", { template });
            return null;
        }

        const plan = this.getOrCompileTemplatePlan(template, templateRoot);
        const nodes = resolvePlanNodes(root, plan.paths);

        this.fillRow?.(root);
        this.executeTemplatePlan(plan, root, nodes, this.stackOf(within));

        return root;
    }

    /** Drops cached compiled `<template>` plans after static `<template>.content` words or structure were rewritten in place. */
    public invalidateTemplatePlans(): void {
        this.templatePlans = new WeakMap<HTMLTemplateElement, CompiledTemplatePlan>();
    }

    private getOrCompileTemplatePlan(template: HTMLTemplateElement, templateRoot: Element): CompiledTemplatePlan {
        const convertersRevision = this.extensions.converters.revision ?? 0;
        const operationsRevision = this.operations.revision ?? 0;

        if (convertersRevision !== this.convertersRevision || operationsRevision !== this.operationsRevision) {
            this.templatePlans = new WeakMap<HTMLTemplateElement, CompiledTemplatePlan>();
            this.convertersRevision = convertersRevision;
            this.operationsRevision = operationsRevision;
        }

        let plan = this.templatePlans.get(template);

        if (plan === undefined) {
            const isOverridden = typeof this.operations.isOverriddenDefault === "function"
                ? (kind: string) => this.operations.isOverriddenDefault!(kind)
                : undefined;

            plan = compileTemplatePlan(
                templateRoot,
                this.metadata,
                this.extensions.converters,
                componentId => this.componentSelector(componentId),
                isOverridden
             );
            this.templatePlans.set(template, plan);
        }

        return plan;
    }

    private executeTemplatePlan(
        plan: CompiledTemplatePlan,
        root: Element,
        nodes: readonly (Element | undefined)[],
        stack: readonly ItemStackEntry[]
    ): void {
        const entries = plan.entries;

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const element = nodes[entry.elementIndex];

            if (element === undefined)
                continue;

            // If `fillRow` or an earlier structural operation (`Markup` / custom op) detached `element`, skip it as live TreeWalker does.
            if (entry.mayDetach && !root.contains(element))
                continue;

            if (entry.drawnRowScopeIds.length > 0 && entryReadsDrawnRow(entry.drawnRowScopeIds, stack))
                continue;

            const binding = entry.binding;
            const resolution = !entry.itemScoped
                ? (this.state.has(binding, []) ? { ok: true as const, value: this.state.get(binding, []) } : { ok: false as const })
                : evaluateCompiledBindingTemplate(stack, entry.compiledTemplate!);

            if (!resolution.ok) {
                if (binding.optional !== true && !this.unresolved.has(entry.bindingId)) {
                    this.unresolved.add(entry.bindingId);
                    logWarn("item binding value could not be resolved; the item's path stops short of the property.", { binding, stack });
                }

                if (!entry.itemScoped || !holdsScopes(binding, stack))
                    continue;
            }

            const rawValue = resolution.ok ? resolution.value : null;

            if ((rawValue === null || rawValue === undefined) && entry.skipsInitialNull)
                continue;

            if (entry.componentRootIndex < 0) {
                logWarn("item binding component root was not found in the cloned template.", { binding });
                continue;
            }

            const componentRoot = nodes[entry.componentRootIndex];

            if (componentRoot === undefined)
                continue;

            const scope = resolution.ok && "scope" in resolution ? resolution.scope : lastDynamicScopeItem(binding, stack);
            const held = rawValue ?? binding.fallbackValue;
            const value = shownValue(held, () => entry.translatable && !isContentItem(scope));
            const markup = markupWords(held, this.extensions.converters);
            const definition = entry.definition;
            const resolved: ResolvedPropertyAddress = {
                componentId: entry.componentId,
                propertyId: binding.propertyId,
                propertyName: definition.propertyName,
                dynamicParameters: [],
                component: componentRoot,
                definition,
                address: {
                    component: { id: entry.componentId, dynamicParameters: [] },
                    property: definition.propertyName
                },
                bindingId: entry.bindingId,
                bindingSelector: null
            };
            const operations = entry.operations;

            for (let opIndex = 0; opIndex < operations.length; opIndex++) {
                const { operation, targetIndex, mayDetach } = operations[opIndex];
                let target: Element | undefined;

                if (targetIndex >= 0) {
                    target = nodes[targetIndex];

                    if (target === undefined || (mayDetach && !root.contains(target)))
                        continue;
                }
                else {
                    target = resolveOperationElements(componentRoot, operation, () => [element])[0];

                    if (target === undefined)
                        continue;
                }

                if (markup !== null && readsMarkup(operation, target))
                    this.operations.apply({ resolved, operation, target, value: markup.value, convertedValue: markup.convertedFor(operation), local: false });
                else
                    this.operations.apply({ resolved, operation, target, value, convertedValue: this.extensions.converters.convert(operation.converter, value), local: false });
            }
        }
    }

    /**
     * Writes into a part the server painted and the page drew later — a waiting menu moved in (`row-menus.ts`) — the values pushed since
     * to its bindings outside any item, which found no element meanwhile; its items' own values come with their lists.
     */
    public writePushedValues(part: Element): void {
        this.populateBoundElements(part, [], true);
    }

    /** Populates item-scoped bindings inside a lazy surface (such as a row's closed flyout) mounted after its row was built. */
    public populateMountedSurface(surface: Element): void {
        const stack = this.stackOf(surface);

        if (stack.length > 0)
            this.populateBoundElements(surface, stack);
    }

    /** Names what a row built from its template is given before its bindings (the update processor's held collections). */
    public setRowFiller(fill: (row: Element) => void): void {
        this.fillRow = fill;
    }

    /**
     * Writes every built row's translatable values again in the table's language, each re-read off its item stack — only those `only`
     * names, where given.
     */
    public rewriteRowWords(root: ParentNode, only?: (value: unknown) => boolean): void {
        const bindings = (this.translatableRowBindings ??= this.findTranslatableRowBindings());

        if (bindings.length === 0)
            return;

        const pageWrittenOnly = only === holdsMoment || only === holdsPageWritten;

        for (const [binding, selector, scopeComponentId] of bindings) {
            if (pageWrittenOnly && !this.mayHoldPageWritten(binding, scopeComponentId, only))
                continue;

            for (const element of root.querySelectorAll(selector)) {
                const stack = this.stackOf(element);

                // A row the server drew holds no scope for an item nested in it (a slot's value): the words it was drawn with stay.
                if (stack.length > 0 && holdsScopes(binding, stack))
                    this.applyBoundAttribute(element, binding, stack, only);
            }
        }
    }

    private mayHoldPageWritten(binding: WebRenderBindingMetadata, scopeComponentId: number, only: (value: unknown) => boolean): boolean {
        if (binding.fallbackValue !== undefined && binding.fallbackValue !== null && only(binding.fallbackValue))
            return true;

        if (scopeComponentId > 0)
            return this.pageWrittenScopes.has(scopeComponentId);

        return this.pageWrittenScopes.size > 0 || this.hasUnscopedPageWritten;
    }

    private notePageWritten(scopeComponentId: number, value: unknown): void {
        if (!holdsPageWritten(value))
            return;

        if (scopeComponentId > 0)
            this.pageWrittenScopes.add(scopeComponentId);
        else
            this.hasUnscopedPageWritten = true;
    }

    /** The item-scoped bindings of a translatable property, by the attribute a row element carries for each. */
    private findTranslatableRowBindings(): (readonly [WebRenderBindingMetadata, string, number])[] {
        const bindings: (readonly [WebRenderBindingMetadata, string, number])[] = [];

        for (const binding of this.metadata.metadata.bindings) {
            const definition = this.metadata.getPropertyDefinition(binding.propertyId);

            if (definition === undefined || typeof binding.itemTemplate !== "string" || !this.metadata.isTranslatable(binding))
                continue;

            const bindingId = getIdValue(binding.bindingId);

            bindings.push([binding, `[${BindingAttributePrefix}${toKebabCase(definition.propertyName)}="${cssAttributeValue(bindingId)}"]`, lastDynamicScopeId(binding)]);
        }

        return bindings;
    }

    /** The item scopes an element reads its bindings against, outermost first: those around it, and its own where it is a row's root. */
    private stackOf(element: Element): ItemStackEntry[] {
        const stack = this.getAncestorStack(element);
        const own = this.resolveScopeEntry(element);

        return own === undefined ? stack : [...stack, own];
    }

    /** Populates the bindings an element carries itself, for a composite root built by hand rather than cloned from a template. */
    public populateElement(root: Element, item: unknown, scopeComponentId: number, ancestors: readonly ItemStackEntry[]): void {
        this.notePageWritten(scopeComponentId, item);
        this.populateBoundElements(root, [...ancestors, { scopeComponentId, item }]);
    }

    /** Enclosing item scopes, outermost first, which a Parent-scoped binding resolves against. */
    public getAncestorStack(host: Element): ItemStackEntry[] {
        const stack: ItemStackEntry[] = [];
        let current: Element | null = host.parentElement;

        while (current !== null) {
            const entry = this.resolveScopeEntry(current);

            if (entry !== undefined)
                stack.push(entry);

            current = current.parentElement;
        }

        return stack.reverse();
    }

    /** The item's own key when a variant wears it, else the host's fallback key; the server picks a row's template the same way. */
    private resolveVariantKey(itemsViewComponentId: number, item: unknown): string | null {
        const itemsTemplate = this.metadata.getItemsTemplateMetadata(itemsViewComponentId);

        return itemsTemplate === undefined ? null : resolveEffectiveVariantKey(itemsTemplate, this.templates, itemsViewComponentId, item);
    }

    // Hot path, once per rendered row: a walker and the live attribute map, rather than two copied arrays.
    private populateBoundElements(root: Element, stack: readonly ItemStackEntry[], pushedOnly = false): void {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);

        for (let element: Node | null = root; element !== null; element = walker.nextNode()) {
            if (!(element instanceof Element))
                continue;

            const attributes = element.attributes;

            for (let index = 0; index < attributes.length; index++) {
                const attribute = attributes[index];

                if (attribute.name.startsWith(BindingAttributePrefix))
                    this.populateBoundAttribute(element, attribute.value, stack, pushedOnly);
            }
        }
    }

    /**
     * A cloned element's binding, unless it belongs to a row the server drew inside the template, whose values are written already;
     * with `pushedOnly`, only one outside any item whose value was pushed since the server painted it.
     */
    private populateBoundAttribute(element: Element, bindingIdText: string, stack: readonly ItemStackEntry[], pushedOnly: boolean): void {
        const bindingId = Number(bindingIdText);
        const binding = Number.isInteger(bindingId) && bindingId > 0 ? this.metadata.getBindingById(bindingId) : undefined;

        if (binding === undefined || (pushedOnly && (isItemScoped(binding) || !this.state.has(binding, []))))
            return;

        if (!readsDrawnRow(element, binding.itemTemplateParameters, stack))
            this.applyBoundAttribute(element, binding, stack);
    }

    private applyBoundAttribute(element: Element, binding: WebRenderBindingMetadata, stack: readonly ItemStackEntry[], only?: (value: unknown) => boolean): void {
        const bindingId = getIdValue(binding.bindingId);
        const definition = this.metadata.getPropertyDefinition(binding.propertyId);

        if (definition === undefined)
            return;

        // No item template means the binding is not item-scoped, so its value is the last one the server pushed.
        const resolution = !isItemScoped(binding)
            ? (this.state.has(binding, []) ? { ok: true as const, value: this.state.get(binding, []) } : { ok: false as const })
            : evaluateCompiledBindingTemplate(stack, getCompiledBindingTemplate(binding));

        if (!resolution.ok) {
            if (binding.optional !== true && !this.unresolved.has(bindingId)) {
                this.unresolved.add(bindingId);
                logWarn("item binding value could not be resolved; the item's path stops short of the property.", { binding, stack });
            }

            if (!isItemScoped(binding) || !holdsScopes(binding, stack))
                return;
        }

        // An unset property falls back to the template's value; its words are looked up as a patch's are, unless the item is content.
        const scope = resolution.ok && "scope" in resolution ? resolution.scope : lastDynamicScopeItem(binding, stack);
        const held = (resolution.ok ? resolution.value : null) ?? binding.fallbackValue;

        if (only !== undefined && !only(held))
            return;

        const value = shownValue(held, () => this.metadata.isTranslatable(binding) && !isContentItem(scope));
        // Only a phrase reads otherwise where its words are markup (`markupWords`): this runs for each bound element of each row drawn.
        const markup = markupWords(held, this.extensions.converters);

        const componentId = getIdValue(binding.componentId);
        const componentRoot = element.closest<Element>(this.componentSelector(componentId));

        if (componentRoot === null) {
            logWarn("item binding component root was not found in the cloned template.", { binding });
            return;
        }

        // One address for every operation of the element: this runs for each bound element of each row drawn.
        const resolved: ResolvedPropertyAddress = {
            componentId,
            propertyId: binding.propertyId,
            propertyName: definition.propertyName,
            dynamicParameters: [],
            component: componentRoot,
            definition,
            address: {
                component: { id: componentId, dynamicParameters: [] },
                property: definition.propertyName
            },
            bindingId,
            bindingSelector: null
        };

        for (const operation of definition.operations) {
            const target = resolveOperationElements(componentRoot, operation, () => [element])[0] ?? null;

            if (target === null)
                continue;

            if (markup !== null && readsMarkup(operation, target))
                this.operations.apply({ resolved, operation, target, value: markup.value, convertedValue: markup.convertedFor(operation), local: false });
            else
                this.operations.apply({ resolved, operation, target, value, convertedValue: this.extensions.converters.convert(operation.converter, value), local: false });
        }
    }

    private componentSelector(componentId: number): string {
        let selector = this.componentSelectors.get(componentId);

        if (selector === undefined) {
            selector = `[${ComponentIdAttribute}="${componentId}"]`;
            this.componentSelectors.set(componentId, selector);
        }

        return selector;
    }
}

/** Whether a binding reads an item's path, rather than the controller's value pushed to every copy. */
function isItemScoped(binding: WebRenderBindingMetadata): boolean {
    return binding.itemTemplate !== null && binding.itemTemplate !== undefined;
}

function lastDynamicScopeItem(binding: WebRenderBindingMetadata, stack: readonly ItemStackEntry[]): unknown {
    const scopeId = lastDynamicScopeId(binding);

    if (scopeId > 0) {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].scopeComponentId === scopeId)
                return stack[i].item;
        }
    }

    return stack.length === 0 ? undefined : stack[stack.length - 1].item;
}

function lastDynamicScopeId(binding: WebRenderBindingMetadata): number {
    let scopeId = 0;

    for (const parameter of binding.itemTemplateParameters ?? []) {
        if (getBindingParameterKind(parameter.kind) === "Dynamic") {
            const id = getIdValue(parameter.componentId);

            if (id > 0)
                scopeId = id;
        }
    }

    return scopeId;
}

/** Whether every item scope a binding's parameters name is on the stack, so its value can be read again. */
function holdsScopes(binding: WebRenderBindingMetadata, stack: readonly ItemStackEntry[]): boolean {
    for (const parameter of binding.itemTemplateParameters ?? []) {
        const componentId = getIdValue(parameter.componentId);

        if (componentId > 0 && !stack.some(entry => entry.scopeComponentId === componentId))
            return false;
    }

    return true;
}

/** Writes a patched value into an item along a path, in place; an empty path is the item itself, so the new one is returned. */
export function writeItemValuePath(item: unknown, path: readonly ItemValueStep[], value: unknown): unknown {
    if (path.length === 0)
        return value;

    forgetItemSearchText(item);

    let current: unknown = item;

    for (let i = 0; i < path.length - 1; i++) {
        const step = path[i];
        const resolution = step.kind === "property"
            ? tryReadItemProperty(current, step.name)
            : tryReadCollectionItem(current, step.key);

        if (!resolution.ok || resolution.value === null || resolution.value === undefined) {
            if (step.kind === "property" && path[i + 1].kind === "property" && current !== null && typeof current === "object" && !Array.isArray(current)) {
                const record = current as Record<string, unknown>;
                const created: Record<string, unknown> = {};

                record[resolveItemPropertyKey(record, step.name)] = created;
                current = created;
                continue;
            }

            return item;
        }

        current = resolution.value;
        forgetItemSearchText(current);
    }

    if (current === null || typeof current !== "object")
        return item;

    const last = path[path.length - 1];

    if (last.kind === "element") {
        tryWriteCollectionItem(current, last.key, value);
        return item;
    }

    const record = current as Record<string, unknown>;
    record[resolveItemPropertyKey(record, last.name)] = value;

    return item;
}

function wrapItemContent(content: Element, elementName: string, className: string | null, role: string | null): Element {
    const wrapper = document.createElement(elementName);

    if (className !== null)
        wrapper.className = className;

    // The role the server writes on its own wrappers, so a row built here reads the same to assistive technology.
    if (role !== null && role.length > 0)
        wrapper.setAttribute("role", role);

    wrapper.appendChild(content);

    return wrapper;
}

export function applyItemParameterAttributes(root: Element, key: string, item: unknown): void {
    root.setAttribute(ComponentKeyAttribute, key);
    applyItemGroupAttribute(root, item);
    applyItemAbilityAttributes(root, item);
}

/** The item's abilities by property name and the mark each refusal becomes on the row (`IItemAbilitiesModel`). */
export const ItemAbilityAttributes: readonly (readonly [propertyName: string, attribute: string])[] = [
    ["CanSelect", UnselectableAttribute],
    ["CanDrag", UndraggableAttribute],
    ["CanRemove", UnremovableAttribute],
    ["CanRename", UnrenamableAttribute],
    ["CanShowContextMenu", NoContextMenuAttribute]
];

/** Marks a row whose item refuses to be chosen, dragged, removed or renamed, as the server marks its own rows. */
function applyItemAbilityAttributes(root: Element, item: unknown): void {
    for (const [propertyName, attribute] of ItemAbilityAttributes) {
        const ability = tryReadItemProperty(item, propertyName);

        root.toggleAttribute(attribute, ability.ok && ability.value === false);
    }
}

/**
 * Re-stamps a drawn row's refusals on every element carrying its key — the row, a composite's cells, a menu's submenu — since a
 * reader finds the nearest one; a nested list's rows under the same key are not this row's.
 */
export function restampItemMarks(row: Element, item: unknown): void {
    const key = row.getAttribute(ComponentKeyAttribute);
    const host = row.closest(`[${ItemsHostAttribute}]`);

    applyItemAbilityAttributes(row, item);

    if (key === null)
        return;

    for (const carrier of row.querySelectorAll(`[${ComponentKeyAttribute}="${cssAttributeValue(key)}"]`)) {
        if (carrier.closest(`[${ItemsHostAttribute}]`) === host)
            applyItemAbilityAttributes(carrier, item);
    }
}

/** Stamps the bucket an item belongs to onto the element the regroup reads it from. */
export function applyItemGroupAttribute(root: Element, item: unknown): void {
    const group = tryReadItemProperty(item, "Group");

    if (group.ok && typeof group.value === "string")
        root.setAttribute(GroupAttribute, group.value);
    else
        root.removeAttribute(GroupAttribute);
}

export function resolveTemplateKeyValue(item: unknown, propertyName: string | null | undefined): string | null {
    if (propertyName === null || propertyName === undefined || propertyName.trim().length === 0)
        return null;

    const value = readItemPropertyPath(item, propertyName);

    if (value === null || value === undefined)
        return null;

    const text = typeof value === "string" ? value : String(value);

    return text.trim().length === 0 ? null : text;
}

/** Whether two items of `itemsViewComponentId` wear the exact same row template (and composite slot variants). */
export function wearsSameItemTemplates(
    metadata: MetadataIndex,
    templates: ItemsTemplateRegistry,
    itemsViewComponentId: number,
    previousItem: unknown,
    nextItem: unknown
): boolean {
    const itemsTemplate = metadata.getItemsTemplateMetadata(itemsViewComponentId);

    if (itemsTemplate === undefined)
        return true;

    if (resolveEffectiveVariantKey(itemsTemplate, templates, itemsViewComponentId, previousItem)
        !== resolveEffectiveVariantKey(itemsTemplate, templates, itemsViewComponentId, nextItem)) {
        return false;
    }

    for (const slot of itemsTemplate.composite?.slots ?? []) {
        const keyProp = slot.variantKeyPropertyName;

        if (keyProp === null || keyProp === undefined || keyProp.length === 0)
            continue;

        if (resolveEffectiveCompositeSlotKey(slot.variantKey, keyProp, templates, itemsViewComponentId, previousItem)
            !== resolveEffectiveCompositeSlotKey(slot.variantKey, keyProp, templates, itemsViewComponentId, nextItem)) {
            return false;
        }
    }

    return true;
}

function resolveEffectiveVariantKey(
    itemsTemplate: WebRenderItemsTemplateMetadata,
    templates: ItemsTemplateRegistry,
    itemsViewComponentId: number,
    item: unknown
): string | null {
    const key = resolveTemplateKeyValue(item, itemsTemplate.templateKeyPropertyName);

    if (key !== null && templates.getVariantTemplate(itemsViewComponentId, key) !== undefined)
        return key;

    return itemsTemplate.fallbackTemplateKey ?? null;
}

function resolveEffectiveCompositeSlotKey(
    slotVariantKey: string,
    variantKeyPropertyName: string,
    templates: ItemsTemplateRegistry,
    itemsViewComponentId: number,
    item: unknown
): string {
    const typedKey = resolveTemplateKeyValue(item, variantKeyPropertyName);

    if (typedKey !== null && typedKey.length > 0 && templates.getVariantTemplate(itemsViewComponentId, `${slotVariantKey}:${typedKey}`) !== undefined)
        return `${slotVariantKey}:${typedKey}`;

    return slotVariantKey;
}
