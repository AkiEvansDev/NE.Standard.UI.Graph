// A strip of captions that does not fit: the ones past the room are hidden, never wrapped or scrolled, and a "…" control lists them.
// One fitter serves the tabs component's strip and the tabs view's — the selected tab kept, every tab listed — and the command bar's
// row, whose trailing commands go and are the ones listed.

import { ComponentKeyAttribute, DisabledClass, SmallGhostButtonClasses, TabOverflowEntryClass, TabOverflowEntryCurrentClass, TabOverflowMenuClass, TabOverflowMenuOpenClass } from "../addressing/dom-attributes.ts";
import { registerRuntimeCleanup, trackObserver } from "../runtime/cleanup-scope.ts";
import { carryPopupGround } from "./anchored-popup.ts";
import { isMouseMove } from "./popup-focus.ts";
import { isInert } from "./interactive-state.ts";
import { OwnedPopups } from "./owned-popup.ts";
import { followPointer, handleChoiceListKey, openChoiceList } from "./popup-list.ts";

/** One kind of strip as the fitter sees it: its classes, and its engine's answers to a refit and a pick from the list. */
export type StripFitterOptions = {
    /** The strip's root class; a watched room answers to the root around it. */
    readonly rootClass: string;
    /** On the root while a caption is hidden, which shows the "…" control. */
    readonly overflowingClass: string;
    /** On the root while trailing `actions` wrap onto their own row because even the kept caption cannot fit beside them. */
    readonly actionsWrappedClass?: string;
    /** Whether the strip wraps or stacks its captions rather than hiding them — ShowOverflow off, a wrapping or vertical bar. */
    readonly wraps: (root: HTMLElement) => boolean;
    /** On a caption past the room. */
    readonly hiddenClass: string;
    /**
     * Hides from the first caption past the room to the end, the strip's order being its priority (a command bar), and watches
     * each caption's own width, which a bound label changes; otherwise the selected caption is kept and each other one is hidden
     * by its own width (a tab strip).
     */
    readonly trailing?: boolean;
    /** Lays a strip out again: the width of its room or its ShowOverflow changed. */
    readonly refit: (root: HTMLElement) => void;
    /** A tab picked from the list, by its key. */
    readonly pick: (root: HTMLElement, key: string) => void;
};

/** Where one strip's captions stand at this layout. */
export type StripLayout = {
    /** The box whose width the captions share; in trailing mode, the one the "…" control stands at the end of. */
    readonly room: HTMLElement;
    readonly button: HTMLElement;
    /** The captions in strip order; a caption not laid out at all is not among them. */
    readonly captions: readonly HTMLElement[];
    readonly selected: HTMLElement | null;
    /** Trailing actions sharing the band with `room`; wrapped onto their own row when even the kept caption and "…" cannot fit beside them. */
    readonly actions?: HTMLElement | null;
};

export type StripOverflowEntry = {
    readonly key: string;
    readonly title: string;
    readonly current: boolean;
    /** A disabled tab: listed, as a disabled menu entry is, but neither reached by the arrows nor picked. */
    readonly disabled: boolean;
};

export class StripFitter {
    private readonly options: StripFitterOptions;
    private readonly list: StripOverflowMenu;

    // Width, wrap and the space between the captions at the last fit: a room growing taller changes nothing, and the fit's own class changes are
    // not a switch.
    private readonly fittedWidths = new WeakMap<Element, number>();
    private readonly wraps = new WeakMap<Element, boolean>();
    private readonly spacings = new WeakMap<Element, StripSpacing>();

    // A strip is fitted again whenever its room's width changes (a trailing strip's, a caption's too); observed on first sight, and
    // fitted once however many of its boxes changed together.
    private readonly resizes = typeof ResizeObserver === "function"
        ? new ResizeObserver((entries, observer) => {
            const roots = new Set<HTMLElement>();

            for (const entry of entries) {
                // A strip gone from the page is let go: observed, its whole subtree would stay alive as long as the page.
                if (!entry.target.isConnected) {
                    observer.unobserve(entry.target);
                    continue;
                }

                const root = entry.target.closest<HTMLElement>(`.${this.options.rootClass}`);

                if (root === null || this.fittedWidths.get(entry.target) === entry.contentRect.width)
                    continue;

                this.fittedWidths.set(entry.target, entry.contentRect.width);
                roots.add(root);
            }

            for (const root of roots)
                this.options.refit(root);
        })
        : null;

