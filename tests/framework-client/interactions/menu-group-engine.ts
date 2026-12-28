// Which of a menu's groups is open — the viewer's own choice, kept in the browser, and re-resolved whenever the menu folds or unfolds.

import { observeComponents } from "./dom-mutations.ts";
import { isInert } from "./interactive-state.ts";
import { ownMenuEntries } from "./own-descendants.ts";
import { OwnedPopups } from "./owned-popup.ts";
import { focusOpenedList, isPointerLast } from "./popup-focus.ts";
import { BottomBarAttribute, CollapsedAttribute, CollapsibleClass, CollapsibleContentClass, ComponentKeyAttribute, EventBoundaryAttribute, eventSuppressAttribute, FoldingAttribute, MarkedMenuEntrySelector, MenuControlEntrySelector, MenuDividerClass, MenuFlyoutAttribute, MenuGroupAttribute, MenuGroupEntrySelector, MenuItemClass as ItemClass, MenuItemSelectedClass as SelectedModifier, MenuOpenAttribute, MenuPopupSelector, MenuRailClass, MenuRailTiersAttribute, MenuRootClass as RootClass, MenuSearchingAttribute, MenuSelectAttribute, MenuSubmenuClass, MenuUnfoldedAttribute, NestedMenuClass as NestedClass, pinnedAttribute, RailDrawerAttribute, RootAttribute, SideBottomClass, SideRightClass, SideTopClass, SurfaceClass } from "../addressing/dom-attributes.ts";
import { fitMenuShape } from "../rendering/menu-shape.ts";
import { afterTransitions, motion } from "../rendering/motion.ts";
import { onTierChange } from "../rendering/responsive-tier.ts";
import { DrawerBreakpointTiers, sideIsDrawer } from "../rendering/side-drawer-width.ts";
import { ClientStore } from "../state/client-store.ts";
import { markMenuCurrent } from "../rendering/menu-current.ts";
import { markMenuIcons } from "../rendering/menu-icons.ts";
import { listen } from "../runtime/cleanup-scope.ts";

const GroupAttribute = MenuGroupAttribute;
const OpenAttribute = MenuOpenAttribute;
// The popups a menu's entry can stand in: a submenu, or any popup a menu fills.
const PopupMenuSelector = `[${MenuFlyoutAttribute}], ${MenuPopupSelector}`;
const SelectAttribute = MenuSelectAttribute;
// The side a bottom bar and a drawer's rail stand on: a rail alone is only ever the left side.
const LeftSide = "left-side";
// A side whose pin may turn a tiered menu in it, as the left one's does.
const RightSide = "right-side";
const RootSelector = `[${RootAttribute}]`;
// The menus whose shape can change with the width: a drawer's rail, and a menu whose display differs by breakpoint (menu-shape.ts).
const FittedMenuSelector = `[${RailDrawerAttribute}] .${RootClass}, .${RootClass}[${MenuRailTiersAttribute}]`;

const OpenGroupSlot = "menu-open-group";

// The longest a closed flyout keeps its mark waiting for its exit, for a page that stopped drawing meanwhile.
const FlyoutExitLimit = motion.normal * 5;

// A group's own entry raises no click of the menu's: its press opens or closes the group, never picks it (event-pipeline.ts).
const NoClickAttribute = eventSuppressAttribute("click");

export type MenuGroupEngineOptions = {
    readonly root?: ParentNode;
};

export class MenuGroupEngine {
    private readonly root: ParentNode;
    private readonly store = new ClientStore();

    // The fold each menu was last seen in, so a mutation that folded it is told apart from one that touched something else.
    private readonly seenCollapsed = new WeakMap<Element, boolean>();

