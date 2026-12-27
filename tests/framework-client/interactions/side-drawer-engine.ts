// A side as a drawer below the width its view names (UIViewOptions.SideDrawers): opened by its header button, or a button of the
// page's own (ButtonComponent.OpensDrawer); put away by a press outside, Escape, a link or a menu entry taken inside it, the fold switch
// lying where that button was, or the screen crossing a breakpoint that stands its side in its column. Open over its backdrop, the
// drawer is a modal dialog: a focus holder, as a dialog's surface is, Tab kept inside it, and Escape closing it at once, from a field
// in it too, once no popup is open.
// A side the view leaves modeless (UIViewOptions.LeftDrawerModal) opens over the page as it is, which keeps working beside it, and
// Escape puts it away only from inside it. A pin (MenuComponent.DrawerPin, ButtonComponent.PinsDrawer) stands a side in its column
// from the extra-large breakpoint up, kept in the browser under the first authored id in the side, written on the root as the
// parser reaches that id (`boot.ts`), and restored here across soft navigation where `boot.ts` does not run again.

import { BottomBarAttribute, CollapsedAttribute, CollapseToggleAttribute, CollapsibleBarClass, CollapsibleClass, ComponentNameAttribute, ComponentSelector, cssAttributeValue, DrawerBackdropAttribute, DrawerModelessAttribute, DrawerMovingAttribute, DrawerOpenAttribute, DrawerPinAttribute, DrawerSwitchAttribute, DrawerSwitchRowAttribute, DrawerTemplateAttribute, DrawerToggleAttribute, FocusHolderAttribute, MenuItemClass, MenuPopupSelector, pinnedAttribute, RegionAttribute, RootAttribute, SideLeftClass, SideRightClass, SliderClass, SplittingAttribute, ValueKindAttribute } from "../addressing/dom-attributes.ts";
import { markPending } from "../events/pending-mark.ts";
import { DeferredCssFeedbackDelayMilliseconds, hasPendingDeferredStylesheets, mountDeferredSurface, prefetchDeferredStylesheets } from "./deferred-surface.ts";
import { observeComponents } from "./dom-mutations.ts";
import { isInSight } from "./element-visibility.ts";
import { escapeIsClaimed } from "./field-escape.ts";
import { isComposing } from "./keyboard-shortcut.ts";
import { choosesMenuEntry } from "./menu-group-engine.ts";
import { isBehindModal } from "./open-dialogs.ts";
import { syncLiftedPopups } from "./anchored-popup.ts";
import { BackRankDrawer, pushBackLayer } from "./back-watcher.ts";
import { hasOpenPopups } from "./popup-dismissal.ts";
import { swipeCloses } from "./sheet-swipe.ts";
import { clearSurfaceLoading } from "./surface-loading.ts";
import { followSwipe } from "./swipe-follow.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { afterTransitions, motion } from "../rendering/motion.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { onTierChange } from "../rendering/responsive-tier.ts";
import { DrawerBreakpointTiers, isBottomBarSide, sideIsDrawer } from "../rendering/side-drawer-width.ts";
import { ClientStore } from "../state/client-store.ts";
import { PressedKind } from "./toggle-button-engine.ts";
import { focusAsLastInput, isPointerLast, moveFocusInto, restoreFocusTo, trapTab } from "./popup-focus.ts";

const RootSelector = `[${RootAttribute}]`;
const LinkSelector = "a[href]";
const LeftSide = "left-side";
const RightSide = "right-side";
const Sides: readonly string[] = [LeftSide, RightSide];
const PinnedSlot = "pinned";
const drawerEngines = new WeakMap<ParentNode, SideDrawerEngine>();

/** Closes any open side drawer under `root` immediately without moving focus, e.g. when starting soft navigation. */
export function closeOpenDrawers(root: ParentNode): void {
    drawerEngines.get(root)?.closeAllWithoutRefocus();
}

/** Resolves once any side drawer currently sliding shut under `root` finishes its exit transition (or immediately if none is closing). */
export function waitForClosingDrawersAsync(root: ParentNode, signal?: AbortSignal): Promise<void> {
    return drawerEngines.get(root)?.waitForClosingAsync(signal) ?? Promise.resolve();
}

export type SideDrawerEngineOptions = {
    readonly root?: ParentNode;
    readonly onMount?: (surface: HTMLElement) => void;
};

export class SideDrawerEngine {
    private readonly root: ParentNode;
    private readonly onMount: ((surface: HTMLElement) => void) | undefined;

    // The drawers held while open — a modal one as a focus holder — each with whether its tab index and its name were this engine's to
    // add and the role it had.
    private readonly holders = new Map<HTMLElement, { readonly modal: boolean; readonly addsTabIndex: boolean; readonly addsName: boolean; readonly role: string | null }>();

    // The button that opened each shell's drawer, which the keyboard goes back to: a side may have more than one.
    private readonly openers = new WeakMap<HTMLElement, HTMLElement>();
    private readonly gestures = new WeakMap<HTMLElement, () => void>();
    private readonly awaitingCss = new Map<HTMLElement, { readonly side: string; readonly cancel: () => void }>();

