// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { CollectionSinkAttribute, ComponentSelector, ContextMenuTemplateAttribute, EmptyTemplateAttribute, GroupTemplateAttribute, SplitMenuTemplateAttribute, TemplateAttribute } from "../addressing/dom-attributes.ts";
import { isDeferredSurfaceTemplate } from "../addressing/deferred-surface.ts";
import { readComponentId } from "../addressing/dom-registry.ts";
import type { DomRegistry } from "../addressing/dom-registry.ts";
import { itemsHostOf } from "../addressing/item-reveal.ts";
import { resolveHostMode } from "../addressing/items-host-mode.ts";
import { SubmenuVariantKey } from "./menu-row-decorator.ts";

const DefaultTemplateKey = "default";
const NoScopes: readonly number[] = [];

type IndexedTemplates = {
    readonly templateComponentIds: Set<number>;
    readonly templateSinkIds: Set<number>;
    readonly templateOwnersById: Map<number, Element>;
    readonly submenuParentByChildId: Map<number, number>;
    readonly submenuChildByParentId: Map<number, number>;
    readonly rowScopesByComponentId: Map<number, readonly number[]>;
    readonly hostByScopeRootId: Map<number, number>;
    readonly hasDeferredInItemTemplates: boolean;
};

export class ItemsTemplateRegistry {
    private readonly dom: DomRegistry;

    // The components declared inside an item template and their submenu links, read once: the templates are the page's and do not change.
    private indexed: IndexedTemplates | null = null;

    public constructor(dom: DomRegistry) {
        this.dom = dom;
    }

    public getTemplate(itemsViewComponentId: number, variantKey: string | null): HTMLTemplateElement | undefined {
        const key = variantKey ?? DefaultTemplateKey;
        const template = this.findTemplate(itemsViewComponentId, key);

        if (template !== undefined)
            return template;

        return key === DefaultTemplateKey ? undefined : this.getTemplate(itemsViewComponentId, null);
    }

    /** Exact variant, with no fall back to the default: a composite slot has no meaningful substitute. */
    public getVariantTemplate(itemsViewComponentId: number, variantKey: string): HTMLTemplateElement | undefined {
        return this.findTemplate(itemsViewComponentId, variantKey);
    }

    private findTemplate(itemsViewComponentId: number, key: string): HTMLTemplateElement | undefined {
        const root = this.findTemplateOwner(itemsViewComponentId);

        return root === null ? undefined : ownTemplate(root, TemplateAttribute, key);
    }

    /** Whether a component is declared inside an item template — nested templates included — and so lives in rows. */
    public isTemplateComponent(componentId: number): boolean {
        return this.ensureIndexed().templateComponentIds.has(componentId);
    }

    /** Whether a collection-sink component is declared inside an item template and therefore shares root-scoped sink updates across future rows. */
    public isTemplateSink(componentId: number): boolean {
        return this.ensureIndexed().templateSinkIds.has(componentId);
    }

    /** Whether `componentId` stands inside `itemsViewComponentId`'s item template (directly or through nested templates). */
    public standsInRowsOf(componentId: number, itemsViewComponentId: number): boolean {
        return this.ensureIndexed().rowScopesByComponentId.get(componentId)?.includes(itemsViewComponentId) === true;
    }

    /** The enclosing items host component IDs whose item templates `componentId` stands inside, outermost first. */
    public rowScopesOf(componentId: number): readonly number[] {
        return this.ensureIndexed().rowScopesByComponentId.get(componentId) ?? NoScopes;
    }

    /** Resolves the owning items host component ID for an item-scoped binding on `componentId` targeting `scopeComponentId` (`0` for innermost). */
    public resolveScopeHostId(componentId: number, scopeComponentId: number): number | undefined {
        if (scopeComponentId > 0)
            return this.ensureIndexed().hostByScopeRootId.get(scopeComponentId);

        const scopes = this.ensureIndexed().rowScopesByComponentId.get(componentId);

        return scopes !== undefined && scopes.length > 0 ? scopes[scopes.length - 1] : undefined;
    }

    /** Whether `componentId` stands inside the item template of at least one virtualized ancestor host. */
    public standsInVirtualizedRows(componentId: number): boolean {
        for (const hostId of this.rowScopesOf(componentId)) {
            const owner = this.findTemplateOwner(hostId);
            const host = owner === null ? null : itemsHostOf(owner);

            if (host !== null && resolveHostMode(host) === "virtualized")
                return true;
        }

        return false;
    }

    /** Whether any item template on the page contains a deferred surface `<template>` (such as a per-row flyout or tab strip). */
    public hasDeferredSurfaceInRows(): boolean {
        return this.ensureIndexed().hasDeferredInItemTemplates;
    }

    /** The parent `MenuComponent` whose `Submenu` variant declares `submenuComponentId`, or undefined for any other component. */
    public getSubmenuParentComponentId(submenuComponentId: number): number | undefined {
        return this.ensureIndexed().submenuParentByChildId.get(submenuComponentId);
    }

    /** The nested `MenuComponent` declared in `parentComponentId`'s `Submenu` variant, or undefined when the menu declares none. */
    public getSubmenuComponentId(parentComponentId: number): number | undefined {
        return this.ensureIndexed().submenuChildByParentId.get(parentComponentId);
    }

    public getEmptyTemplate(itemsViewComponentId: number): HTMLTemplateElement | undefined {
        return this.getMarkedTemplate(itemsViewComponentId, EmptyTemplateAttribute);
    }

