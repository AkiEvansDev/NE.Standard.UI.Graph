// Holds collections, row menus, submenus, and sink updates for unmounted templates and deferred dialog/flyout surfaces.

import { CollectionSinkAttribute, ComponentKeyAttribute, ComponentSelector, ItemsEmptyAttribute, ItemsHostAttribute } from "../addressing/dom-attributes.ts";
import { isDeferredSurfaceTemplate } from "../addressing/deferred-surface.ts";
import { findOwningComponentAddress, findOwningComponentId, readComponentId } from "../addressing/dom-registry.ts";
import type { DomRegistry } from "../addressing/dom-registry.ts";
import { getRealItemElements } from "../addressing/items-empty-renderer.ts";
import { flushRootMutations } from "../interactions/dom-mutations.ts";
import { readItemValuePath } from "../items/binding-template-evaluator.ts";
import { HeldCollections } from "../items/held-collections.ts";
import type { HeldRow } from "../items/held-collections.ts";
import type { ItemProjections } from "../items/item-projections.ts";
import type { ItemsTemplateRegistry } from "../items/items-template-registry.ts";
import { writeItemValuePath } from "../items/items-template-renderer.ts";
import type { ItemsTemplateRenderer } from "../items/items-template-renderer.ts";
import { mountMenuRowSubmenu } from "../items/menu-row-decorator.ts";
import type { RowMenus } from "../items/row-menus.ts";
import { logWarn } from "../metadata/logger.ts";
import { getCollectionUpdateAction, getIdValue } from "../metadata/metadata-index.ts";
import type { MetadataIndex, ServerCollectionChangeUIUpdate } from "../metadata/metadata-index.ts";
import type { PropertyStateStore } from "../state/property-state-store.ts";
import { areValuesEqual } from "../state/value-equality.ts";
import type { CollectionRefill } from "./collection-refill.ts";
import { toCollectionChange } from "./collection-sinks.ts";
import type { CollectionSinkRegistry } from "./collection-sinks.ts";
import { findItemElement, findItemsHosts, nextHost, registerRenderedRows } from "./collection-updates.ts";
import type { PropertyPatchEngine, PropertyValueChange } from "./property-patch-engine.ts";

export type HeldSurfaceHost = {
    readonly metadata: MetadataIndex;
    readonly propertyPatchEngine: PropertyPatchEngine;
    readonly state: PropertyStateStore;
    readonly itemsRenderer: ItemsTemplateRenderer;
    readonly itemsTemplates: ItemsTemplateRegistry;
    readonly dom: DomRegistry;
    readonly sinks: CollectionSinkRegistry;
    readonly rowMenus: RowMenus;
    readonly projections: ItemProjections;
    readonly waitingDialogComponents: Set<number>;
    readonly waitingDialogSinks: Set<number>;
    readonly heldSinkUpdates: Map<number, ServerCollectionChangeUIUpdate[]>;
    refillHost(host: Element, refill: CollectionRefill): void;
    syncItemsHost(host: Element, componentId: number): void;
    touchOne(element: Element): void;
    readItemValue(element: Element): unknown;
};

export class HeldSurfaceStore {
    private readonly metadata: MetadataIndex;
    private readonly propertyPatchEngine: PropertyPatchEngine;
    private readonly state: PropertyStateStore;
    private readonly itemsRenderer: ItemsTemplateRenderer;
    private readonly itemsTemplates: ItemsTemplateRegistry;
    private readonly dom: DomRegistry;
    private readonly sinks: CollectionSinkRegistry;
    private readonly rowMenus: RowMenus;
    private readonly projections: ItemProjections;
    private readonly host: HeldSurfaceHost;

    // The collections of hosts declared inside an item template, for the rows built after they arrived.
    private readonly held = new HeldCollections();

    // Components waiting inside inert closed dialog templates until first open: collections and sinks are held until mounted.
    private readonly waitingDialogComponents: Set<number>;
    private readonly waitingDialogSinks: Set<number>;
    private readonly heldSinkUpdates: Map<number, ServerCollectionChangeUIUpdate[]>;