    // The name each open drawer's own switch had before it was called what it does there, given back as the drawer is put away.
    private readonly switchNames = new Map<HTMLElement, string | null>();
    private switchPlaces = new WeakMap<HTMLElement, {
        readonly left: number;
        readonly top: number;
        readonly width: number;
        readonly height: number;
        readonly drawerLeft: number;
        readonly drawerWidth: number;
        readonly drawerHeight: number;
    }>();
    private readonly restored = new WeakSet<Element>();
    private readonly movingGenerations = new WeakMap<HTMLElement, number>();
    private readonly closingSlides = new Map<HTMLElement, { readonly promise: Promise<void>; readonly finish: () => void }>();

    private readonly store = new ClientStore();

    public constructor(options: SideDrawerEngineOptions = {}) {
        this.root = options.root ?? document;
        this.onMount = options.onMount;
        drawerEngines.set(this.root, this);

        listen(this.root, "click", domEvent => this.handleClick(domEvent));
        // Capturing, ahead of the field keys' leave: a drawer closes on the first Escape, as a dialog does.
        listen(this.root, "keydown", domEvent => this.handleKeydown(domEvent as KeyboardEvent), true);
        listen(this.root, "pointerenter", domEvent => this.prefetchToggle(domEvent), true);
        listen(this.root, "focusin", domEvent => this.prefetchToggle(domEvent), true);

        // Across a breakpoint a side may stand in its column again: a drawer left open would hold the page under its backdrop.
        onTierChange(() => this.refit(), DrawerBreakpointTiers);

        for (const shell of shellsOf(this.root))
            this.restorePins(shell);

        // Soft navigation or late side/pin swaps may insert the shell or drawer after startup without firing boot.ts.
        observeComponents(this.root, RootSelector, { childList: true, addedOnly: true, relevant: addsSideOrPin }, shells => {
            for (const shell of shells)
                this.restorePins(shell);
        });
    }

    /** Restores stored drawer pins onto `shell` (needed after soft navigation where `<head>` boot patches do not re-run) and syncs pin buttons. */
    private restorePins(shell: HTMLElement): void {
        for (const side of Sides) {
            const drawer = drawerOf(shell, side);

            if (drawer === null || isBottomBarSide(shell, side))
                continue;

            const owner = ownerOf(drawer);

            if (owner === null || this.restored.has(owner))
                continue;

            this.restored.add(owner);

            if (this.store.read(owner, PinnedSlot) === "true")
                shell.setAttribute(pinnedAttribute(side), "");

            if (!sideIsDrawer(shell, side))
                this.ensureMounted(shell, drawer);
        }

        markPins(shell);
    }

    private ensureMounted(shell: HTMLElement, drawer: HTMLElement, onReady?: () => void): void {
        const mounted = mountDeferredSurface(drawer, this.root, () => {
            this.onMount?.(drawer);
            markPins(shell);
            onReady?.();
        });

        if (mounted)
            markPins(shell);
        else
            onReady?.();
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const toggle = domEvent.target.closest<HTMLElement>(`[${DrawerToggleAttribute}]`);

        if (toggle !== null) {
            const shell = toggle.closest<HTMLElement>(RootSelector);
            const side = toggle.getAttribute(DrawerToggleAttribute);

            if (shell !== null && side !== null)
                this.toggle(shell, side, toggle);

            return;
        }

        const pin = domEvent.target.closest<HTMLElement>(`[${DrawerPinAttribute}]`);

        if (pin !== null) {
            const shell = pin.closest<HTMLElement>(RootSelector);
            const side = pin.getAttribute(DrawerPinAttribute);

            if (shell !== null && side !== null)
                this.pin(shell, side, !shell.hasAttribute(pinnedAttribute(side)), pin);

            return;
        }

        if (domEvent.target.closest(`[${DrawerBackdropAttribute}]`) !== null) {
            this.closeAll();
            return;
        }

        // A switch that just unfolded its panel (collapsible-engine.ts, prevented) reads as an open one by now: that press was the fold's.
        const fold = domEvent.target.closest(`[${CollapseToggleAttribute}]`);

        if (fold !== null && !domEvent.defaultPrevented && isDrawerFoldSwitch(fold)) {
            this.closeAll();
            return;
        }

        // A link taken inside an open drawer leaves the page it opened over, and a menu entry pressed there has done what the drawer was
        // opened for: the page goes on with it put away.
        const taken = domEvent.target.closest<HTMLElement>(`${LinkSelector}, .${MenuItemClass}`);
        const drawer = taken?.closest<HTMLElement>(`[${RegionAttribute}]`);
        const shell = drawer?.parentElement ?? null;

        if (taken !== null && drawer !== null && drawer !== undefined && shell?.getAttribute(DrawerOpenAttribute) === drawer.getAttribute(RegionAttribute) && closesDrawer(taken))
            this.close(shell);
    }