    // Owned by the whole group, so a click on its own entry toggles rather than dismisses; closed on a press and the window's blur
    // as the context menu a flyout may stand in is, so the two go together. A flyout may hold another inside it (`single: false`).
    private readonly flyouts = new OwnedPopups({
        single: false,
        show: ({ owner, popup }) => {
            owner.setAttribute(OpenAttribute, "");
            popup.setAttribute(MenuFlyoutAttribute, "");
        },
        // The group closes at once (taking any deeper flyouts inside it) and the flyout fades out, or a sheet slides out; the submenu
        // keeps its flyout mark, and its place as a popup, until then — read from the exit itself once the release has started it.
        hide: ({ owner, popup }) => {
            for (const child of [...this.flyouts.owners()].reverse()) {
                if (child !== owner && owner.contains(child))
                    this.flyouts.close(child);
            }

            owner.removeAttribute(OpenAttribute);
            queueMicrotask(() => afterTransitions(popup, FlyoutExitLimit, () => {
                if (!this.flyouts.isOpen(owner))
                    popup.removeAttribute(MenuFlyoutAttribute);
            }));
        },
        closesWhenReadOnly: false,
        onPress: true,
        onWindowBlur: true,
        closesOnTab: true,
        sheetOnPhone: true
    });

    public constructor(options: MenuGroupEngineOptions = {}) {
        this.root = options.root ?? document;

        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "pointerover", domEvent => this.handlePointerOver(domEvent), true);

        const menus = this.root.querySelectorAll<HTMLElement>(`.${RootClass}`);

        // The shape first, so a rail drawn as a list opens the current page's group as a list does.
        fitShapes(menus);
        this.reconcileEach(menus);

        // Rows drawn here before the engine started, and any that come or go later, may move the current entry into a group or out.
        for (const menu of menus) {
            markMenuCurrent(menu);
            markMenuIcons(menu);
        }

        observeComponents(this.root, `.${RootClass}`, { childList: true, attributeFilter: [CollapsedAttribute] }, changed => {
            fitShapes(changed);
            this.reconcileEach(changed);

            for (const menu of changed) {
                markMenuCurrent(menu);
                markMenuIcons(menu);
            }
        });

        // Whoever opens or closes a group — this engine, the search, a server-rendered start — the entry tells the reader so.
        for (const group of this.root.querySelectorAll<HTMLElement>(`[${GroupAttribute}]`))
            describeGroup(group);

        observeComponents(this.root, `[${GroupAttribute}]`, { childList: true, addedOnly: true, attributeFilter: [GroupAttribute, OpenAttribute], removed: () => this.pruneOpenFlyouts() }, groups => {
            for (const group of groups)
                describeGroup(group);
        });

        // Across a drawer breakpoint a bottom bar turns into its column and back: a flyout placed toward the old side would hang over
        // the entries beside its group, so it goes, as the drawers do (side-drawer-engine.ts). Across any breakpoint a menu may turn
        // from a rail into a list and back: a drawer's rail, a menu whose display differs by tier.
        onTierChange(() => this.closeBarFlyout(), DrawerBreakpointTiers);
        onTierChange(() => this.refitShapes());

