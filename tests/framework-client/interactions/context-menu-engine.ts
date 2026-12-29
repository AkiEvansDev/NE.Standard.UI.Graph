// Right-click menus, shown at the pointer. An owner may carry several by name — the part pressed says which
// (`data-ui-context-menu-use`), the unnamed one takes the rest — and one with nothing to offer a press hands it to the owner around it.
// A long press on a part with an action bar opens the menu with the bar's icons in a row atop it; the bar's "more" opens it under
// itself, as a menu button opens its list, without the bar's own entries where the host asks for the rest alone. A row's own menu
// waits to be drawn until it is wanted (`row-menus.ts`): asked for here, it is drawn, and opens once the page's engines took it in.

import type { AnchoredPopupOptions } from "./anchored-popup.ts";
import { ActionBarAttribute, ActionBarClass, ActionBarMoreClass, ActionBarRestAttribute, ActionBarStripClass, ComponentSelector, ContextMenuAttribute, ContextMenuLaterAttribute, ContextMenuOpenClass, ContextMenuOpeningEventName, ContextMenuOwnerAttribute, ContextMenuTriggerAttribute, ContextMenuUseAttribute, ItemsHostAttribute, MenuItemClass, MenuItemKindAttribute, MenuItemWrapperClass, MenuLeftOutAttribute, MenuRootClass, MenuRowEntrySelector, NoContextMenuAttribute, PassiveMenuEntrySelector, RenameFieldAttribute } from "../addressing/dom-attributes.ts";
import { drawActionBar, isShownEntry, readActionBarEntries } from "./action-bar.ts";
import { placeAtPoint } from "./anchored-popup.ts";
import { takesTyping } from "./caret-fields.ts";
import { isInert, isItemRefused } from "./interactive-state.ts";
import { isLongPressOpening, LongPress } from "./long-press.ts";
import { choosesMenuEntry, menuWalk } from "./menu-group-engine.ts";
import { FieldBoxSelector } from "./own-control.ts";
import { ownDescendants } from "./own-descendants.ts";
import { OwnedPopups } from "./owned-popup.ts";
import { shownRules } from "./tab-menu.ts";
import type { MenuRow } from "./tab-menu.ts";
import { FocusableSelector, focusBeforePress, focusOpenedList, isPointerLast, isTouchLast, liveFocusReturn } from "./popup-focus.ts";
import { cursorRowOf, rowFocusElement, rowKeyTarget } from "./row-cursor.ts";
import { rowBox, SelectionRowSelector } from "./row-selection.ts";
import { trackInnerPointer } from "./surface-press-engine.ts";
import type { ComponentIndex } from "./popup-focus.ts";
import { finishTransitions } from "../rendering/motion.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { listen } from "../runtime/cleanup-scope.ts";

const MenuAttribute = ContextMenuAttribute;

// "More" on a bar standing over its host, not in the row atop a menu.
const MoreSelector = `.${ActionBarClass}:not(.${ActionBarStripClass}) > .${ActionBarMoreClass}`;
const TriggerSelector = `[${ContextMenuTriggerAttribute}]`;

export type ContextMenuOpeningDetail = {
    readonly target: Element;
    /** Asked for an action bar about to show the menu's entries, not for an opening: set their state, but choose nothing. */
    readonly actionBar?: boolean;
};

// What draws a row's menu waiting to be wanted into its owner (`RowMenus.draw`); none where the page has no such menu.
let drawLater: ((owner: HTMLElement) => HTMLElement | null) | null = null;
// A menu drawn for the opening that asked for it, which opens once the page's engines have taken it in.
const justDrawn = new WeakSet<HTMLElement>();

/** Names what draws a row's menu that waits to be wanted (`RowMenus.draw`). */
export function setLaterMenus(draw: ((owner: HTMLElement) => HTMLElement | null) | null): void {
    drawLater = draw;
}

/** Clears the deferred row-menu drawer only when it is still `expected`. */
export function clearLaterMenus(expected: (owner: HTMLElement) => HTMLElement | null): void {
    if (drawLater === expected)
        drawLater = null;
}

export type ContextMenuEngineOptions = {
    readonly root?: ParentNode;
    /** The page's components by id (the runtime's `DomRegistry`), through which an opener the page redrew away is found again. */
    readonly dom?: ComponentIndex;
};