    public getGroupTemplate(itemsViewComponentId: number): HTMLTemplateElement | undefined {
        return this.getMarkedTemplate(itemsViewComponentId, GroupTemplateAttribute);
    }

    private getMarkedTemplate(itemsViewComponentId: number, attribute: string): HTMLTemplateElement | undefined {
        const root = this.findTemplateOwner(itemsViewComponentId);

        return root === null ? undefined : ownTemplate(root, attribute, null);
    }

    private findTemplateOwner(itemsViewComponentId: number): Element | null {
        return this.dom.findComponent(itemsViewComponentId, []) ?? this.ensureIndexed().templateOwnersById.get(itemsViewComponentId) ?? null;
    }

    private ensureIndexed(): IndexedTemplates {
        this.indexed ??= indexTemplates(this.dom.root);

        return this.indexed;
    }
}

/**
 * The root's own template carrying `attribute` (with `value`, where given). Its children are read rather than a `:scope >` selector,
 * which walks every row drawn under the root — once or more per row drawn, quadratic over a list's inserts.
 */
function ownTemplate(root: Element, attribute: string, value: string | null): HTMLTemplateElement | undefined {
    for (const child of root.children) {
        if (child.localName === "template" && (value === null ? child.hasAttribute(attribute) : child.getAttribute(attribute) === value))
            return child as HTMLTemplateElement;
    }

    return undefined;
}

function indexTemplates(root: ParentNode): IndexedTemplates {
    const templateComponentIds = new Set<number>();
    const templateSinkIds = new Set<number>();
    const templateOwnersById = new Map<number, Element>();
    const submenuParentByChildId = new Map<number, number>();
    const submenuChildByParentId = new Map<number, number>();
    const rowScopesByComponentId = new Map<number, readonly number[]>();
    const hostByScopeRootId = new Map<number, number>();
    let hasDeferredInItemTemplates = false;

    const laterMenuTemplates: {
        readonly template: HTMLTemplateElement;
        readonly ownerId: number;
        readonly insideItemTemplate: boolean;
        readonly scopes: readonly number[];
    }[] = [];

    const walk = (subtree: ParentNode, insideItemTemplate: boolean, scopes: readonly number[]): void => {
        if (insideItemTemplate) {
            for (const element of subtree.querySelectorAll(ComponentSelector)) {
                const componentId = readComponentId(element);

                if (componentId > 0) {
                    templateComponentIds.add(componentId);

                    if (element.hasAttribute(CollectionSinkAttribute))
                        templateSinkIds.add(componentId);

                    if (scopes.length > 0 && !rowScopesByComponentId.has(componentId))
                        rowScopesByComponentId.set(componentId, scopes);
                }
            }
        }

        for (const template of subtree.querySelectorAll<HTMLTemplateElement>("template")) {
            if (template.hasAttribute(ContextMenuTemplateAttribute) || template.hasAttribute(SplitMenuTemplateAttribute)) {
                const rawOwner = Number(template.getAttribute(ContextMenuTemplateAttribute) ?? template.getAttribute(SplitMenuTemplateAttribute) ?? "0");
                laterMenuTemplates.push({
                    template,
                    ownerId: Number.isInteger(rawOwner) && rawOwner > 0 ? rawOwner : 0,
                    insideItemTemplate,
                    scopes
                });
                continue;
            }

            const owner = template.parentElement;
            const ownerId = owner === null ? 0 : readComponentId(owner);
            const isDeferred = isDeferredSurfaceTemplate(template);
            const isEmpty = template.hasAttribute(EmptyTemplateAttribute);

            if (insideItemTemplate && isDeferred)
                hasDeferredInItemTemplates = true;

            if (owner !== null && ownerId > 0 && !templateOwnersById.has(ownerId))
                templateOwnersById.set(ownerId, owner);

            if (ownerId > 0 && template.getAttribute(TemplateAttribute) === SubmenuVariantKey) {
                const child = template.content.firstElementChild;
                const childId = child === null ? 0 : readComponentId(child);

                if (childId > 0) {
                    submenuParentByChildId.set(childId, ownerId);
                    submenuChildByParentId.set(ownerId, childId);
                }
            }

            if (ownerId > 0 && (template.hasAttribute(TemplateAttribute) || template.hasAttribute(GroupTemplateAttribute))) {
                const root = template.content?.firstElementChild ?? null;
                const rootId = root === null ? 0 : readComponentId(root);

                if (rootId > 0 && !hostByScopeRootId.has(rootId))
                    hostByScopeRootId.set(rootId, ownerId);
            }

            if (template.content !== undefined && "querySelectorAll" in template.content) {
                const nextScopes = !isDeferred && !isEmpty && ownerId > 0 && !scopes.includes(ownerId)
                    ? [...scopes, ownerId]
                    : scopes;

                walk(template.content, insideItemTemplate || !isDeferred, nextScopes);
            }
        }
    };

    walk(root, false, []);

    while (laterMenuTemplates.length > 0) {
        const entry = laterMenuTemplates.shift()!;

        if (entry.template.content === undefined || !("querySelectorAll" in entry.template.content))
            continue;

        const ownerInTemplate = entry.insideItemTemplate || templateComponentIds.has(entry.ownerId);
        const ownerScopes = rowScopesByComponentId.get(entry.ownerId) ?? entry.scopes;

        walk(entry.template.content, ownerInTemplate, ownerScopes);
    }

    return { templateComponentIds, templateSinkIds, templateOwnersById, submenuParentByChildId, submenuChildByParentId, rowScopesByComponentId, hostByScopeRootId, hasDeferredInItemTemplates };
}