        // A pin (side-drawer-engine.ts) stands a side's menu in its column and back as a breakpoint does; a bottom bar takes none.
        observeComponents(this.root, RootSelector, { attributeFilter: [pinnedAttribute(LeftSide), pinnedAttribute(RightSide)] }, () => this.refitShapes());
    }

    /** Gives every menu whose shape can change the shape of the width it now stands at, its groups re-resolved for it as a fold re-resolves them. */
    private refitShapes(): void {
        const menus = this.root.querySelectorAll<HTMLElement>(FittedMenuSelector);

        fitShapes(menus);
        this.reconcileEach(menus);
    }

    private closeBarFlyout(): void {
        for (const open of [...this.flyouts.owners()].reverse()) {
            if (open.closest(`[${BottomBarAttribute}]`) !== null)
                this.flyouts.close(open);
        }
    }

    private pruneOpenFlyouts(): void {
        for (const open of [...this.flyouts.owners()].reverse()) {
            if (!open.isConnected || !open.hasAttribute(GroupAttribute))
                this.flyouts.close(open);
        }
    }

    private closeAllFlyouts(): void {
        for (const open of [...this.flyouts.owners()].reverse())
            this.flyouts.close(open);
    }

    private closeFlyoutsUnder(root: Element, includeRoot: boolean): void {
        for (const open of [...this.flyouts.owners()].reverse()) {
            if ((includeRoot && open === root) || (open !== root && root.contains(open)))
                this.flyouts.close(open);
        }
    }

    private reconcileEach(menus: Iterable<HTMLElement>): void {
        for (const menu of menus) {
            const collapsed = isCollapsed(menu);
            const seen = this.seenCollapsed.get(menu);

            if (seen === collapsed)
                continue;

            this.seenCollapsed.set(menu, collapsed);

            if (seen === undefined)
                this.restore(menu, collapsed);
            else
                this.handleCollapsedChange(menu, collapsed);
        }
    }

    /** Puts the menu back the way this viewer left it. */
    private restore(menu: HTMLElement, collapsed: boolean): void {
        if (collapsed)
            this.closeGroups(menu);
        else
            this.openResolvedGroup(menu);
    }

    /** Closes what the menu's previous fold had open, then re-resolves the group for the new one; a fold makes every group fly out. */
    private handleCollapsedChange(menu: HTMLElement, collapsed: boolean): void {
        this.closeAllFlyouts();

        // No fade across a fold: a section unfolding inline must not stand as a popup for the flyout's fade out.
        dropFlyouts(menu);

        this.closeGroups(menu);

        // A fold the reader plays (collapsible-engine.ts) slides the section it opens again in step with it, as it slides the one it
        // closes, rather than drop the entries below it into place on the first frame.
        const folding = menu.hasAttribute(FoldingAttribute);

        if (!collapsed)
            this.openResolvedGroup(menu, folding);

        for (const group of menu.querySelectorAll<HTMLElement>(`[${GroupAttribute}]`))
            describeGroup(group);
    }

    /** Opens the group the current page sits in, and only failing that the one this viewer last opened; a select never opens inline. */
    private openResolvedGroup(menu: HTMLElement, unfolded = false): void {
        const selected = this.groupOf(menu.querySelector<HTMLElement>(`.${SelectedModifier}`), menu);

        if (selected !== null && !isFlyoutGroup(selected)) {
            this.openInline(selected, unfolded);
            return;
        }

        // A submenu's nested menu has no authored name to keep state under: only a menu the server named remembers its open group.
        const storedKey = menu.classList.contains(NestedClass) ? null : this.store.read(menu, OpenGroupSlot);
        const stored = storedKey === null ? null : this.findGroup(menu, storedKey);

        if (stored !== null)
            this.openInline(stored, unfolded);
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const entry = domEvent.target.closest<HTMLElement>(`.${ItemClass}`);
        const group = entry === null ? null : this.ownGroupOf(entry);

        if (entry !== null && group !== null) {
            // A group's own entry does not navigate even when it carries a URL: the click is the group's only gesture.
            domEvent.preventDefault();

            const menu = group.closest<HTMLElement>(`.${RootClass}`);

            if (menu === null)
                return;

            // A select's choices, or any nested group inside an open popup menu, fly out beside it whatever the fold.
            if (isFlyoutGroup(group))
                this.toggleFlyout(menu, group, entry);
            else
                this.toggleInline(menu, group);

            return;
        }

        let insideOpenFlyout = false;

        for (const open of [...this.flyouts.owners()].reverse()) {
            const submenu = this.submenuOf(open);

            if (submenu !== null && submenu.contains(domEvent.target))
                insideOpenFlyout = true;
        }

        // An entry in an open flyout navigates and takes the flyout chain with it; a check toggles in place, so its list stays (closing
        // only deeper child flyouts). A press on the flyout between its entries — its padding, a gap, a sheet's handle — closes nothing
        // above that flyout.
        if (insideOpenFlyout) {
            if (entry !== null && choosesMenuEntry(entry)) {
                this.closeAllFlyouts();
                return;
            }

            for (const open of [...this.flyouts.owners()].reverse()) {
                const submenu = this.submenuOf(open);

                if (submenu !== null && !submenu.contains(domEvent.target))
                    this.flyouts.close(open);
            }

            return;
        }

        this.closeAllFlyouts();
    }

    private handlePointerOver(domEvent: Event): void {
        if ((typeof PointerEvent !== "undefined" && domEvent instanceof PointerEvent && domEvent.pointerType === "touch") || !(domEvent.target instanceof Element))
            return;

        const entry = domEvent.target.closest<HTMLElement>(`.${ItemClass}`);

        if (entry === null || isInert(entry) || entry.closest(PopupMenuSelector) === null)
            return;

        const group = this.ownGroupOf(entry);
        const menu = entry.closest<HTMLElement>(`.${RootClass}`);

        if (menu === null)
            return;

        if (group !== null && isFlyoutGroup(group)) {
            if (!this.flyouts.isOpen(group))
                this.toggleFlyout(menu, group, entry);
            else
                this.closeFlyoutsUnder(group, false);

            return;
        }

        for (const open of [...this.flyouts.owners()].reverse()) {
            if (menu.contains(open) && !open.contains(entry))
                this.flyouts.close(open);
        }
    }

    private toggleInline(menu: HTMLElement, group: HTMLElement): void {
        const nested = menu.classList.contains(NestedClass);

        group.setAttribute(MenuUnfoldedAttribute, "");

        // Mid-search the groups stand open on their matches: a press folds or unfolds this one alone and is not remembered.
        if (group.closest(`[${MenuSearchingAttribute}]`) !== null) {
            group.toggleAttribute(OpenAttribute);
            return;
        }

        if (group.hasAttribute(OpenAttribute)) {
            group.removeAttribute(OpenAttribute);

            if (!nested)
                this.store.write(menu, OpenGroupSlot, null);

            return;
        }

        this.closeGroups(menu);
        this.openInline(group);

        // No boot patch: the page's own section beats the stored group, and the server already renders it open.
        if (!nested)
            this.store.write(menu, OpenGroupSlot, group.getAttribute(ComponentKeyAttribute));
    }

    private openInline(group: HTMLElement, unfolded = false): void {
        if (unfolded)
            group.setAttribute(MenuUnfoldedAttribute, "");

        group.setAttribute(OpenAttribute, "");
    }

    private closeGroups(menu: HTMLElement): void {
        for (const group of menu.querySelectorAll<HTMLElement>(`[${GroupAttribute}][${OpenAttribute}]`)) {
            // A select's open block is the flyout's, taken down with it.
            if (this.flyouts.isOpen(group))
                continue;

            group.removeAttribute(OpenAttribute);
        }
    }

    /** Places the submenu itself beside the icon as a popup, for a collapsed menu, a rail, a select or a nested popup submenu. */
    private toggleFlyout(menu: HTMLElement, group: HTMLElement, anchor: HTMLElement): void {
        const submenu = this.submenuOf(group);

        if (submenu === null)
            return;

        if (this.flyouts.isOpen(group)) {
            this.closeFlyoutsUnder(group, true);
            return;
        }

        for (const open of [...this.flyouts.owners()].reverse()) {
            if (!open.contains(group))
                this.flyouts.close(open);
        }

        const outerMenu = outermostMenuOf(menu);

        // Another group's flyout still fading goes at once, as a native submenu swapped for another does, not under the new one.
        this.dropClosedFlyouts(outerMenu);

        this.closeGroups(menu);

        // Level with its entry and docked flush to the popup or on-page menu surface that entry stands in.
        const surface = anchor.closest(PopupMenuSelector) ?? menuSurfaceBox(outerMenu);

        // Called what its group's own entry says, as a native submenu is.
        const list = submenu.querySelector<HTMLElement>(`:scope > .${RootClass}`);
        const entry = group.querySelector<HTMLElement>(`:scope > .${ItemClass}`);

        if (!this.flyouts.open({ owner: group, popup: submenu, anchor, placement: { placement: `${towardContent(outerMenu)}-start`, surface, alignEntries: true }, namedBy: entry, namedPart: list }))
            return;

        // From the keyboard, into its first entry, as a submenu opened by a key is; a press leaves the focus on the rail.

        if (list !== null && !isPointerLast())
            focusOpenedList(list, menuWalk(list));
    }

    private dropClosedFlyouts(root: HTMLElement): void {
        for (const submenu of root.querySelectorAll<HTMLElement>(`[${MenuFlyoutAttribute}]`)) {
            const owner = submenu.parentElement;

            if (owner === null || !this.flyouts.isOpen(owner))
                submenu.removeAttribute(MenuFlyoutAttribute);
        }
    }

    private findGroup(menu: HTMLElement, key: string): HTMLElement | null {
        for (const group of menu.querySelectorAll<HTMLElement>(`[${GroupAttribute}]`)) {
            if (group.getAttribute(ComponentKeyAttribute) === key)
                return group;
        }

        return null;
    }

    /** The group whose *own* entry this is — not the one a sub-entry merely sits inside. */
    private ownGroupOf(entry: HTMLElement): HTMLElement | null {
        return entry.matches(MenuGroupEntrySelector) ? entry.parentElement : null;
    }

    private groupOf(entry: HTMLElement | null, menu: HTMLElement): HTMLElement | null {
        const group = entry?.closest<HTMLElement>(`[${GroupAttribute}]`) ?? null;

        return group !== null && menu.contains(group) ? group : null;
    }

    private submenuOf(group: HTMLElement): HTMLElement | null {
        return group.querySelector<HTMLElement>(`:scope > .${MenuSubmenuClass}`);
    }
}

