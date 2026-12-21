// Fits quiet-glyph edge overhangs (`data-ui-glyph-hang`) and 0 px / 2 px glyph-row seam spacing (`data-ui-glyph-seam`,
// `data-ui-glyph-row`) onto controls inside glyph-edge bands (`StackPanel.GlyphEdge`, card header actions, input header actions, and tab
// strip actions). Run synchronously before first paint (`pre-paint-pass.ts`) and kept live across responsive tier crossings and DOM
// mutations (`GlyphEdgeEngine`) so `ui.css` styles flat attribute hooks instead of combinatorial `:nth-child(... of ...)` bands.

import {
    ButtonClass, CardHeaderActionClass, CardHeaderWithContentClass, DrawerPinAttribute, DrawerToggleAttribute,
    EndsWrapAttribute, FlyoutAnchorClass, FlyoutClass, GhostButtonClass, GlyphHangAttribute, GlyphHungAttribute,
    GlyphRowAttribute, GlyphSeamAttribute, HiddenClass, InputGhostClass, InputHeaderActionClass, InputTitleInsideClass,
    LanguageSwitcherClass, LanguageSwitcherSingleClass, LargeButtonClass, LargeInputClass, LeftBarAttribute,
    LinkButtonClass, OrientationHorizontalClass, pinnedAttribute, RootAttribute, SelectClass, SelectQuietClass,
    SideDrawersAttribute, SmallButtonClass, SmallInputClass, StackPanelClass, StackPanelGlyphEndClass,
    StackPanelGlyphStartClass, TabsActionsClass, TabsTabActionsClass, TextBadgeIconAttribute, TextBadgeTitleAttribute,
    TextDescriptionAttribute, TextIconAttribute, TextTitleAttribute, ThemeSwitcherClass, VisibilityTierAttributes, writeAttribute
} from "../addressing/dom-attributes.ts";
import { observeMutations } from "../interactions/dom-mutations.ts";
import type { ResponsiveTier } from "./responsive-tier.ts";
import { currentResponsiveTier, onTierChange, responsiveTiers } from "./responsive-tier.ts";

type HangSide = "start" | "end" | "both";
type RowSpacing = "0" | "2";

const SpacingProperties: readonly string[] = [
    "--ui-stack-panel-spacing",
    "--ui-stack-panel-spacing-sm",
    "--ui-stack-panel-spacing-md",
    "--ui-stack-panel-spacing-xl",
    "--ui-stack-panel-spacing-xxl"
];

const MarginProperties: readonly string[] = [
    "--ui-margin",
    "--ui-margin-sm",
    "--ui-margin-md",
    "--ui-margin-xl",
    "--ui-margin-xxl"
];

const ColumnsTierIndex: Readonly<Record<string, number>> = { md: 2, xl: 3, xxl: 4 };

const ObservedAttributes: readonly string[] = [
    "class",
    "hidden",
    "style",
    ...VisibilityTierAttributes,
    TextTitleAttribute,
    TextDescriptionAttribute,
    TextIconAttribute,
    TextBadgeIconAttribute,
    TextBadgeTitleAttribute,
    GlyphHungAttribute,
    DrawerToggleAttribute,
    DrawerPinAttribute,
    SideDrawersAttribute,
    LeftBarAttribute,
    pinnedAttribute("left-side"),
    pinnedAttribute("right-side")
];

/** Selector matching every band that hangs quiet edge glyphs or compensates 0 px / 2 px control seams. */
export const GlyphEdgeHostSelector = `.${StackPanelGlyphStartClass}, .${StackPanelGlyphEndClass}, .${CardHeaderActionClass}, .${InputHeaderActionClass}, .${TabsActionsClass}`;