export class ContextMenuEngine {
    private readonly root: ParentNode;
    private readonly components: ComponentIndex | null;

    // The menu last put away, whose fade a new menu cuts short.
    private closed: HTMLElement | null = null;

    // Placed at the pointer, or under a bar's "more"; inside is the menu alone, since a press elsewhere on its owner is outside it.
    private readonly menus = new OwnedPopups({
        show: ({ popup }) => popup.classList.add(ContextMenuOpenClass),
        hide: ({ popup }, reason) => {
            popup.classList.remove(ContextMenuOpenClass);
            this.closed = popup;

            if (reason === "outside")
                keepFocusThroughPress();
        },
        closesWhenReadOnly: false,
        isInside: ({ popup, openers }, path) => path.includes(popup) || (openers?.some(opener => path.includes(opener)) === true),
        onPress: true,
        onWindowBlur: true,
        closesOnTab: true,
        sheetOnPhone: true
    });

    public constructor(options: ContextMenuEngineOptions = {}) {
        this.root = options.root ?? document;
        this.components = options.dom ?? null;

        // A finger held still asks for the menu too, where iOS Safari raises no `contextmenu` for it; before the listener below, so
        // the browser's own one for a press already answered never reaches it.
        // A long press in a field is the field's: its caret, its selection, the system's own menu for its text. A checkbox's or a slider's
        // is the row's, as a right press there is. A finger that moves on to drag what it held puts the menu away as a press outside would.
        // The hold shows on the part whose menu it asks for.
        new LongPress({
            root: this.root,
            first: typeof window === "undefined" ? undefined : window,
            holds: target => target.closest(`[${ContextMenuOwnerAttribute}]`) !== null && !takesTyping(target),
            closeMenu: () => this.menus.close(this.menus.current, "outside"),
            shows: heldPart
        });

        listen(this.root, "contextmenu", domEvent => this.handleContextMenu(domEvent), true);
        listen(this.root, "click", domEvent => this.handleTriggerClick(domEvent), true);

        // Keeps a menu entry's hover ground lit while the pointer rests on its overlaid sibling `⋮` button.
        trackInnerPointer(this.root, ["hover"], target => {
            const trigger = target.closest<HTMLElement>(TriggerSelector);
            const resolved = trigger === null ? null : triggerTargetOf(trigger);

            return resolved instanceof HTMLElement && resolved !== trigger ? [resolved] : [];
        });

        // A click inside closes on the click, not the press, or the entry it landed on never activates.
        listen(this.root, "click", domEvent => this.handleInside(domEvent), false);
    }

    private get openMenu(): HTMLElement | null {
        const owner = this.menus.current;

        return owner === null ? null : this.menus.popupOf(owner);
    }

    private handleContextMenu(domEvent: Event): void {
        if (!(domEvent instanceof MouseEvent) || !(domEvent.target instanceof Element))
            return;

        // From the keyboard (Shift+F10, the Menu key) the event names what holds the focus — a host of rows itself: the menu is asked
        // for where the keyboard is, the cursor's row, and opens at its box rather than at a point the browser made up.
        const keyboard = !isPointerLast() && !isLongPressOpening(domEvent);
        const target = (keyboard ? keyboardPlace() : null) ?? domEvent.target;

        // A right press on the open menu is the menu's own: nothing opens over it, the browser's menu included.
        if (this.openMenu !== null && domEvent.composedPath().includes(this.openMenu)) {
            domEvent.preventDefault();
            return;
        }

        const opened = contextMenuAt(target);

        if (opened === null)
            return;

        domEvent.preventDefault();

        // A finger's long press: the bar's icons stand atop the menu, its frequent entries one press away.
        const touched = isTouchOpening(domEvent) ? target : null;
        const more = target.closest<HTMLElement>(MoreSelector);
        const box = keyboard ? boxOf(target) : null;
        const open = (): void => this.open(opened.owner, opened.menu, domEvent.clientX, domEvent.clientY, touched, more, box);

        // A menu drawn for this opening is measured once the engines that answer a menu arriving (its groups, its icons) took it in:
        // they answer in the microtask its arrival queued, before this one.
        if (justDrawn.delete(opened.menu))
            queueMicrotask(open);
        else
            open();
    }

