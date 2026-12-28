// The fold switch for every collapsible control, and the viewer's own choice kept in the browser rather than sent to the controller;
// the controller hears of a fold only through the `expand` or `collapse` event it raises on the component.

import { CollapsedAttribute, CollapseToggleAttribute, CollapsibleBarClass, CollapsibleBarContentClass, CollapsibleClass, CollapsibleContentClass, FoldingAttribute, RegionAttribute, SideBottomClass, SideTopClass } from "../addressing/dom-attributes.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { observeComponents } from "./dom-mutations.ts";
import { motion, prefersReducedMotion } from "../rendering/motion.ts";
import { ClientStore } from "../state/client-store.ts";
import { isDrawerFoldSwitch } from "./side-drawer-engine.ts";

const CollapsedSlot = "collapsed";
const SideRegionSelector = `[${RegionAttribute}="left-side"], [${RegionAttribute}="right-side"]`;

export type CollapsibleEngineOptions = {
    readonly root?: ParentNode;
};

export class CollapsibleEngine {
    private readonly root: ParentNode;
    private readonly store = new ClientStore();

    // Restoring is per element, not per run: re-applying a stored state would undo a bound value the server has since pushed.
    private readonly restored = new WeakSet<Element>();
    private readonly folds = new WeakMap<HTMLElement, Animation[]>();

    public constructor(options: CollapsibleEngineOptions = {}) {
        this.root = options.root ?? document;

        listen(this.root, "click", domEvent => this.handleClick(domEvent), true);

        this.restoreEach(this.root.querySelectorAll<HTMLElement>(`.${CollapsibleClass}`));

        // The fold a bound value pushes lands on the root alone; its switch is told here, as a press tells it.
        observeComponents(this.root, `.${CollapsibleClass}`, { childList: true, addedOnly: true, attributeFilter: [CollapsedAttribute] }, components => this.restoreEach(components));
    }

    private restoreEach(components: Iterable<HTMLElement>): void {
        for (const component of components) {
            if (this.restored.has(component)) {
                this.apply(component, component.hasAttribute(CollapsedAttribute));
                continue;
            }

            this.restored.add(component);
            this.restore(component);
        }
    }

    /** Puts a switchable component back the way this viewer left it, leaving a first visit at the author's position. */
    private restore(component: HTMLElement): void {
        if (this.toggleOf(component) === null)
            return;

        const stored = this.store.read(component, CollapsedSlot);

        if (stored !== null)
            this.apply(component, stored === "true");
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const toggle = domEvent.target.closest<HTMLElement>(`[${CollapseToggleAttribute}]`);
        const component = toggle?.closest<HTMLElement>(`.${CollapsibleClass}`) ?? null;

        // An open drawer's own switch puts the drawer away (side-drawer-engine.ts) rather than fold the sidebar inside it.
        if (toggle === null || component === null || isDrawerFoldSwitch(toggle))
            return;

        domEvent.preventDefault();

        const collapsed = !component.hasAttribute(CollapsedAttribute);
        const parts = this.partsOf(component, toggle);

        this.cancelFold(component);

        const before = measureFold(component, parts);
        const axis = foldAxis(component);
        const across = acrossOf(axis);
        const beforeExtra = parts.extraContents.map(extra => {
            const rect = extra.getBoundingClientRect();

            return { along: rect[axis], across: rect[across] };
        });
        const animates = canPlayFold(component);
        const heldRegion = collapsed && animates && axis === "width" ? inFlowSideRegionOf(component) : null;
        const heldRegionWidth = heldRegion === null ? 0 : heldRegion.getBoundingClientRect().width;
        let holdsVisibility = !collapsed;
        let holdsRegion = heldRegion !== null && heldRegionWidth > 0;

        // Holds `--ui-visibility-motion: 0s` across the unfolded measurement before `data-ui-folding` takes over, so revealing a
        // collapsed panel's content spawns zero descendant `visibility` transitions.
        if (holdsVisibility)
            component.style.setProperty("--ui-visibility-motion", "0s");

        // Holds an in-flow side region's track width while measuring its collapsed child so the page's 1fr content column never
        // reflows to wide and immediately back to narrow before the fold animation starts.
        if (holdsRegion && heldRegion !== null)
            heldRegion.style.setProperty("width", `${heldRegionWidth}px`);

        try {
            this.apply(component, collapsed);
            this.playFold(component, parts, before, beforeExtra, collapsed, () => {
                if (holdsVisibility) {
                    holdsVisibility = false;
                    component.style.removeProperty("--ui-visibility-motion");
                }

                if (holdsRegion && heldRegion !== null) {
                    holdsRegion = false;
                    heldRegion.style.removeProperty("width");
                }
            });
        }
        finally {
            if (holdsVisibility)
                component.style.removeProperty("--ui-visibility-motion");

            if (holdsRegion && heldRegion !== null)
                heldRegion.style.removeProperty("width");
        }

        // The patch is what the next page applies before its first paint, so a folded panel never arrives open.
        this.store.write(component, CollapsedSlot, collapsed ? "true" : "false", collapsed ? { attributes: { [CollapsedAttribute]: "" } } : null);

        // The press alone: a bound value pushed and a stored fold put back raise nothing.
        component.dispatchEvent(new Event(collapsed ? "collapse" : "expand", { bubbles: true }));
    }