    private handleKeydown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || isComposing(domEvent))
            return;

        if (domEvent.key === "Tab") {
            this.trapTab(domEvent);
            return;
        }

        // A popup open in the drawer or over it, or an action bar there, takes the first Escape, as a dialog leaves it to one.
        if (domEvent.key !== "Escape" || escapeIsClaimed(domEvent) || hasOpenPopups(domEvent.target))
            return;

        let closed = false;

        // A modeless drawer leaves the keys of the page beside it alone: only an Escape from inside puts it away.
        for (const { shell, drawer, modal } of this.openDrawers()) {
            if (!modal && !drawer.contains(document.activeElement))
                continue;

            this.close(shell);
            closed = true;
        }

        if (closed)
            domEvent.preventDefault();
    }

    /** Tab stays in an open modal drawer, round from its last stop to its first, as in a modal dialog; a modeless one lets it go on. */
    private trapTab(domEvent: KeyboardEvent): void {
        for (const { drawer, modal } of this.openDrawers()) {
            if (modal)
                trapTab(drawer, domEvent);
        }
    }

    /** The drawers open now that the keyboard can reach: not one a modal dialog opened from it stands over, whose keys are the dialog's. */
    private openDrawers(): { readonly shell: HTMLElement; readonly drawer: HTMLElement; readonly modal: boolean }[] {
        const drawers: { readonly shell: HTMLElement; readonly drawer: HTMLElement; readonly modal: boolean }[] = [];

        for (const shell of document.querySelectorAll<HTMLElement>(`${RootSelector}[${DrawerOpenAttribute}]`)) {
            const side = shell.getAttribute(DrawerOpenAttribute) ?? "";
            const drawer = drawerOf(shell, side);

            if (drawer !== null && !isBehindModal(drawer))
                drawers.push({ shell, drawer, modal: isModal(shell, side) });
        }

        return drawers;
    }

    /**
     * Puts away each open drawer whose side a breakpoint stood in its column again, and stands the switch of one still a drawer over
     * its opener again, which the new width may have moved.
     */
    private refit(): void {
        this.switchPlaces = new WeakMap();

        for (const shell of shellsOf(this.root)) {
            for (const side of Sides) {
                const drawer = drawerOf(shell, side);

                if (drawer !== null && !sideIsDrawer(shell, side))
                    this.ensureMounted(shell, drawer);
            }
        }

        for (const shell of document.querySelectorAll<HTMLElement>(`${RootSelector}[${DrawerOpenAttribute}]`)) {
            const side = shell.getAttribute(DrawerOpenAttribute) ?? "";
            const drawer = drawerOf(shell, side);
            const opener = this.openers.get(shell);

            if (drawer === null || !sideIsDrawer(shell, side)) {
                this.close(shell);
            }
            else if (opener?.isConnected === true) {
                const fold = candidateDrawerSwitch(drawer, side);

                if (fold !== null && isInSight(fold))
                    this.placeSwitch(drawer, opener, fold);
            }
        }
    }

    private toggle(shell: HTMLElement, side: string, opener: HTMLElement): void {
        if (this.awaitingCss.get(shell)?.side === side) {
            this.cancelAwaitingCss(shell);
            return;
        }

        this.cancelAwaitingCss(shell);

        if (shell.getAttribute(DrawerOpenAttribute) === side) {
            this.close(shell);
            return;
        }

        const drawer = drawerOf(shell, side);

        // A page's own button naming a side that is no drawer — none, the phone's bottom bar, or one standing in its column at this
        // width — opens nothing.
        if (drawer === null || drawer.hasAttribute(BottomBarAttribute) || !sideIsDrawer(shell, side))
            return;

        if (hasPendingDeferredStylesheets(drawer, this.root)) {
            const cancel = markPending(opener, DeferredCssFeedbackDelayMilliseconds);

            this.awaitingCss.set(shell, { side, cancel });
            this.ensureMounted(shell, drawer, () => {
                if (this.awaitingCss.get(shell)?.side !== side)
                    return;

                this.cancelAwaitingCss(shell);

                if (drawer.isConnected && !drawer.hasAttribute(BottomBarAttribute) && sideIsDrawer(shell, side))
                    this.openDrawerNow(shell, side, drawer, opener);
            });
            return;
        }

        this.ensureMounted(shell, drawer);
        this.openDrawerNow(shell, side, drawer, opener);
    }

    private openDrawerNow(shell: HTMLElement, side: string, drawer: HTMLElement, opener: HTMLElement): void {
        // One drawer open at a time: the other side's is put away first, its holder's marks and its switch's name given back.
        if (shell.hasAttribute(DrawerOpenAttribute))
            this.close(shell);

        const fold = candidateDrawerSwitch(drawer, side);
        const foldVisible = fold !== null && isFoldInSightBeforeOpen(fold, drawer);
        const openerBox = !foldVisible ? undefined : opener.getBoundingClientRect();
        const drawerBox = !foldVisible ? undefined : { offsetLeft: drawer.offsetLeft, clientWidth: drawer.clientWidth, clientHeight: drawer.clientHeight };
        const modal = isModal(shell, side);
        const active = document.activeElement;
        const pressed = isPointerLast();

        // Measured and placed before mutating `data-ui-drawer-open`, avoiding a synchronous double-reflow after opening the drawer.
        if (fold !== null && foldVisible)
            this.placeSwitch(drawer, opener, fold, openerBox, drawerBox);

        // All open-state attributes land in one batch before `settleMoving` (`getAnimations`) and `focusInto` (`focus`) flush styles.
        this.finishClosingSlide(drawer);
        const moving = this.beginMoving(drawer);
        this.openers.set(shell, opener);
        this.hold(drawer, side, modal);
        shell.setAttribute(DrawerOpenAttribute, side);
        this.markToggles(shell);
        this.armDrawerGestures(shell, drawer, side);
        syncLiftedPopups();
        this.settleMoving(drawer, moving);

        // Into the drawer, not behind the backdrop; a single next-frame fallback covers a drawer whose visibility transitions in.
        // A press gives it to the drawer itself: a field of it focused at once would raise a phone's on-screen keyboard unasked.
        this.focusInto(shell, side, drawer, active, pressed);

        // Raised as the drawer opens so client interactions apply on the first frame and OnDrawerOpen runs alongside the slide-in.
        this.announceOpen(drawer);
    }

    /**
     * Makes an open drawer focusable, as a press gives it the keyboard, and a modal one a modal dialog — over its backdrop the page
     * behind is out of reach — and a focus holder: a field in it let go by Enter or Escape hands it the keyboard, not the page's body.
     */
    private hold(drawer: HTMLElement, side: string, modal: boolean): void {
        if (this.holders.has(drawer) || drawer.hasAttribute(FocusHolderAttribute))
            return;

        const addsTabIndex = !drawer.hasAttribute("tabindex");
        // A dialog is named; a side named by its page keeps that name, one with none is called the side it is, as the server calls it.
        const addsName = modal && !drawer.hasAttribute("aria-label") && !drawer.hasAttribute("aria-labelledby");

        this.holders.set(drawer, { modal, addsTabIndex, addsName, role: drawer.getAttribute("role") });

        if (addsTabIndex)
            drawer.tabIndex = -1;

        if (!modal)
            return;

        drawer.setAttribute(FocusHolderAttribute, "");
        drawer.setAttribute("role", "dialog");
        drawer.setAttribute("aria-modal", "true");

        if (addsName)
            drawer.setAttribute("aria-label", clientStrings.text(side === RightSide ? "ui.side.right" : "ui.side.left"));
    }

    /**
     * Stands the drawer's own switch where the button that opened it is, in that button's size, and calls it what it does there: the
     * drawer opens and goes away under one button that stays put. The place is custom properties the drawer's rules read
     * (side-drawers.less), so the switch keeps it while the drawer slides away and a side standing in its column again leaves it unread.
     */
    private placeSwitch(drawer: HTMLElement, opener: HTMLElement, fold: HTMLElement, openerBox?: DOMRect, drawerBox?: { readonly offsetLeft: number; readonly clientWidth: number; readonly clientHeight: number }): void {
        const target = openerBox ?? opener.getBoundingClientRect();

        if (!this.switchNames.has(fold))
            this.switchNames.set(fold, fold.getAttribute("aria-label"));

        fold.setAttribute("aria-label", clientStrings.text("ui.side.close"));

        const row = fold.parentElement?.classList.contains(CollapsibleBarClass) === true ? fold.parentElement : fold;

        // A button out of sight — a collapsed header's — leaves the switch where the side's own padding puts it.
        if (target.width === 0 || target.height === 0) {
            this.switchPlaces.delete(fold);
            fold.removeAttribute(DrawerSwitchAttribute);
            row.removeAttribute(DrawerSwitchRowAttribute);
            return;
        }

        const drawerLeft = drawerBox?.offsetLeft ?? drawer.offsetLeft;
        const drawerWidth = drawerBox?.clientWidth ?? drawer.clientWidth;
        const drawerHeight = drawerBox?.clientHeight ?? drawer.clientHeight;
        const previous = this.switchPlaces.get(fold);

        if (previous !== undefined
            && fold.hasAttribute(DrawerSwitchAttribute)
            && row.hasAttribute(DrawerSwitchRowAttribute)
            && previous.left === target.left
            && previous.top === target.top
            && previous.width === target.width
            && previous.height === target.height
            && previous.drawerLeft === drawerLeft
            && previous.drawerWidth === drawerWidth
            && previous.drawerHeight === drawerHeight)
            return;

        const sameSize = fold.hasAttribute(DrawerSwitchAttribute)
            && fold.style.getPropertyValue("--ui-drawer-switch-width") === `${target.width}px`
            && fold.style.getPropertyValue("--ui-drawer-switch-height") === `${target.height}px`;

        if (!sameSize) {
            fold.style.setProperty("--ui-drawer-switch-width", `${target.width}px`);
            fold.style.setProperty("--ui-drawer-switch-height", `${target.height}px`);
        }

        fold.style.setProperty("--ui-drawer-switch-x", "0px");
        row.style.setProperty("--ui-drawer-switch-y", "0px");
        fold.setAttribute(DrawerSwitchAttribute, "");
        row.setAttribute(DrawerSwitchRowAttribute, "");

        // Measured in its new size, against the drawer's own box: the drawer is still off its edge by a transform, which its offset
        // leaves out, and slides only across. An opener beyond that box — lower on the page, across the screen — leaves the switch at
        // the box's nearest edge rather than out of the drawer or its content pushed down after it.
        const box = fold.getBoundingClientRect();
        const frame = drawer.getBoundingClientRect();
        const left = within(target.left - drawerLeft, drawerWidth - box.width);
        const top = within(target.top - frame.top, drawerHeight - box.height);

        fold.style.setProperty("--ui-drawer-switch-x", `${left - (box.left - frame.left)}px`);
        row.style.setProperty("--ui-drawer-switch-y", `${top - (box.top - frame.top)}px`);
        this.switchPlaces.set(fold, {
            left: target.left,
            top: target.top,
            width: target.width,
            height: target.height,
            drawerLeft,
            drawerWidth,
            drawerHeight
        });
    }

    private focusInto(shell: HTMLElement, side: string, drawer: HTMLElement, from: Element | null, pressed: boolean, retried = false): void {
        if (shell.getAttribute(DrawerOpenAttribute) !== side || document.activeElement !== from || drawer.contains(from))
            return;

        moveFocusInto(drawer, pressed ? drawer : null);

        if (!retried && document.activeElement === from)
            requestAnimationFrame(() => this.focusInto(shell, side, drawer, from, pressed, true));
    }

    private announceOpen(drawer: HTMLElement): void {
        drawer.querySelector<HTMLElement>(ComponentSelector)?.dispatchEvent(new Event("open", { bubbles: true }));
    }

    /**
     * Pins a side or unpins it: pinned, it stands in its column from the extra-large breakpoint up — put away first, as a drawer, if open —
     * and the pin is kept under the first authored id in the side (its root, or a menu in plain boxes), written on the next page's root
     * as the parser reaches that id. A pin pressed inside the side keeps the keyboard there as it stands in its column; unpinned, the side is
     * a drawer put away, and the keyboard goes to the button that opens it. A bottom bar takes no pin: it stands as a bar whatever is
     * pinned.
     */
    private pin(shell: HTMLElement, side: string, pinned: boolean, pin: HTMLElement): void {
        const drawer = drawerOf(shell, side);

        if (drawer === null || isBottomBarSide(shell, side))
            return;

        const inside = drawer.contains(pin);

        if (pinned && shell.getAttribute(DrawerOpenAttribute) === side)
            this.close(shell, !inside);

        shell.toggleAttribute(pinnedAttribute(side), pinned);

        if (pinned && !sideIsDrawer(shell, side))
            this.ensureMounted(shell, drawer);

        markPins(shell);

        if (!pinned && inside && drawer.contains(document.activeElement)) {
            const toggle = this.returnTarget(shell, side);

            if (toggle !== null)
                focusAsLastInput(toggle);
        }

        const owner = ownerOf(drawer);

        if (owner !== null)
            this.store.write(owner, PinnedSlot, pinned ? "true" : null, pinned ? { root: true, attributes: { [pinnedAttribute(side)]: "" } } : null);
    }

    public closeAllWithoutRefocus(): void {
        for (const shell of document.querySelectorAll<HTMLElement>(`${RootSelector}[${DrawerOpenAttribute}]`))
            this.close(shell, false);
    }

    public waitForClosingAsync(signal?: AbortSignal): Promise<void> {
        if (this.closingSlides.size === 0 || signal?.aborted === true)
            return Promise.resolve();

        const pending = Promise.all([...this.closingSlides.values()].map(entry => entry.promise)).then(() => undefined);

        if (signal === undefined)
            return pending;

        return new Promise<void>(resolve => {
            const onAbort = (): void => resolve();

            signal.addEventListener("abort", onAbort, { once: true });
            void pending.finally(() => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            });
        });
    }

    private closeAll(): void {
        for (const shell of document.querySelectorAll<HTMLElement>(`${RootSelector}[${DrawerOpenAttribute}]`))
            this.close(shell);
    }

    /** Puts a shell's open drawer away, and the keyboard back on its button unless `refocus` is off: a pin keeps it where it is. */
    private close(shell: HTMLElement, refocus = true): void {
        this.cancelAwaitingCss(shell);
        const side = shell.getAttribute(DrawerOpenAttribute);
        const drawer = side === null ? null : drawerOf(shell, side);
        const active = document.activeElement;
        const fromInside = drawer !== null && active !== null && drawer.contains(active);
        const shouldRefocus = side !== null && refocus && (active === null || active === document.body || fromInside);
        const toggle = shouldRefocus && side !== null ? this.returnTarget(shell, side) : null;
        const deferTabIndex = toggle !== null && fromInside && drawer !== null && active === drawer && this.holders.get(drawer)?.addsTabIndex === true;

        // Batch all close attribute writes before `settleMoving` (`getAnimations`) and `focus` flush styles once.
        const moving = this.beginMoving(drawer);
        shell.removeAttribute(DrawerOpenAttribute);
        this.markToggles(shell);

        if (side === null) {
            this.settleMoving(drawer, moving);
            return;
        }

        this.release(drawer, deferTabIndex);
        this.renameSwitch(drawer);
        this.gestures.get(shell)?.();
        this.gestures.delete(shell);
        syncLiftedPopups();
        this.settleMoving(drawer, moving, true);

        // Back to its button: not inside a drawer out of sight, nor on the body after a press on the backdrop, which takes no focus.
        if (toggle !== null) {
            // From inside the drawer as any popup gives it back, a pointer's opening's as the pointer's; from the body, plainly.
            if (fromInside && drawer !== null)
                restoreFocusTo(toggle, drawer);
            else
                focusAsLastInput(toggle);
        }

        if (deferTabIndex && drawer !== null)
            drawer.removeAttribute("tabindex");
    }

    /** Stamps `data-ui-drawer-moving` before `data-ui-drawer-open` changes so descendant root `visibility` transitions stay zeroed. */
    private beginMoving(drawer: HTMLElement | null): number {
        if (drawer === null)
            return 0;

        const generation = (this.movingGenerations.get(drawer) ?? 0) + 1;

        this.movingGenerations.set(drawer, generation);
        drawer.setAttribute(DrawerMovingAttribute, "");

        return generation;
    }

    /** Schedules clearing `data-ui-drawer-moving` after `data-ui-drawer-open` has started the drawer's `transform` transition. */
    private settleMoving(drawer: HTMLElement | null, generation: number, closing = false): void {
        if (drawer === null)
            return;

        this.finishClosingSlide(drawer);

        let finishSlide: (() => void) | undefined;

        if (closing) {
            let resolveSlide!: () => void;
            const promise = new Promise<void>(resolve => {
                resolveSlide = resolve;
            });
            const entry = {
                promise,
                finish: (): void => {
                    if (this.closingSlides.get(drawer) === entry)
                        this.closingSlides.delete(drawer);

                    resolveSlide();
                }
            };

            this.closingSlides.set(drawer, entry);
            finishSlide = entry.finish;
        }

        afterTransitions(drawer, motion.normal * 2, () => {
            finishSlide?.();

            if (this.movingGenerations.get(drawer) === generation)
                drawer.removeAttribute(DrawerMovingAttribute);
        });
    }

    private finishClosingSlide(drawer: HTMLElement): void {
        this.closingSlides.get(drawer)?.finish();
    }

    private armDrawerGestures(shell: HTMLElement, drawer: HTMLElement, side: string): void {
        this.gestures.get(shell)?.();

        const direction: 1 | -1 = side === RightSide ? 1 : -1;
        const detachBack = pushBackLayer(BackRankDrawer, () => this.close(shell), {
            element: drawer,
            canAct: () => !isBehindModal(drawer)
        });
        const detachSwipe = followSwipe(drawer, {
            axis: "x",
            oneWay: true,
            direction,
            holdsTouch: true,
            begins: domEvent => domEvent.pointerType === "touch" && !keepsHorizontalTouch(domEvent.target, drawer, direction),
            start: domEvent => {
                drawer.style.setProperty("transition", "none");
                captureDrawer(drawer, domEvent.pointerId);
            },
            follow: offset => drawer.style.setProperty("transform", `translateX(${offset}px)`),
            end: (offset, speed, letGo) => {
                const width = letGo ? Math.max(1, drawer.getBoundingClientRect().width) : 1;

                clearInlineDrawerMotion(drawer);

                if (letGo && swipeCloses(Math.abs(offset), width, speed))
                    this.close(shell);
            }
        });

        this.gestures.set(shell, () => {
            detachSwipe();
            detachBack();
            clearInlineDrawerMotion(drawer);
        });
    }

    /** The button the drawer opened from, or failing that the side's first one in sight: not one a collapsed header holds. */
    private returnTarget(shell: HTMLElement, side: string): HTMLElement | null {
        const opener = this.openers.get(shell);

        this.openers.delete(shell);

        if (opener?.isConnected === true && opener.getAttribute(DrawerToggleAttribute) === side && isInSight(opener))
            return opener;

        const toggles = [...shell.querySelectorAll<HTMLElement>(`[${DrawerToggleAttribute}="${cssAttributeValue(side)}"]`)];

        return toggles.find(toggle => isInSight(toggle)) ?? toggles[0] ?? null;
    }

    private markToggles(shell: HTMLElement): void {
        const open = shell.getAttribute(DrawerOpenAttribute);

        for (const toggle of shell.querySelectorAll<HTMLElement>(`[${DrawerToggleAttribute}]`)) {
            const expanded = String(toggle.getAttribute(DrawerToggleAttribute) === open);

            if (toggle.getAttribute("aria-expanded") !== expanded)
                toggle.setAttribute("aria-expanded", expanded);
        }
    }

    /** Takes the holder's marks off a drawer put away: a side standing in its column again is no layer, and its landmark again. */
    private release(drawer: HTMLElement | null, deferTabIndex = false): void {
        clearSurfaceLoading(drawer);
        const held = drawer === null ? undefined : this.holders.get(drawer);

        if (drawer === null || held === undefined)
            return;

        this.holders.delete(drawer);

        if (held.addsTabIndex && !deferTabIndex)
            drawer.removeAttribute("tabindex");

        if (!held.modal)
            return;

        drawer.removeAttribute(FocusHolderAttribute);
        drawer.removeAttribute("aria-modal");

        if (held.role === null)
            drawer.removeAttribute("role");
        else
            drawer.setAttribute("role", held.role);

        if (held.addsName)
            drawer.removeAttribute("aria-label");
    }

    private cancelAwaitingCss(shell: HTMLElement): void {
        const waiting = this.awaitingCss.get(shell);

        if (waiting !== undefined) {
            this.awaitingCss.delete(shell);
            waiting.cancel();
        }
    }

    private prefetchToggle(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const toggle = domEvent.target.closest<HTMLElement>(`[${DrawerToggleAttribute}]`);
        const shell = toggle?.closest<HTMLElement>(RootSelector) ?? null;
        const side = toggle?.getAttribute(DrawerToggleAttribute) ?? null;

        if (shell !== null && side !== null)
            prefetchDeferredStylesheets(drawerOf(shell, side), this.root);
    }

    /** Gives a drawer put away its switch's own name back: in its column the switch folds the side again. It keeps its place, unread there. */
    private renameSwitch(drawer: HTMLElement | null): void {
        for (const [fold, name] of this.switchNames) {
            if (drawer?.contains(fold) !== true && fold.isConnected)
                continue;

            this.switchNames.delete(fold);

            if (name === null)
                fold.removeAttribute("aria-label");
            else
                fold.setAttribute("aria-label", name);
        }
    }
}

