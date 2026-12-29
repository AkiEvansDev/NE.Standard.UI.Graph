// A popup a component owns — a select's list, a picker, a flyout, a context menu, a package's popup — opened and closed one way. It
// closes when dismissed, when the keyboard leaves it, and when its owner leaves the page, goes out of sight (hidden, or scrolled wholly
// out of its box) or turns disabled, loading or (an input's) read-only, so an open list never takes a choice its field no longer
// accepts; a list or a menu closes on Tab too, the browser's Tab going on from its opener. Below the small breakpoint a list stands as a
// sheet from the bottom rather than beside its anchor (`sheetOnPhone`, popup-sheet.ts); a popup keeps the form it opened in, and the
// window crossing that breakpoint either way closes a list and a menu standing at a point. Anything more an engine does is its own
// `show`/`hide`.

// `node --test` loads this module as it is: `.ts` on the value imports, `import type` on the rest.
import type { AnchoredPopupOptions } from "./anchored-popup.ts";
import type { PopupDismissReason } from "./popup-dismissal.ts";
import type { ComponentIndex } from "./popup-focus.ts";
import { isSheet, placeAnchoredPopup, placesAsSheet, releaseAnchoredPopup, resolveStandIn } from "./anchored-popup.ts";
import { isClippedOut, isInSight, resolveVisualRect } from "./element-visibility.ts";
import { isFocusable, isInert, isReadOnly } from "./interactive-state.ts";
import { isComposing } from "./keyboard-shortcut.ts";
import { BackRankPopup, pushBackLayer } from "./back-watcher.ts";
import { isBehindModal } from "./open-dialogs.ts";
import { orderForEscape, PopupDismissal, unwatchPopupOwners as unwatch, watchPopupOwner as watch } from "./popup-dismissal.ts";
import { ensureElementId, NamedByOpenerAttribute, PointerFocusAttribute, PopupCaptionAttribute, PopupCaptionIdPrefix, PopupHoverAttribute, PopupOpenerIdPrefix } from "../addressing/dom-attributes.ts";
import { focusableUntilLeft, focusAsLastInput, focusHolderAround, isPointerLast, liveFocusReturn, moveFocusInto, restoreFocusTo } from "./popup-focus.ts";
import { presentSheet, releaseSheet, revealAround, unmarkSheet } from "./popup-sheet.ts";
import { registerRuntimeCleanup, withoutRuntimeCleanup } from "../runtime/cleanup-scope.ts";

export { popupHolding } from "./popup-dismissal.ts";

/** One popup being opened: whose it is, what it is, and how it stands. */
export type OwnedPopupOpening = {
    /** The component the popup belongs to; its state decides whether the popup may stay. */
    readonly owner: HTMLElement;
    readonly popup: HTMLElement;
    /** Where it is placed; left out for a popup its engine places itself (a context menu, at the pointer). */
    readonly anchor?: Element;
    readonly placement?: AnchoredPopupOptions;
    /** The controls that say through `aria-expanded` whether it is open. */
    readonly openers?: readonly HTMLElement[];
    /** What names a panel, list or menu with no name of its own (`nameByOpener`): the control that opens it, or the field it serves. */
    readonly namedBy?: HTMLElement | null;
    /** The part that takes that name where it is not the popup itself: the listbox or the menu a popup's wrapper holds. */
    readonly namedPart?: HTMLElement | null;
    /** Where focus goes on opening: that element, the popup's first focusable (`true`), or nowhere (the default). */
    readonly focus?: HTMLElement | boolean;
    /** Where focus goes back on closing; by default whatever held it when the popup took it. */
    readonly returnFocus?: () => HTMLElement | null;
};

