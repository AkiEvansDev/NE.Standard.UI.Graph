// The page's one registry of key chords. A control's or a menu entry's (`data-ui-shortcut`) presses it from anywhere on the page; a
// split button's popup menu entry presses it only while that menu is open; a context menu's entry presses it for the row under the
// keyboard, as the menu opened there would — a row's menu waiting to be drawn (`row-menus.ts`) names its chords all the same, and is
// drawn by the chord; the view's own (`UIViewBase.CreateShortcuts`) is raised as `shortcut:<chord>` on the view's content, where its
// command or effect is compiled. One set of rules for all: a modified chord fires in a field unless the field took it (the listener is
// in the bubble phase), an unmodified key typed into a field is the text's, an open modal keeps everything outside it out of reach,
// and a chord claimed twice fires neither.

import { CommitInPlaceEventName, ComponentSelector, ContextMenuAttribute, DialogAttribute, FlyoutContentClass, FlyoutOpenClass, MenuFlyoutAttribute, MenuItemClass, MenuItemShortcutAttribute, MenuItemShortcutClass, PopupLiftedAttribute, ShortcutAttribute, SplitButtonMenuClass, SplitButtonOpenClass, TextTitleClass } from "../addressing/dom-attributes.ts";
import type { WebUIMetadata } from "../metadata/metadata-index.ts";
import { escapeInlineMarkup } from "../rendering/inline-markup.ts";
import { logWarn } from "../metadata/logger.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { isShownEntry } from "./action-bar.ts";
import { isCaretField, isFieldKey } from "./caret-fields.ts";
import { contextMenuAt, keyboardPlace } from "./context-menu-engine.ts";
import { observeMutations } from "./dom-mutations.ts";
import { isInSight } from "./element-visibility.ts";
import { isInert } from "./interactive-state.ts";
import type { KeyboardShortcut } from "./keyboard-shortcut.ts";
import { formatShortcut, isComposing, matchesShortcut, parseShortcut, shortcutKey } from "./keyboard-shortcut.ts";
import { findOpenModalDialog, findTopmostOpenDialog } from "./open-dialogs.ts";
import { isRovingCandidate } from "./roving-focus.ts";
import type { TooltipWordsProvider } from "./tooltip-engine.ts";
import { registerTooltipWords } from "./tooltip-engine.ts";

/** What a view's own chord is raised as on its content, the chord after it (`EventNames.ShortcutPrefix`). */
const ViewShortcutPrefix = "shortcut:";

// A menu entry's chord at its end, written by this engine in the reader's platform's words.
const EntryShortcutSelector = `:scope > .${MenuItemShortcutClass}`;
const ContextMenuSelector = `[${ContextMenuAttribute}]`;
const SplitButtonMenuSelector = `.${SplitButtonMenuClass}`;
const FlyoutContentSelector = `.${FlyoutContentClass}`;
const MenuFlyoutSelector = `[${MenuFlyoutAttribute}]`;
const DialogSelector = `[${DialogAttribute}]`;
const PopupLayerSelector = `${SplitButtonMenuSelector}, ${FlyoutContentSelector}, ${MenuFlyoutSelector}`;
const ShortcutSelector = `[${ShortcutAttribute}]`;
const TitleSelector = `.${TextTitleClass}`;

/** A view's own chord: the event it is raised as and the component it is raised on, the view's content. */
export type ViewShortcut = {
    readonly name: string;
    readonly componentId: number;
};

export type ShortcutEngineOptions = {
    readonly root?: ParentNode;
    readonly viewShortcuts?: readonly ViewShortcut[];
    /** The element a view's chord is raised on. */
    readonly componentOf?: (componentId: number) => Element | null;
    /** The chords the rows' menus waiting to be drawn carry (`RowMenus`), read again as their version moves. */
    readonly laterChords?: { readonly version: number; chords(): Iterable<string> };
};

/** One page-wide claim: a control pressed, or a view's chord raised on its content. */
type Claim = {
    readonly shortcut: KeyboardShortcut;
    readonly element: HTMLElement | null;
    readonly view: ViewShortcut | null;
};

export class ShortcutEngine {
    private readonly root: ParentNode;
    private readonly options: ShortcutEngineOptions;
    private readonly candidates: Claim[] = [];
    // The chords some context menu's entry carries, so a key no entry names never asks a menu to open.
    private readonly entryShortcuts = new Map<string, KeyboardShortcut>();
    // The chords some popup surface (split-button menu, flyout panel, menu flyout) carries, active only while open.
    private readonly popupShortcuts = new Map<string, KeyboardShortcut>();
    private stale = true;
    // The waiting menus' chords' version the registry was built on.
    private laterVersion = -1;

