// `.ts` on the value imports: `node --test` loads this module as it is (the lightbox's test).
import { ComponentSelector, cssAttributeValue, DialogAttribute, DialogBackdropAttribute, DialogCloseBackdropAttribute, DialogCloseEscapeAttribute, DialogModalAttribute, DialogPlacementAttribute, DialogSurfaceClass, FormIdAttribute } from "../addressing/dom-attributes.ts";
import { logWarn } from "../metadata/logger.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { syncLiftedPopups } from "./anchored-popup.ts";
import { BackRankDialog, pushBackLayer } from "./back-watcher.ts";
import { isCaretField } from "./caret-fields.ts";
import { DeferredCssFeedbackDelayMilliseconds, hasPendingDeferredStylesheets, mountDeferredSurface } from "./deferred-surface.ts";
import { escapeIsClaimed } from "./field-escape.ts";
import { isComposing } from "./keyboard-shortcut.ts";
import { popupHolding } from "./owned-popup.ts";
import { hasOpenPopups } from "./popup-dismissal.ts";
import { firstFocusable, isTouchLast, liveFocusReturn, moveFocusIntoFromStart, restoreFocusTo, trapTab } from "./popup-focus.ts";
import { followSwipeDown } from "./sheet-swipe.ts";
import { beginSurfaceCommandLoading, clearSurfaceLoading, defaultSurfaceLoadingMode, notePendingOpenMode } from "./surface-loading.ts";
import type { SurfaceLoadingMode } from "./surface-loading.ts";
import type { ComponentIndex } from "./popup-focus.ts";
import { findTopmostOpenDialog, isBehindModal } from "./open-dialogs.ts";

export type CapturedDialogOpen = {
    readonly key: string;
    readonly surface: HTMLElement;
    readonly mode: SurfaceLoadingMode;
    readonly newlyOpened: boolean;
};

export type DialogEngineOptions = {
    readonly root?: ParentNode;
    /** The page's components by id (the runtime's `DomRegistry`), through which an opener the page redrew away is found again. */
    readonly dom?: ComponentIndex;
    /** Discards a form as `DiscardFormEffect` does (the runtime runs that effect); left out, the viewer's close discards nothing. */
    readonly discardForm?: (formId: string) => void;
    /** Runs once after a closed dialog's inert template is moved into its surface on first open. */
    readonly onMount?: (surface: HTMLElement, key: string) => void;
};

export class DialogEngine {
    private readonly root: ParentNode;
    private readonly components: ComponentIndex | null;
    private readonly discardForm: ((formId: string) => void) | null;
    private readonly onMount: ((surface: HTMLElement, key: string) => void) | null;
    private readonly returnFocusByKey = new Map<string, HTMLElement>();
    // The swipe each open bottom sheet follows, detached as it closes.
    private readonly swipes = new Map<string, () => void>();
    private readonly backs = new Map<string, () => void>();
    private readonly beforeCloseByKey = new Map<string, () => void>();
    private readonly awaitingCssByKey = new Map<string, () => void>();
    private captureStack: CapturedDialogOpen[][] | null = null;
    private disposed = false;