export type OwnedPopupsOptions = {
    /** Shows the popup — the engine's open class or attribute, and whatever else opening means to it. */
    readonly show: (opening: OwnedPopupOpening) => void;
    /** Hides it, and undoes whatever else the engine set up for it; `reason` says why where the engine did not ask for it. */
    readonly hide: (opening: OwnedPopupOpening, reason?: PopupDismissReason) => void;
    /** One open at a time (the default): opening another closes the first. A flyout may hold another inside it. */
    readonly single?: boolean;
    /** Whether a read-only owner takes its popup away: an input's does (the default); a container's or a strip's does not. */
    readonly closesWhenReadOnly?: boolean;
    /** Whether a press is inside; by default the popup or its owner, whose own press is the engine's toggle. */
    readonly isInside?: (opening: OwnedPopupOpening, path: readonly EventTarget[]) => boolean;
    /** Whether a dismissal applies to this popup; by default every one does. */
    readonly canDismiss?: (opening: OwnedPopupOpening, reason: PopupDismissReason) => boolean;
    /** Closes on the press rather than the click that follows it; see `PopupDismissalOptions`. */
    readonly onPress?: boolean;
    /** Closes when the window loses focus. */
    readonly onWindowBlur?: boolean;
    /** Closes when the keyboard moves the focus outside (the default), so a Tab walks on; `canDismiss` hears it as `focus`. */
    readonly closesOnFocusLeave?: boolean;
    /**
     * A list or a menu, one stop of the Tab order: Tab inside it closes it, choosing nothing, and goes on from its opener — every popup
     * of the engine, or those the function names. Default false: a panel's Tab walks its own controls.
     */
    readonly closesOnTab?: boolean | ((opening: OwnedPopupOpening) => boolean);
    /**
     * A list or a picker on a phone: below the small breakpoint it opens as one sheet from the bottom, modal, over a veil, rather than
     * beside its anchor — every popup of the engine, or those the function names. Default false: a panel stays anchored.
     */
    readonly sheetOnPhone?: boolean | ((opening: OwnedPopupOpening) => boolean);
    /** Restricts a phone sheet's swipe-down dismissal to its top handle band so vertical touch drags inside a picker stay its own. */
    readonly sheetSwipeHandleOnly?: boolean;
};

type OpenPopup = {
    readonly opening: OwnedPopupOpening;
    readonly returnFocus: HTMLElement | null;
    /** Whether it opened below the small breakpoint, which the window crossing ends. */
    readonly phone: boolean;
    /** Whether it opened as a sheet: the form it keeps until it closes. */
    readonly sheet: boolean;
    readonly detachBack: (() => void) | null;
};

/**
 * Whether an owner can keep its popup: in the page and in sight, answering the reader, and — where it is an input — not read-only. A
 * popup that is its own owner (a package's, anchored on a drawing) is out of sight until it shows: its state alone decides.
 */
export function canKeepPopup(opening: Pick<OwnedPopupOpening, "owner" | "popup">, closesWhenReadOnly: boolean): boolean {
    const { owner } = opening;

    return owner.isConnected && (owner === opening.popup || isInSight(owner)) && !isInert(owner) && !(closesWhenReadOnly && isReadOnly(owner));
}

// The page's components by id, through which the keyboard a stranded popup held finds its owner drawn anew (`setPopupComponents`).
let popupComponents: ComponentIndex | null = null;

/** Names the page's components by id (the runtime's `DomRegistry`), through which the keyboard a popup held finds its owner drawn anew. */
export function setPopupComponents(components: ComponentIndex | null): void {
    popupComponents = components;
}

/** Clears the component index only if it is still `expected`. */
export function clearPopupComponents(expected: ComponentIndex): void {
    if (popupComponents === expected)
        popupComponents = null;
}

export class OwnedPopups {
    private readonly options: OwnedPopupsOptions;
    private readonly dismissal: PopupDismissal;
    private readonly onFocusLeave: ((domEvent: Event) => void) | null;
    private disposed = false;

    // By owner, in the order they opened.
    private readonly entries = new Map<HTMLElement, OpenPopup>();