/** Writes on a group's own entry whether its block is open, and whether it opens as a popup — a select's, or any in a folded menu or a rail. */
function describeGroup(group: HTMLElement): void {
    const entry = group.querySelector<HTMLElement>(`:scope > .${ItemClass}`);

    if (entry === null)
        return;

    // Its own command skipped, and the walk stopped at it, so no component around the menu takes the press either.
    entry.setAttribute(NoClickAttribute, "");
    entry.setAttribute(EventBoundaryAttribute, "");
    entry.setAttribute("aria-expanded", group.hasAttribute(OpenAttribute) ? "true" : "false");

    if (isFlyoutGroup(group))
        entry.setAttribute("aria-haspopup", "menu");
    else
        entry.removeAttribute("aria-haspopup");
}

/** Takes the popup's place off every flyout of a menu still fading out, so it goes at once. */
function dropFlyouts(menu: HTMLElement): void {
    for (const submenu of menu.querySelectorAll<HTMLElement>(`[${MenuFlyoutAttribute}]`))
        submenu.removeAttribute(MenuFlyoutAttribute);
}

/** The outermost menu around a nested submenu's list, or the menu itself. */
export function outermostMenuOf(menu: HTMLElement): HTMLElement {
    let current = menu;

    for (let above = current.parentElement?.closest<HTMLElement>(`.${RootClass}`) ?? null; above !== null; above = current.parentElement?.closest<HTMLElement>(`.${RootClass}`) ?? null)
        current = above;

    return current;
}