    public constructor(options: DialogEngineOptions = {}) {
        this.root = options.root ?? document;
        this.components = options.dom ?? null;
        this.discardForm = options.discardForm ?? null;
        this.onMount = options.onMount ?? null;

        listen(this.root, "mousedown", domEvent => keepFocusOffBackdrop(domEvent), true);
        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "keydown", domEvent => this.handleKeydown(domEvent as KeyboardEvent), true);
    }

    /** Whether this dialog engine belongs to a runtime that has already been disposed. */
    public get isDisposed(): boolean {
        return this.disposed;
    }

    /** The element page-built dialogs (leave, crop, field expand) attach under so `find` reaches them inside scoped roots too. */
    public get hostElement(): HTMLElement {
        return this.root instanceof HTMLElement ? this.root : document.body;
    }

    public open(key: string, loadingMode?: SurfaceLoadingMode): boolean {
        if (this.disposed)
            return false;

        const dialog = this.find(key);

        if (dialog === null) {
            logWarn("dialog was not found in the DOM.", key);
            return false;
        }

        const surface = dialog.querySelector<HTMLElement>(`.${DialogSurfaceClass}`) ?? dialog;
        const resolvedMode = loadingMode ?? defaultSurfaceLoadingMode(surface);
        const activeCapture = this.captureStack === null || this.captureStack.length === 0
            ? null
            : this.captureStack[this.captureStack.length - 1];

        if (!dialog.hasAttribute("hidden")) {
            activeCapture?.push({ key, surface, mode: resolvedMode, newlyOpened: false });
            return true;
        }

        standOnTop(dialog);
        dialog.removeAttribute("hidden");
        syncLiftedPopups();
        activeCapture?.push({ key, surface, mode: resolvedMode, newlyOpened: true });

        // A dialog with nothing focusable in it still takes the focus on its surface, or Tab escapes back to the page behind. Its body
        // starts at the top, not where the last opening was scrolled to: the dialog is one per page, reused for every item it shows.
        // In `fresh` mode during a before-command open, stale fields are about to become inert, so focus waits on the surface itself.
        const holdForFreshCommand = activeCapture !== null && resolvedMode === "fresh";
        let focusSettled = false;
        const settleFocus = (): void => {
            if (focusSettled || dialog.hasAttribute("hidden"))
                return;

            focusSettled = true;

            if (document.activeElement !== null && document.activeElement !== surface && dialog.contains(document.activeElement))
                return;

            const first = holdForFreshCommand ? null : firstFocusable(dialog);

            // Opened by a finger, the surface holds the focus rather than a text field: the phone's keyboard would rise at once over the
            // dialog's own answers (its Save); a tap on the field brings it up when the reader wants it.
            const holdOnSurface = holdForFreshCommand || (isTouchLast() && isCaretField(first));

            if (holdOnSurface && !surface.hasAttribute("tabindex"))
                surface.tabIndex = -1;

            const previous = moveFocusIntoFromStart(surface, first === null || holdOnSurface ? surface : first, true);

            if (previous !== null && !this.returnFocusByKey.has(key))
                this.returnFocusByKey.set(key, previous);
        };

        const awaitsCss = hasPendingDeferredStylesheets(surface, this.root);
        let clearCssHold = (): void => undefined;

        if (awaitsCss) {
            dialog.style.setProperty("opacity", "0");
            dialog.style.setProperty("pointer-events", "none");

            let finishFresh: (() => void) | null = null;
            let cleared = false;
            const timer = window.setTimeout(() => {
                if (cleared || dialog.hasAttribute("hidden"))
                    return;

                dialog.style.removeProperty("opacity");
                dialog.style.removeProperty("pointer-events");
                finishFresh = beginSurfaceCommandLoading(surface, "fresh", 0);
            }, DeferredCssFeedbackDelayMilliseconds);

            clearCssHold = () => {
                if (cleared)
                    return;

                cleared = true;
                window.clearTimeout(timer);
                this.awaitingCssByKey.delete(key);
                dialog.style.removeProperty("opacity");
                dialog.style.removeProperty("pointer-events");
                finishFresh?.();
            };
            this.awaitingCssByKey.set(key, clearCssHold);
        }

        const mounted = mountDeferredSurface(surface, this.root, () => {
            clearCssHold();
            this.onMount?.(surface, key);
            settleFocus();
        });

        if (!mounted) {
            settleFocus();
        }
        else if (!focusSettled) {
            if (!surface.hasAttribute("tabindex"))
                surface.tabIndex = -1;

            const previous = moveFocusIntoFromStart(surface, surface);

            if (previous !== null)
                this.returnFocusByKey.set(key, previous);
        }

        if (isSwipedSheet(dialog))
            this.swipes.set(key, followSwipeDown(surface, surface, () => this.dismiss(key)));

        if (dialog.hasAttribute(DialogCloseEscapeAttribute) || dialog.hasAttribute(DialogCloseBackdropAttribute)) {
            this.backs.set(key, pushBackLayer(BackRankDialog, () => void this.dismiss(key), {
                element: dialog,
                canAct: () => !isBehindModal(dialog)
            }));
        }

        const content = surface.querySelector(ComponentSelector);

        if (content !== null) {
            notePendingOpenMode(surface, loadingMode);
            content.dispatchEvent(new Event("open", { bubbles: true }));
        }

        return true;
    }

    /** Captures any dialogs opened synchronously while `run` executes (such as `before-click` interactions ahead of a command). */
    public captureOpened<T>(run: () => T): { readonly result: T; readonly opened: readonly CapturedDialogOpen[] } {
        const bucket: CapturedDialogOpen[] = [];

        this.captureStack ??= [];
        this.captureStack.push(bucket);

        try {
            const result = run();

            return { result, opened: bucket };
        }
        finally {
            this.captureStack.pop();

            if (this.captureStack.length === 0)
                this.captureStack = null;
        }
    }

    /** Moves focus from a `"fresh"` dialog's surface to its first focusable control once fresh values have settled (non-touch only). */
    public settleFreshFocus(key: string): void {
        const dialog = this.find(key);

        if (dialog === null || dialog.hasAttribute("hidden") || isTouchLast())
            return;

        const surface = dialog.querySelector<HTMLElement>(`.${DialogSurfaceClass}`) ?? dialog;

        if (document.activeElement !== surface)
            return;

        firstFocusable(dialog)?.focus();
    }

    public close(key: string): boolean {
        const dialog = this.find(key);

        if (dialog === null) {
            logWarn("dialog was not found in the DOM.", key);
            return false;
        }

        if (dialog.hasAttribute("hidden"))
            return true;

        this.awaitingCssByKey.get(key)?.();
        this.awaitingCssByKey.delete(key);
        this.beforeCloseByKey.get(key)?.();

        const returnFocus = this.returnFocusByKey.get(key);

        this.returnFocusByKey.delete(key);
        this.swipes.get(key)?.();
        this.swipes.delete(key);
        this.backs.get(key)?.();
        this.backs.delete(key);

        // Before the dialog hides, while the focus is still inside it; the opener may have been re-rendered away or hidden meanwhile.
        // Only then asked, since finding a live return may make a component's root focusable for it. A list hung at the body's end from
        // something in the dialog (a strip's "…") holds the dialog's keyboard too: hidden with its owner, it would drop it to the body.
        const active = document.activeElement;
        const held = popupHolding(active);
        const closing = dialog.contains(active) ? dialog : held !== null && dialog.contains(held.owner) ? held.popup : null;

        if (closing !== null)
            restoreFocusTo(liveFocusReturn(returnFocus, this.components), closing);
        clearSurfaceLoading(dialog.querySelector<HTMLElement>(`.${DialogSurfaceClass}`) ?? dialog);
        dialog.setAttribute("hidden", "");
        syncLiftedPopups();

        return true;
    }

    /** Registers a cleanup hook run right before `close(key)` restores focus and hides the dialog. */
    public onBeforeClose(key: string, handler: () => void): void {
        this.beforeCloseByKey.set(key, handler);
    }

    /** Closes every open dialog as the server's close does, raising nothing: the page went to another runtime, which opened none. */
    public closeAll(): void {
        for (const dialog of this.root.querySelectorAll<HTMLElement>(`[${DialogAttribute}]:not([hidden])`)) {
            const key = dialog.getAttribute(DialogAttribute);

            if (key !== null)
                this.close(key);
        }
    }

    /** Marks the engine disposed and closes every open dialog so late async callbacks cannot open over a dead runtime. */
    public dispose(): void {
        this.disposed = true;
        this.closeAll();
    }

    private find(key: string): HTMLElement | null {
        return this.root.querySelector<HTMLElement>(`[${DialogAttribute}="${cssAttributeValue(key)}"]`);
    }

    private handleClick(domEvent: Event): void {
        const target = domEvent.target;

        if (!(target instanceof Element))
            return;

        const backdrop = target.closest(`[${DialogBackdropAttribute}]`);

        if (backdrop === null)
            return;

        const dialog = backdrop.closest(`[${DialogAttribute}]`);

        if (!(dialog instanceof HTMLElement) || dialog.hasAttribute("hidden") || !dialog.hasAttribute(DialogCloseBackdropAttribute))
            return;

        const key = dialog.getAttribute(DialogAttribute);

        if (key !== null)
            this.dismiss(key);
    }

    private handleKeydown(domEvent: KeyboardEvent): void {
        if (domEvent.defaultPrevented || isComposing(domEvent))
            return;

        const topmost = this.getTopmostOpen();

        // A package's own modal `<dialog>` over this one (a chooser) answers Escape and keeps Tab inside itself.
        if (topmost === null || isBehindModal(topmost))
            return;

        // A popup open inside, an action bar there, or an editor that claims Escape (it hears the key after this capture listener) takes
        // the first one. A non-modal dialog leaves the page beside it its keys, as a modeless side does: only an Escape from inside is its,
        // and one landing in a dialog under it (the modal it was opened from) is that dialog's.
        const holder = domEvent.target instanceof Element ? domEvent.target.closest<HTMLElement>(`[${DialogAttribute}]:not([hidden])`) : null;
        const escaped = topmost.hasAttribute(DialogModalAttribute) || holder === topmost ? topmost : holder;

        if (domEvent.key === "Escape" && escaped !== null && escaped.hasAttribute(DialogCloseEscapeAttribute) && !hasOpenPopups(domEvent.target) && !escapeIsClaimed(domEvent)) {
            const key = escaped.getAttribute(DialogAttribute);

            if (key !== null) {
                domEvent.preventDefault();
                this.dismiss(key);
            }

            return;
        }

        if (domEvent.key === "Tab" && topmost.hasAttribute(DialogModalAttribute))
            trapTab(topmost, domEvent);
    }

    /**
     * Closes the dialog as the viewer does — Escape, the backdrop, a swipe, an × of its own — raising its close for the server to hear.
     * The edit in it goes first: a form under the dialog's key (`UIDialogs.Form`) is discarded, so opened again it shows what the
     * controller holds, not the cancelled draft; the preset's × runs the same effect first, which a second discard leaves as it is.
     */
    public dismiss(key: string): boolean {
        const dialog = this.find(key);
        const wasOpen = dialog !== null && !dialog.hasAttribute("hidden");

        if (wasOpen && dialog.querySelector(`[${FormIdAttribute}="${cssAttributeValue(key)}"]`) !== null)
            this.discardForm?.(key);

        if (!this.close(key) || !wasOpen || dialog === null)
            return false;

        const content = dialog.querySelector(ComponentSelector);

        content?.dispatchEvent(new Event("close", { bubbles: true }));

        return true;
    }

    private getTopmostOpen(): HTMLElement | null {
        return findTopmostOpenDialog(this.root);
    }
}