/** Stamps `data-ui-glyph-hang`, `data-ui-glyph-seam`, and `data-ui-glyph-row` on `host` and its direct/forwarded children at `tier`. */
export function fitGlyphEdges(host: Element, tier: ResponsiveTier = currentResponsiveTier()): void {
    let top = host;

    while (top.parentElement !== null && isGlyphEdgeHost(top.parentElement))
        top = top.parentElement;

    const tierIndex = responsiveTiers.indexOf(tier);
    const shell = top.closest(`[${RootAttribute}]`);
    const hangs = new Map<Element, HangSide>();
    const seams = new Map<Element, string>();
    const rows = new Map<Element, RowSpacing | null>();
    const managedTargets = new Set<Element>();

    collectManagedTargets(top, managedTargets, rows);
    evaluateHost(top, tierIndex, shell, hangs, seams, rows);

    for (const child of top.children) {
        if (isGlyphEdgeHost(child)) {
            evaluateHost(child, tierIndex, shell, hangs, seams, rows);
            continue;
        }

        const innerSpacing = innerRowSpacingOf(top, child, tierIndex);

        if (innerSpacing !== null) {
            rows.set(child, innerSpacing);
            evaluateSeamRow(child, innerSpacing, tierIndex, seams);
        }
    }

    for (const [row, spacing] of rows) {
        if (row.classList.contains(StackPanelClass))
            writeAttribute(row, GlyphRowAttribute, spacing);
    }

    for (const target of managedTargets) {
        writeAttribute(target, GlyphHangAttribute, hangs.get(target) ?? null);
        writeAttribute(target, GlyphSeamAttribute, seams.get(target) ?? null);
    }
}

/** Fits every glyph-edge host under `root`, `root` itself included. */
export function fitAllGlyphEdges(root: ParentNode, tier: ResponsiveTier = currentResponsiveTier()): void {
    if (root instanceof Element && isGlyphEdgeHost(root))
        fitGlyphEdges(root, tier);

    for (const host of root.querySelectorAll(GlyphEdgeHostSelector))
        fitGlyphEdges(host, tier);
}

/** Keeps glyph-edge overhangs and seam attributes synchronized across viewport breakpoint changes and DOM mutations. */
export class GlyphEdgeEngine {
    private readonly root: ParentNode;

    public constructor(options: { root: ParentNode }) {
        this.root = options.root;

        fitAllGlyphEdges(this.root);
        onTierChange(() => fitAllGlyphEdges(this.root));

        observeMutations(this.root, { childList: true, attributeFilter: [...ObservedAttributes] }, records => {
            const tier = currentResponsiveTier();
            const dirtyHosts = new Set<Element>();
            let refitAll = false;

            for (const record of records) {
                if (record.type === "attributes" && record.target instanceof Element) {
                    if (record.target.hasAttribute(RootAttribute)) {
                        refitAll = true;
                        break;
                    }

                    queueRelatedHosts(record.target, dirtyHosts);
                    continue;
                }

                if (record.target instanceof Element)
                    queueRelatedHosts(record.target, dirtyHosts);

                for (const node of record.addedNodes) {
                    if (node instanceof Element)
                        queueSubtreeHosts(node, dirtyHosts);
                }
            }

            if (refitAll) {
                fitAllGlyphEdges(this.root, tier);
                return;
            }

            for (const host of dirtyHosts)
                fitGlyphEdges(host, tier);
        });
    }
}

function isGlyphEdgeHost(element: Element): boolean {
    return element.classList.contains(StackPanelGlyphStartClass)
        || element.classList.contains(StackPanelGlyphEndClass)
        || element.classList.contains(CardHeaderActionClass)
        || element.classList.contains(InputHeaderActionClass)
        || element.classList.contains(TabsActionsClass);
}

function collectManagedTargets(host: Element, targets: Set<Element>, rows: Map<Element, RowSpacing | null>): void {
    if (host.classList.contains(StackPanelClass))
        rows.set(host, null);

    for (const child of host.children) {
        addControlTargets(child, targets);

        if (child.classList.contains(StackPanelClass))
            rows.set(child, null);

        if (isGlyphEdgeHost(child) || child.classList.contains(OrientationHorizontalClass) || child.classList.contains(TabsTabActionsClass)) {
            for (const grandchild of child.children)
                addControlTargets(grandchild, targets);
        }
    }
}

function addControlTargets(element: Element, targets: Set<Element>): void {
    targets.add(element);

    if (!element.classList.contains(FlyoutClass))
        return;

    for (const part of element.children) {
        if (!part.classList.contains(FlyoutAnchorClass))
            continue;

        for (const anchor of part.children)
            targets.add(anchor);
    }
}