/**
 * The switch of the panel an open drawer starts with, hung on its edge, which puts the drawer away (`isDrawerFoldSwitch`); none where
 * no such panel heads the side — one further down lies nowhere near the button that opened the drawer.
 */
function candidateDrawerSwitch(drawer: HTMLElement, side: string): HTMLElement | null {
    const edgeClass = side === RightSide ? SideRightClass : SideLeftClass;

    for (const fold of drawer.querySelectorAll<HTMLElement>(`[${CollapseToggleAttribute}]`)) {
        const panel = fold.closest(`.${CollapsibleClass}`);

        if (panel !== null && !panel.hasAttribute(CollapsedAttribute) && panel.classList.contains(edgeClass) && headsDrawer(panel, drawer))
            return fold;
    }

    return null;
}

/**
 * Checks whether a drawer's candidate fold switch is laid out and visible before setting `data-ui-drawer-open`, reading clean styles while
 * ignoring the closed drawer's own inherited `visibility: hidden` (`Visibility = Hidden` tiers also set `opacity: 0`, caught by `opacityProperty`).
 */
function isFoldInSightBeforeOpen(fold: HTMLElement, drawer: HTMLElement): boolean {
    let laidOut = false;

    for (let current: Element | null = fold; current !== null; current = current.parentElement) {
        if (current.checkVisibility({ opacityProperty: true })) {
            laidOut = true;
            break;
        }

        if (typeof getComputedStyle !== "function" || getComputedStyle(current).display !== "contents")
            return false;
    }

    if (!laidOut)
        return false;

    for (let current: Element | null = fold; current !== null && current !== drawer; current = current.parentElement) {
        if (current instanceof HTMLElement && current.style.visibility === "hidden")
            return false;
    }

    return true;
}

