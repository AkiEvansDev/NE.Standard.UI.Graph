// The one rename field — for a tab's caption, a tree node's title and a package's — laid over the title so a refusal leaves it as it was.

// `.ts` on the value import: `node --test` runs this module directly.
import { EventBoundaryAttribute, RenameFieldAttribute } from "../addressing/dom-attributes.ts";
import { observeSize } from "./element-size.ts";
import { isInert } from "./interactive-state.ts";
import { isComposing } from "./keyboard-shortcut.ts";
import { clientStrings } from "../rendering/client-strings.ts";

export type InlineRenameOptions = {
    /** The positioned element the field is appended to; the title must be inside it. */
    readonly container: HTMLElement;
    /** The title the field covers, hidden while the field is open. */
    readonly title: HTMLElement;
    readonly className: string;
    /** The text the field starts with; a commit that leaves it unchanged is not a change. */
    readonly value: string;
    readonly commit: (value: string) => void;
    /** Whether an emptied field commits as an empty name, for a title that falls back to one of its own; unset, it is refused. */
    readonly allowEmpty?: boolean;
    /** Runs after the field closes, committed or not. */
    readonly done?: () => void;
    /** Where the focus goes back after Enter or Escape; not after a blur, where it would take the focus from what was clicked. */
    readonly refocus?: () => void;
};

/** The rename field as the plugin surface hands it to a package. */
export type InlineRenames = {
    open(options: InlineRenameOptions): boolean;
};

/** Whether a key or press landed in an open rename field, whose Enter and Escape are its own. */
export function isInRenameField(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(`[${RenameFieldAttribute}]`) !== null;
}

/** Opens the field; answers false when one is already open in the container. */
export function openInlineRename(options: InlineRenameOptions): boolean {
    const { container, title } = options;

    if (isInert(container) || container.closest("[inert]") !== null || container.querySelector(`.${options.className}`) !== null)
        return false;

    const input = document.createElement("input");

    input.type = "text";
    input.name = "rename";
    input.enterKeyHint = "done";
    input.autocapitalize = "off";
    input.spellcheck = false;
    input.className = options.className;
    input.setAttribute(RenameFieldAttribute, "");
    // A press or a key in the field is the field's: never the click of the node, tab or row it covers.
    input.setAttribute(EventBoundaryAttribute, "");
    input.value = options.value;
    // Named by what it does; the name it holds is its value, which a reader hears after it.
    clientStrings.write(input, "aria-label", "ui.action.rename");

    // In the title's own type and place, so nothing moves under a rename.
    placeOver(input, title, container);

    let settled = false;
    let stopWaiting: (() => void) | null = null;

    const finish = (commit: boolean, byKey: boolean): void => {
        if (settled)
            return;

        settled = true;
        stopWaiting?.();

        const value = input.value.trim();

        input.remove();
        title.style.visibility = "";

        // A rename that changes nothing is not a change.
        if (commit && (value.length > 0 || options.allowEmpty === true) && value !== options.value)
            options.commit(value);

        options.done?.();

        if (byKey)
            options.refocus?.();
    };

    input.addEventListener("keydown", keyEvent => {
        if (isComposing(keyEvent))
            return;

        if (keyEvent.key === "Enter") {
            finish(true, true);
            keyEvent.preventDefault();
        }
        else if (keyEvent.key === "Escape") {
            finish(false, true);
            keyEvent.preventDefault();
        }

        keyEvent.stopPropagation();
    });

    // `<summary>` folds its `<details>` on a Space keyup unless the keyup is cancelled; stopping propagation also keeps keys typed in the field from reaching a composite around it.
    input.addEventListener("keyup", keyEvent => {
        if (keyEvent.key === " ")
            keyEvent.preventDefault();

        keyEvent.stopPropagation();
    });

    input.addEventListener("click", domEvent => domEvent.stopPropagation());
    input.addEventListener("dblclick", domEvent => domEvent.stopPropagation());

    input.addEventListener("blur", () => finish(true, false));

    title.style.visibility = "hidden";
    container.appendChild(input);

    // Opened out of sight (a hidden tree, a collapsed pane, a tab not chosen), the title has no box to take a place from and the
    // field cannot take the focus: it is placed and focused once the container is shown, or it stays 0 px wide with no caret.
    if (container.getClientRects().length > 0)
        takeFocus(input);
    else
        stopWaiting = whenShown(container, () => {
            placeOver(input, title, container);
            takeFocus(input);
        });

    return true;
}

function takeFocus(input: HTMLInputElement): void {
    input.focus();
    // Selected from the end back to the start and scrolled to it, so a name wider than the title's box shows its start where the
    // title did: the focus has already scrolled the field to the caret at the end.
    input.setSelectionRange(0, input.value.length, "backward");
    input.scrollLeft = 0;
}

/** Runs once an element is laid out; answers what stops the wait. */
function whenShown(element: HTMLElement, shown: () => void): () => void {
    let stop: (() => void) | null = null;

    stop = observeSize(element, () => {
        if (element.getClientRects().length === 0)
            return;

        stop?.();
        stop = null;
        shown();
    });

    return () => {
        stop?.();
        stop = null;
    };
}

function placeOver(element: HTMLElement, target: HTMLElement, container: HTMLElement): void {
    const bounds = target.getBoundingClientRect();
    const origin = container.getBoundingClientRect();
    const style = getComputedStyle(target);
    // A scaled container (a zoomed canvas's node) measures in scaled pixels, the field lays out in unscaled ones, as the computed style.
    const width = layoutWidth(container);
    const scale = width > 0 && origin.width > 0 ? origin.width / width : 1;

    // From the padding edge, where an absolute child is placed: a bordered container would put the field a border's width off.
    element.style.left = layoutUnits((bounds.left - origin.left) / scale - container.clientLeft);
    element.style.top = layoutUnits((bounds.top - origin.top) / scale - container.clientTop);
    element.style.width = layoutUnits(bounds.width / scale);
    element.style.height = layoutUnits(bounds.height / scale);

    // The shorthand reads back empty in Chrome, so the parts are copied one by one.
    element.style.fontFamily = style.fontFamily;
    element.style.fontSize = style.fontSize;
    element.style.fontWeight = style.fontWeight;
    element.style.fontStyle = style.fontStyle;
    element.style.lineHeight = style.lineHeight;
    element.style.letterSpacing = style.letterSpacing;
    // A centred title (a circle's name under it) keeps its words centred in the field.
    element.style.textAlign = style.textAlign;
}

/** The border box's width in the element's own pixels: `offsetWidth` is rounded to a whole one, which put a scaled field off. */
function layoutWidth(element: HTMLElement): number {
    const style = getComputedStyle(element);
    const width = parseFloat(style.width);

    if (!Number.isFinite(width))
        return element.offsetWidth;

    return style.boxSizing === "border-box"
        ? width
        : width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
}

// Rounded to the browser's layout unit (1/64 px): a height a float's error under the title's line height made Chrome drop the
// field's line height to normal and centre its text, half a pixel lower than the title's line box sets it.
function layoutUnits(value: number): string {
    return `${Math.round(value * 64) / 64}px`;
}
