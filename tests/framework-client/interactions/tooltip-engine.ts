// `node --test` loads this module as it is (the validation engine's test): `.ts` on the value imports.
import { ActionBarClass, CellFocusAttribute, ContextMenuOwnerAttribute, ItemsViewAccordionClass, ItemsViewClass, ItemsViewItemClass, ItemsViewStackClass, KeyValueActionRowClass, OrientationVerticalClass, PointerFocusAttribute, TableCellClass, TableRowClass, TooltipAccentAttribute, TooltipAttribute, TooltipBodyClass, TooltipCardClass, TooltipCardTopClass, TooltipClass, TooltipContentClass, TooltipImageAttribute, TooltipImageClass, TooltipImagePlacementAttribute, TooltipLinkedClass, TooltipMarkAttribute as MarkAttribute, TooltipPlacementAttribute as PlacementAttribute, TooltipPlainAttribute as PlainAttribute, TooltipPressAttribute as PressAttribute, TooltipSeverityAttribute as SeverityAttribute, TooltipTextAttribute, TooltipTitleAttribute, TooltipTitleClass, TooltipVisibleClass, TreeNodeClass, TreeRowClass, ValidationMarkClass } from "../addressing/dom-attributes.ts";
import { applyInlineMarkup, escapeInlineMarkup, inlineMarkupToPlainText } from "../rendering/inline-markup.ts";
import { onTooltipWordsRewritten } from "../rendering/client-strings.ts";
import { toSafeImageSource } from "../rendering/url-safety.ts";
import type { AnchoredPopupOptions, AnchoredPopupPlacement } from "./anchored-popup.ts";
import { carryPopupGround, isAnchoredPopupPlacement, placeAnchoredPopup, releaseAnchoredPopup } from "./anchored-popup.ts";
import { takesTyping } from "./caret-fields.ts";
import { addedAmong, isClippedOut, isInSight, isLaidOut, observeLine, SightAttributes } from "./element-visibility.ts";
import { escapeIsClaimed } from "./field-escape.ts";
import { LongPress } from "./long-press.ts";
import { onTierChange } from "../rendering/responsive-tier.ts";
import { listen, registerRuntimeCleanup } from "../runtime/cleanup-scope.ts";

// The library's own tooltip, in place of the browser's `title`: one floating element shared by the whole page.
// A control speaking through a mark inside it (a validation dot, `data-ui-tooltip-mark`) shows the mark's tooltip, drawn against the mark.

const TooltipId = TooltipClass;
// A control's own popup trigger while its list or panel is open; a disclosure that is merely expanded names no popup.
const OpenSelector = "[aria-haspopup][aria-expanded=\"true\"]";
// What takes a press for itself: a link or a button inside the part a mark speaks for keeps its own press.
const PressControlSelector = "a[href], button, input, select, textarea, label, [role='button'], [role='link'], [tabindex]";

// The side a tooltip takes when its anchor names none; above, because that covers nothing the reader is about to need.
const DefaultPlacement: AnchoredPopupPlacement = "top";

// Short enough not to be a wait, long enough that crossing a control on the way somewhere else opens nothing.
const ShowDelayMs = 250;
// Long enough to cross the gap between the anchor and the tooltip, where the pointer is over neither.
const HideDelayMs = 200;

// How long after a tooltip was shown the next one opens with no wait, so a row of buttons is not a row of waits.
const RepeatWindowMs = 300;

// Clean air between the tooltip's rounded box and the control's real border.
const AnchorGap = 6;
const TooltipAccentProperty = "--ui-tooltip-accent";
const OwnTooltipSelector = `[${TooltipAttribute}], [${TooltipTitleAttribute}], [${TooltipImageAttribute}]`;