/** An on-page `.ui-surface` or `.ui-collapsible` panel wrapping a menu alone, so a flyout from inside it docks flush against the panel's border. */
function menuSurfaceBox(menu: HTMLElement): HTMLElement | undefined {
    if (menu.classList.contains(MenuDividerClass))
        return menu;

    const parent = menu.parentElement;

    if (parent === null || parent.children.length !== 1)
        return undefined;

    if (parent.classList.contains(SurfaceClass))
        return parent;

    return parent.classList.contains(CollapsibleContentClass) && parent.parentElement?.classList.contains(CollapsibleClass) === true
        ? parent.parentElement
        : undefined;
}

/**
 * The side a menu's popups open on: toward the content, away from the edge the menu sits on (`Side`) — a right-hand rail's flyout
 * and titles to its left, a bottom bar's above it. The tooltip of a hidden title takes the same side (menu-engine.ts).
 */
export function towardContent(menu: Element): "left" | "right" | "top" | "bottom" {
    if (isBottomBar(menu))
        return "top";

    if (menu.classList.contains(SideRightClass))
        return "left";

    if (menu.classList.contains(SideTopClass))
        return "bottom";

    return menu.classList.contains(SideBottomClass) ? "top" : "right";
}

/**
 * Whether a rail stands as the page's bottom bar: the whole of a left side (the server marks the side) below the width its view's
 * sides are drawers below, where the stylesheet lays it along the bottom (side-drawers.less).
 */
