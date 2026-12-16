// A list popup on a phone, as one sheet from the bottom instead of beside its anchor: full width over a veil a press on closes it,
// in the top layer over the bottom bar and any dialog, modal — the keyboard inside, the rest of the page hidden from a screen reader,
// Tab kept in where the list does not close on it — and swiped down to close. A list opened from a sheet's entry stands over it at
// its height, slid in from the side, a row on top naming the entry it came from leading back. Which popups are sheets, and when, is
// their owned popup's (`OwnedPopupsOptions.sheetOnPhone`); the look is ui-sheet.less's.

// `node --test` loads this module as it is: `.ts` on the value imports.
import { PopupLiftedAttribute, SelectListClass, SheetAttribute, SheetBackClass, SheetBackMarkClass, SheetCoveredAttribute, SheetHandleClass, SheetScrimClass, SheetScrimLeavingAttribute } from "../addressing/dom-attributes.ts";
import { isSheet, liftIntoTopLayer, lowerIntoPlace } from "./anchored-popup.ts";
import { BackRankSheet, pushBackLayer } from "./back-watcher.ts";
import { focusAsLastInput, trapTab } from "./popup-focus.ts";
import { entryWords } from "./search-terms.ts";
import { followSwipeDown } from "./sheet-swipe.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import type { ClientStringKey } from "../rendering/client-strings.ts";
import { applyIconValue } from "../rendering/icon-value.ts";
import { finishTransitions } from "../rendering/motion.ts";
import { withoutRuntimeCleanup } from "../runtime/cleanup-scope.ts";

// How long a press's click may trail its release before the veil stops waiting for it.
const ClickWait = 400;
const BackKey: ClientStringKey = "ui.sheet.back";
/** `UIGlyphs.ArrowBack`, the standard Back's glyph. */
const BackGlyph = "ne-arrow-back";

export type SheetOpening = {
    /** What the popup opened from; inside another sheet, the popup is that sheet's nested list. */
    readonly anchor?: Element;
    /** Closes the popup through its owner, for a swipe or the back row. */
    readonly close: () => void;
    /** Keeps Tab inside it: a panel's. A list that closes on Tab lets the Tab close it. */
    readonly trapsTab: boolean;
    /** Starts a swipe only from the top handle band, so vertical touch drags inside a picker stay its own. */
    readonly handleSwipeOnly?: boolean;
};

type OpenSheet = {
    readonly popup: HTMLElement;
    readonly parent: OpenSheet | null;
    readonly opening: SheetOpening;
    readonly detachSwipe: () => void;
    readonly detachBack: () => void;
    /** What this sheet hid from a screen reader, to give back as it closes. */
    hidden: HTMLElement[];
};

// In the order they opened: a nested sheet after the one it stands over.
const sheets: OpenSheet[] = [];
const sheetListeners = new Set<() => void>();
let scrim: HTMLElement | null = null;
let listening = false;
let pressing = false;

/** Shows an opened popup as a sheet; one already shown as a sheet stays as it is. */
export function presentSheet(popup: HTMLElement, opening: SheetOpening): void {
    if (sheetOf(popup) !== null)
        return;

    const parentPopup = opening.anchor?.closest<HTMLElement>(`[${SheetAttribute}]`) ?? null;
    const parent = parentPopup === null ? null : sheetOf(parentPopup);

    // What an anchored opening wrote inline would hold it beside its anchor still.
    popup.style.removeProperty("top");
    popup.style.removeProperty("left");
    popup.style.removeProperty("min-width");

    const wasSheet = isSheet(popup);

    popup.setAttribute(SheetAttribute, parent === null ? "root" : "nested");

    // Drawn in its own look a moment ago (its engine's open class, styled before this), it would slide from there to its closed place
    // and the opening would cut that short where it stands: it is put at its closed place at once — the mark and the popover, which
    // its closed rule names together — and the opening slides from there. One still sliding out as a sheet turns back where it is.
    if (!wasSheet) {
        popup.setAttribute("popover", "manual");

        if (popup.hasAttribute(PopupLiftedAttribute))
            finishTransitions(popup);
    }

    // The last opening's row, still sliding out as this one came.
    popup.querySelector(`:scope > .${SheetBackClass}`)?.remove();

    if (parent !== null) {
        // As tall as the sheet it covers, taller only where its own entries need it.
        popup.style.minHeight = `${parent.popup.getBoundingClientRect().height}px`;
        parent.popup.setAttribute(SheetCoveredAttribute, "");
        popup.prepend(createBackRow(opening));
    }

    showScrim();
    liftIntoTopLayer(popup);

    const scroller = popup.querySelector<HTMLElement>(`:scope > .${SelectListClass}`) ?? popup;
    const sheet: OpenSheet = {
        popup,
        parent,
        opening,
        hidden: [],
        detachSwipe: followSwipeDown(popup, scroller, () => closeOutward(popup), opening.handleSwipeOnly === true, true),
        detachBack: pushBackLayer(BackRankSheet, () => opening.close(), { element: popup })
    };

    sheets.push(sheet);
    listen();
    notifySheetsChanged();

    // After its engine has put the keyboard where it wants it: a sheet is modal, so the keyboard is inside it before the page is hidden.
    queueMicrotask(() => settle(sheet));
}

