// The items variant of a tabs strip: captions and pages from one collection, keyed by the item, with a tab menu of its own.

import { BindSelectedKeyAttribute, ComponentKeyAttribute, ContextMenuAttribute, ContextMenuOpeningEventName, ItemsHostAttribute, MenuGroupEntrySelector, MenuItemClass, TabCaptionAttribute, TabItemCaptionClass, TabItemCaptionOverflowedClass, TabItemClass, TabItemCloseClass, TabItemDraggingClass, TabItemLabelClass, TabItemPageClass, TabItemPinClass, TabItemRenameClass, TabItemSelectedClass, TabOverflowClass, TabPinnedAttribute, TabsDraggableAttribute, TabsRenamableAttribute, TabsSelectedAttribute, TabsViewClass, TabsViewNoOverflowClass, TabsViewOverflowingClass, TextTitleClass, UndraggableAttribute, UnremovableAttribute, UnrenamableAttribute, VisibilityTierAttributes } from "../addressing/dom-attributes.ts";
import type { EffectRunner } from "../addressing/dom-registry.ts";
import { aheadOfAnswer } from "../events/ahead-of-answer.ts";
import type { EventRegistration } from "../events/event-descriptor.ts";
import type { PropertyPatchEngine, PropertyValueChange } from "../updates/property-patch-engine.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { isFieldKey } from "./caret-fields.ts";
import type { ContextMenuOpeningDetail } from "./context-menu-engine.ts";
import { happenedInside, observeComponents } from "./dom-mutations.ts";
import { markDragStart } from "./drag-marks.ts";
import { isLaidOut } from "./element-visibility.ts";
import { isInRenameField, openInlineRename } from "./inline-rename.ts";
import { isInert } from "./interactive-state.ts";
import { isPlainKey } from "./keyboard-shortcut.ts";
import { ownDescendants } from "./own-descendants.ts";
import { focusAsLastInput } from "./popup-focus.ts";
import { applyRovingTabIndex, moveRovingFocus, resolveRovingTarget } from "./roving-focus.ts";
import { resolveShownKey, writeSelectedKey } from "./selected-key.ts";
import { StripFitter } from "./strip-overflow.ts";
import { trackInnerPointer } from "./surface-press-engine.ts";
import { revisitTabAddressKey, seedInitialTabFromQuery, syncInitialTabAddressKey, syncTabToAddressQuery } from "./tab-address-key.ts";
import type { AddressQuerySync } from "./tab-address-key.ts";
import { fadeInPage, reserveCaptionWidth, slideCaptionMark } from "./tab-switch.ts";
import { PinEntry, RenameEntry, TabMenuName, TabMenuPrefix, UnpinEntry, shownRules, tabMenuEntryParameters } from "./tab-menu.ts";
import { raiseItemMove } from "./items-reorder-engine.ts";
import type { MenuRow } from "./tab-menu.ts";
import { pinnedBoundary } from "./tab-order.ts";
import { captionLabel, draggedItem, isClosable, isRemovable, isRule, isTabRefused, lastPinnedRow, markNoneRemovable, menuRows, offeredEntries, ownTabs, rowOf, stripHostOf, stripTab, tabKey } from "./tab-rows.ts";

const TitleSelector = `.${TextTitleClass}`;

const MenuEntrySelector = `.${MenuItemClass}`;

/** An application's entry of the tab menu, raised on the tab the menu was opened on: EventNames.ItemMenuEntry. */
const ItemMenuEntryEventName = "item-menu-entry";

type ItemMenuEntryDetail = {
    readonly entry: string;
};

/**
 * How the pipeline reads the tab menu's entry event: the entry's key rides after the keys that address the tab, where
 * `UIAction.ArgEventValue` reads it, so the tab answers for it as for its own events, in a strip standing in a row too.
 */
export const ItemMenuEntryEvent: { readonly name: string; readonly registration: Omit<EventRegistration<CustomEvent<ItemMenuEntryDetail>>, "name"> } = {
    name: ItemMenuEntryEventName,
    registration: { dynamicParameters: context => tabMenuEntryParameters(context.domEvent.detail?.entry, context.dynamicParameters) }
};