function evaluateHost(
    host: Element,
    tierIndex: number,
    shell: Element | null,
    hangs: Map<Element, HangSide>,
    seams: Map<Element, string>,
    rows: Map<Element, RowSpacing | null>
): void {
    if (host.classList.contains(StackPanelGlyphStartClass)) {
        const first = firstGlyphShownChild(host, tierIndex, shell);

        if (first !== null) {
            markHang(hangTargetOf(first), "start", hangs);

            if (first.classList.contains(OrientationHorizontalClass))
                markHang(hangTargetOf(firstGlyphShownChild(first, tierIndex, shell)), "start", hangs);
        }
    }

    if (isEndEdgeHost(host)) {
        const last = lastGlyphShownChild(host, tierIndex, shell);

        if (last !== null) {
            markHang(hangTargetOf(last), "end", hangs);

            if (last.classList.contains(OrientationHorizontalClass) || last.classList.contains(TabsTabActionsClass))
                markHang(hangTargetOf(lastGlyphShownChild(last, tierIndex, shell)), "end", hangs);
        }
    }

    const ownSpacing = ownRowSpacingOf(host, tierIndex);

    if (ownSpacing !== null) {
        rows.set(host, ownSpacing);
        evaluateSeamRow(host, ownSpacing, tierIndex, seams);
    }
}

function isEndEdgeHost(host: Element): boolean {
    if (host.classList.contains(InputHeaderActionClass) || host.classList.contains(TabsActionsClass))
        return true;

    if (host.classList.contains(StackPanelGlyphEndClass)) {
        const wrap = host.parentElement;

        if (wrap?.hasAttribute(EndsWrapAttribute) === true && wrap.nextElementSibling !== null)
            return false;

        return true;
    }

    return host.classList.contains(CardHeaderActionClass) && host.parentElement?.classList.contains(CardHeaderWithContentClass) === true;
}

function firstGlyphShownChild(parent: Element, tierIndex: number, shell: Element | null): Element | null {
    for (const child of parent.children) {
        if (isGlyphShown(child, tierIndex, shell))
            return child;
    }

    return null;
}

function lastGlyphShownChild(parent: Element, tierIndex: number, shell: Element | null): Element | null {
    const children = parent.children;

    for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];

        if (isGlyphShown(child, tierIndex, shell))
            return child;
    }

    return null;
}

function isGlyphShown(element: Element, tierIndex: number, shell: Element | null): boolean {
    return isBaseShown(element, tierIndex) && !isDrawerButtonHidden(element, tierIndex, shell);
}

function isBaseShown(element: Element, tierIndex: number): boolean {
    if (element.classList.contains(HiddenClass) || element.hasAttribute("hidden") || element.classList.contains(LanguageSwitcherSingleClass))
        return false;

    const visibilityAttribute = VisibilityTierAttributes[tierIndex];

    return visibilityAttribute === undefined || element.getAttribute(visibilityAttribute) !== "collapsed";
}

function isDrawerButtonHidden(element: Element, tierIndex: number, shell: Element | null): boolean {
    const pinsHold = tierIndex >= 3;

    if (element.hasAttribute(DrawerPinAttribute)) {
        if (!pinsHold)
            return true;

        const side = element.getAttribute(DrawerPinAttribute) ?? "";

        if (side === "left-side" && (shell?.hasAttribute(LeftBarAttribute) === true || element.closest(`[${LeftBarAttribute}]`) !== null))
            return true;

        return shell !== null && !sidesAreDrawersAt(shell, tierIndex);
    }

    if (element.hasAttribute(DrawerToggleAttribute)) {
        if (shell === null)
            return false;

        if (!sidesAreDrawersAt(shell, tierIndex))
            return true;

        const side = element.getAttribute(DrawerToggleAttribute) ?? "";

        if (side === "left-side" && shell.hasAttribute(LeftBarAttribute))
            return true;

        return pinsHold && (side === "left-side" || side === "right-side") && shell.hasAttribute(pinnedAttribute(side));
    }

    return false;
}

function sidesAreDrawersAt(shell: Element, tierIndex: number): boolean {
    const tier = shell.getAttribute(SideDrawersAttribute);

    if (tier === null)
        return false;

    const columnsFrom = ColumnsTierIndex[tier];

    return columnsFrom === undefined || tierIndex < columnsFrom;
}