/** Whether a panel is what a drawer starts with: the first element at every step down from the drawer to it. */
function headsDrawer(panel: Element | null, drawer: HTMLElement): boolean {
    let node = panel;

    while (node !== null && node !== drawer) {
        const parent: Element | null = node.parentElement;

        if (parent === null || parent.firstElementChild !== node)
            return false;

        node = parent;
    }

    return node === drawer;
}

/** A length clamped to 0 and `end`, or 0 where `end` is below it. */
function within(length: number, end: number): number {
    return Math.max(0, Math.min(length, end));
}

/**
 * Whether a fold switch is an open drawer's own: an open panel's hung on the drawer's edge — a sidebar menu's — stands where the
 * header's button was, under the drawer, so a press there puts the drawer away, as a second press on that button would, rather than
 * fold the panel (collapsible-engine.ts leaves it). A folded panel's switch still unfolds it: a drawer has room for the whole of it.
 */
export function isDrawerFoldSwitch(toggle: Element): boolean {
    const panel = toggle.closest(`.${CollapsibleClass}`);
    const drawer = panel?.closest(`[${RegionAttribute}]`);
    const side = drawer?.getAttribute(RegionAttribute);
    const shell = drawer?.parentElement;

    if (panel === null || panel === undefined || panel.hasAttribute(CollapsedAttribute) || side === null || side === undefined || shell === null || shell === undefined)
        return false;

    return shell.matches(RootSelector) && shell.getAttribute(DrawerOpenAttribute) === side && panel.classList.contains(side === RightSide ? SideRightClass : SideLeftClass);
}