    private apply(component: HTMLElement, collapsed: boolean): void {
        component.toggleAttribute(CollapsedAttribute, collapsed);

        this.toggleOf(component)?.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }

    private partsOf(component: HTMLElement, toggle: HTMLElement): FoldParts {
        const contents = [...component.querySelectorAll<HTMLElement>(`:scope > .${CollapsibleContentClass}`)];

        return {
            content: contents[0] ?? null,
            extraContents: contents.slice(1),
            bar: component.querySelector<HTMLElement>(`:scope > .${CollapsibleBarClass} > .${CollapsibleBarContentClass}`),
            toggle
        };
    }

    /** This component's own switch — the root's child, or in the row it shares with content — not one of a collapsible inside it. */
    private toggleOf(component: HTMLElement): HTMLElement | null {
        return component.querySelector<HTMLElement>(`:scope > [${CollapseToggleAttribute}], :scope > .${CollapsibleBarClass} > [${CollapseToggleAttribute}]`);
    }

    // Measured and slid, not transitioned: an auto size is not a length CSS can interpolate.
    private playFold(component: HTMLElement, parts: FoldParts, before: FoldSize, beforeExtra: readonly { readonly along: number; readonly across: number }[], collapsed: boolean, beforeReflow?: () => void): void {
        if (!canPlayFold(component))
            return;

        const axis = foldAxis(component);
        const across = acrossOf(axis);
        const after = measureFold(component, parts);
        const afterExtra = parts.extraContents.map(extra => {
            const rect = extra.getBoundingClientRect();

            return { along: rect[axis], across: rect[across] };
        });
        const frames = foldKeyframes(axis, before, after, collapsed);

        if (frames === null)
            return;

        // Keeps its open layout, clipped, while it slides, so nothing inside jumps before the edge arrives.
        component.setAttribute(FoldingAttribute, "");
        beforeReflow?.();

        // The measure above styled the folded layout, where a menu's sections are gone; restyled open now, a section the fold closes
        // (menu-group-engine.ts, in the microtask it hears the fold in) has something to slide shut from.
        // oxlint-disable-next-line typescript/no-meaningless-void-operator -- forces layout synchronously before starting animations
        void component.offsetWidth;

        // The standard curve, not enter/exit: the panel and the content beside it move against each other.
        const options: KeyframeAnimationOptions = { duration: motion.normal, easing: motion.ease };
        const animations = [component.animate(frames.component, options)];

        if (parts.content !== null)
            animations.push(parts.content.animate(frames.content, options));

        const acrossMoves = Math.abs(before.componentAcross - after.componentAcross) >= 0.5;

        for (let i = 0; i < parts.extraContents.length; i++) {
            const openExtra = collapsed ? beforeExtra[i] : afterExtra[i];
            const fades = (collapsed ? afterExtra[i].along : beforeExtra[i].along) === 0;
            const held: Keyframe = acrossMoves
                ? { [axis]: `${openExtra.along}px`, [across]: `${openExtra.across}px`, visibility: "visible" }
                : { [axis]: `${openExtra.along}px`, visibility: "visible" };

            animations.push(parts.extraContents[i].animate([
                { ...held, opacity: fades && !collapsed ? 0 : 1 },
                { ...held, opacity: fades && collapsed ? 0 : 1 }
            ], options));
        }

        if (parts.bar !== null)
            animations.push(parts.bar.animate(frames.bar, options));

        if (frames.toggle !== null)
            animations.push(parts.toggle.animate(frames.toggle, options));

        this.folds.set(component, animations);

        void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
            if (this.folds.get(component) === animations) {
                this.folds.delete(component);
                component.removeAttribute(FoldingAttribute);
            }
        });
    }

    private cancelFold(component: HTMLElement): void {
        const animations = this.folds.get(component);

        if (animations === undefined)
            return;

        this.folds.delete(component);
        component.removeAttribute(FoldingAttribute);

        for (const animation of animations)
            animation.cancel();
    }
}

type FoldAxis = "width" | "height";