    private handleTriggerClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const trigger = domEvent.target.closest<HTMLElement>(TriggerSelector);

        if (trigger === null || isInert(trigger))
            return;

        const target = triggerTargetOf(trigger);

        if (isInert(target))
            return;

        domEvent.preventDefault();
        const currentOwner = this.menus.current;

        if (currentOwner !== null && (currentOwner === target || currentOwner.contains(target))) {
            this.menus.close(currentOwner);
            return;
        }

        const opened = contextMenuAt(target);

        if (opened === null)
            return;

        const open = (): void => this.open(opened.owner, opened.menu, 0, 0, null, null, null, trigger);

        if (justDrawn.delete(opened.menu))
            queueMicrotask(open);
        else
            open();
    }

    private open(owner: HTMLElement, menu: HTMLElement, x: number, y: number, touched: Element | null, more: HTMLElement | null, box: Element | null, trigger: HTMLElement | null = null): void {
        this.menus.close();

        // The row of a bar's icons a long press put atop it last time, and what a bar's "more" left out; this opening draws its own,
        // before the menu is measured.
        menu.querySelector(`:scope > .${ActionBarStripClass}`)?.remove();
        bringBackLeftOut(menu);

        if (touched !== null)
            addActionBarStrip(owner, menu, touched);

        if (more?.closest(`[${ActionBarAttribute}]`)?.hasAttribute(ActionBarRestAttribute) === true)
            leaveOutBarEntries(menu);

        // The menu this one takes the place of goes at once, as a native menu swapped for another does, not fading under it.
        if (this.closed !== null) {
            finishTransitions(this.closed);
            this.closed = null;
        }

        // A right press on nothing focusable has already dropped the focus to the body; it goes back to what held it before.
        const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
        const held = active ?? focusBeforePress();

        // Under "more" or a row's inline `⋮` trigger as a menu button's list stands under the button, flipping where there is no room;
        // under the box the keyboard asked from; else at the pointer.
        const opener = trigger ?? more;
        const anchor = opener ?? box;
        const placement: AnchoredPopupOptions = trigger !== null
            ? { placement: "bottom-end" }
            : { placement: "bottom-start", surface: more?.closest(`.${ActionBarClass}`) ?? undefined };
        const placed = anchor === null ? {} : { anchor, placement };

        // What held the focus, else the owner, else the component around it made focusable for the return: never the body. Opened
        // from a bar's "more" or a row's `⋮` button, the menu is called what it says; one at the pointer has no control that opened it.
        if (!this.menus.open({ owner, popup: menu, ...placed, openers: trigger === null ? undefined : [trigger], namedBy: opener, returnFocus: () => (held === null ? null : liveFocusReturn(held, this.components)) ?? liveFocusReturn(owner, this.components) }))
            return;

        if (anchor === null)
            placeAtPoint(menu, x, y, owner);

        focusOpening(menu);
    }

    private handleInside(domEvent: Event): void {
        if (this.openMenu === null || !domEvent.composedPath().includes(this.openMenu))
            return;

        if (domEvent.target instanceof Element && choosesMenuEntry(domEvent.target))
            this.menus.close();
    }
}

/** Resolves the context-menu target for an inline `⋮` trigger, pairing a menu row's sibling button with its `<a class="ui-menu-item">`. */
function triggerTargetOf(trigger: HTMLElement): Element {
    const parent = trigger.parentElement;
    const siblingEntry = parent?.classList.contains(MenuItemWrapperClass)
        ? parent.querySelector<HTMLElement>(`:scope > .${MenuItemClass}`)
        : null;

    return siblingEntry ?? trigger;
}

/**
 * The menu a right press on `target` opens and its owner, asked as an opening asks it — the nearest owner's, else the one around it —
 * or null where none opens; a context menu's entry chord (`shortcut-engine.ts`) presses its entry in the menu this answers.
 */
export function contextMenuAt(target: Element): { readonly owner: HTMLElement; readonly menu: HTMLElement } | null {
    for (const owner of offeringOwners(target)) {
        // Asked only now, past the refusals: a row's menu waiting to be drawn is drawn by the asking.
        const menu = candidateMenus(owner, target).find(candidate => prepareMenu(candidate, target, false));

        // Every menu the owner has kept itself shut for this press — a tab menu with nothing to offer a tab: the owner around it answers.
        if (menu !== undefined)
            return { owner, menu };
    }

    return null;
}