    public constructor(host: HeldSurfaceHost) {
        this.metadata = host.metadata;
        this.propertyPatchEngine = host.propertyPatchEngine;
        this.state = host.state;
        this.itemsRenderer = host.itemsRenderer;
        this.itemsTemplates = host.itemsTemplates;
        this.dom = host.dom;
        this.sinks = host.sinks;
        this.rowMenus = host.rowMenus;
        this.projections = host.projections;
        this.waitingDialogComponents = host.waitingDialogComponents;
        this.waitingDialogSinks = host.waitingDialogSinks;
        this.heldSinkUpdates = host.heldSinkUpdates;
        this.host = host;
    }

    /** Rebuilds the set of component IDs still waiting inside unmounted deferred `<template>` fragments. */
    public refreshWaitingSurfaces(): void {
        this.waitingDialogComponents.clear();
        this.waitingDialogSinks.clear();
        this.scanWaitingSurfaces(this.dom.root, false);
    }

    /** Records components and collection sinks inside closed dialog and flyout templates (including nested item templates) so updates arriving before first open are held. */
    private scanWaitingSurfaces(subtree: ParentNode, insideDeferred: boolean): void {
        if (insideDeferred) {
            for (const element of subtree.querySelectorAll(ComponentSelector)) {
                const componentId = readComponentId(element);

                if (componentId <= 0)
                    continue;

                this.waitingDialogComponents.add(componentId);

                if (element.hasAttribute(CollectionSinkAttribute))
                    this.waitingDialogSinks.add(componentId);
            }
        }

        for (const template of subtree.querySelectorAll<HTMLTemplateElement>("template")) {
            if (template.content === undefined || !("querySelectorAll" in template.content))
                continue;

            const isDeferred = isDeferredSurfaceTemplate(template);

            // Master item templates in the live DOM remain forever to clone future rows and must not pin deferred IDs after every row opens.
            if (!insideDeferred && !isDeferred)
                continue;

            this.scanWaitingSurfaces(template.content, true);
        }
    }

    /** Gives a row just built the collections its hosts share (or held for a deferred surface's row), as the server last sent them rather than as the template was rendered. */
    public fillHeldCollections(row: Element): void {
        const waiting: [Element, number][] = [];
        const rowWaiting: [Element, number][] = [];

        for (const host of row.querySelectorAll<Element>(`[${ItemsHostAttribute}]`)) {
            const componentId = findOwningComponentId(host);

            if (componentId === null)
                continue;

            if (this.held.get(componentId) !== undefined) {
                // Emptied, its empty state's mark too, before the row's bindings are read: a stale copy's rows are not read against a stack they are not on.
                host.replaceChildren();
                host.removeAttribute(ItemsEmptyAttribute);
                host.closest(ComponentSelector)?.removeAttribute(ItemsEmptyAttribute);
                this.held.markWaiting(host, componentId);
                waiting.push([host, componentId]);
            }
            else if (this.held.hasRows(componentId)) {
                this.held.markRowWaiting(host);
                rowWaiting.push([host, componentId]);
            }
        }

        if (waiting.length === 0 && rowWaiting.length === 0)
            return;

        // Drawn once the row is on the page, where the host's own templates are found, from the held rows as they stand then: a change
        // later in the same set (the options a new row's select shares, kept in step) is theirs already, and passes the empty host by.
        queueMicrotask(() => {
            for (const [host, componentId] of waiting) {
                const items = this.held.takeWaiting(host);

                if (host.isConnected && items !== undefined)
                    this.host.refillHost(host, { componentId, dynamicParameters: [], items });
            }

            for (const [host, componentId] of rowWaiting) {
                if (!host.isConnected || !this.held.takeRowWaiting(host))
                    continue;

                const owner = findOwningComponentAddress(host);

                if (owner === null || owner.componentId !== componentId || owner.dynamicParameters.length === 0)
                    continue;

                const items = this.held.getRow(componentId, owner.dynamicParameters);

                if (items === undefined)
                    continue;

                this.host.refillHost(host, { componentId, dynamicParameters: owner.dynamicParameters, items });

                if (!this.rowMenus.holds(componentId))
                    this.held.forgetRow(componentId, owner.dynamicParameters);
            }
        });
    }

    /** Every held row with its component: the chords a menu waiting to be drawn carries are read off them. */
    public forEachHeldRow(visit: (componentId: number, row: HeldRow) => void): void {
        this.held.forEachRow(visit);
    }