    public constructor(options: ShortcutEngineOptions = {}) {
        this.root = options.root ?? document;
        this.options = options;

        listen(this.root, "keydown", domEvent => this.handleKeydown(domEvent as KeyboardEvent));

        // The page's tooltip engine opens and closes a control's words as any tooltip's; this engine only adds its chord to them.
        registerTooltipWords(ChordTooltipWords);

        writeEntryChords(this.root);

        // Any change stales the registry, rebuilt on the next key; an entry's words are written as it arrives or its chord changes.
        observeMutations(this.root, { childList: true, attributeFilter: [ShortcutAttribute] }, mutations => {
            this.stale = true;

            for (const mutation of mutations)
                writeChordsOf(mutation);
        });
    }

    private handleKeydown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || isComposing(domEvent))
            return;

        // A key the field keeps — typing, and a caret's chord such as Ctrl+Left — is not the page's.
        if (isFieldKey(domEvent))
            return;

        if (this.stale || this.laterVersion !== (this.options.laterChords?.version ?? -1))
            this.rebuild();

        if (this.candidates.length === 0 && this.entryShortcuts.size === 0 && this.popupShortcuts.size === 0)
            return;

        const modal = findOpenModalDialog(this.root);

        // 1. An open popup surface (split-button menu, flyout panel, menu flyout) answers its own chords ahead of dialogs and the page.
        if (this.pressOpenPopupTarget(domEvent, modal))
            return;

        // 2. The row under the keyboard next: its menu is nearer the reader than anything dialog- or page-wide claiming the same chord.
        if (this.pressContextEntry(domEvent, modal))
            return;

        // 3. The topmost open dialog answers its own chords ahead of the page behind it; a modal dialog blocks the page even on a miss.
        const openDialog = findTopmostOpenDialog(this.root);

        if (openDialog !== null) {
            if (this.pressLayerClaim(domEvent, this.candidates.filter(claim => claim.element !== null && openDialog.contains(claim.element))))
                return;

            if (modal !== null)
                return;
        }

        if (modal !== null)
            return;

        // 4. Page-level claims (excluding closed dialogs, which belong to layer 3).
        this.pressLayerClaim(domEvent, this.candidates.filter(claim => claim.element === null || claim.element.closest(DialogSelector) === null));
    }

    /** Presses the matching control or entry inside the topmost open popup surface; closed popups never claim or fire page-wide chords. */
    private pressOpenPopupTarget(domEvent: KeyboardEvent, modal: HTMLElement | null): boolean {
        let named = false;

        for (const shortcut of this.popupShortcuts.values())
            named ||= matchesShortcut(shortcut, domEvent);

        if (!named)
            return false;

        const popup = this.findOpenPopupLayer(domEvent.target);

        if (popup === null || (modal !== null && !modal.contains(popup) && !popup.hasAttribute(PopupLiftedAttribute)))
            return false;

        return this.pressMenuEntry(popup, domEvent, "popup shortcut is claimed twice and will fire nothing.");
    }

    private findOpenPopupLayer(target: EventTarget | null): HTMLElement | null {
        const fromTarget = target instanceof Element ? target.closest<HTMLElement>(PopupLayerSelector) : null;

        if (fromTarget !== null && isPopupLayerOpen(fromTarget))
            return fromTarget;

        const openLayers = [...this.root.querySelectorAll<HTMLElement>(PopupLayerSelector)].filter(isPopupLayerOpen);

        return openLayers.length === 0 ? null : openLayers[openLayers.length - 1];
    }

    private pressLayerClaim(domEvent: KeyboardEvent, pool: readonly Claim[]): boolean {
        const shown: { readonly claim: Claim; readonly target: HTMLElement }[] = [];

        for (const claim of pool) {
            if (!matchesShortcut(claim.shortcut, domEvent))
                continue;

            const target = claim.element ?? this.contentOf(claim.view);

            if (target !== null && isInSight(target))
                shown.push({ claim, target });
        }

        if (shown.length === 0)
            return false;

        let chosen = shown[0];

        if (shown.length > 1) {
            const focusedEntry = resolveFocusedMenuEntry(shown, domEvent.target);

            if (focusedEntry === null) {
                logWarn("shortcut is claimed twice and will fire nothing.", {
                    shortcut: shortcutKey(chosen.claim.shortcut),
                    claims: shown.map(entry => entry.claim)
                });
                return true;
            }

            chosen = focusedEntry;
        }

        if (!isRovingCandidate(chosen.target))
            return true;

        domEvent.preventDefault();
        commitField(domEvent);

        if (chosen.claim.view === null)
            chosen.target.click();
        else
            chosen.target.dispatchEvent(new CustomEvent(chosen.claim.view.name, { bubbles: true }));

        return true;
    }

    /**
     * Presses the entry of the context menu at the keyboard's place that carries the chord — the menu a right press there opens, asked
     * as an opening asks it — for the row the keyboard is on; nothing where no row is under the cursor or chosen.
     */
    private pressContextEntry(domEvent: KeyboardEvent, modal: HTMLElement | null): boolean {
        let named = false;

        for (const shortcut of this.entryShortcuts.values())
            named ||= matchesShortcut(shortcut, domEvent);

        const place = named ? keyboardPlace() : null;

        if (place === null || (modal !== null && !modal.contains(place)))
            return false;

        const opened = contextMenuAt(place);

        if (opened === null)
            return false;

        return this.pressMenuEntry(opened.menu, domEvent, "context menu shortcut is claimed twice and will fire nothing.");
    }

    private pressMenuEntry(menu: HTMLElement, domEvent: KeyboardEvent, duplicateMessage: string): boolean {
        const entries = [...menu.querySelectorAll<HTMLElement>(ShortcutSelector)].filter(entry => {
            const shortcut = parseShortcut(entry.getAttribute(ShortcutAttribute));

            return shortcut !== null && matchesShortcut(shortcut, domEvent) && !isInert(entry) && isShownEntry(entry, menu);
        });

        if (entries.length !== 1) {
            if (entries.length > 1)
                logWarn(duplicateMessage, { entries });

            return false;
        }

        domEvent.preventDefault();
        commitField(domEvent);
        entries[0].click();

        return true;
    }

    private contentOf(view: ViewShortcut | null): HTMLElement | null {
        const element = view === null ? null : this.options.componentOf?.(view.componentId) ?? null;

        return element instanceof HTMLElement ? element : null;
    }

    /** Rebuilds the registry; duplicate claims are evaluated per active visible layer at keydown time so hidden branches never poison live ones. */
    private rebuild(): void {
        this.candidates.length = 0;
        this.entryShortcuts.clear();
        this.popupShortcuts.clear();
        this.stale = false;

        for (const element of this.root.querySelectorAll<HTMLElement>(ShortcutSelector)) {
            const value = element.getAttribute(ShortcutAttribute) ?? "";
            const shortcut = parseShortcut(value);

            if (shortcut === null) {
                if (value.trim().length > 0)
                    logWarn("shortcut could not be parsed.", { element, value });

                continue;
            }

            // A context menu's entry acts on what the menu is opened on: it is looked for at the keyboard's place, not page-wide.
            if (element.closest(ContextMenuSelector) !== null)
                this.entryShortcuts.set(shortcutKey(shortcut), shortcut);
            // A popup surface (split-button menu, flyout content, menu flyout) acts only while open, never page-wide.
            else if (element.closest(PopupLayerSelector) !== null)
                this.popupShortcuts.set(shortcutKey(shortcut), shortcut);
            else
                this.candidates.push({ shortcut, element, view: null });
        }

        // A row's menu waiting to be drawn has no entries on the page: its chords are named by its template and the rows' held items.
        for (const value of this.options.laterChords?.chords() ?? []) {
            const shortcut = parseShortcut(value);

            if (shortcut !== null)
                this.entryShortcuts.set(shortcutKey(shortcut), shortcut);
        }

        this.laterVersion = this.options.laterChords?.version ?? -1;

        for (const view of this.options.viewShortcuts ?? []) {
            const shortcut = parseShortcut(view.name.slice(ViewShortcutPrefix.length));

            if (shortcut !== null)
                this.candidates.push({ shortcut, element: null, view });
        }
    }
}