function sheetOf(popup: HTMLElement): OpenSheet | null {
    return sheets.find(sheet => sheet.popup === popup) ?? null;
}

/** The row atop a nested list: the entry it opened from, a press going back to the list under it. */
function createBackRow(opening: SheetOpening): HTMLElement {
    const row = document.createElement("button");
    const words = opening.anchor === undefined ? "" : entryWords(opening.anchor).trim();

    row.type = "button";
    row.className = SheetBackClass;
    row.tabIndex = -1;
    row.textContent = words;
    row.prepend(backMark());
    clientStrings.write(row, "aria-label", BackKey, { entry: words });
    // On the row itself, so nothing around it (a context menu closing on a click inside) hears the press as an entry's.
    row.addEventListener("click", domEvent => {
        domEvent.stopPropagation();
        opening.close();
    });

    return row;
}

/** The back arrow as an icon rather than a mark the stylesheet draws: an application's glyph map (MapUIGlyph) reaches it. */
function backMark(): HTMLElement {
    const mark = document.createElement("span");

    mark.className = SheetBackMarkClass;
    mark.setAttribute("aria-hidden", "true");
    applyIconValue(mark, BackGlyph);

    return mark;
}

/** The veil under every open sheet, in the top layer just before the first: a press on it is a press outside. */
function showScrim(): void {
    if (scrim === null) {
        scrim = document.createElement("div");
        scrim.className = SheetScrimClass;
        scrim.setAttribute("aria-hidden", "true");
        // A press on the veil moves no focus: the sheet keeps it, or gives it back to its opener as the press closes it.
        scrim.addEventListener("mousedown", domEvent => domEvent.preventDefault());
    }

    if (scrim.parentElement === null)
        document.body.appendChild(scrim);

    scrim.removeAttribute(SheetScrimLeavingAttribute);
    // Lifted as a popup is, so the popover's own box comes off it the same way; shown again, it stands under the sheet that follows.
    liftIntoTopLayer(scrim);
}

/** A swipe closes the sheet and every one under it: the reader put the whole stack away. */
function closeOutward(popup: HTMLElement): void {
    for (let sheet = sheetOf(popup); sheet !== null; sheet = sheet.parent)
        sheet.opening.close();
}

/** One listener each over every sheet: the press under the veil, Tab kept inside a panel's. A tier crossed closes them (owned-popup.ts). */
function listen(): void {
    if (listening)
        return;

    listening = true;

    withoutRuntimeCleanup(() => {
        window.addEventListener("pointerdown", () => {
            pressing = true;
        }, true);
        window.addEventListener("pointerup", endPress, true);
        window.addEventListener("pointercancel", endPress, true);

        // A panel's alone: a list's Tab closes it (owned-popup.ts), choosing nothing.
        window.addEventListener("keydown", domEvent => {
            const top = sheets.at(-1);

            if (domEvent.key === "Tab" && !domEvent.defaultPrevented && top !== undefined && top.opening.trapsTab && domEvent.target instanceof Node && top.popup.contains(domEvent.target))
                trapTab(top.popup, domEvent);
        }, true);
    });
}

/** The press under a leaving veil is over: the veil goes with its click, or a little after its release where none follows. */
function endPress(): void {
    pressing = false;

    if (scrim?.hasAttribute(SheetScrimLeavingAttribute) !== true)
        return;

    const leave = (): void => {
        if (scrim?.hasAttribute(SheetScrimLeavingAttribute) === true && sheets.length === 0) {
            scrim.removeAttribute(SheetScrimLeavingAttribute);
            scrim.hidePopover();
        }
    };

    // Not at the click's own capture: the veil takes it first, as a press outside the sheet.
    window.addEventListener("click", () => window.setTimeout(leave), { once: true });
    window.setTimeout(leave, ClickWait);
}