    /**
     * A row's menu just drawn into it (`row-menus.ts`): indexed, a server-drawn one's rows given the items the render published, and
     * each of its lists drawn now from what is held for it — the row's own collection, else the one every row shares — so the menu
     * opens, or its bar shows, with its entries. A menu moved in as the server painted it takes the values pushed since to its
     * bindings outside any item, which found no element meanwhile.
     */
    public fillDrawnPart(part: Element): void {
        this.dom.invalidate(part);
        registerRenderedRows(part, this.metadata, this.itemsRenderer, this.projections);
        this.itemsRenderer.writePushedValues(part);
        this.hydrateMountedHosts(part, false);
        this.dom.invalidate(part);
        flushRootMutations(this.dom.root);

        const mountedIds = new Set<number>();

        for (const element of part.querySelectorAll(ComponentSelector)) {
            const componentId = readComponentId(element);

            if (componentId > 0)
                mountedIds.add(componentId);
        }

        if (mountedIds.size > 0)
            this.propertyPatchEngine.replayComponents(mountedIds);
    }

    /**
     * Brings a dialog or flyout surface just mounted from its inert template up to date: registers server-drawn rows, refills held collections,
     * initializes untouched item hosts, replays pushed property values and flushes buffered collection-sink updates.
     */
    public mountDialogSurface(surface: Element): void {
        this.refreshWaitingSurfaces();
        this.dom.invalidate(surface);
        this.itemsRenderer.populateMountedSurface?.(surface);
        registerRenderedRows(surface, this.metadata, this.itemsRenderer, this.projections);

        const hydratedHosts = this.hydrateMountedHosts(surface, true);

        if (hydratedHosts) {
            this.dom.invalidate(surface);
            flushRootMutations(this.dom.root);
        }

        const mountedIds = new Set<number>();

        for (const element of surface.querySelectorAll(ComponentSelector)) {
            const componentId = readComponentId(element);

            if (componentId > 0)
                mountedIds.add(componentId);
        }

        this.propertyPatchEngine.replayComponents(mountedIds);

        for (const componentId of mountedIds) {
            const buffered = this.heldSinkUpdates.get(componentId);

            if (buffered === undefined)
                continue;

            const sharedInRows = this.itemsTemplates.isTemplateComponent(componentId);
            const remaining: ServerCollectionChangeUIUpdate[] = [];

            for (const update of buffered) {
                const dynamicParameters = update.component?.dynamicParameters ?? [];
                const single = this.dom.findComponent(componentId, dynamicParameters);
                const candidates = this.dom.findAllComponents?.(componentId, dynamicParameters) ?? (single !== null ? [single] : []);
                const targets = candidates.filter(candidate => surface.contains(candidate));

                for (const component of targets) {
                    const sinkKind = component.getAttribute(CollectionSinkAttribute);

                    if (sinkKind !== null)
                        this.sinks.dispatch(sinkKind, toCollectionChange(update, component, componentId, dynamicParameters));
                }

                if ((sharedInRows && dynamicParameters.length === 0) || (candidates.length === 0 && this.waitingDialogSinks.has(componentId)))
                    remaining.push(update);
            }

            if (remaining.length > 0)
                this.heldSinkUpdates.set(componentId, remaining);
            else
                this.heldSinkUpdates.delete(componentId);
        }
    }

    private hydrateMountedHosts(container: Element, syncUntouched: boolean): boolean {
        const done = new Set<Element>();
        let mutated = false;

        for (let host = nextHost(container, done); host !== null; host = nextHost(container, done)) {
            done.add(host);
            this.held.clearRowWaiting(host);

            const owner = findOwningComponentAddress(host);

            if (owner === null)
                continue;

            const waitingShared = this.held.takeWaiting(host);
            const items = owner.dynamicParameters.length > 0
                ? this.held.getRow(owner.componentId, owner.dynamicParameters) ?? waitingShared ?? this.held.get(owner.componentId)
                : waitingShared ?? this.held.get(owner.componentId);

            if (items !== undefined) {
                mutated = true;
                this.host.refillHost(host, { componentId: owner.componentId, dynamicParameters: owner.dynamicParameters, items });

                if (syncUntouched && !this.rowMenus.holds(owner.componentId)) {
                    if (owner.dynamicParameters.length > 0)
                        this.held.forgetRow(owner.componentId, owner.dynamicParameters);
                    else if (!this.waitingDialogComponents.has(owner.componentId) && !this.itemsTemplates.isTemplateComponent(owner.componentId))
                        this.held.forget(owner.componentId);
                }
            }
            else if (syncUntouched) {
                this.host.syncItemsHost(host, owner.componentId);
            }

            const submenuId = this.itemsTemplates.getSubmenuComponentId?.(owner.componentId);

            if (submenuId !== undefined) {
                for (const row of getRealItemElements(host)) {
                    const rowKey = row.getAttribute(ComponentKeyAttribute);

                    if (rowKey !== null && (this.held.getRow(submenuId, [...owner.dynamicParameters, rowKey])?.length ?? 0) > 0) {
                        mutated = true;
                        this.mountRowSubmenu(row, rowKey, owner.componentId);
                    }
                }
            }
        }

        return mutated;
    }