    // ShowOverflow switched live is a root class the engines' observers miss, and a Spacing patched live the root's style, which
    // moves the captions with no box changing size; only the root's own class and style are watched, so the rest cost nothing.
    private readonly switches = typeof MutationObserver === "function"
        ? new MutationObserver(records => {
            const roots = new Set<HTMLElement>();

            for (const record of records) {
                if (record.target instanceof HTMLElement && (this.wraps.get(record.target) !== this.options.wraps(record.target) || this.spacingChanged(record.target)))
                    roots.add(record.target);
            }

            for (const root of roots)
                this.options.refit(root);
        })
        : null;

    public constructor(options: StripFitterOptions) {
        this.options = options;
        this.list = new StripOverflowMenu(options.pick);
        trackObserver(this.resizes);
        trackObserver(this.switches);
        registerRuntimeCleanup(() => this.list.dispose());
    }

    /** Hides the captions past the strip's room and shows the "…" control when any is hidden; a wrapping strip hides none. */
    public fit(root: HTMLElement, layout: StripLayout): void {
        // Watched whatever the strip does with its captions: a room that changed size has a strip of another height under it.
        this.resizes?.observe(layout.room);
        if (layout.actions !== undefined && layout.actions !== null)
            this.resizes?.observe(layout.actions);

        this.switches?.observe(root, { attributeFilter: ["class", "style"] });

        const actionsWrappedClass = this.options.actionsWrappedClass;
        if (actionsWrappedClass !== undefined)
            root.classList.remove(actionsWrappedClass);

        const canWrapActions = actionsWrappedClass !== undefined
            && layout.actions !== undefined
            && layout.actions !== null
            && !layout.actions.hidden
            && layout.actions.getBoundingClientRect().width > 0;
        const wraps = this.options.wraps(root);
        const host = layout.captions[0]?.parentElement ?? null;

        this.wraps.set(root, wraps);
        this.spacings.set(root, { host, spacing: spacingOf(host) });

        if (wraps) {
            for (const caption of layout.captions)
                caption.classList.remove(this.options.hiddenClass);

            root.classList.remove(this.options.overflowingClass);

            if (canWrapActions && layout.room.clientWidth > 0 && layout.captions.some(caption => caption.getBoundingClientRect().width > layout.room.clientWidth))
                root.classList.add(actionsWrappedClass);

            this.closeListOf(root);
            return;
        }

        // Whether the captions fit is measured with the "…" control hidden: a strip only as wide as its captions grows by the control,
        // so with it shown everything would fit, and taking it off would shrink the strip into the next fit, a fit that never settles.
        // Shown only once a caption has to go, so it has a width to leave room for.
        root.classList.remove(this.options.overflowingClass);

        const showButton = (): void => root.classList.add(this.options.overflowingClass);
        let overflowing: boolean;

        if (this.options.trailing === true) {
            overflowing = this.fitTrailing(layout, showButton);
        }
        else {
            let stripFit = fitStrip({ ...layout, hiddenClass: this.options.hiddenClass, showButton });

            if (stripFit.cramped && canWrapActions) {
                root.classList.remove(this.options.overflowingClass);
                root.classList.add(actionsWrappedClass);
                stripFit = fitStrip({ ...layout, hiddenClass: this.options.hiddenClass, showButton });
            }

            overflowing = stripFit.overflowing;
        }

        root.classList.toggle(this.options.overflowingClass, overflowing);

        if (!overflowing)
            this.closeListOf(root);
    }

    private spacingChanged(root: HTMLElement): boolean {
        const fitted = this.spacings.get(root);

        return fitted !== undefined && spacingOf(fitted.host) !== fitted.spacing;
    }