/**
 * Whether a press on a link or a menu entry inside an open drawer puts it away: a link does, an entry as it would put its menu away
 * (`choosesMenuEntry`) — but not an entry of a popup menu (a context menu, a split button's list, a flyout's), which acts on the
 * drawer's own content.
 */
function closesDrawer(taken: HTMLElement): boolean {
    if (!taken.classList.contains(MenuItemClass))
        return true;

    return choosesMenuEntry(taken) && taken.closest(MenuPopupSelector) === null;
}

/** Whether a side's open drawer dims the page and holds it out of reach; a modeless one leaves it working beside it. */
function isModal(shell: Element, side: string): boolean {
    return !(shell.getAttribute(DrawerModelessAttribute) ?? "").split(" ").includes(side);
}

/**
 * Tells every pin of the shell whether its side is pinned; a page's own pin, a toggle (`ButtonComponent.PinsDrawer`), announces the
 * change as a toggle does, so an interaction on its Pressed hears a pin restored on load as well as one pressed.
 */
function markPins(shell: Element): void {
    for (const pin of shell.querySelectorAll<HTMLElement>(`[${DrawerPinAttribute}]`)) {
        const pressed = String(shell.hasAttribute(pinnedAttribute(pin.getAttribute(DrawerPinAttribute) ?? "")));

        if (pin.getAttribute("aria-pressed") === pressed)
            continue;

        pin.setAttribute("aria-pressed", pressed);

        if (pin.getAttribute(ValueKindAttribute) === PressedKind)
            pin.dispatchEvent(new Event("change", { bubbles: true }));
    }
}