export function isBottomBar(menu: Element): boolean {
    const bar = menu.closest(`[${BottomBarAttribute}]`);

    return menu.classList.contains(MenuRailClass)
        && bar?.parentElement !== null && bar?.parentElement !== undefined
        && typeof matchMedia === "function"
        && sideIsDrawer(bar.parentElement, LeftSide);
}

/** Gives each menu the shape of the width it stands at (menu-shape.ts): a drawer's rail drawn as a list, a tier's rail or list. */
function fitShapes(menus: Iterable<HTMLElement>): void {
    for (const menu of menus)
        fitMenuShape(menu);
}

/**
 * Whether a press on `target` chooses a menu's entry and so puts its menu away — a context menu, a split button's list, a flyout, a
 * drawer: an entry that runs something. A caption, a rule or the menu's padding is no choice; a group's entry opens its block and a
 * check turns in place, both keeping the menu up; a disabled entry runs nothing.
 */
export function choosesMenuEntry(target: Element): boolean {
    const entry = target.closest<HTMLElement>(`.${ItemClass}`);

    return entry !== null && entry.matches(MenuControlEntrySelector) && !entry.matches(MarkedMenuEntrySelector) && !isInert(entry);
}

/**
 * What a menu's arrows walk: its own entries, and after a group's own entry the entries of its block while it stands open inline —
 * one walk and one Tab stop for the whole menu, as a tree's rows are. A flyout's entries are its own popup's walk.
 */
export function menuWalk(menu: HTMLElement): HTMLElement[] {
    const walk: HTMLElement[] = [];

    for (const entry of ownMenuEntries(menu)) {
        walk.push(entry);

        const group = entry.matches(MenuGroupEntrySelector) ? entry.parentElement : null;
        const block = group === null || !group.hasAttribute(OpenAttribute) || isFlyoutGroup(group) ? null : group.querySelector<HTMLElement>(`:scope > .${MenuSubmenuClass} > .${RootClass}`);

        if (block !== null)
            walk.push(...menuWalk(block));
    }

    return walk;
}

/** The menu whose walk an entry of this one is in: the menu itself, or for a group's inline block the menu around the group. */
export function walkRootOf(menu: HTMLElement): HTMLElement {
    const group = submenuGroupOf(menu);
    const outer = group?.closest<HTMLElement>(`.${RootClass}`) ?? null;

    return group === null || outer === null || isFlyoutGroup(group) ? menu : walkRootOf(outer);
}

/** The group whose submenu this menu is, or null for a menu of its own. */
export function submenuGroupOf(menu: HTMLElement): HTMLElement | null {
    const submenu = menu.parentElement;

    return submenu !== null && submenu.classList.contains(MenuSubmenuClass) && submenu.parentElement?.hasAttribute(GroupAttribute) === true ? submenu.parentElement : null;
}

/** Whether a group opens as a popup beside its entry — a select's, or any in a folded menu or a rail — rather than inline. */
export function isFlyoutGroup(group: HTMLElement): boolean {
    const menu = group.closest<HTMLElement>(`.${RootClass}`);

    return group.hasAttribute(SelectAttribute) || group.closest(PopupMenuSelector) !== null || (menu !== null && isCollapsed(menu));
}

/** Whether the menu's groups fly out: folded to its icons, or a rail, which is never unfolded. */
function isCollapsed(menu: HTMLElement): boolean {
    return menu.hasAttribute(CollapsedAttribute) || menu.classList.contains(MenuRailClass);
}