    private mountRowSubmenu(row: Element, rowKey: string, parentComponentId: number): Element | null {
        const submenu = mountMenuRowSubmenu(row, rowKey, this.host.readItemValue(row) ?? {}, parentComponentId, this.itemsRenderer.getAncestorStack(row), this.itemsTemplates, this.itemsRenderer);

        if (submenu !== null) {
            this.host.touchOne(row);
            this.dom.invalidate(row);
        }

        return submenu;
    }

    /**
     * A patch to a part of a waiting menu's entry or a deferred surface's held item: the held item takes the value as it was sent,
     * whether drawn yet or not, so a menu or virtualized host drawn later shows it.
     */
    public writeHeldItemValue(change: PropertyValueChange): void {
        const componentId = getIdValue(change.reference.componentId);
        const parameters = change.dynamicParameters;

        if (parameters.length < 1)
            return;

        const holdsMenu = this.rowMenus.holds(componentId);

        if (!holdsMenu && !this.waitingDialogComponents.has(componentId))
            return;

        const binding = this.metadata.getBindingByComponentAndPropertyId(componentId, change.reference.propertyId);
        const path = binding === undefined ? null : readItemValuePath(binding);

        if (path === null)
            return;

        const value = this.state.get(change.reference, parameters);
        const row = parameters.slice(0, -1);
        const key = String(parameters[parameters.length - 1] ?? "");

        if (!holdsMenu) {
            if (path.scopeComponentId > 0 && this.waitingDialogComponents.has(path.scopeComponentId))
                this.held.writeItem(path.scopeComponentId, row, key, item => writeItemValuePath(item, path.steps, value));

            return;
        }

        // Only a path into the entry itself: one into the row around the menu is the row's item, which the rule watcher keeps.
        if (path.scopeComponentId > 0 && !this.rowMenus.inOneMenu(path.scopeComponentId, componentId))
            return;

        let written = false;

        for (const list of this.rowMenus.menuComponentsOf(componentId)) {
            if (this.heldList(list, row) === undefined && this.metadata.getItemValues(list, row).some(drawn => drawn.key === key))
                this.holdFromRender(list, row);

            written = this.held.writeItem(list, row, key, item => writeItemValuePath(item, path.steps, value)) || written;
        }

        if (written)
            this.rowMenus.heldChanged();
    }

    /** The collection held for a component: shared where no row is named, else that row's own. */
    private heldList(componentId: number, dynamicParameters: readonly unknown[]): readonly HeldRow[] | undefined {
        return dynamicParameters.length === 0 ? this.held.get(componentId) : this.held.getRow(componentId, dynamicParameters);
    }

    /**
     * A waiting menu's list starts from the rows the render drew in it — the one a menu outside the rows holds (a link's), or a row's
     * own — before a change or a patch applies to it: started empty, the menu drawn later would show that change alone.
     */
    private holdFromRender(componentId: number, dynamicParameters: readonly unknown[]): void {
        if ((!this.rowMenus.holds(componentId) && !this.waitingDialogComponents.has(componentId)) || this.heldList(componentId, dynamicParameters) !== undefined)
            return;

        const drawn = this.metadata.getItemValues(componentId, dynamicParameters);

        if (dynamicParameters.length === 0)
            this.held.hold(componentId, drawn);
        else
            this.held.holdRow(componentId, dynamicParameters, drawn);
    }