/** The owners a right press on `target` asks in turn, nearest first, past the ones with nothing to offer it and up to a refusal. */
function* offeringOwners(target: Element): Generator<HTMLElement, void> {
    const refusing = target.closest(`[${NoContextMenuAttribute}]`);
    const typing = takesTyping(target);
    const typingOwner = typing ? ownTypingOwner(target) : null;

    for (let owner = target.closest<HTMLElement>(`[${ContextMenuOwnerAttribute}]`); owner !== null; owner = owner.parentElement?.closest<HTMLElement>(`[${ContextMenuOwnerAttribute}]`) ?? null) {
        if (typing && owner !== typingOwner)
            return;

        // A part of the owner that refuses a menu — a panel standing over a canvas — keeps the owner's menu off it, as a row does.
        if (refusing !== null && owner.contains(refusing))
            return;

        // A strip with only its captions' named menu has nothing for its pages, nor has an inert owner: the owner around answers.
        if (!offersMenu(owner, target) || isInert(owner))
            continue;

        if (isRefused(owner))
            return;

        yield owner;
    }
}

function ownTypingOwner(target: Element): Element | null {
    if (target.hasAttribute(RenameFieldAttribute))
        return null;

    if (target.hasAttribute(ContextMenuOwnerAttribute))
        return target;

    return target.closest(FieldBoxSelector)?.closest(ComponentSelector) ?? null;
}

/**
 * The part a finger held on `target` shows its hold on: the row it is in where the menu's owner holds the rows, else the owner; null
 * where no owner offers a menu. Asked without the opening's own asking, which would draw a row's waiting menu for a hold let go.
 */
function heldPart(target: Element): Element | null {
    const nearest = offeringOwners(target).next();

    if (nearest.done === true)
        return null;

    const owner = nearest.value;
    const row = target.closest<HTMLElement>(SelectionRowSelector);

    return row !== null && row !== owner && owner.contains(row) ? rowBox(row) ?? row : owner;
}

/** Where a context menu's owner is: the attribute the renderer writes on it, for a part looking for its own. */
const ContextMenuOwnerSelector = `[${ContextMenuOwnerAttribute}]`;

/**
 * Where the keyboard is, for a context menu's entry chord and a menu asked for from the keyboard: the focused element, or — where a
 * host of rows holds the focus itself — the row its cursor is on (holding the focus itself, or by its tile in a wrap list), else its
 * chosen row, else the host (whose rows' menus are then out of reach).
 */
export function keyboardPlace(): Element | null {
    const active = document.activeElement;

    if (active === null || active === document.body)
        return null;

    const found = rowKeyTarget(active);

    if (found === null || (found.row !== null && found.row !== active && rowFocusElement(found.root, found.row) !== active))
        return active;

    const row = found.row ?? cursorRowOf(found.root);

    return row === null ? found.root : ownerInRow(row);
}

/** The box a menu asked for from the keyboard opens under: the row the place is in, else the place itself. */
function boxOf(place: Element): Element {
    const row = place.closest<HTMLElement>(SelectionRowSelector);

    return row === null ? place : rowBox(row) ?? row;
}

/** The part of a row its context menu belongs to: the row where it is the owner, else the first owner inside it that is not a nested row's. */
function ownerInRow(row: HTMLElement): Element {
    if (row.matches(ContextMenuOwnerSelector))
        return row;

    for (const owner of row.querySelectorAll(ContextMenuOwnerSelector)) {
        if (owner.closest(SelectionRowSelector) === row)
            return owner;
    }

    return row;
}

/**
 * The menus a press on `target` inside `owner` may open, in the order they are asked: the pressed part's named one, then the owner's
 * unnamed one, which also takes a name with no menu or nothing to offer.
 */
function candidateMenus(owner: HTMLElement, target: Element): HTMLElement[] {
    return menuNames(owner, target).map(name => ownMenu(owner, name)).filter((menu): menu is HTMLElement => menu !== null);
}