    public constructor(options: OwnedPopupsOptions) {
        this.options = options;

        this.dismissal = new PopupDismissal({
            openPopups: () => [...this.entries.values()].map(entry => entry.opening.popup).filter(popup => popup.isConnected),
            close: (popup, reason) => this.closePopup(popup, reason),
            canDismiss: (popup, reason) => {
                const entry = this.entryOf(popup);

                return entry === null || options.canDismiss === undefined || options.canDismiss(entry.opening, reason);
            },
            isInside: (popup, path) => {
                const entry = this.entryOf(popup);

                return entry === null ? path.includes(popup) : this.isInside(entry.opening, path);
            },
            // By its owner: a list hung at the body's end from a strip inside a modal dialog is the dialog's, not behind it.
            isBehind: popup => isBehindModal(this.entryOf(popup)?.opening.owner ?? popup),
            onPress: options.onPress,
            onWindowBlur: options.onWindowBlur
        });

        this.onFocusLeave = (options.closesOnFocusLeave ?? true) ? (domEvent: Event): void => this.handleFocusLeave(domEvent) : null;

        if (this.onFocusLeave !== null) {
            const onFocusLeave = this.onFocusLeave;

            withoutRuntimeCleanup(() => document.addEventListener("focusout", onFocusLeave, true));
        }

        if (options.closesOnTab !== undefined && options.closesOnTab !== false)
            closeOnTab(this);

        registerRuntimeCleanup(() => this.dispose());
    }

    public dispose(): void {
        if (this.disposed)
            return;

        this.disposed = true;

        for (const owner of [...this.entries.keys()])
            this.close(owner);

        unwatch(this);
        stopCloseOnTab(this);

        if (this.onFocusLeave !== null)
            document.removeEventListener("focusout", this.onFocusLeave, true);

        this.dismissal.dispose();
    }

    /** The open lists that hold `target` — the popups Tab closes — by owner. */
    public listsAround(target: Node): { readonly owner: HTMLElement; readonly popup: HTMLElement }[] {
        return [...this.entries.values()].filter(({ opening }) => opening.popup.contains(target) && named(this.options.closesOnTab, opening)).map(({ opening }) => ({ owner: opening.owner, popup: opening.popup }));
    }

    private closePopup(popup: HTMLElement, reason: PopupDismissReason): void {
        const entry = this.entryOf(popup);

        if (entry !== null)
            this.close(entry.opening.owner, reason);
    }

    private entryOf(popup: HTMLElement): OpenPopup | null {
        for (const entry of this.entries.values()) {
            if (entry.opening.popup === popup)
                return entry;
        }

        return null;
    }

    private isInside(opening: OwnedPopupOpening, path: readonly EventTarget[]): boolean {
        return this.options.isInside === undefined ? path.includes(opening.popup) || path.includes(opening.owner) : this.options.isInside(opening, path);
    }

    /** Closes a popup when the keyboard takes the focus out of it or its owner, or lets it go to nothing. */
    private handleFocusLeave(domEvent: Event): void {
        const next = domEvent instanceof FocusEvent ? domEvent.relatedTarget : null;

        // Moved by the pointer, the focus is the dismissal's, after the click.
        if (!(domEvent.target instanceof Node) || isPointerLast() || (next instanceof Element && next.hasAttribute(PointerFocusAttribute)))
            return;

        if (next instanceof Element) {
            this.leaveFocus(domEvent.target, next);
            return;
        }

        const from = domEvent.target;

        // Read once the task's work is done: a focused element a redraw takes off the page (a calendar's day drawn anew) raises its
        // focusout while still on it, and the redraw then focuses its new one — no let-go.
        if (isLetGo(from))
            queueMicrotask(() => this.letGo(from));
    }

    /** Closes every popup the focus moved from `from`, in it or its owner, to `to`, outside it — not into a modal dialog over it. */
    public leaveFocus(from: Node, to: Element): void {
        for (const { opening } of [...this.entries.values()]) {
            const left = opening.popup.contains(from) || opening.owner.contains(from);

            if (left && !this.isInside(opening, pathOf(to)) && !isBehindModal(opening.owner) && this.options.canDismiss?.(opening, "focus") !== false)
                this.close(opening.owner, "focus");
        }
    }

