// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { CollectionSinkAttribute, ComponentKeyAttribute, ComponentSelector, ItemsEmptyAttribute, ItemsHostAttribute } from "../addressing/dom-attributes.ts";
import { isDeferredSurfaceTemplate } from "../addressing/deferred-surface.ts";
import { findOwningComponentAddress, findOwningComponentId, readComponentId } from "../addressing/dom-registry.ts";
import type { DomRegistry } from "../addressing/dom-registry.ts";
import { onNotCarried, readItemValuePath } from "../items/binding-template-evaluator.ts";
import { HeldCollections } from "../items/held-collections.ts";
import type { HeldRow } from "../items/held-collections.ts";
import { readItemProjections } from "../items/item-projections.ts";
import type { ItemProjections } from "../items/item-projections.ts";
import { getRealItemElements } from "../addressing/items-empty-renderer.ts";
import { getSourceOrder, insertSourceItem, removeSourceItem, resetSourceOrder } from "../addressing/items-source-order.ts";
import { flushRootMutations } from "../interactions/dom-mutations.ts";
import { focusedElement, handFocusOnIfHidden } from "../interactions/focus-handoff.ts";
import { unmarkDraggedRow } from "../interactions/items-reorder-engine.ts";
import { resolveHostMode, windowOffset } from "../addressing/items-host-mode.ts";
import { holdHostSyncs, syncHeldVirtualizedHosts, syncItemsHost } from "../items/items-host-sync.ts";
import type { ItemsVirtualizationEngine } from "../items/items-virtualization-engine.ts";
import { writeItemValuePath } from "../items/items-template-renderer.ts";
import type { ItemsTemplateRenderer } from "../items/items-template-renderer.ts";
import type { ItemsTemplateRegistry } from "../items/items-template-registry.ts";
import { mountMenuRowSubmenu } from "../items/menu-row-decorator.ts";
import { PendingMoves } from "../state/pending-moves.ts";
import type { RowMenus } from "../items/row-menus.ts";
import type { TakenRow } from "../state/pending-transfers.ts";
import { PendingTransfers } from "../state/pending-transfers.ts";
import { areValuesEqual } from "../state/value-equality.ts";
import { getCollectionUpdateAction, getPropertyKeyName, getIdValue, getUpdateKind } from "../metadata/metadata-index.ts";
import type {
    MetadataIndex,
    ServerChangeSet,
    ServerCollectionChangeUIUpdate,
    ServerPageUIUpdate,
    ServerUIUpdate,
    ServerValidationUIUpdate,
    ServerValueUIUpdate
} from "../metadata/metadata-index.ts";
import { isDebugEnabled, logDebug, logElapsed, logError, logWarn } from "../metadata/logger.ts";
import type { PropertyStateStore } from "../state/property-state-store.ts";
import { readCollectionRefill } from "./collection-refill.ts";
import type { CollectionRefill } from "./collection-refill.ts";
import { toCollectionChange } from "./collection-sinks.ts";
import type { CollectionSinkRegistry } from "./collection-sinks.ts";
import { applyCollectionInsert, applyCollectionMove, applyCollectionRemove, applyCollectionReplace, applyVirtualizedCollectionChange, changesListOf, findItemElement, findItemsHosts, movedKeysOf, nextHost, placeSourceRow, readItemScope, reconcileHostRows, registerRenderedRows, registerServerRenderedItems, renderItemElement } from "./collection-updates.ts";
import { pruneUnusedFormOwners } from "./form-owner.ts";
import type { PropertyPatchEngine, PropertyValueChange } from "./property-patch-engine.ts";

/** What a change that moves no row confirms of the rows moved ahead: nothing. */
const NoKeys: readonly string[] = [];

export type ServerValidationHandler = (update: ServerValidationUIUpdate) => void;
export type ServerFullResyncHandler = () => void;
export type ServerPageHandler = (update: ServerPageUIUpdate) => void;
export type WindowRefillHandler = (host: Element) => void;