function isPopupLayerOpen(layer: HTMLElement): boolean {
    if (layer.hasAttribute(PopupLiftedAttribute))
        return isInSight(layer);

    if (layer.matches(SplitButtonMenuSelector))
        return layer.closest(`.${SplitButtonOpenClass}`) !== null && isInSight(layer);

    if (layer.matches(FlyoutContentSelector))
        return layer.parentElement?.classList.contains(FlyoutOpenClass) === true && isInSight(layer);

    return isInSight(layer);
}

function resolveFocusedMenuEntry(
    shown: readonly { readonly claim: Claim; readonly target: HTMLElement }[],
    eventTarget: EventTarget | null
): { readonly claim: Claim; readonly target: HTMLElement } | null {
    if (!shown.every(entry => entry.claim.element?.classList.contains(MenuItemClass) === true))
        return null;

    const focusNode = eventTarget instanceof Element ? eventTarget : typeof document !== "undefined" ? document.activeElement : null;

    if (focusNode === null)
        return null;

    const matching = shown.filter(entry => {
        const owner = entry.target.closest(ComponentSelector)?.parentElement?.closest(ComponentSelector);

        return owner !== null && owner !== undefined && owner.contains(focusNode);
    });

    return matching.length === 1 ? matching[0] : null;
}

/** The view's own chords its metadata declares: the events raised on its content, a command's or an effect's. */
export function viewShortcutsOf(metadata: WebUIMetadata): ViewShortcut[] {
    const shortcuts = new Map<string, ViewShortcut>();
    const addresses = [...metadata.events, ...metadata.interactions.map(interaction => interaction.sourceEvent)];

    for (const address of addresses) {
        if (address !== null && address !== undefined && address.eventName.startsWith(ViewShortcutPrefix))
            shortcuts.set(address.eventName, { name: address.eventName, componentId: address.componentId });
    }

    return [...shortcuts.values()];
}

