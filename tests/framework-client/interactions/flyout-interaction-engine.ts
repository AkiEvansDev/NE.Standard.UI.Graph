// `node --test` loads this module as it is: `.ts` on the value imports, `import type` on the rest.
import { ensureElementId, FlyoutAnchorClass, FlyoutClass, FlyoutContentClass, FlyoutContentIdPrefix, FlyoutNoBackdropCloseAttribute, FlyoutNoEscapeCloseAttribute, FlyoutOpenClass, FlyoutSheetAttribute, MenuRootClass, SheetBackClass, SheetHandleClass } from "../addressing/dom-attributes.ts";
import type { AnchoredPopupPlacement } from "./anchored-popup.ts";
import { isAnchoredPopupPlacement } from "./anchored-popup.ts";
import { markPending } from "../events/pending-mark.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { DeferredCssFeedbackDelayMilliseconds, hasPendingDeferredStylesheets, mountDeferredSurface, prefetchDeferredStylesheets } from "./deferred-surface.ts";
import { observeComponents } from "./dom-mutations.ts";
import { addedAmong, isInSight, observeLine, SightAttributes } from "./element-visibility.ts";
import { isInert } from "./interactive-state.ts";
import { OwnedPopups } from "./owned-popup.ts";
import { FocusableSelector, isPointerLast } from "./popup-focus.ts";
import { clearSurfaceLoading } from "./surface-loading.ts";
import { onTierChange } from "../rendering/responsive-tier.ts";

const PlacementClassPrefix = `${FlyoutClass}--`;
// What a waiting flyout's line is watched for.
const SightFilter: string[] = [...SightAttributes];
const DefaultPlacement: AnchoredPopupPlacement = "bottom-start";

export type FlyoutInteractionEngineOptions = {
    readonly root?: ParentNode;
    readonly onMount?: (surface: HTMLElement) => void;
};

export class FlyoutInteractionEngine {
    private readonly root: ParentNode;
    private readonly onMount: ((surface: HTMLElement) => void) | undefined;

    // The open flyouts whose owner is only out of sight — a tab's page not shown, a closed dialog, a fold, a tier's Visibility: open
    // still, to their IsOpen and the server, each placed once it is in sight again. Watched only while one waits.
    private readonly waiting = new Set<HTMLElement>();
    private readonly awaitingCss = new Map<HTMLElement, { cancel: () => void; announceOpen: boolean }>();
    private sightWatch: MutationObserver | null = null;
    private tiersWatched = false;

    // Several at once: a flyout may open inside another. `close` is raised only for a person's dismissal — the anchor pressed, a press
    // outside, Escape, the keyboard leaving — never for the page taking it down, nor a server patch.
    private readonly flyouts = new OwnedPopups({
        show: ({ owner }) => owner.classList.add(FlyoutOpenClass),
        // Taken down for its owner (gone, refusing, its anchor scrolled out of sight): one only out of sight stays open, waiting; the rest
        // tell their two-way IsOpen alone.
        hide: ({ owner }, reason) => {
            if (reason === "owner" && isOnlyOutOfSight(owner))
                this.wait(owner);
            else
                this.markClosed(owner, reason !== "owner");
        },
        single: false,
        closesWhenReadOnly: false,
        sheetOnPhone: ({ owner, popup }) => owner.hasAttribute(FlyoutSheetAttribute) || holdsMenu(popup),
        canDismiss: ({ owner }, reason) => !owner.hasAttribute(reason === "escape" ? FlyoutNoEscapeCloseAttribute : FlyoutNoBackdropCloseAttribute)
    });