/** The keyboard into a sheet its engine left it outside of, then the page behind it hidden from a screen reader. */
function settle(sheet: OpenSheet): void {
    if (!sheets.includes(sheet))
        return;

    const { popup } = sheet;

    if (!popup.contains(document.activeElement)) {
        if (!popup.hasAttribute("tabindex"))
            popup.tabIndex = -1;

        focusAsLastInput(popup);
    }

    if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
            if (sheets.includes(sheet) && sheet.hidden.length === 0)
                sheet.hidden = hideAround(popup);
        });
    }
    else {
        sheet.hidden = hideAround(popup);
    }
}

/**
 * Hides from a screen reader everything beside the sheet on its way up to the body — what aria-modal does for a dialog's role, which
 * a menu or a listbox does not take — and answers what it hid; anything hidden already is left as it is.
 */
export function hideAround(popup: Element): HTMLElement[] {
    const hidden: HTMLElement[] = [];

    for (let node: Element = popup; node.parentElement !== null && node !== document.body; node = node.parentElement) {
        for (const sibling of node.parentElement.children) {
            if (sibling === node || sibling === scrim || !(sibling instanceof HTMLElement) || isInertOrHiddenSibling(sibling) || sibling.getAttribute("aria-hidden") === "true")
                continue;

            sibling.setAttribute("aria-hidden", "true");
            hidden.push(sibling);
        }
    }

    return hidden;
}

function isInertOrHiddenSibling(element: HTMLElement): boolean {
    const tag = element.localName;

    return element.hasAttribute("hidden") || tag === "script" || tag === "template" || tag === "style" || tag === "link";
}

/** Gives the page back to a screen reader before the keyboard goes back to it: a sheet's and the nested ones' over it. */
export function revealAround(popup: HTMLElement): void {
    const sheet = sheetOf(popup);

    if (sheet === null)
        return;

    for (const each of [...sheets].reverse()) {
        if (each === sheet || isOver(each, sheet)) {
            for (const element of each.hidden)
                element.removeAttribute("aria-hidden");

            each.hidden = [];
        }
    }
}

function isOver(sheet: OpenSheet, under: OpenSheet): boolean {
    for (let parent = sheet.parent; parent !== null; parent = parent.parent) {
        if (parent === under)
            return true;
    }

    return false;
}

/** Puts a closed popup's sheet away — the nested ones over it first — sliding out before it takes back its own place. */
export function releaseSheet(popup: HTMLElement): void {
    const sheet = sheetOf(popup);

    if (sheet === null)
        return;

    for (const nested of sheets.filter(each => each.parent === sheet)) {
        nested.opening.close();

        // An owner that had already let it go closes nothing: the sheet goes all the same.
        releaseSheet(nested.popup);
    }

    revealAround(popup);
    sheets.splice(sheets.indexOf(sheet), 1);
    sheet.detachSwipe();
    sheet.detachBack();
    sheet.parent?.popup.removeAttribute(SheetCoveredAttribute);

    if (sheets.length === 0)
        hideScrim();

    // The attribute stays through the slide out, which its closed rule draws; one opened again meanwhile is the new opening's.
    lowerIntoPlace(popup, () => {
        if (sheetOf(popup) === null)
            unmarkSheet(popup);
    });
    notifySheetsChanged();
}

/** Subscribes to sheets opening and closing; answers the cleanup that unsubscribes. */
export function onSheetChange(listener: () => void): () => void {
    sheetListeners.add(listener);

    return () => {
        sheetListeners.delete(listener);
    };
}

function notifySheetsChanged(): void {
    for (const listener of sheetListeners)
        listener();
}

/**
 * Takes a sheet's look off a popup: what a closed sheet keeps through its slide out, taken at once where it opens again beside its
 * anchor before the slide is over.
 */
export function unmarkSheet(popup: HTMLElement): void {
    popup.removeAttribute(SheetAttribute);
    popup.removeAttribute(SheetCoveredAttribute);
    popup.style.removeProperty("min-height");
    popup.style.removeProperty("--ui-sheet-drag");
    popup.querySelector(`:scope > .${SheetBackClass}`)?.remove();
    popup.querySelector(`:scope > .${SheetHandleClass}`)?.remove();
}

/**
 * Takes the veil away — after the press that closed its sheets, if one is going on: a finger lifted after the veil went would raise
 * its mouse events and its click on whatever the page has under it.
 */
function hideScrim(): void {
    if (scrim?.matches(":popover-open") !== true)
        return;

    if (pressing)
        scrim.setAttribute(SheetScrimLeavingAttribute, "");
    else
        scrim.hidePopover();
}