let tooltip: HTMLElement | null = null;
// Also the record of whether a tooltip is on screen; any element works, an SVG shape too, since only its box and attributes are read.
let anchor: Element | null = null;
// The cell or inner node the open row tooltip aligns its cross axis to, kept across live word updates on the same row.
let anchorCross: Element | undefined;
// The element naming the tooltip in its `aria-describedby`: the one inside the anchor the focus stands on, as a field's own input.
let described: Element | null = null;
// A mark whose control holds the focus: its tooltip is the focus's, and the pointer crossing the page neither replaces nor closes it.
let pinned: Element | null = null;
// A control a press opened (a caption's badge): its tooltip stays, whatever the pointer crosses, until the next press anywhere.
let held: Element | null = null;
let showTimer = 0;
// What the pending timer will show: a caller naming the same target again while it waits updates the words, not the wait.
let scheduled: { readonly target: Element; words: string | undefined; origin: Element | null } | null = null;
let hideTimer = 0;
let lastHiddenAt = 0;
let started = false;

/**
 * Words a part of the page speaks with where it wrote no tooltip of its own — a folded menu's hidden title, a rail's cut label: the
 * element under the pointer or the focus that speaks through the provider, and its words as they stand (null or empty says nothing).
 * The engine's own rules open and close them, as any tooltip's.
 */
export type TooltipWordsProvider = {
    anchor(target: Element): Element | null;
    words(anchor: Element): string | null;
    /** The side the words take where the anchor names none (a rail's title beside it, toward the content); unset, the default. */
    placement?(anchor: Element): AnchoredPopupPlacement | null;
    /** Words that follow the anchor's own tooltip where it wrote one (a control's key chord after "Save"); unset, nothing. */
    after?(anchor: Element): string | null;
};

const providers = new Set<TooltipWordsProvider>();

/** Registers words for elements that write no tooltip; registering one provider twice keeps it once, and answers a disposer. */
export function registerTooltipWords(provider: TooltipWordsProvider): () => void {
    providers.add(provider);
    registerRuntimeCleanup(() => providers.delete(provider));

    return () => {
        providers.delete(provider);
    };
}

export function startTooltips(root: ParentNode = document): void {
    if (started)
        return;

    started = true;
    const stopWordsWatch = onTooltipWordsRewritten(element => updateTooltip(element));
    registerRuntimeCleanup(() => {
        started = false;
        stopWordsWatch();
        dismiss();
        orphanWatch?.disconnect();
        orphanWatch = null;
        tooltip?.remove();
        tooltip = null;
    });

    const host = root instanceof Document ? root : document;

    // Capture, because a control may stop the event on its own bubble path; over/out rather than enter/leave, which do not bubble.
    listen(host, "pointerover", onPointerOver, true);
    listen(host, "pointerout", onPointerOut, true);
    listen(host, "focusin", onFocusIn, true);
    listen(host, "focusout", onFocusOut, true);
    listen(host, "scroll", onScroll, { capture: true, passive: true });
    listen(host, "pointerdown", onPointerDown, true);
    listen(host, "click", onClick, true);
    // The context menu's long press, answered with the words: its release presses nothing, caught on the window ahead of every
    // engine's click on the document.
    new LongPress({ root: host, first: window, holds: holdsWords, answer: showHeld });
    // On the window, ahead of every closer on the document: a tooltip on screen is the innermost thing Escape can take away.
    listen(window, "keydown", onKeyDown, true);
    listen(window, "blur", dismiss);
    // A tier's Visibility hides a control with no change in the tree.
    onTierChange(dropOrphan);
}

function onPointerOver(event: Event): void {
    dropOrphan(false);

    // Inside the tooltip itself: the reader is heading for a link in it, so the scheduled close is called off.
    if (isInsideTooltip(event.target)) {
        window.clearTimeout(hideTimer);
        return;
    }

    const origin = event.target instanceof Element ? event.target : null;
    const target = findAnchor(origin);

    if (target === null || target === anchor)
        return;

    schedule(target, undefined, origin);
}

/**
 * Closes a tooltip whose control the page redrew away or, unless `sight` is off, put out of sight, since no pointerout comes for
 * either; off, only a removal is asked about, which reads no style.
 */
function dropOrphan(sight = true): void {
    if (anchor === null || (anchor.isConnected && (!sight || isInSight(anchor))))
        return;

    dismiss();
}