/**
 * A press on an open dialog's backdrop takes no focus: the browser would drop it to the body as the press began, and the close the
 * press asks for could then give it back nowhere.
 */
function keepFocusOffBackdrop(domEvent: Event): void {
    const backdrop = domEvent.target instanceof Element ? domEvent.target.closest(`[${DialogBackdropAttribute}]`) : null;

    if (backdrop !== null && backdrop.closest(`[${DialogAttribute}]:not([hidden])`) !== null)
        domEvent.preventDefault();
}

/**
 * Puts a dialog about to open after the open dialogs beside it: the open one last in the document stands on top (open-dialogs.ts), so
 * a dialog opened from one declared after it would stand under it, its focus trapped back into the one it was opened from. Moved while
 * hidden, it drops no focus; the lightbox goes to the body's end at every opening the same way.
 */
function standOnTop(dialog: HTMLElement): void {
    let last: Element | null = null;

    for (const sibling of dialog.parentElement?.children ?? []) {
        if (sibling !== dialog && sibling.matches(`[${DialogAttribute}]:not([hidden])`))
            last = sibling;
    }

    if (last !== null && (dialog.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
        last.after(dialog);
}

/** A bottom sheet the viewer may put away — by its backdrop or Escape — which its handle and a swipe down put away too. */
function isSwipedSheet(dialog: HTMLElement): boolean {
    return dialog.getAttribute(DialogPlacementAttribute) === "bottom" && (dialog.hasAttribute(DialogCloseBackdropAttribute) || dialog.hasAttribute(DialogCloseEscapeAttribute));
}
