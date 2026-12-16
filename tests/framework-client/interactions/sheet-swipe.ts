// A sheet's swipe down, for a list shown as a phone's sheet and a dialog's bottom sheet alike: from its dedicated top handle band or
// pinned sheet header (`.ui-sheet__handle`, `.ui-sheet__back`, `.ui-search__head`), the sheet follows the drag, closes past a third of
// its height or on a flick, and short of that springs back. The scrolling content itself carries zero non-passive `touchmove`
// listeners so touch scrolling stays 100% on the browser's GPU compositor thread.

import { SearchHeadClass, SheetBackClass, SheetDraggingAttribute, SheetHandleClass } from "../addressing/dom-attributes.ts";
import { FlickSpeed, followSwipe, SwipeSlop } from "./swipe-follow.ts";

const DragProperty = "--ui-sheet-drag";

// The band at a sheet's top its handle stands in, where a press drags down.
const HandleBand = 24;
const HeaderDragSelector = `.${SheetHandleClass}, .${SheetBackClass}, .${SearchHeadClass}`;

/** How much of its height a sheet must be dragged down to close when let go slowly. */
const CloseShare = 1 / 3;

/** Whether a drag let go `offset` pixels down a sheet `height` pixels tall, moving down at `speed` px/ms, closes it. */
export function swipeCloses(offset: number, height: number, speed: number): boolean {
    return offset > height * CloseShare || (speed > FlickSpeed && offset > SwipeSlop);
}

/**
 * Lets `sheet` be swiped down from its top handle zone or pinned header, `close` running when a swipe lets it go far or fast enough;
 * `scroller` stays free of non-passive touch listeners so list scrolling runs natively on the compositor. Answers the detach.
 */
export function followSwipeDown(sheet: HTMLElement, _scroller: HTMLElement, close: () => void, handleOnly = false, keepHandle = false): () => void {
    sheet.style.removeProperty(DragProperty);
    sheet.removeAttribute(SheetDraggingAttribute);

    const createdHandle = ensureSheetHandle(sheet);
    const detach = followSwipe(sheet, {
        axis: "y",
        oneWay: true,
        holdsTouch: false,
        begins: domEvent => {
            if (!handleOnly && domEvent.target instanceof Element && domEvent.target.closest(HeaderDragSelector) !== null)
                return true;

            return domEvent.clientY - sheet.getBoundingClientRect().top <= HandleBand;
        },
        start: domEvent => {
            sheet.setAttribute(SheetDraggingAttribute, "");
            capture(sheet, domEvent.pointerId);
        },
        follow: offset => sheet.style.setProperty(DragProperty, `${offset}px`),
        end: (offset, speed, letGo) => {
            sheet.removeAttribute(SheetDraggingAttribute);

            // The closed rule slides it on from where the finger left it; a cancelled drag or a short one springs back.
            if (letGo && swipeCloses(offset, sheet.getBoundingClientRect().height, speed))
                close();
            else
                sheet.style.setProperty(DragProperty, "0px");
        }
    });

    return () => {
        detach();
        if (!keepHandle)
            createdHandle?.remove();
        sheet.removeAttribute(SheetDraggingAttribute);
    };
}

/** Ensures a `touch-action: none` handle band stands first in `sheet` (ahead of any nested `.ui-sheet__back` row). */
function ensureSheetHandle(sheet: HTMLElement): HTMLElement | null {
    if (typeof document === "undefined")
        return null;

    const existing = sheet.querySelector<HTMLElement>(`:scope > .${SheetHandleClass}`);

    if (existing !== null) {
        if (sheet.firstElementChild !== existing)
            sheet.prepend(existing);

        return null;
    }

    const handle = document.createElement("div");

    handle.className = SheetHandleClass;
    handle.setAttribute("aria-hidden", "true");
    sheet.prepend(handle);

    return handle;
}

/** Keeps the drag's moves on the sheet once it leaves it; a pointer the browser already let go of has nothing to capture. */
function capture(sheet: HTMLElement, pointerId: number): void {
    try {
        sheet.setPointerCapture(pointerId);
    }
    catch {
        // Released already: the drag goes on from the moves that still reach the sheet.
    }
}