    private fitTrailing(layout: StripLayout, showButton: () => void): boolean {
        for (const caption of layout.captions)
            this.resizes?.observe(caption);

        return fitTrailing(layout, this.options.hiddenClass, showButton);
    }

    private closeListOf(root: HTMLElement): void {
        if (this.list.isOpenFor(root))
            this.list.close();
    }

    /** Opens the list of every tab under the "…" control, or closes it when it is already open for this strip. */
    public toggleList(root: HTMLElement, button: HTMLElement, entries: () => readonly StripOverflowEntry[]): void {
        if (this.list.isOpenFor(root)) {
            this.list.close();
            return;
        }

        this.list.open(button, root, entries());
    }
}

/** The box the captions stand in and the space between them at the last fit. */
type StripSpacing = { readonly host: HTMLElement | null; readonly spacing: string };

/** The space between the captions as their box lays them out, `""` with none to read. */
function spacingOf(host: HTMLElement | null): string {
    return host === null ? "" : getComputedStyle(host).columnGap ?? "";
}

type StripFit = StripLayout & {
    readonly hiddenClass: string;
    /** Shows the "…" control, once a caption has to go. */
    readonly showButton: () => void;
};

type StripFitResult = {
    readonly overflowing: boolean;
    /** Even the kept caption and "…" exceed `room.clientWidth`. */
    readonly cramped: boolean;
};

/** Hides the captions past the room, keeping the selected one whatever its place; answers whether any is hidden and whether the kept caption still overflows. */
function fitStrip(fit: StripFit): StripFitResult {
    for (const caption of fit.captions)
        caption.classList.remove(fit.hiddenClass);

    // Measured with every caption shown, in one read, so the pass forces one layout.
    const widths = fit.captions.map(caption => caption.getBoundingClientRect().width);
    let total = 0;

    for (const width of widths)
        total += width;

    if (total <= fit.room.clientWidth)
        return { overflowing: false, cramped: false };

    fit.showButton();

    const available = fit.room.clientWidth - fit.button.getBoundingClientRect().width;
    let used = fit.selected === null ? 0 : widths[fit.captions.indexOf(fit.selected)] ?? 0;

    for (let i = 0; i < fit.captions.length; i++) {
        const caption = fit.captions[i];

        if (caption === fit.selected)
            continue;

        if (used + widths[i] <= available)
            used += widths[i];
        else
            caption.classList.add(fit.hiddenClass);
    }

    return { overflowing: true, cramped: fit.room.clientWidth > 0 && used > available };
}

/**
 * Hides every caption from the first that ends past the room left before the "…" control, shown only once one has to go, and answers
 * whether any is hidden. Measured from the room's left edge, so the gaps and separators between captions count.
 */
function fitTrailing(layout: StripLayout, hiddenClass: string, showButton: () => void): boolean {
    for (const caption of layout.captions)
        caption.classList.remove(hiddenClass);

    const style = getComputedStyle(layout.room);
    const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(style.paddingRight) || 0;
    const room = layout.room.getBoundingClientRect();
    const start = room.left + layout.room.clientLeft + paddingLeft;
    const width = layout.room.clientWidth - paddingLeft - paddingRight;

    // Read in one pass, with every caption shown, so the fit forces one layout.
    const ends = layout.captions.map(caption => caption.getBoundingClientRect().right - start);

    if (ends.every(end => end <= width))
        return false;

    showButton();

    // Where the "…" begins, its own margin before it: what is left of the room for the captions.
    const button = layout.button.getBoundingClientRect();
    const buttonStyle = getComputedStyle(layout.button);
    const margin = Number.parseFloat(buttonStyle.marginLeft) || 0;
    const available = button.left - start - margin;
    let past = false;

    for (let i = 0; i < layout.captions.length; i++) {
        past ||= ends[i] > available;

        if (past)
            layout.captions[i].classList.add(hiddenClass);
    }

    return true;
}

/** The list behind the "…" control: the tabs or the commands it holds; one per fitter, anchored to whichever control opened it. */
class StripOverflowMenu {
    private readonly menu: HTMLElement;
    private button: HTMLElement | null = null;