export class UpdateProcessor {
    // Fields rather than parameter properties, which a type-stripping loader cannot run.
    private readonly metadata: MetadataIndex;
    private readonly propertyPatchEngine: PropertyPatchEngine;
    private readonly state: PropertyStateStore;
    private readonly itemsRenderer: ItemsTemplateRenderer;
    private readonly itemsTemplates: ItemsTemplateRegistry;
    private readonly dom: DomRegistry;
    private readonly virtualization: ItemsVirtualizationEngine;
    private readonly sinks: CollectionSinkRegistry;
    private readonly rowMenus: RowMenus;

    private readonly validationHandlers: ServerValidationHandler[] = [];
    private readonly fullResyncHandlers: ServerFullResyncHandler[] = [];
    private readonly pageHandlers: ServerPageHandler[] = [];
    private readonly windowRefillHandlers: WindowRefillHandler[] = [];

    // The collections of hosts declared inside an item template, for the rows built after they arrived.
    private readonly held = new HeldCollections();

    // Components waiting inside inert closed dialog templates until first open: collections and sinks are held until mounted.
    private readonly waitingDialogComponents = new Set<number>();
    private readonly waitingDialogSinks = new Set<number>();
    private readonly heldSinkUpdates = new Map<number, ServerCollectionChangeUIUpdate[]>();

    // What each host's rows carry, on a page in development; empty elsewhere, and nothing is marked.
    private readonly projections: ItemProjections;

    // What the change set being applied changed — hosts whose rows changed, components a value landed on — for the windows over them
    // to be laid out again; null between sets.
    private touched: Set<Element> | null = null;

    // The hosts whose rows the set being applied changed, read again by the registry once the set is in; null between sets.
    private changedHosts: Set<Element> | null = null;
    private needsFormPrune = false;

    /** The rows the reader moved ahead of their commands, put where the server says once the answers are in. */
    public readonly moves = new PendingMoves({
        indexOf: (host, key) => this.indexOfRow(host, key),
        move: (host, key, index) => this.moveRow(host, key, index)
    });

    /** The rows the reader dragged into another list of their kind ahead of the command, put back unless the answer keeps them there. */
    public readonly transfers = new PendingTransfers({
        take: (host, key) => this.takeRow(host, key),
        restore: (host, row) => this.restoreRow(host, row),
        place: (host, key, item, index) => this.placeRow(host, key, item, index),
        remove: (host, element) => this.removeRow(host, element),
        holds: (host, key) => findItemElement(getRealItemElements(host), key) !== null,
        itemOf: element => this.readItemValue(element)
    });

    public constructor(metadata: MetadataIndex, propertyPatchEngine: PropertyPatchEngine, state: PropertyStateStore, itemsRenderer: ItemsTemplateRenderer, itemsTemplates: ItemsTemplateRegistry, dom: DomRegistry, virtualization: ItemsVirtualizationEngine, sinks: CollectionSinkRegistry, rowMenus: RowMenus) {
        this.metadata = metadata;
        this.propertyPatchEngine = propertyPatchEngine;
        this.state = state;
        this.itemsRenderer = itemsRenderer;
        this.itemsTemplates = itemsTemplates;
        this.dom = dom;
        this.virtualization = virtualization;
        this.sinks = sinks;
        this.rowMenus = rowMenus;

        itemsRenderer.setRowFiller(row => this.fillHeldCollections(row));
        propertyPatchEngine.addValueChangeHandler(change => this.writeHeldItemValue(change));
        propertyPatchEngine.addValueChangeHandler(change => this.touch(change.components));
        this.projections = readItemProjections(metadata);

        if (!this.projections.isEmpty)
            onNotCarried((record, propertyName) => this.projections.check(record, propertyName));

        this.refreshWaitingSurfaces();
    }