function drawerOf(shell: HTMLElement, side: string): HTMLElement | null {
    return shell.querySelector<HTMLElement>(`:scope > [${RegionAttribute}="${cssAttributeValue(side)}"]`);
}

function ownerOf(drawer: HTMLElement): Element | null {
    if (drawer.hasAttribute(ComponentNameAttribute))
        return drawer;

    const live = drawer.querySelector(`[${ComponentNameAttribute}]`);

    if (live !== null)
        return live;

    for (const child of drawer.children) {
        if (child.localName === "template" && child.hasAttribute(DrawerTemplateAttribute)) {
            const fragment = (child as HTMLTemplateElement).content;

            if (fragment !== undefined && "querySelector" in fragment)
                return fragment.querySelector(`[${ComponentNameAttribute}]`);
        }
    }

    return null;
}

function shellsOf(root: ParentNode): readonly HTMLElement[] {
    if (root instanceof HTMLElement && root.matches(RootSelector))
        return [root, ...root.querySelectorAll<HTMLElement>(RootSelector)];

    return [...root.querySelectorAll<HTMLElement>(RootSelector)];
}

function addsSideOrPin(mutation: MutationRecord): boolean {
    for (const node of mutation.addedNodes) {
        if (!(node instanceof Element))
            continue;

        if (node.matches(RootSelector) || node.matches(`[${RegionAttribute}], [${DrawerPinAttribute}]`) || node.querySelector(`[${RegionAttribute}], [${DrawerPinAttribute}]`) !== null)
            return true;
    }

    return false;
}

