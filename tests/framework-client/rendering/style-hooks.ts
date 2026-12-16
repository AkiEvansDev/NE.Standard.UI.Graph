// Mirrors inline style declarations (`--ui-*` and `color`) onto flat `data-ui-*` marker attributes on the client whenever a style is
// patched, matching `HtmlElementBuilder.SyncStyleHooks` on first paint so the compiled stylesheet uses O(1) attribute selectors with
// zero `[style*=...]` substring scans and scopes responsive `@media` `!important` fences to `[data-ui-r]`.

import {
    AlignHAttribute, AlignVAttribute, HasAspectAttribute, HasBorderAttribute, HasColorAttribute,
    HasContainerSpacingAttribute, HasHeightAttribute, HasItemsPaddingAttribute, HasMaxHeightAttribute,
    HasPaddingAttribute, HasRadiusAttribute, HasRowBoxAttribute, HasSurfaceColorAttribute, HeightFillAttribute,
    RadiusShapeAttribute, ResponsiveAttribute, ScrollbarAirAttribute, SelectedMarkAttribute, writeAttribute
} from "../addressing/dom-attributes.ts";

const ResponsiveSuffixes: readonly string[] = ["", "-sm", "-md", "-xl", "-xxl"];
const ResponsiveTierNames: readonly string[] = ["base", "sm", "md", "xl", "xxl"];

/** Synchronizes the structural `data-ui-*` attributes corresponding to `propertyName` after setting or removing it on `element`. */
export function syncStyleHook(element: Element, propertyName: string): void {
    if (propertyName === "color") {
        writeAttribute(element, HasColorAttribute, readStyleValue(element, "color").length > 0 ? "" : null);
        return;
    }

    if (!propertyName.startsWith("--ui-"))
        return;

    const { baseName, isTier } = splitTierSuffix(propertyName);

    if (isTier) {
        if (readStyleValue(element, propertyName).length > 0)
            writeAttribute(element, ResponsiveAttribute, "");
        else
            syncResponsiveStyleHook(element);
    }

    switch (baseName) {
        case "--ui-border-thickness":
            writeAttribute(element, HasBorderAttribute, hasAnyTierStyle(element, "--ui-border-thickness") ? "" : null);
            break;
        case "--ui-border-radius":
            writeAttribute(element, HasRadiusAttribute, hasAnyTierStyle(element, "--ui-border-radius") ? "" : null);
            writeAttribute(element, RadiusShapeAttribute, computeRadiusShape(element));
            break;
        case "--ui-align-h":
            writeAttribute(element, AlignHAttribute, computeAlignmentTokens(element, "--ui-align-h", true));
            break;
        case "--ui-align-v":
            writeAttribute(element, AlignVAttribute, computeAlignmentTokens(element, "--ui-align-v", false));
            break;
        case "--ui-surface-color":
            writeAttribute(element, HasSurfaceColorAttribute, readStyleValue(element, "--ui-surface-color").length > 0 ? "" : null);
            break;
        case "--ui-height":
            writeAttribute(element, HasHeightAttribute, hasAnyTierStyle(element, "--ui-height") ? "" : null);
            writeAttribute(element, HeightFillAttribute, readStyleValue(element, "--ui-height").startsWith("var(--ui-fill-height") ? "" : null);
            break;
        case "--ui-max-height":
            writeAttribute(element, HasMaxHeightAttribute, hasAnyTierStyle(element, "--ui-max-height") ? "" : null);
            break;
        case "--ui-padding":
            writeAttribute(element, HasPaddingAttribute, hasAnyTierStyle(element, "--ui-padding") ? "" : null);
            break;
        case "--ui-aspect-ratio":
            writeAttribute(element, HasAspectAttribute, hasAnyTierStyle(element, "--ui-aspect-ratio") ? "" : null);
            break;
        case "--ui-scrollbar-air":
            writeAttribute(element, ScrollbarAirAttribute, hasAnyTierStyle(element, "--ui-scrollbar-air") ? "" : null);
            break;
        case "--ui-container-spacing":
            writeAttribute(element, HasContainerSpacingAttribute, hasAnyTierStyle(element, "--ui-container-spacing") ? "" : null);
            break;
        case "--ui-items-view-padding":
            writeAttribute(element, HasItemsPaddingAttribute, hasAnyTierStyle(element, "--ui-items-view-padding") ? "" : null);
            break;
        case "--ui-slider-row-box":
            writeAttribute(element, HasRowBoxAttribute, hasAnyTierStyle(element, "--ui-slider-row-box") ? "" : null);
            break;
        case "--ui-selected-mark":
            writeAttribute(element, SelectedMarkAttribute, selectionMarkToken(readStyleValue(element, "--ui-selected-mark")));
            break;
    }
}