/** What moves in a fold besides the component: its content, what shares the switch's row, and the switch. */
type FoldParts = {
    readonly content: HTMLElement | null;
    readonly extraContents: readonly HTMLElement[];
    readonly bar: HTMLElement | null;
    readonly toggle: HTMLElement;
};

/** A component's and its content's size along the fold and across it, the size of what shares the switch's row, and where the switch stands. */
export type FoldSize = {
    readonly component: number;
    readonly componentAcross: number;
    readonly content: number;
    readonly contentAcross: number;
    readonly bar: number;
    readonly toggleX: number;
    readonly toggleY: number;
};

function foldAxis(component: HTMLElement): FoldAxis {
    return component.classList.contains(SideTopClass) || component.classList.contains(SideBottomClass) ? "height" : "width";
}

function canPlayFold(component: HTMLElement): boolean {
    return typeof component.animate === "function" && !prefersReducedMotion();
}

function inFlowSideRegionOf(component: HTMLElement): HTMLElement | null {
    const region = component.closest<HTMLElement>(SideRegionSelector);

    if (region === null || region.style.getPropertyValue("width").length > 0)
        return null;

    return typeof getComputedStyle === "function" && getComputedStyle(region).position === "fixed" ? null : region;
}

function measureFold(component: HTMLElement, parts: FoldParts): FoldSize {
    const axis = foldAxis(component);
    const across = acrossOf(axis);
    const box = component.getBoundingClientRect();
    const inner = parts.content?.getBoundingClientRect();
    const toggle = parts.toggle.getBoundingClientRect();

    return {
        component: box[axis],
        componentAcross: box[across],
        content: inner?.[axis] ?? 0,
        contentAcross: inner?.[across] ?? 0,
        bar: parts.bar?.getBoundingClientRect()[axis] ?? 0,
        toggleX: toggle.left - box.left,
        toggleY: toggle.top - box.top
    };
}

function acrossOf(axis: FoldAxis): FoldAxis {
    return axis === "width" ? "height" : "width";
}

/**
 * The component's slide and its content's hold, from the size before the switch to the size after; null when nothing moves. A fold
 * that also changes the other size (a panel folded to its switch, a box rather than a rail) slides that edge too, or it snaps on
 * the first frame. The content keeps its open size on each moving axis, so a paragraph never re-wraps and a scroller keeps its
 * scrollbar; it fades only when it ends closed, or a menu's rail blinks its icons. What shares the switch's row keeps its open size
 * too, rather than a search field squeezed under its words, and fades, as it is gone folded; the switch, laid out open while it
 * slides, moves to where it stands folded (a rail centres it), or it steps there on the last frame.
 */
export function foldKeyframes(axis: FoldAxis, before: FoldSize, after: FoldSize, collapsed: boolean): FoldKeyframes | null {
    const across = acrossOf(axis);
    const alongMoves = before.component !== after.component;
    const acrossMoves = Math.abs(before.componentAcross - after.componentAcross) >= 0.5;

    if (!alongMoves && !acrossMoves)
        return null;

    const open = collapsed ? before : after;
    const fades = (collapsed ? after.content : before.content) === 0;
    const size = (fold: FoldSize): Keyframe => (acrossMoves
        ? { [axis]: `${fold.component}px`, [across]: `${fold.componentAcross}px` }
        : { [axis]: `${fold.component}px` });
    const held: Keyframe = acrossMoves
        ? { [axis]: `${open.content}px`, [across]: `${open.contentAcross}px`, visibility: "visible" }
        : { [axis]: `${open.content}px`, visibility: "visible" };

    const bar: Keyframe = { [axis]: `${open.bar}px`, flexShrink: 0 };
    const toggleAt = (fold: FoldSize): string => `translate(${fold.toggleX - open.toggleX}px, ${fold.toggleY - open.toggleY}px)`;
    const toggleMoves = Math.abs(before.toggleX - after.toggleX) >= 0.5 || Math.abs(before.toggleY - after.toggleY) >= 0.5;

    return {
        component: [size(before), size(after)],
        content: [{ ...held, opacity: fades && !collapsed ? 0 : 1 }, { ...held, opacity: fades && collapsed ? 0 : 1 }],
        bar: [{ ...bar, opacity: collapsed ? 1 : 0 }, { ...bar, opacity: collapsed ? 0 : 1 }],
        toggle: toggleMoves ? [{ transform: toggleAt(before) }, { transform: toggleAt(after) }] : null
    };
}

type FoldKeyframes = {
    readonly component: Keyframe[];
    readonly content: Keyframe[];
    readonly bar: Keyframe[];
    readonly toggle: Keyframe[] | null;
};