/** Closes a tooltip whose control the scroll just took out of sight, where it would float against nothing the reader sees. */
function onScroll(event: Event): void {
    dropOrphan();

    if (anchor === null)
        return;

    // Only a scroll of a box around the anchor, or of the page, can move it out of sight.
    const scrolled = event.target;

    if (scrolled instanceof Node && !(scrolled instanceof Document) && !scrolled.contains(anchor))
        return;

    if (isClippedOut(anchorCross ?? placementAnchor(anchor)))
        dismiss();
}

/**
 * The visible box the tooltip stands against: a dot in a row's text (`ui-validation-mark`) is its own anchor, while an unpainted inner
 * mark speaking for an enclosing `[data-ui-tooltip-mark]` host (a field's validation box, a folded panel's switch) places against that host.
 */
function placementAnchor(target: Element): Element {
    if (target.classList.contains(ValidationMarkClass))
        return target;

    const host = target.parentElement?.closest(`[${MarkAttribute}]`) ?? null;

    return host !== null && findOwnAnchor(host) === target ? host : target;
}

function onPointerOut(event: Event): void {
    if (pinned !== null || held !== null)
        return;

    const related = (event as PointerEvent).relatedTarget;
    // The one on screen, else the one waiting to open: leaving either calls it off.
    const current = anchor ?? scheduled?.target ?? null;
    const area = current === null ? null : hoverArea(current);

    // Moving onto another part of the same area is not leaving it, and neither is moving onto the tooltip.
    if (related instanceof Node && ((area !== null && area.contains(related)) || isInsideTooltip(related)))
        return;

    if (isInsideTooltip(event.target) || (area !== null && event.target instanceof Node && area.contains(event.target)))
        hide(false);
}

/**
 * What the pointer stands over while it asks for an anchor's words: the control a mark speaks for — a closed row's whole value, a
 * field around its corner mark — else the anchor itself; left from anywhere in it, the words go.
 */
function hoverArea(target: Element): Element {
    const host = target.parentElement?.closest(`[${MarkAttribute}]`) ?? null;

    return host !== null && findOwnAnchor(host) === target ? host : target;
}

// A keyboard focus opens the control's tooltip at once.
function onFocusIn(event: Event): void {
    const origin = event.target instanceof Element ? event.target : null;

    // A focus the pointer gave opens nothing of its own: the pointer's hover does, after its wait.
    if (origin !== null && origin.hasAttribute(PointerFocusAttribute))
        return;

    const target = findAnchor(origin);

    if (target === null)
        return;

    // A mark's message about the value typed must not come and go with the pointer crossing the row.
    pinned = origin !== null && origin.closest(`[${MarkAttribute}]`) !== null ? target : null;

    show(target, undefined, origin);
}

function onFocusOut(event: Event): void {
    if (findAnchor(event.target) !== anchor)
        return;

    dismiss();
}

/**
 * Escape takes a tooltip on screen away and is spent on it, the popup or dialog behind waiting for the next; one a field or an editor
 * claims (its cancel) is left to it, the tooltip going all the same.
 */
function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || anchor === null || event.defaultPrevented)
        return;

    if (!escapeIsClaimed(event))
        event.preventDefault();

    dismiss();
}

// A press outside makes the tooltip stale; a press inside it is the reader following a link.
function onPointerDown(event: Event): void {
    if (isInsideTooltip(event.target))
        return;

    const origin = event.target instanceof Element ? event.target : null;
    const target = pressAnchor(origin);

    // A control whose words are all it holds shows them on a press, the only way a touch can ask; a second press takes them away.
    if (target !== null) {
        if (held === target) {
            hide(true);
            return;
        }

        dismiss();
        show(target, undefined, origin);
        held = anchor;
        return;
    }

    if (pinned === null)
        hide(true);
}

// A finger held still on a control with words and no context menu asks for them, as Android's long press does: a touch never hovers,
// and a glyph alone (or a line cut short) named nothing on a phone. A context menu's owner keeps the long press for its menu, a field
// for its caret, and a control whose words a press shows has them already. The words stay until the next press.
const ContextMenuOwnerSelector = `[${ContextMenuOwnerAttribute}]`;