function keepsHorizontalTouch(target: EventTarget | null, drawer: HTMLElement, direction: 1 | -1): boolean {
    if (!(target instanceof Element))
        return false;

    if (target.closest(`input, textarea, select, [contenteditable="true"], [contenteditable=""], [${DrawerToggleAttribute}], [${DrawerPinAttribute}], [${DrawerSwitchAttribute}], .${SliderClass}, [${SplittingAttribute}]`) !== null)
        return true;

    for (let current: Element | null = target; current !== null && current !== drawer; current = current.parentElement) {
        if (current.scrollWidth <= current.clientWidth + 1)
            continue;

        if (direction < 0 && current.scrollLeft > 0)
            return true;

        if (direction > 0 && current.scrollLeft + current.clientWidth < current.scrollWidth - 1)
            return true;
    }

    return false;
}

function captureDrawer(drawer: HTMLElement, pointerId: number): void {
    try {
        drawer.setPointerCapture(pointerId);
    }
    catch {
        // Released already: the drag settles from the moves that still reach the drawer.
    }
}

function clearInlineDrawerMotion(drawer: HTMLElement): void {
    if (drawer.style.getPropertyValue("transition").length > 0)
        drawer.style.removeProperty("transition");

    if (drawer.style.getPropertyValue("transform").length > 0)
        drawer.style.removeProperty("transform");
}