/** Whether a press on `target` inside `owner` has a menu of the owner's to ask, drawn or waiting to be: asking draws a waiting one. */
function offersMenu(owner: HTMLElement, target: Element): boolean {
    return menuNames(owner, target).some(name => ownMenu(owner, name, false) !== null || (name.length === 0 && owner.hasAttribute(ContextMenuLaterAttribute)));
}

/** The names of the menus a press on `target` inside `owner` asks, in order: the pressed part's, then the owner's unnamed one. */
function menuNames(owner: HTMLElement, target: Element): string[] {
    const part = target.closest(`[${ContextMenuUseAttribute}]`);
    const name = part !== null && owner.contains(part) ? part.getAttribute(ContextMenuUseAttribute) ?? "" : "";

    return name.length > 0 ? [name, ""] : [""];
}

/** Lets an engine set the menu's entries for what it was opened on; false when it kept the menu shut. */
function prepareMenu(menu: HTMLElement, target: Element, actionBar: boolean): boolean {
    const opening = new CustomEvent<ContextMenuOpeningDetail>(ContextMenuOpeningEventName, { bubbles: true, cancelable: true, detail: { target, actionBar } });

    return menu.dispatchEvent(opening);
}

/**
 * The menu a right press on `target` would open from its nearest owner — the one an action bar there is a view of — asked first as an
 * opening asks it; null where that owner opens none for it. `actionBar` asks for the bar's showing rather than for an opening.
 */
export function actionBarMenuOf(target: Element, actionBar: boolean): HTMLElement | null {
    if (isInert(target))
        return null;

    const owner = target.closest<HTMLElement>(`[${ContextMenuOwnerAttribute}]`);
    const refusing = target.closest(`[${NoContextMenuAttribute}]`);

    if (owner === null || (takesTyping(target) && owner !== ownTypingOwner(target)) || isInert(owner) || isRefused(owner) || (refusing !== null && owner.contains(refusing)))
        return null;

    return candidateMenus(owner, target).find(menu => prepareMenu(menu, target, actionBar)) ?? null;
}

/**
 * Whether a finger's long press asked for the menu — the timed one, else the event says so where it is a pointer's, else the press
 * before it: the opening that draws the bar's icons atop the menu, which the action bar engine reads too.
 */
export function isTouchOpening(domEvent: MouseEvent): boolean {
    const pointerType = (domEvent as Partial<PointerEvent>).pointerType;

    if (isLongPressOpening(domEvent))
        return true;

    return typeof pointerType === "string" && pointerType.length > 0 ? pointerType === "touch" : isTouchLast();
}

/** Puts back what a bar's "more" left out of the menu's last opening. */
function bringBackLeftOut(menu: HTMLElement): void {
    for (const row of menu.querySelectorAll(`[${MenuLeftOutAttribute}]`))
        row.removeAttribute(MenuLeftOutAttribute);
}

/** The action bar of the part pressed, as a row of its icons atop the menu it views; a press on one is its entry's own. */
function addActionBarStrip(owner: HTMLElement, menu: HTMLElement, target: Element): void {
    const host = target.closest(`[${ActionBarAttribute}]`);

    // "More" on the bar opens the menu under the bar, whose icons stand there already.
    if (host === null || target.closest(`.${ActionBarClass}`) !== null || !owner.contains(host) || !candidateMenus(owner, host).includes(menu))
        return;

    const { entries } = readActionBarEntries(menu);

    if (entries.length === 0)
        return;

    const strip = document.createElement("div");

    strip.className = `${ActionBarClass} ${ActionBarStripClass}`;
    strip.setAttribute("role", "group");
    // Called what the bar it stands for is.
    clientStrings.write(strip, "aria-label", "ui.actionbar.name");
    drawActionBar(strip, { entries, more: false, role: "menuitem", press: pressFromStrip });
    menu.insertBefore(strip, menu.firstElementChild);
}

/** The menu is open on what it was asked for: the entry's press is all there is, and the menu closes on the click as on its own. */
function pressFromStrip(entry: HTMLElement): void {
    if (!isInert(entry))
        entry.click();
}

/**
 * Leaves out of this opening the entries the bar over the host shows — its "more" opened the rest — and then a caption over nothing
 * and a rule with nothing on one side of it, or another rule beside it.
 */