function holdsWords(target: Element): boolean {
    const words = target.closest(ContextMenuOwnerSelector) === null && !takesTyping(target) ? findAnchor(target) : null;

    return words !== null && !words.hasAttribute(PressAttribute);
}

function showHeld(target: Element): boolean {
    const words = findAnchor(target);

    if (words === null)
        return false;

    dismiss();
    show(words, undefined, target);
    held = anchor;

    return true;
}

// The press on a control whose words are all it holds asked for them and nothing else: a checkbox's label around it would tick the box,
// and a field's caption would hand the focus to the field, which closes them.
function onClick(event: Event): void {
    if (pressAnchor(event.target) !== null)
        event.preventDefault();
}

/** The anchor a press asks for words from, unless the press landed on a control of its own between the two (a link in a row's value). */
function pressAnchor(target: EventTarget | null): Element | null {
    const anchor = findAnchor(target);

    if (anchor === null || !anchor.hasAttribute(PressAttribute) || !(target instanceof Element))
        return null;

    const control = target.closest(PressControlSelector);

    return control === null || control.contains(anchor) ? anchor : null;
}

function isInsideTooltip(target: EventTarget | null): boolean {
    return tooltip !== null && target instanceof Node && tooltip.contains(target);
}

function findAnchor(target: EventTarget | null): Element | null {
    if (!(target instanceof Element))
        return null;

    const own = findOwnAnchor(target);

    // A provider's element inside the one with a tooltip of its own is nearer the reader and speaks first; a written tooltip on the
    // element itself wins, which a provider is not asked about.
    for (const provider of providers) {
        const provided = provider.anchor(target);

        if (provided !== null && (own === null || (own !== provided && own.contains(provided))) && providedWords(provided).length > 0)
            return provided;
    }

    return own;
}

function findOwnAnchor(target: Element): Element | null {
    const element = target.closest(`${OwnTooltipSelector}, [${MarkAttribute}]`);

    if (element === null)
        return null;

    // A tooltip of the control's own — one a controller wrote — is the control's; with none, the mark inside it speaks for it, a
    // validation mark before any other words inside (a value's text with a tooltip of its own, beside its row's mark).
    const spoken = hasOwnTooltipAttribute(element)
        ? element
        : element.querySelector(`[${TooltipAttribute}][${SeverityAttribute}]`) ?? element.querySelector(OwnTooltipSelector);

    if (spoken === null)
        return null;

    return hasOwnTooltip(spoken) ? spoken : null;
}

function hasOwnTooltipAttribute(element: Element): boolean {
    return element.hasAttribute(TooltipAttribute) || element.hasAttribute(TooltipTitleAttribute) || element.hasAttribute(TooltipImageAttribute);
}

function hasOwnTooltip(element: Element): boolean {
    return (element.getAttribute(TooltipAttribute) ?? "").trim().length > 0
        || (element.getAttribute(TooltipTitleAttribute) ?? "").trim().length > 0
        || readSafeTooltipImage(element) !== null;
}

function readTooltipTitle(element: Element): string {
    return (element.getAttribute(TooltipTitleAttribute) ?? "").trim();
}

function readSafeTooltipImage(element: Element): string | null {
    const raw = element.getAttribute(TooltipImageAttribute);

    return raw === null ? null : toSafeImageSource(raw) ?? null;
}

function readTooltipImagePlacement(element: Element): "start" | "top" {
    return element.getAttribute(TooltipImagePlacementAttribute) === "top" ? "top" : "start";
}

/**
 * An anchor's words: its own tooltip and what a provider adds after it, else what a provider says for it. Its own shown as written
 * where it is marked so (`TooltipPlain`): a name a person typed, never read as markup.
 */
function anchorWords(target: Element): string {
    const own = (target.getAttribute(TooltipAttribute) ?? "").trim();

    if (own.length === 0)
        return providedWords(target);

    return (target.hasAttribute(PlainAttribute) ? escapeInlineMarkup(own) : own) + wordsAfter(target);
}

