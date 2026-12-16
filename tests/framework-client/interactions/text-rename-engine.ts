// Inline rename on a standalone text component or an input's header (`IRenamableComponent`, `UIText.Editable`, or `RenameItemEffect`).

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import {
    CardClass, CellFocusAttribute, ComponentIdAttribute, ComponentSelector, ExpanderHeaderClass, FieldBoxClass, FieldExpandHeadingClass,
    FieldExpandTitleClass, InputHeaderClass, InputHeaderRowClass, RowFocusAttribute, SurfaceClass, SurfaceClickableClass, TabCaptionClass,
    TabItemCaptionClass, TabsRenamableAttribute, TabsViewClass, TextBodyClass, TextClass, TextHeaderClass, TextRenamableAttribute,
    TextRenameClass, TextRenamedTitleAttribute, TextRenameTriggerAttribute, TextRenamingAttribute, TextTitleAttribute, TextTitleClass,
    UnrenamableAttribute
} from "../addressing/dom-attributes.ts";
import type { EffectRunner } from "../addressing/dom-registry.ts";
import type { PropertyPatchEngine, PropertyValueChange } from "../updates/property-patch-engine.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { isFieldKey } from "./caret-fields.ts";
import { expandedDialogTitleFor, expandedFieldForDialogHeader, syncExpandedDialogTitle } from "./field-expand-engine.ts";
import type { ExpandedDialogTitle } from "./field-expand-engine.ts";
import { isInRenameField, openInlineRename } from "./inline-rename.ts";
import { isInert, isItemRefused } from "./interactive-state.ts";
import { isComposing, isPlainKey } from "./keyboard-shortcut.ts";
import { focusAsLastInput, isTouchLast } from "./popup-focus.ts";
import { SelectionRowSelector } from "./row-selection.ts";

const DirectInputHeaderSelector = `:scope > .${InputHeaderClass}.${TextClass}, :scope > .${InputHeaderRowClass} > .${InputHeaderClass}.${TextClass}, :scope > .${FieldBoxClass} > .${InputHeaderClass}.${TextClass}, :scope > .${FieldBoxClass} > .${InputHeaderRowClass} > .${InputHeaderClass}.${TextClass}`;

export type TextRenameEngineOptions = {
    readonly root?: ParentNode;
    readonly effects?: EffectRunner;
    readonly propertyPatchEngine?: Pick<PropertyPatchEngine, "addValueChangeHandler">;
};

export class TextRenameEngine {
    private readonly root: ParentNode;
    private readonly unsubscribePatches: (() => void) | null;

    // The title text a committed rename replaced, put back when the server answers a refused `RenamedTitle` with no text of its own.
    private readonly beforeRename = new WeakMap<HTMLElement, string>();
    // Pressing the active rename trigger commits on blur; suppress the following click so it closes instead of reopening immediately.
    private suppressTriggerClick: HTMLElement | null = null;

    public constructor(options: TextRenameEngineOptions = {}) {
        this.root = options.root ?? document;

        listen(this.root, "pointerdown", domEvent => this.handlePointerDown(domEvent), true);
        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);
        listen(this.root, "dblclick", domEvent => this.handleDoubleClick(domEvent), true);
        listen(this.root, "keydown", domEvent => this.handleKeyDown(domEvent as KeyboardEvent), true);

        options.effects?.registerItemRenamer(TextClass, (host, key) => key.length === 0 && this.startRenameFromHost(host));