/** Recomputes `data-ui-r` after bulk style writes or removals (such as grid splitter divisions or raw `style` replacement). */
export function syncResponsiveStyleHook(element: Element): void {
    writeAttribute(element, ResponsiveAttribute, hasAnyResponsiveStyle(element) ? "" : null);
}

function splitTierSuffix(name: string): { readonly baseName: string; readonly isTier: boolean } {
    if (name.endsWith("-sm") || name.endsWith("-md") || name.endsWith("-xl"))
        return { baseName: name.slice(0, -3), isTier: true };

    if (name.endsWith("-xxl"))
        return { baseName: name.slice(0, -4), isTier: true };

    return { baseName: name, isTier: false };
}

function hasAnyTierStyle(element: Element, baseName: string): boolean {
    for (const suffix of ResponsiveSuffixes) {
        if (readStyleValue(element, baseName + suffix).length > 0)
            return true;
    }

    return false;
}

function computeRadiusShape(element: Element): string | null {
    const values = ResponsiveSuffixes.map(suffix => readStyleValue(element, "--ui-border-radius" + suffix));

    if (!values.some(value => value.includes("999px")))
        return null;

    const tokens: string[] = [];

    if (values[0].includes("999px"))
        tokens.push("pill");

    for (let index = 1; index < ResponsiveSuffixes.length; index++) {
        const tierValue = values[index];

        if (tierValue.length === 0)
            continue;

        tokens.push(`${ResponsiveTierNames[index]}${tierValue.includes("999px") ? "-pill" : "-box"}`);
    }

    return tokens.length > 0 ? tokens.join(" ") : null;
}

function computeAlignmentTokens(element: Element, baseVariable: string, centerBaseOnly: boolean): string | null {
    const tokens: string[] = [];
    const baseValue = readStyleValue(element, baseVariable);

    if (baseValue.length > 0 && (!centerBaseOnly || baseValue === "center"))
        tokens.push(baseValue);

    for (let index = 1; index < ResponsiveSuffixes.length; index++) {
        const tierValue = readStyleValue(element, baseVariable + ResponsiveSuffixes[index]);

        if (tierValue.length === 0)
            continue;

        const tier = ResponsiveTierNames[index];
        tokens.push(tier, `${tier}-${tierValue}`);
    }

    return tokens.length > 0 ? tokens.join(" ") : null;
}

function selectionMarkToken(value: string): string | null {
    if (value === "none")
        return "none";

    if (value.startsWith("inset 2px"))
        return "left";

    if (value.startsWith("inset -2px"))
        return "right";

    if (value.startsWith("inset 0 2px"))
        return "top";

    if (value.startsWith("inset 0 -2px"))
        return "bottom";

    return null;
}

function readStyleValue(element: Element, property: string): string {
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

function hasAnyResponsiveStyle(element: Element): boolean {
    const style = (element as { readonly style?: CSSStyleDeclaration & Record<string, unknown> }).style;

    if (style !== undefined) {
        if (typeof style.length === "number" && typeof style.item === "function") {
            for (let index = 0; index < style.length; index++) {
                const name = style.item(index);

                if (name.startsWith("--ui-") && splitTierSuffix(name).isTier && style.getPropertyValue(name).trim().length > 0)
                    return true;
            }
        }
        else {
            for (const [name, value] of Object.entries(style)) {
                if (name.startsWith("--ui-") && splitTierSuffix(name).isTier && typeof value === "string" && value.trim().length > 0)
                    return true;
            }
        }
    }

    const raw = element.getAttribute("style");

    return raw !== null && /--ui-[a-z0-9-]+-(?:sm|md|xl|xxl)\s*:/.test(raw);
}