function wordsAfter(target: Element): string {
    let after = "";

    for (const provider of providers) {
        const words = provider.anchor(target) === target ? provider.after?.(target)?.trim() ?? "" : "";

        if (words.length > 0)
            after += ` ${words}`;
    }

    return after;
}

function providedWords(target: Element): string {
    for (const provider of providers) {
        if (provider.anchor(target) !== target)
            continue;

        const words = provider.words(target)?.trim() ?? "";

        if (words.length > 0)
            return words;
    }

    return "";
}

function schedule(target: Element, words?: string, origin: Element | null = null): void {
    if (pinned !== null || held !== null)
        return;

    window.clearTimeout(hideTimer);

    // Asked again for the target already waiting: the newest words, at the end of the same wait.
    if (scheduled !== null && scheduled.target === target) {
        scheduled.words = words;

        if (origin !== null)
            scheduled.origin = origin;

        return;
    }

    window.clearTimeout(showTimer);
    scheduled = null;

    // One already on screen belongs to the control just left: it goes at once, and the new one takes its place at once.
    if (anchor !== null) {
        hide(true);
        show(target, words, origin);
        return;
    }

    const immediate = Date.now() - lastHiddenAt < RepeatWindowMs;

    if (immediate) {
        show(target, words, origin);
        return;
    }

    scheduled = { target, words, origin };
    showTimer = window.setTimeout(() => {
        const pending = scheduled;

        scheduled = null;

        if (pending !== null)
            show(pending.target, pending.words, pending.origin);
    }, ShowDelayMs);
}

function show(target: Element, words?: string, origin: Element | null = null, keptCross?: Element): void {
    const text = (words ?? anchorWords(target)).trim();
    const cardTitle = words === undefined ? readTooltipTitle(target) : "";
    const cardImage = words === undefined ? readSafeTooltipImage(target) : null;
    const isCard = cardTitle.length > 0 || cardImage !== null;
    const imageTop = isCard && cardImage !== null && readTooltipImagePlacement(target) === "top";
    const box = placementAnchor(target);
    const placementOptions = resolvePlacementOptions(target, box, origin, keptCross);
    const sightBox = placementOptions.crossAnchor ?? box;

    // A control scrolled out of its box (a field at the top of a dialog scrolled down) would have its words float outside the box, and
    // one not laid out (a mark its host shows only now and then) would have them float at the page's corner.
    if ((!isCard && text.length === 0) || !target.isConnected || !isLaidOut(target) || isOpen(box) || isClippedOut(sightBox))
        return;

    window.clearTimeout(showTimer);
    window.clearTimeout(hideTimer);
    scheduled = null;

    const element = ensureTooltip();

    element.classList.toggle(TooltipCardClass, isCard);
    element.classList.toggle(TooltipCardTopClass, imageTop);

    if (isCard) {
        renderCardTooltip(element, target, box, cardTitle, cardImage, text);
    }
    else {
        // Nothing in a tooltip can be pressed, so a fold in it is written open.
        applyInlineMarkup(element, text, { staticFolds: true });
    }

    element.classList.toggle(TooltipLinkedClass, element.querySelector("a[href]") !== null);
    element.classList.add(TooltipVisibleClass);

    anchor = target;
    anchorCross = placementOptions.crossAnchor;

    // The control names its tooltip; the element is aria-hidden, so the text is announced once, from the control.
    describe(describedElement(target));
    const plainBody = inlineMarkupToPlainText(text);
    const plainText = cardTitle.length > 0
        ? (plainBody.length > 0 ? `${cardTitle}\n${plainBody}` : cardTitle)
        : plainBody;
    element.setAttribute(TooltipTextAttribute, plainText);
    wearAccent(target, element);

    carryPopupGround(box, element);

    // Against the control's real box with a clean 6 px gap and no arrow beak, so start/end edges align to 0 px.
    placeAnchoredPopup(box, element, placementOptions);
    watchOrphan();
}