    /** Closes the popups a field in them or their owner let the keyboard go from — Enter's leave: a confirmed value takes its list with it. */
    private letGo(from: Element): void {
        if (!isLetGo(from))
            return;

        // A holder about to take the keyboard inside the popup keeps it open: the colour pane's own fields hand it to the pane.
        const holder = focusHolderAround(from);

        for (const { opening } of [...this.entries.values()]) {
            const left = opening.popup.contains(from) || opening.owner.contains(from);
            const keptInside = (holder !== null && opening.popup.contains(holder)) || opening.popup.contains(document.activeElement);

            // An owner that can no longer keep its popup is the watch's to close, which gives the keyboard to its root.
            if (left && !keptInside && canKeepPopup(opening, this.closesWhenReadOnly) && !isBehindModal(opening.owner) && this.options.canDismiss?.(opening, "focus") !== false)
                this.close(opening.owner, "focus");
        }
    }

    /** The owner whose popup is open, the newest where more than one is. */
    public get current(): HTMLElement | null {
        let last: HTMLElement | null = null;

        for (const owner of this.entries.keys())
            last = owner;

        return last;
    }

    public isOpen(owner: HTMLElement): boolean {
        return this.entries.has(owner);
    }

    /** The popup an owner has open, if it has one. */
    public popupOf(owner: HTMLElement): HTMLElement | null {
        return this.entries.get(owner)?.opening.popup ?? null;
    }

    /** The owners whose popups are open. */
    public owners(): IterableIterator<HTMLElement> {
        return this.entries.keys();
    }

    /** The open popup holding `element`, with its owner, or null. */
    public holding(element: Element): { readonly owner: HTMLElement; readonly popup: HTMLElement } | null {
        for (const { opening } of this.entries.values()) {
            if (opening.popup.contains(element))
                return { owner: opening.owner, popup: opening.popup };
        }

        return null;
    }

    /** Opens an owner's popup and answers whether it is open; an owner that could not keep it gets none. */
    public open(opening: OwnedPopupOpening): boolean {
        // One already open is only placed again: a class changing on it must not pull the focus back in.
        if (this.entries.get(opening.owner)?.opening.popup === opening.popup) {
            this.reposition(opening.owner);
            return true;
        }

        // Another popup of the same owner — a context menu of another name — takes the first one's place.
        this.close(opening.owner);

        if (!canKeepPopup(opening, this.closesWhenReadOnly))
            return false;

        if (this.options.single ?? true)
            this.closeAll();

        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const phone = placesAsSheet();
        const sheet = phone && named(this.options.sheetOnPhone, opening);
        const detachBack = sheet ? null : pushBackLayer(
            BackRankPopup,
            () => this.close(opening.owner, "escape"),
            {
                element: opening.popup,
                canAct: () => !isBehindModal(opening.owner) && (this.options.canDismiss === undefined || this.options.canDismiss(opening, "escape"))
            }
        );
        const entry: OpenPopup = { opening, returnFocus: previous, phone, sheet, detachBack };

        this.entries.set(opening.owner, entry);
        this.options.show(opening);
        describe(opening, true);
        this.place(entry);
        watch(this, opening.owner);
        trackPointerIn(opening);

        if (opening.focus !== undefined && opening.focus !== false)
            moveFocusInto(opening.popup, opening.focus === true ? null : opening.focus);

        return true;
    }

    private get closesWhenReadOnly(): boolean {
        return this.options.closesWhenReadOnly ?? true;
    }

    public closeAll(reason?: PopupDismissReason): void {
        for (const owner of [...this.entries.keys()])
            this.close(owner, reason);
    }

