// A folding panel over the sheet (`GraphCanvasRendererBase.RenderFoldingPanel`) — a kind's over the trailing side, the corner menu over
// the leading one — slid by the framework's collapsible. This keeps its fold under the canvas's name: the panel is no component of its
// own for the framework's engine to keep it by.

import type { ClientStore, DomNames, Focus } from "ne-standard-ui";
const Folded = "folded";
const Open = "open";
// Set by the stylesheet where the window is too narrow for the panel to start open beside the sheet.
const StartsFoldedProperty = "--ui-graph-side-folded";
const foldsByRoot = new WeakMap<HTMLElement, Set<SidePanelFold>>();

/**
 * Where the keyboard goes when the row it stood on leaves a panel: onto `next`, the same part of the row now in its place, else the
 * panel's switch — never to the page.
 */
export function focusAfterRemoval(next: HTMLElement | null, toggle: HTMLElement | null, focus: Focus): void {
    focusablePart(next ?? toggle, focus)?.focus({ preventScroll: true });
}

/** What the keyboard stands on for a part of a row: the part itself, or the first control of a framework component's own. */
export function focusablePart(part: HTMLElement | null, focus: Focus): HTMLElement | null {
    // A part in the tab order by its markup (a button) is its own; a component's root, which is not, gives its first control.
    return part === null || part.tabIndex >= 0 ? part : focus.first(part);
}

export class SidePanelFold {
    private readonly store: ClientStore;
    private readonly names: Pick<DomNames, "collapsed" | "collapseToggle">;
    private readonly root: HTMLElement;
    private readonly panel: HTMLElement | null;
    private readonly slot: string;
    // The fold the server drew the panel with (`RenderSidePanel`'s `folded`), or the stylesheet's on a narrow window; only the
    // viewer's departure from it is stored.
    private readonly foldedByDefault: boolean;

    /** Folds or opens the panel as the viewer left it; `slot` names it among the canvas's stored state. */
    public constructor(store: ClientStore, names: Pick<DomNames, "collapsed" | "collapseToggle">, root: HTMLElement, panel: HTMLElement | null, slot: string) {
        this.store = store;
        this.names = names;
        this.root = root;
        this.panel = panel;
        this.slot = slot;
        const narrow = panel !== null && startsFolded(panel);
        this.foldedByDefault = panel !== null && (panel.hasAttribute(this.names.collapsed) || narrow);

        let folds = foldsByRoot.get(root);

        if (folds === undefined) {
            folds = new Set();
            foldsByRoot.set(root, folds);
        }

        const siblingOpen = narrow && [...folds].some(sibling => sibling.isOpen);
        const stored = store.read(root, slot);
        const folded = siblingOpen || stored === Folded || (stored !== Open && this.foldedByDefault);

        if (panel !== null && folded !== panel.hasAttribute(this.names.collapsed))
            this.setFolded(folded);

        folds.add(this);
    }

    /** A click on the panel's switch is remembered; false for any other. The framework's engine folded it already, on the way down. */
    public press(target: Element): boolean {
        if (this.panel === null || !this.panel.contains(target) || target.closest(`[${this.names.collapseToggle}]`) === null)
            return false;

        const folded = this.panel.hasAttribute(this.names.collapsed);

        this.remember(folded);

        // On a narrow window where side panels cannot stand open together, unfolding one folds the other corner's panel.
        if (!folded && startsFolded(this.panel)) {
            for (const sibling of foldsByRoot.get(this.root) ?? []) {
                if (sibling !== this)
                    sibling.fold();
            }
        }

        return true;
    }

    /** Folds this panel when a sibling corner panel opens on a narrow viewport. */
    public fold(): void {
        if (!this.isOpen)
            return;

        this.setFolded(true);
        this.remember(true);
    }

    private get isOpen(): boolean {
        return this.panel !== null && !this.panel.hasAttribute(this.names.collapsed);
    }

    private setFolded(folded: boolean): void {
        this.panel?.toggleAttribute(this.names.collapsed, folded);
        this.panel?.querySelector(`[${this.names.collapseToggle}]`)?.setAttribute("aria-expanded", folded ? "false" : "true");
    }

    private remember(folded: boolean): void {
        this.store.write(this.root, this.slot, folded === this.foldedByDefault ? null : folded ? Folded : Open);
    }
}

/** Whether the stylesheet starts the panel folded — the plan and the corner menu on a phone, whose sheet they would cover. */
function startsFolded(panel: HTMLElement): boolean {
    return getComputedStyle(panel).getPropertyValue(StartsFoldedProperty).trim() === "1";
}