    public constructor(options: FlyoutInteractionEngineOptions = {}) {
        this.root = options.root ?? document;
        this.onMount = options.onMount;

        // Every flyout, not only the open ones: a closed one still has to say `aria-expanded="false"`.
        for (const flyout of this.root.querySelectorAll<HTMLElement>(`.${FlyoutClass}`))
            this.place(flyout);

        // Both the placement modifier and a server IsOpen patch are class changes, and rows drawn later bring new flyouts.
        observeComponents(this.root, `.${FlyoutClass}`, { childList: true, addedOnly: true, attributeFilter: ["class"] }, flyouts => {
            for (const flyout of flyouts)
                this.place(flyout);
        });

        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "pointerenter", domEvent => this.prefetchAnchor(domEvent), true);
        listen(this.root, "focusin", domEvent => this.prefetchAnchor(domEvent), true);
    }

    public dispose(): void {
        for (const entry of this.awaitingCss.values())
            entry.cancel();

        this.awaitingCss.clear();
        this.sightWatch?.disconnect();
        this.sightWatch = null;
        this.waiting.clear();
    }

    /**
     * Follows the flyout's open class, whoever set it: an open one mounted on first open and placed, its focus taken in once as it opens —
     * not one placed again as it comes back in sight, which the reader did not open now; a closed one taken down.
     */
    private place(flyout: HTMLElement): void {
        const content = flyout.querySelector<HTMLElement>(`:scope > .${FlyoutContentClass}`);
        const anchor = flyout.querySelector<HTMLElement>(`:scope > .${FlyoutAnchorClass}`);

        if (content === null)
            return;

        const opener = describeAnchor(anchor, content);

        if (!flyout.classList.contains(FlyoutOpenClass)) {
            this.cancelAwaitingCss(flyout);
            clearSurfaceLoading(content);
            this.waiting.delete(flyout);
            this.flyouts.close(flyout);
            opener?.setAttribute("aria-expanded", "false");
            return;
        }

        if (this.awaitingCss.has(flyout))
            return;

        if (hasPendingDeferredStylesheets(content, this.root)) {
            const endPending = opener === null ? () => undefined : markPending(opener, DeferredCssFeedbackDelayMilliseconds);

            this.awaitingCss.set(flyout, { cancel: endPending, announceOpen: false });
            mountDeferredSurface(content, this.root, () => {
                const announceOpen = this.awaitingCss.get(flyout)?.announceOpen === true;

                this.cancelAwaitingCss(flyout);
                this.onMount?.(content);

                if (flyout.isConnected && flyout.classList.contains(FlyoutOpenClass)) {
                    this.place(flyout);

                    if (announceOpen && this.flyouts.isOpen(flyout))
                        announce(flyout, true);
                }
            });
            return;
        }

        mountDeferredSurface(content, this.root, () => this.onMount?.(content));

        // Not a focus trap: Tab may leave, closing it unless `canDismiss` keeps it; one that may not stay open is taken down again.
        const open = this.flyouts.open({
            owner: flyout,
            popup: content,
            anchor: resolveAnchorBox(anchor) ?? flyout,
            placement: { placement: readPlacement(flyout) },
            openers: opener === null ? [] : [opener],
            namedBy: opener,
            // A press gives it to the panel itself, as the side drawer does: its first field focused at once lit its edge and raised a
            // phone's on-screen keyboard unasked. A key gives it to the first control.
            focus: !this.waiting.has(flyout) && (isPointerLast() ? content : true)
        });

        if (open)
            this.waiting.delete(flyout);
        else if (isOnlyOutOfSight(flyout))
            this.wait(flyout);
        else
            this.markClosed(flyout, false);
    }

    /** Keeps an open flyout whose owner is only out of sight open, to be placed once it is in sight again. */
    private wait(flyout: HTMLElement): void {
        this.waiting.add(flyout);

        if (!this.tiersWatched) {
            this.tiersWatched = true;
            // A tier's Visibility shows a flyout again with no change in the tree.
            onTierChange(() => this.placeWaiting());
        }

        if (typeof MutationObserver !== "function")
            return;

        if (this.sightWatch === null) {
            this.sightWatch = new MutationObserver(records => this.placeWaiting(records));
            this.sightWatch.observe(document, { subtree: true, childList: true });
        }

        observeLine(this.sightWatch, flyout, SightFilter);
    }

    /**
     * Places every waiting flyout back in sight, the keyboard left where it is; one closed or gone meanwhile waits no more. After a
     * change of the tree alone, only a flyout it moved can have come in sight, its new line watched from then.
     */
    private placeWaiting(records?: readonly MutationRecord[]): void {
        const moved = records === undefined || records.some(record => record.type === "attributes") ? null : addedAmong(records, [...this.waiting]);

        for (const flyout of [...this.waiting]) {
            if (!flyout.isConnected || !flyout.classList.contains(FlyoutOpenClass)) {
                this.waiting.delete(flyout);
                continue;
            }

            if (moved?.has(flyout) === true && this.sightWatch !== null)
                observeLine(this.sightWatch, flyout, SightFilter);

            if ((moved === null || moved.has(flyout)) && isInSight(flyout))
                this.place(flyout);
        }

        if (this.waiting.size === 0) {
            this.sightWatch?.disconnect();
            this.sightWatch = null;
        }
    }

    private cancelAwaitingCss(flyout: HTMLElement): void {
        const entry = this.awaitingCss.get(flyout);

        if (entry !== undefined) {
            this.awaitingCss.delete(flyout);
            entry.cancel();
        }
    }

    private prefetchAnchor(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const anchor = domEvent.target.closest(`.${FlyoutAnchorClass}`);
        const flyout = anchor?.parentElement;

        if (flyout?.classList.contains(FlyoutClass) === true)
            prefetchDeferredStylesheets(flyout.querySelector(`:scope > .${FlyoutContentClass}`), this.root);
    }

    /** Takes the open class off a flyout the client closes, and says so the way a toggle does; `close` only for a person's dismissal. */
    private markClosed(flyout: HTMLElement, raisesClose = true): void {
        if (!flyout.classList.contains(FlyoutOpenClass))
            return;

        flyout.classList.remove(FlyoutOpenClass);
        announce(flyout, false, raisesClose);
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const anchor = domEvent.target.closest<HTMLElement>(`.${FlyoutAnchorClass}`);
        const flyout = anchor?.closest<HTMLElement>(`.${FlyoutClass}`) ?? null;

        if (flyout === null)
            return;

        if (this.flyouts.isOpen(flyout)) {
            this.flyouts.close(flyout);
            return;
        }

        if (this.awaitingCss.has(flyout)) {
            flyout.classList.remove(FlyoutOpenClass);
            this.place(flyout);
            return;
        }

        flyout.classList.add(FlyoutOpenClass);
        this.place(flyout);

        const pendingCss = this.awaitingCss.get(flyout);

        if (pendingCss !== undefined)
            pendingCss.announceOpen = true;
        else if (this.flyouts.isOpen(flyout))
            announce(flyout, true);
    }
}