    /**
     * Beside its anchor, or — a list on a phone — as a sheet: the form it opened in, kept however often it is placed again. Decided
     * anew, a list beside its anchor turned into a sheet that was still placed as an anchored popup.
     */
    private place(entry: OpenPopup): void {
        const { opening } = entry;

        if (entry.sheet) {
            presentSheet(opening.popup, {
                anchor: opening.anchor,
                close: () => this.close(opening.owner, "escape"),
                trapsTab: !named(this.options.closesOnTab, opening),
                handleSwipeOnly: this.options.sheetSwipeHandleOnly === true
            });
            return;
        }

        // The last opening's sheet, still sliding out, takes its look off at once: this opening stands beside its anchor.
        if (isSheet(opening.popup))
            unmarkSheet(opening.popup);

        if (opening.anchor !== undefined && opening.placement !== undefined)
            placeAnchoredPopup(opening.anchor, opening.popup, opening.placement);
    }

    /** Measures an open popup against its anchor again — its content or its owner changed size. */
    public reposition(owner: HTMLElement): void {
        const entry = this.entries.get(owner);

        if (entry !== undefined)
            this.place(entry);
    }

    /** Closes an owner's popup, or the newest when no owner is named; a `reason` is the dismissal's, left out for the engine's own close. */
    public close(owner: HTMLElement | null = this.current, reason?: PopupDismissReason): void {
        const entry = owner === null ? undefined : this.entries.get(owner);

        if (owner === null || entry === undefined)
            return;

        const { opening } = entry;

        this.entries.delete(owner);
        entry.detachBack?.();
        untrackPointerIn(opening.popup);

        // A sheet gives the page back to a screen reader first, so the focus does not land in what it hid.
        revealAround(opening.popup);

        // Before the popup hides: hidden, it has already dropped the focus there is to bring back. Asked only then, since finding a
        // live return may make a component's root focusable for it.
        if (opening.popup.contains(document.activeElement))
            restoreFocusTo(opening.returnFocus === undefined ? entry.returnFocus : opening.returnFocus(), opening.popup);
        this.options.hide(opening, reason);
        describe(opening, false);

        if (entry.sheet)
            releaseSheet(opening.popup);
        else
            releaseAnchoredPopup(opening.popup);

        if (this.entries.size === 0)
            unwatch(this);
    }

    /**
     * Closes every popup whose owner can no longer keep it; the owners' watch runs it on every change and at every tier crossed. With
     * `judged`, after a change of the tree alone, only those owners — moved in it — are judged whole, the rest asked only whether they
     * left the page: nothing else about them changed.
     */
    public closeStranded(judged?: ReadonlySet<HTMLElement>): void {
        for (const [owner, { opening }] of [...this.entries]) {
            if (judged !== undefined && !judged.has(owner) ? owner.isConnected : canKeepPopup(opening, this.closesWhenReadOnly))
                continue;

            const active = document.activeElement;
            const held = active === null || active === document.body || opening.popup.contains(active) || owner.contains(active);

            this.close(owner, "owner");

            if (held && !hasLiveFocus())
                returnStrandedFocus(owner);
        }
    }

    /**
     * Closes every popup the small breakpoint, crossed since it opened, leaves in a form it no longer fits: a list that is or would now
     * be a sheet, and a menu standing at a point, which the new width may leave outside the window.
     */
    public closeReformed(): void {
        const phone = placesAsSheet();

        for (const [owner, entry] of [...this.entries]) {
            if (entry.phone !== phone && (entry.opening.anchor === undefined || named(this.options.sheetOnPhone, entry.opening)))
                this.close(owner, "owner");
        }
    }