/** A tab pinned or unpinned from its menu, raised on the tab once its pin is written: EventNames.TabPin. */
const TabPinEventName = "tab-pin";

/**
 * How the pipeline reads a tab's pin: the tab already stands at the pinned head, and once answered its strip takes the order its data
 * holds — the server's orders, or the old ones where it refused. A drop raises the row's own `move` (items-reorder-engine.ts).
 */
export function tabPinEvent(resort: (host: Element) => void): { readonly name: string; readonly registration: Omit<EventRegistration, "name"> } {
    return {
        name: TabPinEventName,
        registration: aheadOfAnswer<Element>(domEvent => stripHostOf(domEvent.target), resort)
    };
}

/** Written on the host: what the caption strip took of it, so the page below can fill the rest. */
const StripHeightVariable = "--ui-tabs-view-strip";

export type TabsViewEngineOptions = {
    readonly root?: ParentNode;
    readonly effects?: EffectRunner;
    readonly propertyPatchEngine?: Pick<PropertyPatchEngine, "addValueChangeHandler">;
    readonly address?: AddressQuerySync;
};

export class TabsViewEngine {
    private readonly root: ParentNode;
    private readonly address: AddressQuerySync | undefined;
    private readonly fitter: StripFitter;
    private readonly unsubscribePatches: (() => void) | null;
    private readonly initializedAddress = new WeakSet<HTMLElement>();
    private revisitingAddress = false;

    // The caption text a committed rename replaced, put back when the server answers a refused RenamedTitle with no text of its own.
    private readonly beforeRename = new WeakMap<HTMLElement, string>();

    // Where the dragged tab's row sat before the drag, so a cancelled drop can put it back rather than commit the live reorder.
    private dragStart: { readonly parent: Node; readonly next: Node | null } | null = null;

    // The strip and tab the menu was opened on: a key, since the tab's row may be drawn again while the menu stands open.
    private menuTab: { readonly root: HTMLElement; readonly key: string } | null = null;

    // The tab Delete closed while it held the keyboard: once it is gone, the keyboard goes on from the strip's current tab.
    private closed: { readonly root: HTMLElement; readonly item: HTMLElement } | null = null;

    public constructor(options: TabsViewEngineOptions = {}) {
        this.root = options.root ?? document;
        this.address = options.address;
        this.fitter = new StripFitter({
            rootClass: TabsViewClass,
            overflowingClass: TabsViewOverflowingClass,
            wraps: root => root.classList.contains(TabsViewNoOverflowClass),
            hiddenClass: TabItemCaptionOverflowedClass,
            refit: root => this.apply(root),
            pick: (root, key) => this.pickFromOverflow(root, key)
        });

        this.applyAll();

        // A controller may ask for the field a double-click opens, from a context menu or a shortcut of its own.
        options.effects?.registerItemRenamer(TabsViewClass, (root, key) => {
            const item = this.ownItems(root).find(candidate => tabKey(candidate) === key);
            const label = item?.querySelector<HTMLElement>(`.${TabItemLabelClass}`) ?? null;

            return label !== null && this.startRename(label);
        });

        listen(this.root, ContextMenuOpeningEventName, domEvent => this.prepareMenu(domEvent));
        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "dblclick", domEvent => this.handleDoubleClick(domEvent), true);
        listen(this.root, "dragstart", domEvent => this.handleDragStart(domEvent as DragEvent), true);
        listen(this.root, "dragover", domEvent => this.handleDragOver(domEvent as DragEvent), true);
        listen(this.root, "drop", domEvent => this.handleDrop(domEvent as DragEvent), true);
        listen(this.root, "dragend", domEvent => this.handleDragEnd(domEvent as DragEvent), true);
        listen(this.root, "keydown", domEvent => this.handleKeydown(domEvent as KeyboardEvent), true);

        // A pointer on a tab's close is the close's: `:hover` and `:active` hold on the caption around it, which takes neither hover nor pressed
        // wash under it — through a drag of the tab too, whose start cancels the pointer while `:active` holds until the drag ends.
        trackInnerPointer(this.root, ["hover", "press"], target => {
            const caption = target.closest(`.${TabItemCloseClass}`)?.closest<HTMLElement>(`.${TabItemCaptionClass}`) ?? null;

            return caption === null ? [] : [caption];
        });