function renderCardTooltip(element: HTMLElement, target: Element, box: Element, title: string, imageSource: string | null, bodyMarkup: string): void {
    element.replaceChildren();

    if (imageSource !== null) {
        const image = document.createElement("img");

        image.className = TooltipImageClass;
        image.setAttribute("src", imageSource);
        image.setAttribute("alt", "");
        image.setAttribute("decoding", "async");
        image.addEventListener("error", () => {
            image.hidden = true;
            element.classList.remove(TooltipCardTopClass);

            if (anchor === target && tooltip !== null)
                placeAnchoredPopup(box, tooltip, resolvePlacementOptions(target, box, null, anchorCross));
        }, { once: true });
        element.append(image);
    }

    if (title.length > 0 || bodyMarkup.length > 0) {
        const content = document.createElement("div");

        content.className = TooltipContentClass;

        if (title.length > 0) {
            const heading = document.createElement("div");

            heading.className = TooltipTitleClass;
            heading.textContent = title;
            content.append(heading);
        }

        if (bodyMarkup.length > 0) {
            const body = document.createElement("div");

            body.className = TooltipBodyClass;
            applyInlineMarkup(body, bodyMarkup, { staticFolds: true });
            content.append(body);
        }

        element.append(content);
    }
}

// The page redrawing the anchor away (a touch's tap that re-rendered it) or putting it out of sight (a closed dialog, a fold) sends no
// pointerout and, on a phone, no next pointerover: while the words are on screen, a change in the tree takes them away once their
// anchor has left it, and a change of the anchor's or anything above it once it is out of sight — not the page's every class.
let orphanWatch: MutationObserver | null = null;
const SightFilter: string[] = [...SightAttributes];

function watchOrphan(): void {
    if (typeof MutationObserver === "undefined" || anchor === null)
        return;

    orphanWatch ??= new MutationObserver(records => answerTreeChange(records));
    orphanWatch.disconnect();
    orphanWatch.observe(document.documentElement, { childList: true, subtree: true });
    observeLine(orphanWatch, anchor, SightFilter);
}

/** A change of the anchor's line asks whether it is in sight; one of the tree alone, only whether it left — unless it moved the anchor. */
function answerTreeChange(records: readonly MutationRecord[]): void {
    const moved = anchor !== null && addedAmong(records, [anchor]).size > 0;

    dropOrphan(moved || records.some(record => record.type === "attributes"));

    if (moved && anchor !== null && orphanWatch !== null)
        observeLine(orphanWatch, anchor, SightFilter);
}

// A control whose own list or panel is open says nothing, however the tooltip was asked for: it stood over the options just opened.
// Nor does a host its action bar stands over: the bar takes the place the words would, a graph's card has both above it.
function isOpen(target: Element): boolean {
    return target.matches(OpenSelector) || target.querySelector(OpenSelector) !== null || target.querySelector(`:scope > .${ActionBarClass}`) !== null;
}

/** The element a screen reader stands on for the anchor: the focused one inside it (a field's own input), else the anchor itself. */
function describedElement(target: Element): Element {
    const active = document.activeElement;

    return active !== null && target.contains(active) ? active : target;
}

/** Adds the tooltip to what an element is described by, beside its own descriptions, and takes it off the one that named it before. */
function describe(element: Element): void {
    // Taken over from another control without closing between (a focus, a pin, a package's words): that one stops naming it.
    if (described !== null && described !== element)
        undescribe();

    const ids = describedBy(element);

    if (!ids.includes(TooltipId))
        element.setAttribute("aria-describedby", [...ids, TooltipId].join(" "));

    described = element;
}

/** Takes the tooltip off what its element is described by, leaving the element's own descriptions as they were. */
function undescribe(): void {
    if (described === null)
        return;

    const ids = describedBy(described).filter(id => id !== TooltipId);

    if (ids.length === 0)
        described.removeAttribute("aria-describedby");
    else
        described.setAttribute("aria-describedby", ids.join(" "));

    described = null;
}

function describedBy(element: Element): string[] {
    return (element.getAttribute("aria-describedby") ?? "").split(" ").filter(id => id.length > 0);
}