    /**
     * Closes every popup whose anchor or owner the scrolls of `scrolled` took wholly out of sight — a menu at a point by its owner — as a
     * tooltip goes, rather than stand on at the window's edge. A sheet stands against no anchor; one behind a modal dialog is left alone.
     */
    public closeOutOfSight(scrolled: readonly (EventTarget | null)[]): void {
        for (const [owner, { opening, sheet }] of [...this.entries]) {
            const anchor = opening.anchor === undefined ? owner : resolveStandIn(opening.anchor);

            // Its own list scrolling moves nothing it stands against, nor does a box holding neither.
            if (sheet || !scrolled.some(box => !(box instanceof Node) || (!opening.popup.contains(box) && (box.contains(anchor) || box.contains(owner)))))
                continue;

            // A part put out of sight that a stand-in stands for (a bar's command in its "…" list) is judged by the stand-in alone.
            if ((scrolledOut(anchor) || (anchor === opening.anchor && scrolledOut(owner))) && !isBehindModal(owner))
                this.close(owner, "owner");
        }
    }
}

// The owners whose lists Tab closes, one document listener over them all.
const tabClosing = new Set<OwnedPopups>();
let tabInstalled = false;

const tabListener = (domEvent: Event): void => {
    if (domEvent instanceof KeyboardEvent && domEvent.key === "Tab" && !domEvent.defaultPrevented && !isComposing(domEvent) && domEvent.target instanceof Node)
        closeListsAround(domEvent.target);
};

function closeOnTab(popups: OwnedPopups): void {
    if (!tabInstalled) {
        tabInstalled = true;
        // On the window, before any engine's keydown: the list is shut and the focus back on its opener before a modal layer's Tab
        // trap reads where the focus stands.
        withoutRuntimeCleanup(() => window.addEventListener("keydown", tabListener, true));
    }

    tabClosing.add(popups);
}

function stopCloseOnTab(popups: OwnedPopups): void {
    tabClosing.delete(popups);

    if (tabClosing.size === 0 && tabInstalled) {
        window.removeEventListener("keydown", tabListener, true);
        tabInstalled = false;
    }
}

/**
 * Closes every list the focus stands in, the innermost first — a submenu, then the menu it flew out of — so the focus ends on the
 * outermost's opener and the browser's Tab, left to run, goes on from there.
 */
function closeListsAround(target: Node): void {
    const open = [...tabClosing].flatMap(popups => popups.listsAround(target).map(entry => ({ popups, ...entry })));

    for (const { popups, owner } of orderForEscape(open, () => 0, (outer, inner) => outer.popup.contains(inner.popup)))
        popups.close(owner, "focus");
}

/**
 * Whether a focus that went to nothing was let go of on purpose — a field's Enter blurring it — and not lost: the document still has
 * the focus (no window switch), and the element could keep it (not hidden, taken out or turned inert under it).
 */
function isLetGo(element: Node): element is Element {
    return element instanceof Element && element.isConnected && isFocusable(element) && typeof document.hasFocus === "function" && document.hasFocus();
}

/** Whether the focus stands somewhere the keyboard can use: not the body, not inside anything inert. */
function hasLiveFocus(): boolean {
    const active = document.activeElement;

    return active instanceof Element && active !== document.body && isFocusable(active);
}

/**
 * Gives the keyboard a stranded popup held — or one its owner's inert parts dropped — to the owner's root, made focusable for it while
 * it refuses; an owner the page drew anew or put out of sight hands it to what stands there now (its component drawn anew, the nearest
 * focusable around it), never the body.
 */
function returnStrandedFocus(owner: HTMLElement): void {
    if (owner.isConnected && isInSight(owner)) {
        focusableUntilLeft(owner);
        focusAsLastInput(owner);
        return;
    }

    const back = liveFocusReturn(owner, popupComponents);

    if (back !== null)
        focusAsLastInput(back);
}

/** Whether an anchor or owner stands wholly clipped/scrolled out of sight (`display: contents` resolved via its visual children). */
function scrolledOut(element: Element): boolean {
    return resolveVisualRect(element) !== null && isClippedOut(element);
}

/** A node and every node above it, as an event's path lists them. */
function pathOf(node: Node): Node[] {
    const path: Node[] = [];

    for (let current: Node | null = node; current !== null; current = current.parentNode)
        path.push(current);

    return path;
}