        // Tabs arrive with the collection, a live Draggable switch rewrites every caption's flag, and a tab's CanRemove may leave the
        // strip none to close. What happens inside a page is its own: a table patched there must not force a strip layout on every push.
        observeComponents(
            this.root,
            `.${TabsViewClass}`,
            { childList: true, addedOnly: true, attributeFilter: [TabsSelectedAttribute, TabsDraggableAttribute, UnremovableAttribute, ...VisibilityTierAttributes], relevant: mutation => !happenedInside(mutation, `.${TabItemPageClass}`, `.${TabsViewClass}`) },
            views => {
                for (const view of views)
                    this.apply(view);
            }
        );

        this.unsubscribePatches = options.propertyPatchEngine?.addValueChangeHandler(change => this.handlePropertyChange(change)) ?? null;
    }

    public dispose(): void {
        this.unsubscribePatches?.();
    }

    public syncInitialAddress(parameters: Readonly<Record<string, unknown>> | null): void {
        for (const root of this.root.querySelectorAll<HTMLElement>(`.${TabsViewClass}`)) {
            const shownKeys = this.ownItems(root).filter(isLaidOut).map(tabKey);

            syncInitialTabAddressKey(root, shownKeys, parameters, key => this.select(root, key));
        }
    }

    public revisitAddress(parameters: Readonly<Record<string, unknown>> | null): void {
        this.revisitingAddress = true;
        try {
            for (const root of this.root.querySelectorAll<HTMLElement>(`.${TabsViewClass}`)) {
                const shownKeys = this.ownItems(root).filter(isLaidOut).map(tabKey);

                revisitTabAddressKey(root, shownKeys, parameters, key => this.select(root, key));
            }
        }
        finally {
            this.revisitingAddress = false;
        }
    }

    private applyAll(): void {
        for (const root of this.root.querySelectorAll<HTMLElement>(`.${TabsViewClass}`))
            this.apply(root);
    }

    /** Marks the current caption and shows its page; a selection naming no shown tab falls back to the first and writes that back. */
    private apply(root: HTMLElement): void {
        seedInitialTabFromQuery(root, this.initializedAddress, this.address);

        const items = this.ownItems(root);

        markNoneRemovable(root, items);
        ownTabs(root, items);

        const shown = items.filter(isLaidOut);
        const shownKeys = shown.map(tabKey);
        const selected = root.getAttribute(TabsSelectedAttribute) ?? "";
        const shownKey = resolveShownKey(shown, selected, tabKey);

        if (shownKey === null)
            return;

        if (shownKey !== selected) {
            this.select(root, shownKey);
            return;
        }

        syncTabToAddressQuery(root, selected, shownKeys, this.revisitingAddress, this.address);

        const reorderable = root.hasAttribute(TabsDraggableAttribute);
        const previous = items.find(item => item.classList.contains(TabItemSelectedClass))?.querySelector<HTMLElement>(`.${TabItemCaptionClass}`) ?? null;
        const captions: HTMLElement[] = [];
        let currentCaption: HTMLElement | null = null;
        let currentPage: HTMLElement | null = null;

        for (const item of items) {
            const own = tabKey(item) === selected;

            item.classList.toggle(TabItemSelectedClass, own);

            const caption = item.querySelector<HTMLElement>(`.${TabItemCaptionClass}`);

            if (caption !== null) {
                caption.draggable = reorderable;
                reserveCaptionWidth(caption);

                if (shown.includes(item)) {
                    captions.push(caption);

                    if (own)
                        currentCaption = caption;
                }
            }

            item.querySelector<HTMLElement>(`.${TabItemLabelClass}`)?.setAttribute("aria-selected", own ? "true" : "false");

            for (const page of item.querySelectorAll<HTMLElement>(`.${TabItemPageClass}`))
                page.hidden = !own;

            if (own)
                currentPage = item.querySelector<HTMLElement>(`.${TabItemPageClass}`);
        }

        this.fitCaptions(root, captions, currentCaption);
        this.writeStripHeight(root, currentPage);
        slideCaptionMark(previous, currentCaption);

        if (previous !== null && previous !== currentCaption)
            fadeInPage(currentPage);

        // Only the captions left on the strip take part in arrow-key travel; a hidden one is reached through the list.
        const labels: HTMLElement[] = [];
        let current: HTMLElement | null = null;

        for (const caption of captions) {
            const label = caption.querySelector<HTMLElement>(`.${TabItemLabelClass}`);

            if (label === null || caption.classList.contains(TabItemCaptionOverflowedClass))
                continue;

            labels.push(label);

            if (caption === currentCaption)
                current = label;
        }

        const stop = previous !== null && previous !== currentCaption
            ? current
            : labels.find(label => label === document.activeElement) ?? current;

        applyRovingTabIndex(labels, stop);
        this.focusAfterClose(root, current);
    }

    /** A tab Delete closed took the keyboard with it: the strip's current tab takes it, rather than the page's body. */
    private focusAfterClose(root: HTMLElement, current: HTMLElement | null): void {
        const closed = this.closed;

        if (closed === null || closed.root !== root || closed.item.isConnected)
            return;

        this.closed = null;

        if (current !== null && (document.activeElement === null || document.activeElement === document.body))
            focusAsLastInput(current);
    }

    /** Writes the strip's height on the host, so a page — a line of one wrapping flex with it — can fill what's left. */
    private writeStripHeight(root: HTMLElement, page: HTMLElement | null): void {
        const host = this.hostOf(root);

        if (host === null || page === null || !isLaidOut(page))
            return;

        const strip = Math.max(0, Math.round(page.getBoundingClientRect().top - host.getBoundingClientRect().top));

        host.style.setProperty(StripHeightVariable, `${strip}px`);
    }

    private hostOf(root: HTMLElement): HTMLElement | null {
        return root.querySelector<HTMLElement>(`:scope > [${ItemsHostAttribute}]`);
    }

    /** Hides the captions past the strip's room and shows the "…" control when any is hidden. */
    private fitCaptions(root: HTMLElement, captions: readonly HTMLElement[], selected: HTMLElement | null): void {
        const host = this.hostOf(root);
        const button = root.querySelector<HTMLElement>(`:scope > .${TabOverflowClass}`);

        // The host holds the pages too: its width is the strip's room, and a page growing taller changes nothing on the strip.
        if (host !== null && button !== null)
            this.fitter.fit(root, { room: host, button, captions, selected });
    }

    /** A tab picked from the list is the current one, fitted onto the strip first, and the keyboard carries on from its caption. */
    private pickFromOverflow(root: HTMLElement, key: string): void {
        this.select(root, key);
        this.ownItems(root).find(item => tabKey(item) === key)?.querySelector<HTMLElement>(`.${TabItemLabelClass}`)?.focus({ preventScroll: true });
    }

    private toggleOverflow(root: HTMLElement, button: HTMLElement): void {
        this.fitter.toggleList(root, button, () => {
            const selected = root.getAttribute(TabsSelectedAttribute) ?? "";

            return this.ownItems(root).filter(isLaidOut).map(item => ({
                key: tabKey(item),
                title: item.querySelector(`.${TabItemLabelClass}`)?.textContent?.trim() ?? tabKey(item),
                current: tabKey(item) === selected,
                disabled: isInert(item.querySelector(`.${TabItemLabelClass}`) ?? item)
            }));
        });
    }

    /** Leaves in the tab menu what the strip chose and the tab allows; a menu with nothing to offer stays shut. */
    private prepareMenu(domEvent: Event): void {
        const menu = domEvent.target;

        if (!(domEvent instanceof CustomEvent) || !(menu instanceof HTMLElement) || menu.getAttribute(ContextMenuAttribute) !== TabMenuName)
            return;

        const root = menu.parentElement;
        const item = (domEvent.detail as ContextMenuOpeningDetail).target.closest<HTMLElement>(`.${TabItemClass}`);

        if (root === null || !root.classList.contains(TabsViewClass) || isInert(root) || item === null || item.closest(`.${TabsViewClass}`) !== root || isInert(item)) {
            domEvent.preventDefault();
            return;
        }

        const offered = offeredEntries(root, item);
        const rows = menuRows(menu);

        // An application's entry keeps its own visibility; a built-in one shows as offered.
        const kinds = rows.map((row): MenuRow => {
            if (isRule(row))
                return "rule";

            const shown = offered.get(row.getAttribute(ComponentKeyAttribute) ?? "");

            if (shown !== undefined)
                row.style.display = shown ? "" : "none";

            return (shown ?? isLaidOut(row)) ? "shown" : "hidden";
        });

        shownRules(kinds).forEach((shown, i) => {
            if (kinds[i] === "rule")
                rows[i].style.display = shown ? "" : "none";
        });

        if (!kinds.includes("shown")) {
            domEvent.preventDefault();
            return;
        }

        this.menuTab = { root, key: tabKey(item) };
    }

    /** An entry of a strip's tab menu: the strip's own run here, an application's is raised with the tab the menu was opened on. */
    private handleMenuEntry(target: Element): boolean {
        const menu = target.closest<HTMLElement>(`[${ContextMenuAttribute}="${TabMenuName}"]`);
        const root = menu?.parentElement ?? null;
        const entry = target.closest<HTMLElement>(MenuEntrySelector);

        if (menu === null || root === null || !root.classList.contains(TabsViewClass) || entry === null || !menu.contains(entry))
            return false;

        const key = entry.closest(`[${ComponentKeyAttribute}]`)?.getAttribute(ComponentKeyAttribute) ?? "";
        const opened = this.menuTab;
        const item = opened === null || opened.root !== root ? undefined : this.ownItems(root).find(candidate => tabKey(candidate) === opened.key);

        // A group's own entry opens its block, and a tab closed or disabled while the menu stood open has none.
        if (key.length === 0 || entry.matches(MenuGroupEntrySelector) || item === undefined || isInert(root) || isInert(item))
            return true;

        if (!key.startsWith(TabMenuPrefix)) {
            item.dispatchEvent(new CustomEvent<ItemMenuEntryDetail>(ItemMenuEntryEventName, { bubbles: true, detail: { entry: key } }));
            return true;
        }

        // Asked again at the click: the strip's choice or the tab may have changed while the menu stood open.
        if (offeredEntries(root, item).get(key) !== true)
            return true;

        switch (key) {
            case RenameEntry: {
                const label = item.querySelector<HTMLElement>(`.${TabItemLabelClass}`);

                if (label !== null)
                    this.startRename(label);

                break;
            }
            case PinEntry:
            case UnpinEntry:
                this.setPinned(root, item, key === PinEntry);
                break;
            default:
                // Close and Delete are the one remove entry, worded two ways: both do what the cross does.
                item.dispatchEvent(new Event("remove", { bubbles: true }));
                break;
        }

        return true;
    }

    /** Pins or unpins a tab, moving it to the pinned head and raising `tab-pin` so the server records both the pin and the orders. */
    private setPinned(root: HTMLElement, item: HTMLElement, pinned: boolean): void {
        if (item.hasAttribute(TabPinnedAttribute) === pinned)
            return;

        const pin = item.querySelector<HTMLElement>(`:scope > .${TabItemCaptionClass} > .${TabItemPinClass}`);

        item.toggleAttribute(TabPinnedAttribute, pinned);
        pin?.toggleAttribute(TabPinnedAttribute, pinned);

        const items = this.ownItems(root);
        const others = items.filter(other => other !== item);
        const index = pinnedBoundary(others.map(stripTab));

        if (items.indexOf(item) !== index) {
            const next = others[index];

            if (next !== undefined)
                rowOf(next).before(rowOf(item));
            else
                rowOf(others[others.length - 1]).after(rowOf(item));
        }

        // Raised even when the tab already stands at the boundary: the server owns both the pin flag and the orders.
        item.dispatchEvent(new Event(TabPinEventName, { bubbles: true }));
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element) || isInRenameField(domEvent.target))
            return;

        if (this.handleMenuEntry(domEvent.target))
            return;

        if (this.handleClose(domEvent, domEvent.target))
            return;

        const overflowButton = domEvent.target.closest<HTMLElement>(`.${TabOverflowClass}`);
        const overflowRoot = overflowButton?.parentElement ?? null;

        if (overflowButton !== null && overflowRoot !== null && overflowRoot.classList.contains(TabsViewClass)) {
            domEvent.preventDefault();
            this.toggleOverflow(overflowRoot, overflowButton);
            return;
        }

        const label = captionLabel(domEvent.target);
        const root = label?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (label === null || root === null || isInert(label))
            return;

        const item = label.closest<HTMLElement>(`.${TabItemClass}`);

        // Scoped to the strip that owns it: a nested tabs view must not switch the outer one.
        if (item === null || item.closest(`.${TabsViewClass}`) !== root)
            return;

        domEvent.preventDefault();
        this.select(root, tabKey(item));

        // A press on the caption around the label focuses nothing by itself; the keyboard carries on from the tab it chose.
        if (document.activeElement !== label)
            focusAsLastInput(label);
    }

    /** Fires the tab's own `remove` event, which carries its key by sitting inside it. */
    private handleClose(domEvent: Event, target: Element): boolean {
        const close = target.closest<HTMLElement>(`.${TabItemCloseClass}`);
        const item = close?.closest<HTMLElement>(`.${TabItemClass}`) ?? null;
        const root = item?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (close === null || item === null || root === null)
            return false;

        domEvent.preventDefault();
        domEvent.stopPropagation();

        // A tab that cannot be removed, or a strip that removes nothing, has its close hidden; a press that still lands raises nothing.
        if (isInert(root) || isInert(item) || !isRemovable(root, item))
            return true;

        item.dispatchEvent(new Event("remove", { bubbles: true }));

        return true;
    }

    /** Renaming lays a field over the caption rather than editing it, so a refused rename leaves it as it was. */
    private handleDoubleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const label = captionLabel(domEvent.target);
        const root = label?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (label === null || root === null || !root.hasAttribute(TabsRenamableAttribute) || isInert(root) || isInert(label))
            return;

        domEvent.preventDefault();
        this.startRename(label);
    }

    /** Lays the field over the caption; a tab that refuses the rename refuses it from a menu's effect too. */
    private startRename(label: HTMLElement): boolean {
        const caption = label.parentElement;
        const title = label.querySelector<HTMLElement>(TitleSelector) ?? label;
        const item = label.closest<HTMLElement>(`.${TabItemClass}`);
        const root = item?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (caption === null || item === null || root === null || isInert(root) || isInert(item) || isInert(label) || isTabRefused(item, UnrenamableAttribute))
            return false;

        const previousText = title.textContent ?? "";

        return openInlineRename({
            container: caption,
            title,
            className: TabItemRenameClass,
            value: label.getAttribute(TabCaptionAttribute) ?? title.textContent?.trim() ?? "",
            commit: value => {
                this.beforeRename.set(title, previousText);
                label.setAttribute(TabCaptionAttribute, value);
                title.textContent = value;
                reserveCaptionWidth(caption);

                // Two events: `change` carries the value back, `rename` is what a command hangs on.
                label.dispatchEvent(new Event("change", { bubbles: true }));
                label.dispatchEvent(new Event("rename", { bubbles: true }));
            },
            refocus: () => focusAsLastInput(label)
        });
    }

    /** Reconciles the optimistic caption when the server answers `RenamedTitle` (for example, refusing a gated write back to the old name). */
    private handlePropertyChange(change: PropertyValueChange): void {
        if (change.local || change.propertyName !== "RenamedTitle")
            return;

        for (const component of change.components) {
            if (!component.classList.contains(TabItemClass))
                continue;

            const caption = component.querySelector<HTMLElement>(`:scope > .${TabItemCaptionClass}`);
            const label = caption?.querySelector<HTMLElement>(`.${TabItemLabelClass}`) ?? null;
            const title = label === null ? null : (label.querySelector<HTMLElement>(TitleSelector) ?? label);

            if (caption === null || title === null)
                continue;

            const pushed = typeof change.value === "string" ? change.value.trim() : "";
            const fallback = this.beforeRename.get(title) ?? "";
            const next = pushed.length > 0 ? pushed : fallback;

            this.beforeRename.delete(title);

            if (next.length > 0 && title.textContent !== next) {
                title.textContent = next;
                reserveCaptionWidth(caption);
            }
        }
    }

    private handleKeydown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || !(domEvent.target instanceof Element) || isFieldKey(domEvent))
            return;

        const label = domEvent.target.closest<HTMLElement>(`.${TabItemLabelClass}`);
        const root = label?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (label === null || root === null || isInert(root) || isInert(label))
            return;

        // F2 renames the caption the caret is on, the key the tree's rows answer too. A chord with it is another's.
        if (domEvent.key === "F2" && isPlainKey(domEvent)) {
            if (!root.hasAttribute(TabsRenamableAttribute))
                return;

            domEvent.preventDefault();
            this.startRename(label);
            return;
        }

        const item = label.closest<HTMLElement>(`.${TabItemClass}`);

        if (item === null || item.closest(`.${TabsViewClass}`) !== root)
            return;

        // Delete closes the tab as its cross does, where the cross is offered: a removal the application wired, on a tab that allows it.
        if (domEvent.key === "Delete" && isPlainKey(domEvent)) {
            if (!isClosable(root, item))
                return;

            domEvent.preventDefault();
            this.closed = { root, item };
            item.dispatchEvent(new Event("remove", { bubbles: true }));
            return;
        }

        if ((domEvent.key === "ArrowLeft" || domEvent.key === "ArrowRight") && domEvent.altKey && isPlainKey(domEvent, { alt: true })) {
            this.moveByKey(root, item, domEvent);
            return;
        }

        if (!isPlainKey(domEvent))
            return;

        const labels = this.ownItems(root)
            .filter(candidate => !candidate.querySelector(`.${TabItemCaptionClass}`)?.classList.contains(TabItemCaptionOverflowedClass))
            .map(candidate => candidate.querySelector<HTMLElement>(`.${TabItemLabelClass}`))
            .filter((candidate): candidate is HTMLElement => candidate !== null);

        const next = resolveRovingTarget({ key: domEvent.key, items: labels, current: label, axis: "horizontal" });

        if (next === null)
            return;

        domEvent.preventDefault();
        moveRovingFocus(labels, next);
    }

    /**
     * Alt+Left and Alt+Right move a tab a place along the strip, as a drag does: an unpinned tab the strip lets move, never into the
     * pinned head. Taken whether or not it moves, or Alt+Left would take the page back.
     */
    private moveByKey(root: HTMLElement, item: HTMLElement, domEvent: KeyboardEvent): void {
        if (!root.hasAttribute(TabsDraggableAttribute) || isTabRefused(item, UndraggableAttribute) || isInert(item) || item.hasAttribute(TabPinnedAttribute))
            return;

        domEvent.preventDefault();

        const items = this.ownItems(root);
        const neighbour = items[items.indexOf(item) + (domEvent.key === "ArrowLeft" ? -1 : 1)];

        if (neighbour === undefined || neighbour.hasAttribute(TabPinnedAttribute))
            return;

        // The neighbour steps round the tab, which holds the keyboard: a focused element taken out of the page and back loses the focus.
        if (domEvent.key === "ArrowLeft")
            rowOf(item).after(rowOf(neighbour));
        else
            rowOf(item).before(rowOf(neighbour));

        raiseItemMove(item, this.ownItems(root).indexOf(item));
    }

    /** Reordering moves the tab at once and reports afterwards, the way switching does. */
    private handleDragStart(domEvent: Event): void {
        const item = draggedItem(domEvent);

        if (item === null)
            return;

        // Unmovable, disabled or pinned tabs stay; only their own drag is refused, since this listener sees every drag on the page.
        if (isTabRefused(item, UndraggableAttribute) || isInert(item) || item.hasAttribute(TabPinnedAttribute)) {
            domEvent.preventDefault();
            return;
        }

        const picture = item.querySelector<HTMLElement>(`.${TabItemLabelClass}`) ?? undefined;

        markDragStart(domEvent, item.closest(`.${TabsViewClass}`) ?? item, item, TabItemDraggingClass, tabKey(item), [], "move", picture);

        const row = rowOf(item);

        this.dragStart = row.parentNode === null ? null : { parent: row.parentNode, next: row.nextSibling };
    }

    private handleDragOver(domEvent: Event): void {
        if (!(domEvent instanceof DragEvent) || !(domEvent.target instanceof Element))
            return;

        const over = domEvent.target.closest<HTMLElement>(`.${TabItemCaptionClass}`)?.closest<HTMLElement>(`.${TabItemClass}`) ?? null;
        const root = over?.closest<HTMLElement>(`.${TabsViewClass}`) ?? null;

        if (over === null || root === null)
            return;

        const dragging = root.querySelector<HTMLElement>(`.${TabItemDraggingClass}`);

        if (dragging === null)
            return;

        // Accepted over every tab, the dragged one included: an unaccepted drop cancels and puts the live reorder back.
        domEvent.preventDefault();

        if (domEvent.dataTransfer !== null)
            domEvent.dataTransfer.dropEffect = "move";

        if (dragging === over)
            return;

        // Which side of the tab under the pointer decides the insertion point, so nothing is dropped on a gap.
        const bounds = over.querySelector<HTMLElement>(`.${TabItemCaptionClass}`)?.getBoundingClientRect();

        if (bounds === undefined)
            return;

        // The host's own child moves — the wrapper round the tab, not the tab out of it into another's wrapper.
        const draggingRow = rowOf(dragging);

        // The pinned tabs are the strip's head, as a browser keeps them: a tab dragged over one lands right after the last of them.
        const pinnedHead = over.hasAttribute(TabPinnedAttribute) ? lastPinnedRow(root, draggingRow) : null;
        const overRow = pinnedHead ?? rowOf(over);
        const before = pinnedHead === null && domEvent.clientX < bounds.left + bounds.width / 2;
        const reference = before ? overRow : overRow.nextElementSibling;

        if (reference !== draggingRow)
            overRow.parentElement?.insertBefore(draggingRow, reference);
    }

    /** The drop itself: accepted so the browser reports a move at dragend; the order was already rebuilt under the pointer. */
    private handleDrop(domEvent: Event): void {
        if (!(domEvent instanceof DragEvent) || !(domEvent.target instanceof Element))
            return;

        const root = domEvent.target.closest<HTMLElement>(`.${TabsViewClass}`);

        if (root === null || isInert(root) || root.querySelector(`.${TabItemDraggingClass}`) === null)
            return;

        domEvent.preventDefault();

        if (domEvent.dataTransfer !== null)
            domEvent.dataTransfer.dropEffect = "move";
    }

    private handleDragEnd(domEvent: Event): void {
        const item = draggedItem(domEvent);

        if (item === null)
            return;

        item.classList.remove(TabItemDraggingClass);

        const start = this.dragStart;

        this.dragStart = null;
        const root = item.closest<HTMLElement>(`.${TabsViewClass}`);

        // A cancelled or invalid drop (dropped outside a target, Escape, or strip turned disabled/loading mid-drag) undoes the live reorder.
        if ((domEvent instanceof DragEvent && domEvent.dataTransfer?.dropEffect === "none" && start !== null)
            || (start !== null && (root === null || isInert(root) || isInert(item) || isTabRefused(item, UndraggableAttribute)))) {
            start.parent.insertBefore(rowOf(item), start.next);
            return;
        }

        // By where the tab stands, not by orders: the element's order may be one the server has since moved.
        const row = rowOf(item);

        if (start !== null && row.parentNode === start.parent && row.nextSibling === start.next)
            return;

        if (root === null || isInert(root) || isInert(item) || isTabRefused(item, UndraggableAttribute))
            return;

        // The place, not the orders: written by the page, an order is no move the server can tell from a forged one.
        raiseItemMove(item, this.ownItems(root).indexOf(item));
    }

    private select(root: HTMLElement, key: string): void {
        writeSelectedKey(root, key, { attribute: TabsSelectedAttribute, bindingAttribute: BindSelectedKeyAttribute, apply: target => this.apply(target) });
    }

    private ownItems(root: HTMLElement): HTMLElement[] {
        return ownDescendants(root, `.${TabItemClass}`, `.${TabsViewClass}`);
    }
}