    public namesSink(refill: CollectionRefill): boolean {
        return this.waitingDialogSinks.has(refill.componentId)
            || this.isSharedTemplateSink(refill.componentId, refill.dynamicParameters)
            || this.dom.findComponent(refill.componentId, refill.dynamicParameters)?.hasAttribute(CollectionSinkAttribute) === true;
    }

    private isSharedTemplateSink(componentId: number, dynamicParameters: readonly unknown[]): boolean {
        return dynamicParameters.length === 0 && this.itemsTemplates.isTemplateSink?.(componentId) === true;
    }

    public holdRefill(refill: CollectionRefill): { readonly holds: boolean; readonly holdsRow: boolean } {
        const holds = this.holdsCollection(refill.componentId, refill.dynamicParameters);
        const holdsRow = this.holdsRowCollection(refill.componentId, refill.dynamicParameters);

        if (holds)
            this.held.hold(refill.componentId, refill.items);

        if (holdsRow) {
            this.held.holdRow(refill.componentId, refill.dynamicParameters, refill.items);
            this.rowMenus.heldChanged();
        }

        return { holds, holdsRow };
    }

    /**
     * Whether a collection is shared by every row's copy of a host (no row, a template's component), held for rows built later, or is
     * a list in a menu waiting outside the rows to be drawn (a link's, `row-menus.ts`), held for the menu drawn later.
     */
    private holdsCollection(componentId: number, dynamicParameters: readonly unknown[]): boolean {
        return dynamicParameters.length === 0 && (this.itemsTemplates.isTemplateComponent(componentId) || this.rowMenus.holds(componentId) || this.waitingDialogComponents.has(componentId));
    }

    /** Whether a collection is a row's own for its menu or closed dialog waiting to be drawn, held until mounted. */
    private holdsRowCollection(componentId: number, dynamicParameters: readonly unknown[]): boolean {
        return dynamicParameters.length > 0 && (this.rowMenus.holds(componentId) || this.waitingDialogComponents.has(componentId));
    }

    public isWaiting(host: Element): boolean {
        return this.held.isWaiting(host);
    }

    /** Dispatches a collection change to live sink targets or buffers it for an unmounted deferred sink; returns true when handled as a sink. */
    public tryDispatchOrHoldSink(componentId: number, dynamicParameters: readonly unknown[], update: ServerCollectionChangeUIUpdate, hasPendingHostChanges: boolean): boolean {
        const single = this.dom.findComponent(componentId, dynamicParameters);
        const sinkCandidates = this.dom.findAllComponents?.(componentId, dynamicParameters) ?? (single !== null ? [single] : []);
        const sinkTargets = sinkCandidates.filter(candidate => candidate.hasAttribute(CollectionSinkAttribute));

        if (!this.projections.isEmpty)
            this.projections.mark(componentId, update.items ?? []);

        const sharedTemplateSink = this.isSharedTemplateSink(componentId, dynamicParameters);
        const holdForDeferredSink = this.waitingDialogSinks.has(componentId) || sharedTemplateSink;

        // A component that names a sink takes its collection as values, not rows: the sink draws what it likes from them.
        if (sinkTargets.length > 0) {
            if (hasPendingHostChanges)
                flushRootMutations(this.dom.root);

            for (const target of sinkTargets) {
                const sinkKind = target.getAttribute(CollectionSinkAttribute) ?? "";

                if (!this.sinks.dispatch(sinkKind, toCollectionChange(update, target, componentId, dynamicParameters)))
                    logWarn("no collection sink is registered for the kind the component names.", { kind: sinkKind, update });
            }

            if (!sharedTemplateSink)
                return true;
        }

        if ((sinkTargets.length === 0 || sharedTemplateSink) && holdForDeferredSink) {
            let queue = this.heldSinkUpdates.get(componentId);

            if (queue === undefined) {
                queue = [];
                this.heldSinkUpdates.set(componentId, queue);
            }
            else if (getCollectionUpdateAction(update.action) === "Reset") {
                queue = queue.filter(entry => !areValuesEqual(entry.component?.dynamicParameters ?? [], dynamicParameters));
                this.heldSinkUpdates.set(componentId, queue);
            }

            queue.push(update);
            return true;
        }

        return false;
    }