/** A validation mark's words wear its severity, and an anchor naming `--ui-tooltip-accent` or `data-ui-tooltip-accent` wears its own colour; anything else takes both off. */
function wearAccent(target: Element, element: HTMLElement): void {
    const severity = target.getAttribute(SeverityAttribute);

    if (severity !== null) {
        element.setAttribute(SeverityAttribute, severity);
        element.removeAttribute(TooltipAccentAttribute);
        element.style.removeProperty(TooltipAccentProperty);
        return;
    }

    element.removeAttribute(SeverityAttribute);

    const accent = readTooltipAccent(target);

    if (accent.length > 0) {
        element.setAttribute(TooltipAccentAttribute, "");
        element.style.setProperty(TooltipAccentProperty, accent);
    }
    else {
        element.removeAttribute(TooltipAccentAttribute);
        element.style.removeProperty(TooltipAccentProperty);
    }
}

function readTooltipAccent(target: Element): string {
    const written = (target.getAttribute(TooltipAccentAttribute) ?? "").trim();

    if (written.length > 0)
        return written;

    const computed = getComputedStyle(target).getPropertyValue(TooltipAccentProperty).trim();

    if (computed.length > 0 && computed !== "transparent" && computed !== "rgba(0, 0, 0, 0)")
        return computed;

    const style = (target as HTMLElement).style;
    const inline = typeof style?.getPropertyValue === "function" ? style.getPropertyValue(TooltipAccentProperty).trim() : "";

    return inline === "transparent" || inline === "rgba(0, 0, 0, 0)" ? "" : inline;
}

/** How a package's tooltip opens. */
export type TooltipShowOptions = {
    /** Wait as a hover does, for words following a passing pointer (a chart's crosshair); unset opens at once. */
    readonly delay?: boolean;
    /** The words as written, not inline markup: a name or a value of the package's own (a series called `p*q`). */
    readonly plain?: boolean;
};

/** Shows a tooltip of the caller's own words against an element, whatever the element says for itself. */
function showTooltipWith(target: Element, given: string, options?: TooltipShowOptions): void {
    const words = options?.plain === true ? escapeInlineMarkup(given) : given;

    // Already on screen for this target: the words change in place, with no wait.
    if (options?.delay === true && anchor !== target)
        schedule(target, words);
    else
        show(target, words);
}

/** Closes the tooltip on screen at once, however it was opened. */
function closeTooltip(): void {
    hide(true);
}

/** The page's one tooltip as a package reaches it: shown with the package's own words, closed by `hide` or by the reader pointing elsewhere. */
export type Tooltips = {
    show(target: Element, words: string, options?: TooltipShowOptions): void;
    hide(): void;
    /** Registers words for elements that write no tooltip of their own; answers what unregisters the provider. */
    register(provider: TooltipWordsProvider): () => void;
    /** A caption or a value made safe to stand among words a tooltip reads as inline markup (`UIInlineMarkup.Escape`'s twin). */
    escape(text: string): string;
};

export const tooltips: Tooltips = { show: showTooltipWith, hide: closeTooltip, register: registerTooltipWords, escape: escapeInlineMarkup };

/** Opens an anchor's tooltip until focus leaves its control — for a mark appearing under typing, with no focus event to open on. */
export function pinTooltip(element: Element): void {
    pinned = element;
    show(element);
}

/** Redraws the tooltip on screen from its element's words where it stands; words taken away close it. */
export function updateTooltip(element: Element): void {
    if (anchor !== element)
        return;

    if (!hasOwnTooltip(element)) {
        dismiss();
        return;
    }

    show(element, undefined, null, anchorCross);
}