function hangTargetOf(element: Element | null): Element | null {
    if (element === null)
        return null;

    if (isGlyphHung(element))
        return element;

    return element.classList.contains(FlyoutClass) ? flyoutHungAnchorOf(element) : null;
}

function isGlyphHung(element: Element): boolean {
    if (element.classList.contains(GhostButtonClass) || element.classList.contains(LinkButtonClass)) {
        if (element.classList.contains(ThemeSwitcherClass) || element.classList.contains(LanguageSwitcherClass))
            return true;

        if (element.classList.contains(ButtonClass)
            && element.hasAttribute(TextIconAttribute)
            && !element.hasAttribute(TextTitleAttribute)
            && !element.hasAttribute(TextDescriptionAttribute)) {
            return true;
        }
    }

    if (!element.classList.contains(SelectClass) || !element.classList.contains(SelectQuietClass))
        return false;

    return element.classList.contains(InputTitleInsideClass)
        || (!element.hasAttribute(TextTitleAttribute)
            && !element.hasAttribute(TextIconAttribute)
            && !element.hasAttribute(TextBadgeIconAttribute)
            && !element.hasAttribute(TextBadgeTitleAttribute));
}

function flyoutHungAnchorOf(flyout: Element): Element | null {
    for (const part of flyout.children) {
        if (!part.classList.contains(FlyoutAnchorClass))
            continue;

        for (const child of part.children) {
            if (isGlyphHung(child))
                return child;
        }
    }

    return null;
}

function markHang(target: Element | null, side: "start" | "end", hangs: Map<Element, HangSide>): void {
    if (target === null)
        return;

    const current = hangs.get(target);

    if (current === undefined || current === side)
        hangs.set(target, side);
    else
        hangs.set(target, "both");
}

function ownRowSpacingOf(host: Element, tierIndex: number): RowSpacing | null {
    if (host.classList.contains(TabsActionsClass))
        return "2";

    if (host.classList.contains(StackPanelClass)
        && host.classList.contains(OrientationHorizontalClass)
        && (host.classList.contains(StackPanelGlyphStartClass) || host.classList.contains(StackPanelGlyphEndClass))) {
        return readStackSpacing(host, tierIndex);
    }

    return null;
}

function innerRowSpacingOf(host: Element, child: Element, tierIndex: number): RowSpacing | null {
    if (host.classList.contains(TabsActionsClass) && child.classList.contains(TabsTabActionsClass))
        return "2";

    if (host.classList.contains(CardHeaderActionClass)
        && host.parentElement?.classList.contains(CardHeaderWithContentClass) === true
        && child.classList.contains(StackPanelClass)
        && child.classList.contains(OrientationHorizontalClass)) {
        return readStackSpacing(child, tierIndex);
    }

    return null;
}

function readStackSpacing(row: Element, tierIndex: number): RowSpacing | null {
    const raw = readTieredCustomProperty(row, SpacingProperties, tierIndex);

    if (raw === "0px" || raw === "0")
        return "0";

    if (raw === "2px")
        return "2";

    return null;
}

function readTieredCustomProperty(element: Element, properties: readonly string[], tierIndex: number): string {
    const maxIndex = Math.min(Math.max(tierIndex, 0), properties.length - 1);

    for (let index = maxIndex; index >= 0; index--) {
        const value = readInlineCustomProperty(element, properties[index]);

        if (value.length > 0)
            return value;
    }

    return "";
}

function readInlineCustomProperty(element: Element, property: string): string {
    const style = (element as { readonly style?: { getPropertyValue?: (name: string) => string } }).style;
    const direct = style?.getPropertyValue?.(property)?.trim() ?? "";

    if (direct.length > 0)
        return direct;

    const raw = element.getAttribute("style");

    if (raw === null || !raw.includes(property))
        return "";

    for (const declaration of raw.split(";")) {
        const colon = declaration.indexOf(":");

        if (colon < 0)
            continue;

        if (declaration.slice(0, colon).trim() === property)
            return declaration.slice(colon + 1).trim();
    }

    return "";
}