function leaveOutBarEntries(host: HTMLElement): void {
    const { entries } = readActionBarEntries(host);
    const menu = host.querySelector<HTMLElement>(`.${MenuRootClass}`);

    if (entries.length === 0 || menu === null)
        return;

    for (const entry of entries)
        leaveOut(entry);

    // The menu's own entries and passive rows this opening still shows, in order; a group's block is a list of its own.
    const shown = ownDescendants(menu, MenuRowEntrySelector, `.${MenuRootClass}`).filter(entry => entry.closest(`[${MenuLeftOutAttribute}]`) === null && isShownEntry(entry, host));
    const kept: HTMLElement[] = [];

    for (const [index, entry] of shown.entries()) {
        const next = shown[index + 1];

        if (entry.getAttribute(MenuItemKindAttribute) === "header" && (next === undefined || next.matches(PassiveMenuEntrySelector)))
            leaveOut(entry);
        else
            kept.push(entry);
    }

    // A rule stands between two runs of entries only; a caption counts as neither.
    const rows = kept.map((entry): MenuRow => {
        const kind = entry.getAttribute(MenuItemKindAttribute);

        return kind === "separator" ? "rule" : kind === "header" ? "hidden" : "shown";
    });

    shownRules(rows).forEach((shownRule, index) => {
        if (rows[index] === "rule" && !shownRule)
            leaveOut(kept[index]);
    });
}

/** Leaves an entry out of this opening: its row in the menu's list, so the list's gap goes with it. */
function leaveOut(entry: HTMLElement): void {
    const row = entry.parentElement;

    (row !== null && row.parentElement?.hasAttribute(ItemsHostAttribute) === true ? row : entry).setAttribute(MenuLeftOutAttribute, "");
}

/** A key's opening gives the first entry it shows the keyboard; a press's gives it to the menu, no entry current until an arrow. */
function focusOpening(host: HTMLElement): void {
    const menu = host.querySelector<HTMLElement>(`.${MenuRootClass}`);

    // The stop laid out while the menu was hidden may be an entry this opening left out, or one disabled for it.
    if (menu !== null)
        focusOpenedList(host, menuWalk(menu));
}

/** Swallows the closing press where it lands on nothing focusable, so the keyboard stays where the menu gave it back, not on the body. */
function keepFocusThroughPress(): void {
    const keep = (domEvent: Event): void => {
        if (domEvent.target instanceof Element && domEvent.target.closest(`${FocusableSelector}, [contenteditable='true']`) === null)
            domEvent.preventDefault();
    };

    // The closing press raises its `mousedown` in this same task, so the listener goes with the task.
    document.addEventListener("mousedown", keep, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("mousedown", keep, true));
}

/**
 * This owner's own menu of that name: a renderer may nest menus, but a nested owner's menu must not open for the outer one. A row's
 * unnamed one waiting to be wanted is drawn now, unless `draw` is off.
 */
function ownMenu(owner: HTMLElement, name: string, draw = true): HTMLElement | null {
    for (const menu of owner.querySelectorAll<HTMLElement>(`[${MenuAttribute}]`)) {
        if ((menu.getAttribute(MenuAttribute) ?? "") === name && menu.closest(`[${ContextMenuOwnerAttribute}]`) === owner)
            return menu;
    }

    if (!draw || name.length > 0 || drawLater === null || !owner.hasAttribute(ContextMenuLaterAttribute))
        return null;

    const drawn = drawLater(owner);

    if (drawn !== null)
        justDrawn.add(drawn);

    return drawn;
}

/**
 * Refused where the owner says so, where its row says so (the item's word or its template's, `isItemRefused`), or where the row's host
 * says so for every row — the component the items host belongs to, wherever its box puts the host (a table's, under its scroll box).
 */
function isRefused(owner: HTMLElement): boolean {
    if (owner.hasAttribute(NoContextMenuAttribute))
        return true;

    const host = owner.closest<HTMLElement>(`[${ItemsHostAttribute}]`);

    if (host === null)
        return false;

    let row: HTMLElement = owner;

    while (row.parentElement !== null && row.parentElement !== host)
        row = row.parentElement;

    return isItemRefused(row, NoContextMenuAttribute) || host.closest(ComponentSelector)?.hasAttribute(NoContextMenuAttribute) === true;
}