    // The opening control counts as inside: its own click is the engine's toggle.
    private readonly list = new OwnedPopups({
        show: ({ popup }) => popup.classList.add(TabOverflowMenuOpenClass),
        hide: ({ popup }) => {
            popup.classList.remove(TabOverflowMenuOpenClass);
            this.button = null;
        },
        closesWhenReadOnly: false,
        isInside: ({ popup }, path) => path.includes(popup) || (this.button !== null && path.includes(this.button)),
        onWindowBlur: true,
        closesOnTab: true,
        sheetOnPhone: true
    });

    private readonly pick: (strip: HTMLElement, key: string) => void;

    public constructor(pick: (strip: HTMLElement, key: string) => void) {
        this.pick = pick;
        this.menu = document.createElement("div");
        this.menu.className = TabOverflowMenuClass;
        this.menu.setAttribute("role", "menu");
        this.menu.addEventListener("click", domEvent => this.handleClick(domEvent));
        this.menu.addEventListener("keydown", domEvent => this.handleKeydown(domEvent));
        this.menu.addEventListener("pointermove", domEvent => this.handlePointerMove(domEvent));
    }

    /** Whether the list is open for this strip; one list serves every strip a fitter drives. */
    public isOpenFor(strip: HTMLElement): boolean {
        return this.list.isOpen(strip);
    }

    public open(button: HTMLElement, strip: HTMLElement, entries: readonly StripOverflowEntry[]): void {
        this.close();

        this.menu.replaceChildren(...entries.map(createEntry));

        if (this.menu.parentElement === null)
            document.body.appendChild(this.menu);

        // A list of tabs opens on the current one; a list with none (the commands) as every popup list does, by what opened it.
        const current = this.menu.querySelector<HTMLElement>(`.${TabOverflowEntryCurrentClass}`);

        this.button = button;
        carryPopupGround(button, this.menu);

        const opening = { owner: strip, popup: this.menu, anchor: button, placement: { placement: "bottom-end" }, openers: [button], namedBy: button, returnFocus: () => button } as const;

        if (!openChoiceList(this.list, opening, this.entries(), current))
            this.button = null;
    }

    public close(): void {
        this.list.close();
    }

    public dispose(): void {
        this.list.close();
        this.menu.remove();
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const entry = domEvent.target.closest<HTMLElement>(`.${TabOverflowEntryClass}`);
        const key = entry?.getAttribute(ComponentKeyAttribute) ?? null;
        const strip = this.list.current;

        if (entry === null || key === null || strip === null || isInert(entry))
            return;

        this.close();
        this.pick(strip, key);
    }

    /** The arrows, Home and End walk the list, a letter reaches an entry; Tab goes on from the "…" control, the list hanging at the body's end. */
    private handleKeydown(domEvent: KeyboardEvent): void {
        if (!domEvent.defaultPrevented)
            handleChoiceListKey(domEvent, this.entries());
    }

    private handlePointerMove(domEvent: PointerEvent): void {
        if (!isMouseMove(domEvent))
            return;

        const entry = domEvent.target instanceof Element ? domEvent.target.closest<HTMLElement>(`.${TabOverflowEntryClass}`) : null;

        if (entry !== null)
            followPointer(entry, this.entries());
    }

    private entries(): HTMLElement[] {
        return Array.from(this.menu.querySelectorAll<HTMLElement>(`.${TabOverflowEntryClass}`));
    }
}

function createEntry(entry: StripOverflowEntry): HTMLElement {
    const button = document.createElement("button");

    button.type = "button";
    button.className = `${TabOverflowEntryClass} ${SmallGhostButtonClasses}`;
    button.classList.toggle(TabOverflowEntryCurrentClass, entry.current);
    button.setAttribute("role", "menuitem");
    button.setAttribute(ComponentKeyAttribute, entry.key);
    button.textContent = entry.title;

    if (entry.current)
        button.setAttribute("aria-current", "true");

    // The look of any disabled control; aria-disabled rather than `disabled`, so a screen reader still lists it.
    if (entry.disabled) {
        button.classList.add(DisabledClass);
        button.setAttribute("aria-disabled", "true");
    }

    return button;
}