    /** Rebuilds the set of component IDs still waiting inside unmounted deferred `<template>` fragments. */
    private refreshWaitingSurfaces(): void {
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

            this.scanWaitingSurfaces(template.content, insideDeferred || isDeferredSurfaceTemplate(template));
        }
    }

    /** Gives a row just built the collections its hosts share (or held for a deferred surface's row), as the server last sent them rather than as the template was rendered. */
    private fillHeldCollections(row: Element): void {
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
                    this.refillHost(host, { componentId, dynamicParameters: [], items });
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

                this.refillHost(host, { componentId, dynamicParameters: owner.dynamicParameters, items });

                if (!this.waitingDialogComponents.has(componentId) && !this.rowMenus.holds(componentId))
                    this.held.forgetRow(componentId, owner.dynamicParameters);
            }
        });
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
                this.refillHost(host, { componentId: owner.componentId, dynamicParameters: owner.dynamicParameters, items });

                if (syncUntouched && !this.waitingDialogComponents.has(owner.componentId) && !this.rowMenus.holds(owner.componentId)) {
                    if (owner.dynamicParameters.length > 0)
                        this.held.forgetRow(owner.componentId, owner.dynamicParameters);
                    else if (!this.itemsTemplates.isTemplateComponent(owner.componentId))
                        this.held.forget(owner.componentId);
                }
            }
            else if (syncUntouched) {
                this.syncItemsHost(host, owner.componentId);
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

    /**
     * A patch to a part of a waiting menu's entry or a deferred surface's held item: the held item takes the value as it was sent,
     * whether drawn yet or not, so a menu or virtualized host drawn later shows it.
     */
    private writeHeldItemValue(change: PropertyValueChange): void {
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

    /** The collection held for a component: shared where no row is named, else that row's own. */
    private heldList(componentId: number, dynamicParameters: readonly unknown[]): readonly HeldRow[] | undefined {
        return dynamicParameters.length === 0 ? this.held.get(componentId) : this.held.getRow(componentId, dynamicParameters);
    }

    private touch(elements: Iterable<Element>): void {
        if (this.touched === null)
            return;

        for (const element of elements)
            this.touched.add(element);
    }

    /** Lets go of what is held for rows taken away (their menus' own collections), or for every row of the host where `keys` is null. */
    private forgetHeldRows(componentId: number, dynamicParameters: readonly unknown[], keys: readonly string[] | null): void {
        const belongs = (menuComponentId: number): boolean => this.rowMenus.standsInRowsOf(menuComponentId, componentId);

        if (keys === null) {
            this.held.forgetRows(dynamicParameters, belongs);
            return;
        }

        for (const key of keys)
            this.held.forgetRows([...dynamicParameters, key], belongs);
    }

    /** Records what every server-rendered row holds, from the render metadata and the pending insert, before anything is applied. */
    public registerServerRenderedItems(changeSet?: ServerChangeSet | null): void {
        registerServerRenderedItems(this.dom, this.metadata, this.itemsRenderer, this.projections, changeSet);
    }

    /** Runs the post-mutation sync once over server-rendered hosts, which never went through a change. */
    public initializeItemsHosts(): void {
        for (const host of this.dom.root.querySelectorAll<Element>(`[${ItemsHostAttribute}]`)) {
            const componentId = findOwningComponentId(host);

            if (componentId === null)
                continue;

            this.syncItemsHost(host, componentId);
        }
    }

    /** Brings a host's rows back to the order and filters its data holds, after a gesture put a row where the answer did not keep it. */
    public resortHost(host: Element): void {
        const componentId = findOwningComponentId(host);

        if (componentId !== null)
            this.syncItemsHost(host, componentId);
    }

    private syncItemsHost(host: Element, componentId: number): void {
        syncItemsHost(host, componentId, {
            metadata: this.metadata,
            templates: this.itemsTemplates,
            renderer: this.itemsRenderer,
            state: this.state,
            virtualization: this.virtualization
        });
    }

    /** Applies a change set; returns what it changed — the hosts whose rows changed, the components a value landed on. */
    public applyChangeSet(changeSet: ServerChangeSet | null | undefined): Element[] {
        const updates = changeSet?.updates;

        if (updates === undefined || updates.length === 0)
            return [];

        const started = isDebugEnabled() ? performance.now() : -1;
        // A set hiding what holds the focus (a pushed Visibility) hands it on, as an interaction's write does; asked once, after the whole set.
        const focused = focusedElement();
        const touched = new Set<Element>();
        const changedHosts = new Set<Element>();

        this.touched = touched;
        this.changedHosts = changedHosts;
        this.needsFormPrune = false;

        try {
            // Each host's rules, empty state and groups once, after the set's last change to it rather than after each.
            holdHostSyncs(() => this.applyUpdates(updates));
        }
        finally {
            this.touched = null;
            this.changedHosts = null;
        }

        // After the held syncs, which may have drawn an empty state of components.
        for (const host of changedHosts)
            this.dom.invalidate(host);

        if (this.needsFormPrune) {
            this.needsFormPrune = false;
            pruneUnusedFormOwners();
        }

        if (focused !== null)
            handFocusOnIfHidden(focused);

        if (started >= 0)
            logElapsed(`applied ${updates.length} server update(s)`, started);

        return [...touched];
    }

    private applyUpdates(updates: readonly ServerUIUpdate[]): void {
        for (let index = 0; index < updates.length; index++) {
            const update = updates[index];

            // One update that throws is logged and passed over, so the rest of the set still reaches the page.
            try {
                // A virtualized host draws its rows as it comes in step, and an update after a change to it may address them (the
                // lists inside a merged insert's rows): drawn first, unless it is a value, which lands in the host's values, or another
                // change to the same list.
                if (getUpdateKind(update) !== "Value")
                    syncHeldVirtualizedHosts(host => !changesListOf(update, host));

                const refill = readCollectionRefill(updates, index);

                // A component that takes its collection through a sink has no rows to reconcile: the reset and the inserts go to the sink.
                if (refill === null || this.namesSink(refill)) {
                    this.applyUpdate(update);
                    continue;
                }

                // Before the refill: a refill that throws has still taken its inserts, which must not then be applied alone.
                index += refill.length - 1;
                this.applyCollectionRefill(refill);
            }
            catch (error) {
                logError("applying an update failed.", { update, error });
            }
        }
    }

    private namesSink(refill: CollectionRefill): boolean {
        return this.waitingDialogSinks.has(refill.componentId) || this.dom.findComponent(refill.componentId, refill.dynamicParameters)?.hasAttribute(CollectionSinkAttribute) === true;
    }

    /** Applies a reset-then-whole-collection pair by reconciling against the rows on screen, rather than rebuilding them. */
    private applyCollectionRefill(refill: CollectionRefill): void {
        const holds = this.holdsCollection(refill.componentId, refill.dynamicParameters);
        const holdsRow = this.holdsRowCollection(refill.componentId, refill.dynamicParameters);

        if (holds)
            this.held.hold(refill.componentId, refill.items);

        if (holdsRow) {
            this.held.holdRow(refill.componentId, refill.dynamicParameters, refill.items);
            this.rowMenus.heldChanged();
        }

        let hosts = findItemsHosts(this.dom, refill.componentId, refill.dynamicParameters);

        if (hosts.length === 0 && refill.items.length > 0)
            hosts = this.mountSubmenuHosts(refill.componentId, refill.dynamicParameters);

        if (hosts.length === 0) {
            // A host inside an item template while no row wears it, or in a row's menu not drawn yet: held, and drawn from there.
            // An empty refill for an unmounted menu entry's submenu is likewise a no-op.
            if (holds || holdsRow)
                logDebug("a collection for a host inside an item template is held until a row draws it.", { componentId: refill.componentId });
            else if (refill.items.length > 0 || !this.hasSubmenuParentRow(refill.componentId, refill.dynamicParameters))
                logWarn("items host was not found for a collection refill.", refill.items);

            return;
        }

        for (const host of hosts) {
            if (!(holds && this.held.isWaiting(host)))
                this.refillHost(host, refill);
        }
    }

    /** A refill lands on the order the server holds, as any change does: the rows moved ahead stand again on top of it. */
    private refillHost(host: Element, refill: CollectionRefill): void {
        this.transfers.around(host, () => this.moves.around(host, NoKeys, () => this.refillHostRows(host, refill)));
    }

    private refillHostRows(host: Element, refill: CollectionRefill): void {
        // A virtualized host takes the values and draws what is in view itself, as it comes in step.
        const virtualized = resolveHostMode(host) === "virtualized";

        try {
            if (virtualized) {
                const redrawn = this.virtualization.refill(host, refill.items.filter(change => change.key !== null && change.key !== undefined).map(change => ({ key: change.key!, item: change.item })));

                this.state.forgetRows(refill.componentId, refill.dynamicParameters, redrawn);
            }
            else {
                const hadForms = host.querySelector("[form]") !== null;

                reconcileHostRows(host, refill, { metadata: this.metadata, templates: this.itemsTemplates, renderer: this.itemsRenderer }, this.state, (componentId, dynamicParameters, keys) => this.forgetHeldRows(componentId, dynamicParameters, keys));

                if (hadForms)
                    this.noteFormOwnerRemoval();

                // A window sent whole: its engine decides whether the row sizes it measured still hold.
                if (resolveHostMode(host) === "windowed") {
                    for (const handler of this.windowRefillHandlers)
                        handler(host);
                }
            }
        }
        finally {
            // Even when the refill threw part way: a host left half-changed still shows its rules, its empty state and its groups.
            this.afterRowsChanged(host, refill.componentId, !virtualized);
        }
    }

    /** Validation updates are routed out to ValidationEngine rather than patched onto the DOM here. */
    public addValidationHandler(handler: ServerValidationHandler): void {
        this.validationHandlers.push(handler);
    }

    /** A resync is answered by the runtime, which owns the attach. */
    public addFullResyncHandler(handler: ServerFullResyncHandler): void {
        this.fullResyncHandlers.push(handler);
    }

    /** What the page as a whole holds belongs to no component: its update goes to whoever keeps that state. */
    public addPageHandler(handler: ServerPageHandler): void {
        this.pageHandlers.push(handler);
    }

    /** A windowed host's rows sent whole (a refill) are told to the window engine, which decides what it learnt of them still holds. */
    public addWindowRefillHandler(handler: WindowRefillHandler): void {
        this.windowRefillHandlers.push(handler);
    }

    public applyUpdate(update: ServerUIUpdate): void {
        const kind = getUpdateKind(update);

        switch (kind) {
            case "Value":
                this.applyValueUpdate(update as ServerValueUIUpdate);
                return;
            case "Validation":
                this.applyValidationUpdate(update as ServerValidationUIUpdate);
                return;
            case "CollectionChange":
                this.applyCollectionChangeUpdate(update as ServerCollectionChangeUIUpdate);
                return;
            case "FullResync":
                this.applyFullResync();
                return;
            case "Page":
                for (const handler of this.pageHandlers)
                    handler(update);

                return;
            default:
                logWarn("server update is not supported by update processor yet.", update);
                return;
        }
    }

    // A property this platform never renders is not a fault; a component the metadata does not know at all is, and warns.
    private applyValueUpdate(update: ServerValueUIUpdate): void {
        const componentId = getIdValue(update.address?.component?.id);
        const propertyName = getPropertyKeyName(update.address?.property);
        const dynamicParameters = update.address?.component?.dynamicParameters ?? [];

        if (componentId <= 0 || propertyName.length === 0) {
            logWarn("value update has an invalid address.", update);
            return;
        }

        const binding = this.metadata.getBindingByComponentAndPropertyName(componentId, propertyName);

        if (binding === undefined) {
            if (this.metadata.hasComponentBindings(componentId))
                logDebug("no rendered binding for this property; nothing to patch.", { componentId, propertyName });
            else
                logWarn(`binding metadata was not found for component ${componentId} (${propertyName}).`, update);

            return;
        }

        // The reference carries the mark on into the state, so a language switch shows the item's words as written as well. A null
        // value is left out on the wire.
        if (this.changedHosts !== null && this.changedHosts.size > 0)
            flushRootMutations(this.dom.root);

        this.propertyPatchEngine.applyPropertyValue(update.content === true ? { ...binding, content: true } : binding, dynamicParameters, update.value ?? null, false);
    }

    /** A server-side refusal of a typed value, delivered into the field's own validation message. */
    private applyValidationUpdate(update: ServerValidationUIUpdate): void {
        if (getIdValue(update.address?.component?.id) <= 0) {
            logWarn("validation update has an invalid address.", update);
            return;
        }

        for (const handler of this.validationHandlers)
            handler(update);
    }

    /** Drops everything this client remembered and asks the runtime to attach again. */
    private applyFullResync(): void {
        this.state.clear();

        logDebug("full resync requested; re-attaching.");

        // After the change set being applied is finished: the attach replaces what the rest of it would patch.
        for (const handler of this.fullResyncHandlers)
            queueMicrotask(handler);
    }

    private applyCollectionChangeUpdate(update: ServerCollectionChangeUIUpdate): void {
        const componentId = getIdValue(update.component?.id);

        if (componentId <= 0) {
            logWarn("collection change update has an invalid component address.", update);
            return;
        }

        const dynamicParameters = update.component?.dynamicParameters ?? [];
        const single = this.dom.findComponent(componentId, dynamicParameters);
        const sinkCandidates = this.dom.findAllComponents?.(componentId, dynamicParameters) ?? (single !== null ? [single] : []);
        const sinkTargets = sinkCandidates.filter(candidate => candidate.hasAttribute(CollectionSinkAttribute));

        if (!this.projections.isEmpty)
            this.projections.mark(componentId, update.items ?? []);

        // A component that names a sink takes its collection as values, not rows: the sink draws what it likes from them.
        if (sinkTargets.length > 0) {
            if (this.changedHosts !== null && this.changedHosts.size > 0)
                flushRootMutations(this.dom.root);

            for (const target of sinkTargets) {
                const sinkKind = target.getAttribute(CollectionSinkAttribute) ?? "";

                if (!this.sinks.dispatch(sinkKind, toCollectionChange(update, target, componentId, dynamicParameters)))
                    logWarn("no collection sink is registered for the kind the component names.", { kind: sinkKind, update });
            }

            if (!(dynamicParameters.length === 0 && this.itemsTemplates.isTemplateComponent(componentId) && this.waitingDialogSinks.has(componentId)))
                return;
        }

        if ((sinkTargets.length === 0 || (dynamicParameters.length === 0 && this.itemsTemplates.isTemplateComponent(componentId))) && this.waitingDialogSinks.has(componentId)) {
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
            return;
        }

        this.forgetRowState(componentId, dynamicParameters, update);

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

        const action = getCollectionUpdateAction(update.action);
        let hosts = findItemsHosts(this.dom, componentId, dynamicParameters);

        if (hosts.length === 0 && (action === "Insert" || action === "Replace") && (update.items ?? []).length > 0)
            hosts = this.mountSubmenuHosts(componentId, dynamicParameters);

        if (hosts.length === 0) {
            // A template's host holds what it is sent; an empty reset or a remove/move on an unmounted submenu is no fault; else a fault.
            if (holds || holdsRow)
                logDebug("a collection change for a host inside an item template is held until a row draws it.", { componentId });
            else if (!((action === "Reset" && (update.items ?? []).length === 0) || ((action === "Remove" || action === "Move") && this.hasSubmenuParentRow(componentId, dynamicParameters))))
                logWarn("items host was not found for a collection change update.", update);

            return;
        }

        const movedKeys = getCollectionUpdateAction(update.action) === "Move" ? movedKeysOf(update.moves ?? []) : NoKeys;

        for (const host of hosts) {
            if (!(holds && this.held.isWaiting(host)))
                this.transfers.around(host, () => this.moves.around(host, movedKeys, () => this.applyCollectionChangeToHost(host, componentId, update)));
        }
    }

    private applyCollectionChangeToHost(host: Element, componentId: number, update: ServerCollectionChangeUIUpdate): void {
        const virtualized = resolveHostMode(host) === "virtualized";
        const action = getCollectionUpdateAction(update.action);

        try {
            if (virtualized)
                applyVirtualizedCollectionChange(this.virtualization, host, update);
            else
                this.applyRowsChange(host, componentId, update);
        }
        finally {
            // Even when the refill threw part way: a host left half-changed still shows its rules, its empty state and its groups.
            this.afterRowsChanged(host, componentId, !virtualized && (action === "Insert" || action === "Replace"));
        }
    }

    private applyRowsChange(host: Element, componentId: number, update: ServerCollectionChangeUIUpdate): void {
        const context = { metadata: this.metadata, templates: this.itemsTemplates, renderer: this.itemsRenderer };

        switch (getCollectionUpdateAction(update.action)) {
            case "Insert":
                applyCollectionInsert(host, componentId, update.items ?? [], context);
                break;
            case "Remove": {
                const hadForms = host.querySelector("[form]") !== null;

                applyCollectionRemove(host, update.items ?? [], update.trimmed === true);

                if (hadForms)
                    this.noteFormOwnerRemoval();

                break;
            }
            case "Replace": {
                const hadForms = host.querySelector("[form]") !== null;

                applyCollectionReplace(host, componentId, update.items ?? [], context);

                if (hadForms)
                    this.noteFormOwnerRemoval();

                break;
            }
            case "Move":
                applyCollectionMove(host, update.moves ?? []);
                break;
            case "Reset": {
                const hadForms = host.querySelector("[form]") !== null;

                host.replaceChildren();
                resetSourceOrder(host);

                if (hadForms)
                    this.noteFormOwnerRemoval();

                break;
            }
            default:
                logWarn("collection update action is not supported.", update);
                break;
        }
    }

    /**
     * A host's rows changed: its empty state, groups and rules again, and the registry told — in a change set, once it is in, but rows
     * `drawn` here at once, since a later update of the set may address them (a merged insert's rows' own lists). Rows only taken away
     * or moved can wait: a lookup passes over what left the page, and finds a moved row by its keys wherever it stands.
     */
    private afterRowsChanged(host: Element, componentId: number | null, drawn: boolean): void {
        this.touched?.add(host);

        if (componentId !== null)
            this.syncItemsHost(host, componentId);

        this.changedHosts?.add(host);

        // Only the host's subtree, read on the registry's next lookup: a change set of many updates reads the page once, not once each.
        if (drawn || this.changedHosts === null)
            this.dom.invalidate(host);
    }

    private noteFormOwnerRemoval(): void {
        if (this.changedHosts !== null)
            this.needsFormPrune = true;
        else
            pruneUnusedFormOwners();
    }

    /** A row's index in its host's whole collection: a virtualized host's values, a windowed one's rows past its offset. */
    private indexOfRow(host: Element, key: string): number | null {
        const at = resolveHostMode(host) === "virtualized"
            ? this.virtualization.keysOf(host)?.indexOf(key) ?? -1
            : getSourceOrder(host, getRealItemElements(host)).findIndex(row => row.getAttribute(ComponentKeyAttribute) === key);

        return at < 0 ? null : at + windowOffset(host);
    }

    /** A row moved on the page alone, ahead of the server or back: what the server's Move of it there does. */
    private moveRow(host: Element, key: string, index: number): void {
        const componentId = findOwningComponentId(host);

        if (componentId === null)
            return;

        // A windowed host's rows are its window: the index in the whole collection less the rows before the window.
        const newIndex = Math.max(0, index - windowOffset(host));

        if (resolveHostMode(host) === "virtualized")
            this.virtualization.move(host, key, newIndex);
        else
            applyCollectionMove(host, [{ key, newIndex }]);

        this.afterRowsChanged(host, componentId, false);
    }

    /** A row taken out of a host holding its rows whole, on the page alone: where it stood among the host's items, to be put back there. */
    private takeRow(host: Element, key: string): TakenRow | null {
        const present = getRealItemElements(host);
        const element = findItemElement(present, key);

        if (element === null)
            return null;

        const order = getSourceOrder(host, present);
        const index = order.indexOf(element);

        removeSourceItem(order, element);
        element.remove();
        this.afterRowsChanged(host, findOwningComponentId(host), false);

        return { element, index };
    }

    private restoreRow(host: Element, row: TakenRow): void {
        const order = getSourceOrder(host, getRealItemElements(host));

        // Never back faded: a row taken off the page mid-drag keeps the mark its dragend could not reach to take off.
        unmarkDraggedRow(row.element);
        placeSourceRow(host, order, row.element, insertSourceItem(order, row.element, row.index));
        this.afterRowsChanged(host, findOwningComponentId(host), true);
    }

    /** An item drawn as a row of a host holding its rows whole, at its index there, on the page alone. */
    private placeRow(host: Element, key: string, item: unknown, index: number): Element | null {
        const componentId = findOwningComponentId(host);
        const element = componentId === null ? null : renderItemElement(componentId, item, key, this.itemsRenderer.getAncestorStack(host), { metadata: this.metadata, templates: this.itemsTemplates, renderer: this.itemsRenderer });

        if (element === null)
            return null;

        const order = getSourceOrder(host, getRealItemElements(host));

        placeSourceRow(host, order, element, insertSourceItem(order, element, index));
        this.afterRowsChanged(host, componentId, true);

        return element;
    }

    private removeRow(host: Element, element: Element): void {
        removeSourceItem(getSourceOrder(host, getRealItemElements(host)), element);
        element.remove();
        this.afterRowsChanged(host, findOwningComponentId(host), false);
    }

    /** The rows a change takes away take their recorded values with them; a replaced row is drawn afresh and starts afresh too. */
    private forgetRowState(componentId: number, dynamicParameters: readonly unknown[], update: ServerCollectionChangeUIUpdate): void {
        switch (getCollectionUpdateAction(update.action)) {
            case "Remove":
            case "Replace": {
                const keys = (update.items ?? []).map(change => change.oldKey ?? change.key).filter((key): key is string => typeof key === "string");

                this.state.forgetRows(componentId, dynamicParameters, keys);
                this.forgetHeldRows(componentId, dynamicParameters, keys);
                break;
            }
            case "Reset":
                this.state.forgetHost(componentId, dynamicParameters);
                this.forgetHeldRows(componentId, dynamicParameters, null);
                break;
            default:
                break;
        }
    }

    /** Mounts `.ui-menu__submenu` onto every live parent menu row addressed by `dynamicParameters` for `submenuComponentId`. */
    private mountSubmenuHosts(submenuComponentId: number, dynamicParameters: readonly unknown[]): Element[] {
        const parent = this.findSubmenuParentRows(submenuComponentId, dynamicParameters);

        if (parent === null || parent.rows.length === 0)
            return [];

        for (const row of parent.rows)
            this.mountRowSubmenu(row, parent.rowKey, parent.parentComponentId);

        return findItemsHosts(this.dom, submenuComponentId, dynamicParameters);
    }

    private hasSubmenuParentRow(submenuComponentId: number, dynamicParameters: readonly unknown[]): boolean {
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

    private mountRowSubmenu(row: Element, rowKey: string, parentComponentId: number): Element | null {
        const submenu = mountMenuRowSubmenu(row, rowKey, this.readItemValue(row) ?? {}, parentComponentId, this.itemsRenderer.getAncestorStack(row), this.itemsTemplates, this.itemsRenderer);

        if (submenu !== null) {
            this.touched?.add(row);
            this.dom.invalidate(row);
        }

        return submenu;
    }

    /** The item a rendered row stands for. */
    private readItemValue(element: Element): unknown {
        return readItemScope(this.itemsRenderer, element)?.item;
    }
}