    public holdCollectionChange(componentId: number, dynamicParameters: readonly unknown[], update: ServerCollectionChangeUIUpdate): { readonly holds: boolean; readonly holdsRow: boolean } {
        const holds = this.holdsCollection(componentId, dynamicParameters);
        const holdsRow = this.holdsRowCollection(componentId, dynamicParameters);

        if (holds) {
            this.holdFromRender(componentId, dynamicParameters);
            this.held.apply(update);
        }

        if (holdsRow) {
            this.holdFromRender(componentId, dynamicParameters);
            this.held.applyRow(update);
            this.rowMenus.heldChanged();
        }

        return { holds, holdsRow };
    }

    /** Lets go of what is held for rows taken away (their menus' and deferred surfaces' collections and sinks), or for every row of the host where `keys` is null. */
    public forgetHeldRows(componentId: number, dynamicParameters: readonly unknown[], keys: readonly string[] | null): void {
        const belongs = (childComponentId: number): boolean =>
            this.rowMenus.standsInRowsOf(childComponentId, componentId)
            || (this.itemsTemplates.standsInRowsOf?.(childComponentId, componentId) ?? false);

        if (keys === null) {
            this.held.forgetRows(dynamicParameters, belongs);
            this.forgetHeldSinkRows(dynamicParameters, belongs);
            return;
        }

        for (const key of keys) {
            const prefix = [...dynamicParameters, key];

            this.held.forgetRows(prefix, belongs);
            this.forgetHeldSinkRows(prefix, belongs);
        }
    }

    private forgetHeldSinkRows(prefix: readonly unknown[], belongs: (componentId: number) => boolean): void {
        if (this.heldSinkUpdates.size === 0)
            return;

        for (const [sinkComponentId, updates] of this.heldSinkUpdates) {
            if (!belongs(sinkComponentId))
                continue;

            const remaining = updates.filter(entry => !hasDynamicPrefix(entry.component?.dynamicParameters ?? [], prefix));

            if (remaining.length === 0)
                this.heldSinkUpdates.delete(sinkComponentId);
            else if (remaining.length !== updates.length)
                this.heldSinkUpdates.set(sinkComponentId, remaining);
        }
    }

    /** Mounts `.ui-menu__submenu` onto every live parent menu row addressed by `dynamicParameters` for `submenuComponentId`. */
    public mountSubmenuHosts(submenuComponentId: number, dynamicParameters: readonly unknown[]): Element[] {
        const parent = this.findSubmenuParentRows(submenuComponentId, dynamicParameters);

        if (parent === null || parent.rows.length === 0)
            return [];

        for (const row of parent.rows)
            this.mountRowSubmenu(row, parent.rowKey, parent.parentComponentId);

        return findItemsHosts(this.dom, submenuComponentId, dynamicParameters);
    }

    public hasSubmenuParentRow(submenuComponentId: number, dynamicParameters: readonly unknown[]): boolean {
        return (this.findSubmenuParentRows(submenuComponentId, dynamicParameters)?.rows.length ?? 0) > 0;
    }

    private findSubmenuParentRows(submenuComponentId: number, dynamicParameters: readonly unknown[]): { readonly parentComponentId: number; readonly rowKey: string; readonly rows: Element[] } | null {
        if (dynamicParameters.length === 0)
            return null;

        const parentComponentId = this.itemsTemplates.getSubmenuParentComponentId?.(submenuComponentId);

        if (parentComponentId === undefined)
            return null;

        const rowKey = String(dynamicParameters[dynamicParameters.length - 1] ?? "");

        if (rowKey.length === 0)
            return null;

        const parentParameters = dynamicParameters.slice(0, -1);
        const rows: Element[] = [];

        for (const parentHost of findItemsHosts(this.dom, parentComponentId, parentParameters)) {
            const row = findItemElement(getRealItemElements(parentHost), rowKey);

            if (row !== null)
                rows.push(row);
        }

        return { parentComponentId, rowKey, rows };
    }
}

function hasDynamicPrefix(parameters: readonly unknown[], prefix: readonly unknown[]): boolean {
    if (parameters.length < prefix.length)
        return false;

    for (let index = 0; index < prefix.length; index++) {
        if (parameters[index] !== prefix[index])
            return false;
    }

    return true;
}