        this.unsubscribePatches = options.propertyPatchEngine?.addValueChangeHandler(change => this.handlePropertyChange(change)) ?? null;
    }

    public dispose(): void {
        this.unsubscribePatches?.();
    }

    private startRenameFromHost(host: HTMLElement): boolean {
        const text = renamableTextOf(host);

        return text !== null && this.startRename(text);
    }

    private handlePointerDown(domEvent: Event): void {
        this.suppressTriggerClick = null;

        if (!(domEvent.target instanceof Element))
            return;

        const trigger = domEvent.target.closest<HTMLElement>(`[${TextRenameTriggerAttribute}]`);

        if (trigger === null)
            return;

        const text = this.resolveTriggerText(trigger);

        if (text === null)
            return;

        const owner = ownerOf(text);
        const expanded = owner !== text ? expandedDialogTitleFor(owner) : null;
        const activeContainer = expanded !== null ? expanded.heading : text;

        if (activeContainer.hasAttribute(TextRenamingAttribute))
            this.suppressTriggerClick = trigger;
    }

    // Opens inline rename from a header's pencil button, and in a `<summary>` stops a press on a renamable title from folding `<details>`.
    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const trigger = domEvent.target.closest<HTMLElement>(`[${TextRenameTriggerAttribute}]`);

        if (trigger !== null) {
            if (this.suppressTriggerClick === trigger) {
                this.suppressTriggerClick = null;
                domEvent.preventDefault();
                return;
            }

            this.suppressTriggerClick = null;

            if (isInert(trigger))
                return;

            const text = this.resolveTriggerText(trigger);

            if (text !== null && text.hasAttribute(TextRenamableAttribute) && this.startRename(text))
                domEvent.preventDefault();

            return;
        }

        if (domEvent.target.closest("summary") === null)
            return;

        if (isInRenameField(domEvent.target)) {
            domEvent.preventDefault();
            return;
        }

        const title = domEvent.target.closest<HTMLElement>(`.${TextTitleClass}`);
        const text = title?.closest<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`) ?? null;

        if (!isTouchLast() && text !== null && title === this.titleOf(text) && !isInert(text) && !isRenameRefused(text))
            domEvent.preventDefault();
    }

    private handleDoubleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const expandedOwner = expandedFieldForDialogHeader(domEvent.target);

        if (expandedOwner !== null) {
            if (domEvent.target.closest(`.${FieldExpandTitleClass}`) === null)
                return;

            const header = inputHeaderOf(expandedOwner);

            if (header !== null && header.hasAttribute(TextRenamableAttribute) && this.startRename(header))
                domEvent.preventDefault();

            return;
        }

        const text = domEvent.target.closest<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`);

        if (text === null || managedByTabsView(text))
            return;

        if (this.startRename(text))
            domEvent.preventDefault();
    }

    private handleKeyDown(domEvent: Event): void {
        if (!(domEvent instanceof KeyboardEvent) || domEvent.defaultPrevented || isComposing(domEvent) || domEvent.key !== "F2" || !isPlainKey(domEvent) || !(domEvent.target instanceof Element) || isFieldKey(domEvent))
            return;

        const text = this.resolveKeyTarget(domEvent.target);

        if (text !== null && this.startRename(text))
            domEvent.preventDefault();
    }

    private resolveKeyTarget(target: Element): HTMLElement | null {
        const expandedOwner = expandedFieldForDialogHeader(target);

        if (expandedOwner !== null) {
            if (target.closest(`.${FieldExpandHeadingClass}, [${TextRenameTriggerAttribute}]`) === null)
                return null;

            const header = inputHeaderOf(expandedOwner);

            return header !== null && header.hasAttribute(TextRenamableAttribute) ? header : null;
        }

        const trigger = target.closest<HTMLElement>(`[${TextRenameTriggerAttribute}]`);

        if (trigger !== null)
            return this.resolveTriggerText(trigger);

        const direct = target.closest<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`);

        if (direct !== null)
            return managedByTabsView(direct) ? null : direct;

        if (target.classList.contains(ExpanderHeaderClass) || target.classList.contains(TabCaptionClass) || target.classList.contains(SurfaceClickableClass) || target.matches(`a.${SurfaceClass}, a.${CardClass}`))
            return target.querySelector<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`);

        const cell = target.querySelector<HTMLElement>(`[${CellFocusAttribute}]`);

        if (cell !== null)
            return cell.querySelector<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`);

        const row = target.hasAttribute(RowFocusAttribute)
            ? target
            : target.querySelector<HTMLElement>(`[${RowFocusAttribute}]`);

        const candidate = row?.querySelector<HTMLElement>(`.${TextClass}[${TextRenamableAttribute}]`) ?? null;

        return candidate !== null && managedByTabsView(candidate) ? null : candidate;
    }

    private startRename(text: HTMLElement): boolean {
        const owner = ownerOf(text);
        const title = this.titleOf(text);

        if (title === null || isInert(owner) || isRenameRefused(owner))
            return false;

        const expanded = owner !== text ? expandedDialogTitleFor(owner) : null;
        const activeContainer = expanded !== null ? expanded.heading : text;
        const activeTitle = expanded !== null ? expanded.title : title;
        const previousText = title.textContent ?? "";
        const returnFocus = resolveReturnFocus(owner, text, expanded);

        // A summary's or input header's renamable title hugs its words at rest; while the field is open, it fills the available line.
        activeContainer.setAttribute(TextRenamingAttribute, "");
        activeTitle.style.flex = "1 1 auto";
        activeTitle.style.justifySelf = "stretch";

        const opened = openInlineRename({
            container: activeContainer,
            title: activeTitle,
            className: TextRenameClass,
            value: text.getAttribute(TextRenamedTitleAttribute) ?? title.textContent?.trim() ?? "",
            commit: value => {
                this.beforeRename.set(title, previousText);
                text.setAttribute(TextRenamedTitleAttribute, value);
                owner.setAttribute(TextTitleAttribute, "");
                title.textContent = value;

                if (expanded !== null)
                    expanded.title.textContent = value;

                // Two events: `change` carries the title back through the component's two-way binding, `rename` is what a command hangs on.
                text.dispatchEvent(new Event("change", { bubbles: true }));
                text.dispatchEvent(new Event("rename", { bubbles: true }));
            },
            done: () => {
                activeContainer.removeAttribute(TextRenamingAttribute);
                activeTitle.style.flex = "";
                activeTitle.style.justifySelf = "";
            },
            refocus: () => focusAsLastInput(returnFocus.isConnected ? returnFocus : owner)
        });

        if (!opened) {
            activeContainer.removeAttribute(TextRenamingAttribute);
            activeTitle.style.flex = "";
            activeTitle.style.justifySelf = "";
        }

        return opened;
    }

    private handlePropertyChange(change: PropertyValueChange): void {
        if (change.local)
            return;

        if (change.propertyName === "Renamable") {
            for (const component of change.components)
                syncExpandedDialogTitle(component);

            return;
        }

        if (change.propertyName === "Title") {
            for (const component of change.components) {
                const text = renamableTextOf(component);

                if (text === null)
                    continue;

                const title = this.titleOf(text);

                if (title === null)
                    continue;

                this.beforeRename.delete(title);

                if (text.hasAttribute(TextRenamedTitleAttribute))
                    text.setAttribute(TextRenamedTitleAttribute, title.textContent?.trim() ?? "");

                if (component !== text)
                    syncExpandedDialogTitle(component);
            }

            return;
        }

        if (change.propertyName !== "RenamedTitle")
            return;

        for (const component of change.components) {
            const text = renamableTextOf(component);

            if (text === null)
                continue;

            const title = this.titleOf(text);

            if (title === null)
                continue;

            const pushed = typeof change.value === "string" ? change.value.trim() : "";
            const fallback = this.beforeRename.get(title) ?? "";
            const next = pushed.length > 0 ? pushed : fallback;

            this.beforeRename.delete(title);

            if (next.length > 0 && title.textContent !== next) {
                title.textContent = next;

                if (component !== text)
                    syncExpandedDialogTitle(component);
            }
        }
    }

    private resolveTriggerText(trigger: HTMLElement): HTMLElement | null {
        const expandedOwner = expandedFieldForDialogHeader(trigger);

        if (expandedOwner !== null)
            return inputHeaderOf(expandedOwner);

        return trigger.closest(`.${InputHeaderRowClass}`)?.querySelector<HTMLElement>(`:scope > .${InputHeaderClass}.${TextClass}[${TextRenamableAttribute}]`) ?? null;
    }

    private titleOf(text: Element): HTMLElement | null {
        return text.querySelector<HTMLElement>(`:scope > .${TextBodyClass} > .${TextHeaderClass} > .${TextTitleClass}`)
            ?? text.querySelector<HTMLElement>(`.${TextTitleClass}`);
    }
}

function ownerOf(text: HTMLElement): HTMLElement {
    return text.hasAttribute(ComponentIdAttribute) ? text : (text.closest<HTMLElement>(ComponentSelector) ?? text);
}

function inputHeaderOf(component: Element): HTMLElement | null {
    return component.querySelector<HTMLElement>(DirectInputHeaderSelector);
}

function renamableTextOf(component: Element): HTMLElement | null {
    return component.classList.contains(TextClass) ? (component as HTMLElement) : inputHeaderOf(component);
}

function resolveReturnFocus(owner: HTMLElement, text: HTMLElement, expanded: ExpandedDialogTitle | null): HTMLElement {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement !== document.documentElement)
        return document.activeElement;

    if (expanded !== null)
        return !expanded.rename.hidden ? expanded.rename : (owner.querySelector<HTMLElement>("textarea") ?? expanded.heading);

    if (owner !== text)
        return text.parentElement?.querySelector<HTMLElement>(`[${TextRenameTriggerAttribute}]`) ?? owner.querySelector<HTMLElement>("textarea") ?? owner;

    return text;
}

function managedByTabsView(text: Element): boolean {
    return (text.closest(`.${TabItemCaptionClass}`)?.closest(`.${TabsViewClass}[${TabsRenamableAttribute}]`) ?? null) !== null;
}

function isRenameRefused(text: Element): boolean {
    if (text.closest(`[${UnrenamableAttribute}]`) !== null)
        return true;

    const row = text.closest(SelectionRowSelector);

    return row !== null && isItemRefused(row, UnrenamableAttribute);
}