/** Whether an engine's option — every popup, or those a function names — takes in this one. */
function named(option: boolean | ((opening: OwnedPopupOpening) => boolean) | undefined, opening: OwnedPopupOpening): boolean {
    return option === true || (typeof option === "function" && option(opening));
}

function describe(opening: OwnedPopupOpening, open: boolean): void {
    for (const opener of opening.openers ?? [])
        opener.setAttribute("aria-expanded", open ? "true" : "false");

    if (!opening.namedBy)
        return;

    const part = opening.namedPart ?? opening.popup;

    if (open) {
        nameByOpener(part, opening.namedBy, opening.owner);
        watchName(part, opening.namedBy, opening.owner);
    }
    else {
        unwatchName(part);
    }
}

/**
 * Names a panel by what opened it where it has no name of its own: the opener's own labelling, or the opener, whose `aria-label` or
 * words then name the panel as they change — or, opened from a field, the field's caption words, kept in a hidden caption in `home`.
 * An author's name wins, and one written here goes once the author's arrives.
 */
export function nameByOpener(popup: HTMLElement, opener: HTMLElement, home: HTMLElement): void {
    const ours = popup.hasAttribute(NamedByOpenerAttribute);

    if (popup.hasAttribute("aria-label") || (!ours && popup.hasAttribute("aria-labelledby"))) {
        if (ours)
            unname(popup);

        return;
    }

    const labelledBy = isFormControl(opener) ? captionIdsOf(opener, home) : opener.getAttribute("aria-labelledby") ?? ensureElementId(opener, PopupOpenerIdPrefix);

    if (labelledBy === null) {
        if (ours)
            unname(popup);

        return;
    }

    // A labelling is not followed through a second one: an opener labelled so lends its own ids, not itself.
    popup.setAttribute("aria-labelledby", labelledBy);
    popup.setAttribute(NamedByOpenerAttribute, "");
}

function unname(popup: HTMLElement): void {
    popup.removeAttribute("aria-labelledby");
    popup.removeAttribute(NamedByOpenerAttribute);
}

const FormControlRoles: ReadonlySet<string> = new Set(["combobox", "textbox", "searchbox", "spinbutton", "slider", "listbox"]);
const NotFormControlInputTypes: ReadonlySet<string> = new Set(["button", "submit", "reset", "image", "checkbox", "radio"]);

/**
 * Whether the opener is a form control: one a name reaching it through `aria-labelledby` reads the value of — a select's chosen
 * option, a search's term or placeholder — rather than its `aria-label`, as accessible-name computation reads an embedded control.
 */
function isFormControl(opener: HTMLElement): boolean {
    const role = opener.getAttribute("role");

    if (role !== null)
        return FormControlRoles.has(role);

    const tag = opener.localName;

    return tag === "select" || tag === "textarea" || (tag === "input" && !NotFormControlInputTypes.has((opener.getAttribute("type") ?? "text").toLowerCase()));
}

/**
 * The ids of the words a field's caption is: its `aria-labelledby` (but itself), its `<label>`s, else a hidden caption in `home`
 * holding its `aria-label` or `title` as they stand at this opening; null where nothing names the field.
 */