function evaluateSeamRow(row: Element, spacing: RowSpacing, tierIndex: number, seams: Map<Element, string>): void {
    const children = row.children;

    for (let index = 1; index < children.length; index++) {
        const prev = children[index - 1];
        const curr = children[index];

        if (!isSeamShown(prev, tierIndex) || !isSeamShown(curr, tierIndex))
            continue;

        const prevQuiet = isGlyphQuiet(prev);
        const currQuiet = isGlyphQuiet(curr);

        if (!prevQuiet && !currQuiet) {
            seams.set(curr, spacing === "0" ? "pair-0" : "pair-2");
            continue;
        }

        if (isGlyphFramed(prev) && currQuiet) {
            const target = isGlyphHung(curr) ? curr : flyoutHungAnchorOf(curr);

            if (target !== null)
                seams.set(target, "inset");

            continue;
        }

        if (prevQuiet && isGlyphFramed(curr))
            seams.set(curr, quietSeamTokenOf(prev));
    }
}

function isSeamShown(element: Element, tierIndex: number): boolean {
    if (!isBaseShown(element, tierIndex) || element.classList.contains(TabsTabActionsClass))
        return false;

    return !hasAuthoredMargin(element, tierIndex);
}

function hasAuthoredMargin(element: Element, tierIndex: number): boolean {
    if (readTieredCustomProperty(element, MarginProperties, tierIndex).length > 0)
        return true;

    const raw = element.getAttribute("style");

    return raw !== null && /(?:^|;)\s*--ui-margin(?:\s*:|-[xy]\s*:)/.test(raw);
}

function isGlyphQuiet(element: Element): boolean {
    return isGlyphHung(element) || (element.classList.contains(FlyoutClass) && element.hasAttribute(GlyphHungAttribute));
}

function isGlyphFramed(element: Element): boolean {
    return !element.classList.contains(GhostButtonClass)
        && !element.classList.contains(LinkButtonClass)
        && !(element.classList.contains(FlyoutClass) && element.hasAttribute(GlyphHungAttribute))
        && !element.classList.contains(SelectQuietClass)
        && !element.classList.contains(InputGhostClass);
}

function quietSeamTokenOf(prev: Element): string {
    if (prev.classList.contains(SelectQuietClass)) {
        if (prev.classList.contains(SmallInputClass))
            return "quiet-select-sm";

        if (prev.classList.contains(LargeInputClass))
            return "quiet-select-lg";

        return "quiet-select";
    }

    const flyoutToken = prev.classList.contains(FlyoutClass) ? (prev.getAttribute(GlyphHungAttribute) ?? "") : null;

    if (prev.classList.contains(LanguageSwitcherClass) || flyoutToken === "lang" || flyoutToken === "lang-small" || flyoutToken === "lang-large") {
        if (prev.classList.contains(SmallButtonClass) || flyoutToken === "lang-small")
            return "quiet-lang-sm";

        if (prev.classList.contains(LargeButtonClass) || flyoutToken === "lang-large")
            return "quiet-lang-lg";

        return "quiet-lang";
    }

    if (prev.classList.contains(ThemeSwitcherClass) || flyoutToken === "theme" || flyoutToken === "theme-small" || flyoutToken === "theme-large") {
        if (prev.classList.contains(SmallButtonClass) || flyoutToken === "theme-small")
            return "quiet-theme-sm";

        if (prev.classList.contains(LargeButtonClass) || flyoutToken === "theme-large")
            return "quiet-theme-lg";

        return "quiet-md";
    }

    if (prev.classList.contains(SmallButtonClass) || flyoutToken === "small")
        return "quiet-sm";

    if (prev.classList.contains(LargeButtonClass) || flyoutToken === "large")
        return "quiet-lg";

    return "quiet-md";
}

function queueRelatedHosts(element: Element, dirtyHosts: Set<Element>): void {
    const enclosing = element.closest(GlyphEdgeHostSelector);

    if (enclosing !== null)
        dirtyHosts.add(enclosing);

    queueSubtreeHosts(element, dirtyHosts);
}

function queueSubtreeHosts(element: Element, dirtyHosts: Set<Element>): void {
    if (isGlyphEdgeHost(element))
        dirtyHosts.add(element);

    for (const host of element.querySelectorAll(GlyphEdgeHostSelector))
        dirtyHosts.add(host);
}