function resolvePlacementOptions(target: Element, box: Element, origin: Element | null, keptCross?: Element): AnchoredPopupOptions {
    // Words a provider speaks with take the side it names whenever they are the provider's (the anchor has no tooltip of its own):
    // the anchor's placement attribute is its own tooltip's, so it is not asked first.
    if (!hasOwnTooltip(target)) {
        for (const provider of providers) {
            const placement = provider.anchor(target) === target ? provider.placement?.(target) ?? null : null;

            if (placement !== null)
                return { placement, gap: AnchorGap };
        }
    }

    const token = target.getAttribute(PlacementAttribute);

    if (token !== null && isAnchoredPopupPlacement(token))
        return { placement: token, gap: AnchorGap };

    const rowPlacement = resolveRowPlacement(box, origin, keptCross);

    return rowPlacement !== null
        ? { ...rowPlacement, gap: AnchorGap }
        : { placement: DefaultPlacement, gap: AnchorGap };
}

/**
 * Wide row surfaces default to `top-start` instead of floating at the horizontal midpoint of a full-width row: a table or data-grid row
 * snaps its cross axis to the hovered or cursor-focused cell so moving down one column keeps `0 px` horizontal drift, a tree row aligns
 * to its indented node face, and a key-value or vertical stack/accordion list row aligns to its leading edge.
 */
function resolveRowPlacement(
    box: Element,
    origin: Element | null,
    keptCross?: Element
): { readonly placement: AnchoredPopupPlacement; readonly crossAnchor?: Element } | null {
    if (box.classList.contains(TableRowClass)) {
        const crossAnchor = keptCross !== undefined && keptCross.isConnected && box.contains(keptCross)
            ? keptCross
            : findTableRowCell(box, origin);

        return crossAnchor === undefined ? { placement: "top-start" } : { placement: "top-start", crossAnchor };
    }

    if (box.classList.contains(TreeRowClass)) {
        const node = box.querySelector(`.${TreeNodeClass}`) ?? undefined;

        return node === undefined ? { placement: "top-start" } : { placement: "top-start", crossAnchor: node };
    }

    if (box.classList.contains(TreeNodeClass) || box.classList.contains(KeyValueActionRowClass) || isVerticalItemsViewRow(box))
        return { placement: "top-start" };

    return null;
}

function findTableRowCell(row: Element, origin: Element | null): Element | undefined {
    for (let current = origin; current !== null && current !== row; current = current.parentElement) {
        if (current.parentElement === row && current.classList.contains(TableCellClass))
            return current;
    }

    for (const child of row.children) {
        if (child.hasAttribute(CellFocusAttribute) && child.classList.contains(TableCellClass))
            return child;
    }

    return undefined;
}

function isVerticalItemsViewRow(box: Element): boolean {
    const item = box.classList.contains(ItemsViewItemClass)
        ? box
        : box.parentElement?.classList.contains(ItemsViewItemClass) === true
            ? box.parentElement
            : null;
    const view = item?.parentElement?.parentElement ?? null;

    if (view === null || !view.classList.contains(ItemsViewClass))
        return false;

    return view.classList.contains(ItemsViewAccordionClass)
        || (view.classList.contains(ItemsViewStackClass) && view.classList.contains(OrientationVerticalClass));
}

/** Takes the words away at once, a focus-pinned mark's too. */
function dismiss(): void {
    pinned = null;
    hide(true);
}

function hide(immediate: boolean): void {
    window.clearTimeout(showTimer);
    window.clearTimeout(hideTimer);
    scheduled = null;

    const close = (): void => {
        // Nothing was on screen, so this call only cancelled a pending open and must not arm the repeat window.
        if (anchor === null)
            return;

        undescribe();
        anchor = null;
        anchorCross = undefined;
        held = null;
        orphanWatch?.disconnect();

        if (tooltip !== null) {
            tooltip.classList.remove(TooltipVisibleClass);
            releaseAnchoredPopup(tooltip);
        }

        lastHiddenAt = Date.now();
    };

    if (immediate)
        close();
    else
        hideTimer = window.setTimeout(close, HideDelayMs);
}

function ensureTooltip(): HTMLElement {
    if (tooltip !== null && tooltip.isConnected)
        return tooltip;

    tooltip = document.createElement("div");
    tooltip.id = TooltipId;
    tooltip.className = TooltipClass;
    tooltip.setAttribute("role", "tooltip");
    tooltip.setAttribute("aria-hidden", "true");

    document.body.append(tooltip);

    return tooltip;
}