function captionIdsOf(field: HTMLElement, home: HTMLElement): string | null {
    const labelledBy = (field.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(id => id.length > 0 && id !== field.id);
    const labels = "labels" in field ? (field as HTMLInputElement).labels : null;

    if (labelledBy.length === 0 && labels !== null) {
        for (const label of labels)
            labelledBy.push(ensureElementId(label, PopupCaptionIdPrefix));
    }

    if (labelledBy.length > 0)
        return labelledBy.join(" ");

    const words = (field.getAttribute("aria-label") ?? field.getAttribute("title") ?? "").trim();
    let caption: HTMLElement | null = null;

    for (const child of home.children) {
        if (child.hasAttribute(PopupCaptionAttribute))
            caption = child as HTMLElement;
    }

    if (words.length === 0) {
        caption?.remove();
        return null;
    }

    if (caption === null) {
        caption = document.createElement("span");
        caption.setAttribute(PopupCaptionAttribute, "");
        caption.hidden = true;
        home.append(caption);
    }

    caption.textContent = words;

    return ensureElementId(caption, PopupCaptionIdPrefix);
}

// The open popups named by their opener, each with it: an `aria-label` pushed on one while it is open (a flyout's `AccessibleName`)
// names it at once, rather than standing under the opener's `aria-labelledby`, which outranks it, until the next opening.
const namedOpen = new Map<HTMLElement, { readonly opener: HTMLElement; readonly home: HTMLElement }>();
const NameFilter: MutationObserverInit = { attributes: true, attributeFilter: ["aria-label"] };
let nameWatch: MutationObserver | null = null;

function watchName(part: HTMLElement, opener: HTMLElement, home: HTMLElement): void {
    namedOpen.set(part, { opener, home });

    if (typeof MutationObserver !== "function")
        return;

    withoutRuntimeCleanup(() => {
        nameWatch ??= new MutationObserver(records => renameChanged(records));
        nameWatch.observe(part, NameFilter);
    });
}

function renameChanged(records: readonly MutationRecord[]): void {
    for (const record of records) {
        const part = record.target as HTMLElement;
        const naming = namedOpen.get(part);

        if (naming !== undefined)
            nameByOpener(part, naming.opener, naming.home);
    }
}

/** Stops following a closed popup's name; an observer cannot drop one target, so the rest are observed again. */
function unwatchName(part: HTMLElement): void {
    if (!namedOpen.delete(part) || nameWatch === null)
        return;

    nameWatch.disconnect();

    if (namedOpen.size === 0) {
        nameWatch = null;
        return;
    }

    for (const each of namedOpen.keys())
        nameWatch.observe(each, NameFilter);
}

// The pointer in an open popup marks every element from it up to its owner, as `:hover` holds on each of them: `@ui-button-live` keeps
// an owner quiet while the pointer is in its list — a split button's, the language switcher's — with no `:has()` re-checked on every
// move over any list. Only up to the owner: a descendant rule re-styles all a marked element holds, up to the region the page's whole
// section; a clickable surface around the owner keeps quiet by its own mark (surface-press-engine.ts).
const opened = new Map<HTMLElement, HTMLElement>();
const pointerIn = new Set<HTMLElement>();
const tracked = new WeakSet<HTMLElement>();
let hoverMarked: readonly Element[] = [];

function trackPointerIn(opening: OwnedPopupOpening): void {
    const { popup } = opening;

    opened.set(popup, opening.owner);

    if (tracked.has(popup))
        return;

    tracked.add(popup);
    withoutRuntimeCleanup(() => {
        popup.addEventListener("pointerenter", () => {
            if (opened.has(popup)) {
                pointerIn.add(popup);
                markPointerIn();
            }
        });
        popup.addEventListener("pointerleave", () => {
            if (pointerIn.delete(popup))
                markPointerIn();
        });
    });
}

function untrackPointerIn(popup: HTMLElement): void {
    opened.delete(popup);

    if (pointerIn.delete(popup))
        markPointerIn();
}

/** Marks the elements from each popup the pointer is in up to its owner, and takes the mark off the rest. */
function markPointerIn(): void {
    const marked = new Set<Element>();

    for (const popup of pointerIn) {
        const owner = opened.get(popup);

        // A popup hung outside its owner (the strip's list, at the body's end) has nothing of the owner's the pointer is in.
        if (owner === undefined || !owner.contains(popup))
            continue;

        for (let current = popup.parentElement; current !== null; current = current.parentElement) {
            marked.add(current);

            if (current === owner)
                break;
        }
    }

    for (const element of hoverMarked) {
        if (!marked.has(element))
            element.removeAttribute(PopupHoverAttribute);
    }

    for (const element of marked) {
        if (!element.hasAttribute(PopupHoverAttribute))
            element.setAttribute(PopupHoverAttribute, "");
    }

    hoverMarked = [...marked];
}