/** A field keeping the focus while a chord presses something: what was typed goes first, as Enter would send it. */
function commitField(domEvent: KeyboardEvent): void {
    if (isCaretField(domEvent.target))
        domEvent.target.dispatchEvent(new Event(CommitInPlaceEventName, { bubbles: true }));
}

/** The entries' chords as they arrive and as their chord changes. */
function writeChordsOf(mutation: MutationRecord): void {
    if (mutation.type === "attributes") {
        if (mutation.target instanceof HTMLElement)
            writeEntryChord(mutation.target);

        return;
    }

    for (const node of mutation.addedNodes) {
        if (node instanceof HTMLElement)
            writeEntryChords(node);
    }
}

function writeEntryChords(root: ParentNode): void {
    if (root instanceof HTMLElement && root.matches(ShortcutSelector))
        writeEntryChord(root);

    for (const element of root.querySelectorAll<HTMLElement>(ShortcutSelector))
        writeEntryChord(element);
}

/**
 * A menu entry's chord at its end, in the reader's platform's words; written only when it differs, so the observer's own write settles.
 * The entry is marked while it shows one, which keeps a check beside the words.
 */
function writeEntryChord(element: HTMLElement): void {
    const words = element.querySelector(EntryShortcutSelector);

    if (words === null)
        return;

    const text = chordWords(element) ?? "";

    if (words.textContent !== text)
        words.textContent = text;

    if (element.hasAttribute(MenuItemShortcutAttribute) !== (text.length > 0))
        element.toggleAttribute(MenuItemShortcutAttribute, text.length > 0);
}

/** The chord an element carries, in the reader's platform's words; null where it carries none. */
function chordWords(element: Element): string | null {
    const value = element.getAttribute(ShortcutAttribute);
    const shortcut = parseShortcut(value);

    return shortcut === null ? (value?.trim() || null) : formatShortcut(shortcut);
}

/**
 * A control's chord in its tooltip — "Save (Ctrl+S)" — after the tooltip it wrote, else after its title; a menu entry writes its own
 * at its end, and a context menu's entries show none.
 */
export const ChordTooltipWords: TooltipWordsProvider = {
    anchor: target => {
        const control = target.closest(ShortcutSelector);

        return control === null || control.classList.contains(MenuItemClass) || control.closest(ContextMenuSelector) !== null ? null : control;
    },
    words: control => {
        const chord = chordWords(control);
        const title = (control.getAttribute("aria-label") ?? control.querySelector(TitleSelector)?.textContent ?? "").trim();

        if (chord === null)
            return null;

        // The words as the label shows them, never read again as markup.
        return escapeInlineMarkup(title.length > 0 ? `${title} (${chord})` : chord);
    },
    after: control => {
        const chord = chordWords(control);

        return chord === null ? null : escapeInlineMarkup(`(${chord})`);
    }
};