/** Whether a flyout's panel holds a single menu (`MenuComponent`) — a menu button's list, which opens as a sheet on phones. */
function holdsMenu(content: HTMLElement): boolean {
    let found = false;

    for (const child of content.children) {
        if (child.classList.contains(SheetBackClass) || child.classList.contains(SheetHandleClass))
            continue;

        if (found || !child.classList.contains(MenuRootClass))
            return false;

        found = true;
    }

    return found;
}

/** Whether a flyout is only out of sight — on the page and answering the reader, but drawn by nothing — rather than gone or refusing. */
function isOnlyOutOfSight(flyout: HTMLElement): boolean {
    return flyout.isConnected && !isInert(flyout) && !isInSight(flyout);
}

/** Writes what the flyout is onto the focusable control inside the anchor, and answers with that control. */
function describeAnchor(anchor: HTMLElement | null, content: HTMLElement): HTMLElement | null {
    if (anchor === null)
        return null;

    const target = anchor.querySelector<HTMLElement>(FocusableSelector) ?? anchor;

    target.setAttribute("aria-haspopup", "dialog");
    target.setAttribute("aria-controls", ensureElementId(content, FlyoutContentIdPrefix));

    return target;
}

/** Raises a flyout's `toggle` for its two-way IsOpen, and its `open`/`close` for the application's handlers where asked. */
function announce(flyout: HTMLElement, open: boolean, raisesCommand = true): void {
    flyout.dispatchEvent(new Event("toggle", { bubbles: true }));

    // Only for a person's dismissal: the page taking the flyout down (its owner gone, refusing, scrolled away) is no close of theirs.
    if (raisesCommand)
        flyout.dispatchEvent(new Event(open ? "open" : "close", { bubbles: true }));
}

/** The component put in the anchor slot, not the slot itself: the slot is a grid cell as wide as its column. */
function resolveAnchorBox(anchor: HTMLElement | null): HTMLElement | null {
    if (anchor === null)
        return null;

    const content = anchor.firstElementChild;

    return content instanceof HTMLElement ? content : anchor;
}

function readPlacement(flyout: HTMLElement): AnchoredPopupPlacement {
    for (const className of flyout.classList) {
        if (!className.startsWith(PlacementClassPrefix))
            continue;

        const placement = className.slice(PlacementClassPrefix.length);

        if (isAnchoredPopupPlacement(placement))
            return placement;
    }

    return DefaultPlacement;
}
