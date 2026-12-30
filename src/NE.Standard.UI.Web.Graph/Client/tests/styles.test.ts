// Read back from the compiled stylesheet: Run on the node canvas's run panel speaks in the theme's primary colour, and on a phone
// the map is a smaller box at the zoom bar's end, the corner it stands in counting it so; a
// chosen node wears a ring and a glow off its own edge, and a node's corners, its head's and its ring's are the canvas's own.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import less from "less";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "../src/styles/ui-graph.less");
const css = (await less.render(readFileSync(source, "utf8"), { filename: source })).css;

test("Run speaks in the theme's primary ink", () => {
    const run = /\.ui-graph__run-panel > \[data-ui-graph-run-once\]:not\(\[aria-disabled='true'\]\) \{([^}]*)\}/.exec(css)?.[1] ?? "";

    assert.match(run, /color: var\(--ui-color-primary-ink\);/);
});

test("on a phone the map is a smaller box, and the corner counts it at that height", () => {
    const phone = /@media \(max-width: 639\.98px\) \{([\s\S]*?)\n\}/.exec(css.slice(css.indexOf(".ui-graph__minimap {")))?.[1] ?? "";

    assert.match(phone, /\.ui-graph__minimap \{\s*width: 6rem;\s*height: 4rem;/);
    assert.match(phone, /--ui-graph-corner-height: calc\([^;]*4rem[^;]*\);/);
});

test("a chosen node wears a primary ring and crisp halo off its edge, the ring saying chosen alone; a state is its edge, which chosen keeps", () => {
    const rule = (selector: string): string => {
        const at = css.indexOf(`\n${selector} {`);

        return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };

    // Chosen recolours nothing of the node's own: its edge stays the state's, or the plain border. It only stands over the rest.
    assert.match(rule(".ui-graph__node[data-ui-graph-selected]"), /^\n\.ui-graph__node\[data-ui-graph-selected\] \{\s*z-index: 1;\s*$/);
    assert.match(rule(".ui-graph__node[data-ui-graph-conflict]"), /border-color: var\(--ui-color-warning\);/);
    assert.match(rule(".ui-graph__node"), /--ui-action-bar-gap: 10px;/);

    // A plan target is its accent edge alone; in conflict, the warning's edge.
    const target = rule(".ui-graph__node[data-ui-graph-target]");

    assert.match(target, /border-color: var\(--ui-color-accent-ink\);/);
    assert.match(rule(".ui-graph__node[data-ui-graph-conflict][data-ui-graph-target]"), /border-color: var\(--ui-color-warning\);/);

    // No blurred glow anywhere, and only chosen items or a valid link drop draw the crisp 2px halo: no state draws a shadow of its own.
    const blurs = [...css.matchAll(/([^{}]+)\{[^}]*box-shadow: 0 0 10px[^}]*\}/g)].map(match => match[1].trim());
    const halos = [...css.matchAll(/([^{}]+)\{[^}]*box-shadow: 0 0 0 2px color-mix\(in srgb, var\(--ui-mark-selected\)[^}]*\}/g)].map(match => match[1].trim());

    assert.deepEqual(blurs, []);
    assert.deepEqual(halos, [
        ".ui-graph__group[data-ui-graph-selected]",
        ".ui-graph__node[data-ui-graph-selected]::after",
        '.ui-graph--connecting .ui-graph__node[data-ui-graph-drop="yes"]'
    ]);
    assert.doesNotMatch(css, /\[data-ui-graph-(state|conflict|target)[^{]*\{[^}]*box-shadow/);

    const screen = css.slice(0, css.indexOf("@media (forced-colors: active)"));

    assert.doesNotMatch(screen, /\.ui-graph__node\[data-ui-graph-(selected|conflict|target)\][^{]*\{[^}]*outline/);
});

test("in forced colours a chosen node is a plain outline on its edge, a plan target a double one", () => {
    const forced = css.slice(css.indexOf("@media (forced-colors: active)"));
    const chosen = /\.ui-graph__node\[data-ui-graph-selected\],\s*\.ui-graph__group\[data-ui-graph-selected\] \{([^}]*)\}/.exec(forced)?.[1] ?? "";

    assert.match(chosen, /outline: 2px solid Highlight;\s*outline-offset: 0;/);
    assert.match(forced, /\.ui-graph__node\[data-ui-graph-target\] \{\s*outline: 3px double CanvasText;\s*outline-offset: 0;/);
});

test("the corner menu is a folding panel over the leading corner, as the plan is over the trailing one, folded on a phone", () => {
    const rule = (selector: string): string => {
        const at = css.indexOf(`\n${selector} {`);

        return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    const panel = rule(".ui-graph .ui-graph__menu-panel");
    const plan = rule(".ui-graph .ui-graph__plan");

    // One panel's look for both, from the same mixin: placed at its own side, on the surface, framed as a card.
    assert.match(panel, /position: absolute;\s*left: 0\.5rem;\s*z-index: 3;\s*flex-direction: column;\s*width: var\(--ui-graph-menu-width\);/);
    assert.match(plan, /position: absolute;\s*right: 0\.5rem;\s*z-index: 3;\s*flex-direction: column;\s*width: var\(--ui-graph-plan-width\);/);

    for (const shared of [/border: var\(--ui-border-width\) solid var\(--ui-color-border\);/, /border-radius: var\(--ui-radius-card\);/, /overflow: clip;/, /background: var\(--ui-color-surface\);/]) {
        assert.match(panel, shared);
        assert.match(plan, shared);
    }

    // Both side switches wash on hover, active press and keyboard focus, as an expander's header does.
    assert.match(css, /\.ui-graph__menu-panel-toggle:hover \{\s*background-color: var\(--ui-wash-hover\);/);
    assert.match(css, /\.ui-graph__menu-panel-toggle:active \{\s*background-color: var\(--ui-wash-active\);/);
    assert.match(css, /\.ui-graph__plan-toggle:hover \{\s*background-color: var\(--ui-wash-hover\);/);
    assert.match(css, /\.ui-graph__plan-toggle:active \{\s*background-color: var\(--ui-wash-active\);/);

    // Open it ends above the canvas's foot; folded a long name stops at the open panel's width.
    assert.match(panel, /top: 0\.5rem;/);
    assert.match(panel, /max-width: min\(var\(--ui-graph-menu-width\), calc\(100% - 2 \* 0\.5rem\)\);/);
    assert.match(panel, /max-height: calc\(100% - 2 \* 0\.5rem - var\(--ui-graph-foot-height\)\);/);
    assert.match(css, /\.ui-graph\[data-ui-graph-run-progress\] \.ui-graph__menu-panel \{\s*top: calc\(var\(--ui-graph-run-height\) \+ 0\.5rem\);/);
    // Folded, the body goes and the switch stays, as the plan's.
    assert.match(css, /\.ui-graph \.ui-graph__menu-panel\[data-ui-collapsed\]:not\(\[data-ui-folding\]\) > \.ui-graph__menu-panel-body \{\s*display: none;/);

    // On a phone both start folded, which side-panel.ts reads.
    const phone = [...css.matchAll(/@media \(max-width: 767\.98px\) \{([^@]*?)\n\}/g)].map(match => match[1]).join("");

    assert.match(phone, /\.ui-graph \.ui-graph__menu-panel \{\s*--ui-graph-side-folded: 1;/);
    assert.match(phone, /\.ui-graph \.ui-graph__plan \{\s*--ui-graph-side-folded: 1;/);

    // The word for the menu stands only beside an empty name.
    assert.match(css, /\.ui-graph__menu-panel-name:empty,\s*\.ui-graph__menu-panel-name:not\(:empty\) \+ \.ui-graph__menu-panel-word \{\s*display: none;/);
    // Nothing of the popup menu button it was.
    assert.doesNotMatch(css, /\.ui-graph__menu-panel[^{]*\.ui-split-button/);
});

test("a chosen node's ring is 1px, 2px off its edge whatever the edge's width, under its pins and contents", () => {
    const rule = (selector: string): string => {
        const at = css.indexOf(`\n${selector} {`);

        return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    // Every rule of the node's own, wherever a stylesheet of the package writes one.
    const node = [...css.matchAll(/\n\.ui-graph__node \{([^}]*)\}/g)].map(match => match[1]).join("");
    const ring = rule(".ui-graph__node[data-ui-graph-selected]::after");

    // The node's border is never widened: that would narrow its contents and move its pins.
    assert.match(node, /border: var\(--ui-graph-node-border\) solid var\(--ui-color-border\);/);
    assert.match(node, /--ui-graph-node-chosen-gap: 2px;/);
    assert.match(node, /isolation: isolate;/);
    assert.match(ring, /inset: calc\(-1 \* \(var\(--ui-graph-node-border\) \+ var\(--ui-graph-node-chosen-gap\) \+ 1px\)\);/);
    assert.match(ring, /z-index: -1;/);
    assert.match(ring, /border: 1px solid var\(--ui-mark-selected\);/);
    assert.match(ring, /border-radius: min\(var\(--ui-graph-node-radius-tl\) \* 1000, var\(--ui-graph-node-radius-tl\) \+ var\(--ui-graph-node-chosen-gap\) \+ 1px\) /);
    assert.match(ring, /box-shadow: 0 0 0 2px color-mix\(in srgb, var\(--ui-mark-selected\) 24%, transparent\);/);
    assert.match(ring, /pointer-events: none;/);
    // Raised within the node layer's own stack, never over the marquee or a caption's field beside it.
    assert.match(rule(".ui-graph__nodes"), /isolation: isolate;/);
    // A circle's own edge is wider, and the ring stands off it.
    assert.match(rule(".ui-graph__bubble"), /--ui-graph-node-border: 2px;\s*--ui-graph-node-radius: 50%;/);
    assert.match(css.slice(css.indexOf("@media (forced-colors: active)")), /\.ui-graph__node\[data-ui-graph-selected\]::after \{\s*display: none;/);
});

test("a pulled wire is the node canvas's on every canvas: the line's 2px in its pin's colour, dashed, never lit", () => {
    // Dashed alone, over the line's own stroke: 2px in the pin's colour.
    assert.match(/\n\s*\.ui-graph__edge-line--pending \{([^}]*)\}/.exec(css)?.[1] ?? "", /^\s*stroke-dasharray: 6 4;\s*$/);
    assert.match(/\n\.ui-graph__edge-line \{([^}]*)\}/.exec(css)?.[1] ?? "", /stroke: var\(--ui-graph-pin-color\);\s*stroke-width: 2;/);
    // No kind's own pulled wire: neither thicker, lit nor lifted toward white.
    assert.equal([...css.matchAll(/([^{}]*\.ui-graph__edge-line--pending[^{}]*)\{/g)].length, 2);
    assert.doesNotMatch(css, /data-ui-graph-kind[^{]*\.ui-graph__edge-line--pending/);
    // A pull starts on a chosen node, whose focus dims every other line: the wire in hand stays whole.
    assert.match(/\n\.ui-graph--edge-focus \.ui-graph__edge-line--pending \{([^}]*)\}/.exec(css)?.[1] ?? "", /^\s*opacity: 1;\s*$/);
});

test("the parameters stand beside the canvas in a column of their own; nothing of them stands over the sheet", () => {
    const rule = (selector: string): string => {
        const at = css.indexOf(`\n${selector} {`);

        return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    const column = rule(".ui-graph-parameters");

    // A card in the page's flow, scrolling its rows; not a panel over the sheet.
    assert.match(column, /flex-direction: column;/);
    assert.match(column, /overflow: hidden auto;/);
    assert.doesNotMatch(column, /(?:^|\s)(?:position|z-index):/);
    assert.doesNotMatch(css, /ui-graph__parameters[\s,{]|ui-graph__parameters-(toggle|icon|chevron|body)|ui-graph__lead|--ui-graph-lead-top|data-ui-graph-parameters\]/);
    // The corner menu stands alone in its corner, under the run line where there is one; the plan over the trailing side.
    assert.match(rule(".ui-graph .ui-graph__menu-panel"), /position: absolute;\s*left: 0\.5rem;/);
    assert.match(css, /\.ui-graph\[data-ui-graph-run-progress\] \.ui-graph__menu-panel \{\s*top: calc\(var\(--ui-graph-run-height\) \+ 0\.5rem\);/);
    assert.match(rule(".ui-graph .ui-graph__plan"), /position: absolute;\s*right: 0\.5rem;/);
});

test("a node's corners are the canvas's NodeCornerRadius a corner each, and its head, chosen ring and folded run line follow them", () => {
    const rule = (selector: string): string => {
        const at = css.indexOf(`\n${selector} {`);

        return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    const corners = ["tl", "tr", "br", "bl"];
    // Every rule of the node's own, wherever a stylesheet of the package writes one.
    const node = [...css.matchAll(/\n\.ui-graph__node \{([^}]*)\}/g)].map(match => match[1]).join("");

    // The renderer's variable over the shape's own corner, which is the theme's card radius unless a shape says otherwise.
    assert.match(node, /--ui-graph-node-radius: var\(--ui-radius-card\);/);

    const declares = (text: string, declaration: string): void => assert.ok(text.includes(declaration), `No "${declaration}" in: ${text}`);

    for (const corner of corners)
        declares(node, `--ui-graph-node-radius-${corner}: var(--ui-graph-node-corner-${corner}, var(--ui-graph-node-radius));`);

    declares(node, `border-radius: ${corners.map(corner => `var(--ui-graph-node-radius-${corner})`).join(" ")};`);

    // The ring grows each corner by its gap and line, a square one staying square; a headed node's head and body follow `--ui-graph-head-bleed`
    // (outer when bleeding borderless at rest, inner when framed by a state or forced colours), never below square.
    const inner = (corner: string): string => `max(0px, var(--ui-graph-node-radius-${corner}) - var(--ui-graph-node-border) + var(--ui-graph-head-bleed))`;
    const grown = (corner: string): string => `min(var(--ui-graph-node-radius-${corner}) * 1000, var(--ui-graph-node-radius-${corner}) + var(--ui-graph-node-chosen-gap) + 1px)`;

    declares(rule(".ui-graph__node[data-ui-graph-selected]::after"), `border-radius: ${corners.map(grown).join(" ")};`);
    declares(rule(".ui-graph__node-head"), `border-radius: ${inner("tl")} ${inner("tr")} 0 0;`);
    declares(rule(".ui-graph__node-body"), `border-radius: 0 0 ${inner("br")} ${inner("bl")};`);
    declares(rule(".ui-graph__node[data-ui-graph-collapsed] > .ui-graph__node-head"), `border-radius: ${corners.map(inner).join(" ")};`);
    assert.match(rule(".ui-graph__node[data-ui-graph-collapsed] .ui-graph__node-progress"), /left: var\(--ui-graph-node-radius-bl\);\s*right: var\(--ui-graph-node-radius-br\);/);

    // A reroute's smaller corner is its shape's, so the canvas's radius and the ring reach it too; it rounds no border of its own.
    const reroute = rule(".ui-graph__node--compact");

    assert.match(reroute, /--ui-graph-node-radius: var\(--ui-radius-button\);/);
    assert.doesNotMatch(reroute, /border-radius/);

    // Nothing of a node's own reads the theme's card radius past the shape's variable.
    const nodeRules = [...css.matchAll(/([^{}]*\.ui-graph__node[^{}]*)\{([^}]*)\}/g)];

    assert.deepEqual(nodeRules.filter(match => match[2].includes("--ui-radius-card")).map(match => match[1].trim()), [".ui-graph__node"]);
});

test("a group's frame takes the node canvas's corners a corner each, else the card's, and its halo and band round nothing of their own", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const corners = ["tl", "tr", "br", "bl"].map(corner => `var(--ui-graph-node-corner-${corner}, var(--ui-radius-card))`).join(" ");

    assert.ok(rules(".ui-graph__group").includes(`border-radius: ${corners};`), rules(".ui-graph__group"));
    // A spread shadow follows the frame's corners, a square one staying square; the band inside paints no ground to round.
    assert.match(rules(".ui-graph__group[data-ui-graph-selected]"), /box-shadow: 0 0 0 2px /);
    assert.doesNotMatch(rules(".ui-graph__group[data-ui-graph-selected]") + rules(".ui-graph__group-band"), /border-radius|background/);
});

test("a node's and a group's frame's resize corner are one rule of the canvas's, kept in forced colours", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");

    assert.match(rules(".ui-graph__resize"), /position: absolute;\s*right: -0\.25rem;\s*bottom: -0\.25rem;\s*width: 1\.125rem;\s*height: 1\.125rem;\s*cursor: nwse-resize;/);
    assert.doesNotMatch(css, /node-resize|group-resize/);

    const forced = css.slice(css.indexOf("@media (forced-colors: active)"));

    assert.match(forced, /\.ui-graph__resize \{[^}]*--ui-graph-resize-ink: CanvasText/);
    assert.match(forced, /\.ui-graph__resize::after \{[^}]*forced-color-adjust: none/);
    // Held, it keeps the pointer's ink: the viewport's capture takes the hover off it.
    assert.match(rules(".ui-graph__resize[data-ui-graph-resizing]"), /--ui-graph-resize-ink: color-mix\(/);
});

test("one value per meaning: out of play, the glass over the canvas, the chosen halo and a node's own tint are each one", () => {
    const bodies = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const share = (selector: string, pattern: RegExp): string => pattern.exec(bodies(selector))?.[1] ?? assert.fail(`${selector} has no ${pattern}`);
    const one = (values: string[]): void => assert.equal(new Set(values).size, 1, values.join(" | "));

    // A node or a pin a pulled link cannot land on, a node off for a run, a node a failure skipped: one step back.
    one([
        '.ui-graph__node[data-ui-graph-state="skipped"]',
        ".ui-graph__node[data-ui-graph-off]",
        '.ui-graph--connecting .ui-graph__node[data-ui-graph-drop="no"]',
        '.ui-graph--connecting .ui-graph__pin[data-ui-graph-drop="no"]'
    ].map(selector => share(selector, /opacity: ([^;]+);/)));

    one([".ui-graph__minimap", ".ui-graph__editor[data-ui-graph-uploading]::after", ".ui-graph__run"].map(selector => share(selector, /background: ([^;]+);/)));
    one(['.ui-graph__node[data-ui-graph-selected]::after', '.ui-graph__group[data-ui-graph-selected]', '.ui-graph--connecting .ui-graph__node[data-ui-graph-drop="yes"]'].map(selector => share(selector, /box-shadow: ([^;]+);/)));
    one([".ui-graph__node-head", ".ui-graph__node--compact", ".ui-graph__bubble-face"].map(selector => share(selector, /background: ([^;]+);/)));

    // The marquee is a calm neutral drag contour; a swatch's ring the core colour input's edge; the caption's chip a focused field's edge.
    assert.match(bodies(".ui-graph__marquee"), /border: var\(--ui-border-width\) solid color-mix\(in srgb, var\(--ui-color-on-surface\) 32%, var\(--ui-color-border\)\);/);
    assert.match(bodies(".ui-graph__marquee"), /background: color-mix\(in srgb, var\(--ui-color-on-surface\) 4%, transparent\);/);
    assert.match(bodies(".ui-graph .ui-menu-item[data-ui-graph-swatch]::before"), /border: var\(--ui-border-width\) solid var\(--ui-color-border\);/);
    assert.match(bodies(".ui-graph__caption-edit"), /border-color: var\(--ui-mark-field\);/);
    assert.doesNotMatch(bodies(".ui-graph__caption-edit"), /box-shadow:/);
});

test("an empty list draws no rows, and the canvas's heavier words take the theme's title weight", () => {
    assert.match(css, /\.ui-graph__list-rows\[hidden\] \{\s*display: none;\s*\}/);
    assert.doesNotMatch(css, /font-weight: 600;/);
});

test("the grid is two steps, minor lines fading out below zoom 0.4 down to 0.16 and major lines every four cells, drawn crisp once live", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const grid = rules(".ui-graph__grid");

    assert.match(grid, /--ui-graph-grid-major: calc\(4 \* var\(--ui-graph-grid-step\)\);/);
    assert.match(grid, /--ui-graph-grid-minor-ink: color-mix\(in srgb, var\(--ui-color-border\) calc\(40% \* clamp\(0, calc\(\(var\(--ui-graph-zoom\) - 0\.16\) \/ 0\.24\), 1\)\), transparent\);/);
    assert.match(grid, /--ui-graph-grid-major-ink: color-mix\(in srgb, var\(--ui-color-border\) calc\(76% \* clamp\(0\.4, calc\(var\(--ui-graph-zoom\) \/ 0\.4\), 1\)\), transparent\);/);
    assert.match(rules(".ui-graph__grid[data-ui-graph-grid-drawn]"), /background-image: none;/);
    assert.match(rules(".ui-graph__grid-minor,\n.ui-graph__grid-major"), /shape-rendering: crispEdges;/);
    assert.match(rules(".ui-graph__grid-minor"), /stroke: var\(--ui-graph-grid-minor-ink\);/);
    assert.match(rules(".ui-graph__grid-major"), /stroke: var\(--ui-graph-grid-major-ink\);/);
});

test("the log's clear button stands in the open log's top-right corner so the status text in the head never shifts", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");

    assert.match(rules(".ui-graph__log-clear"), /position: absolute;\s*right: 0\.25rem;\s*bottom: calc\(var\(--ui-graph-log-height\) - var\(--ui-border-width\) - 1\.5rem - 0\.25rem\);\s*z-index: 1;/);
    assert.match(rules(".ui-graph__log-entries"), /padding: 0\.25rem 2rem 0\.25rem 0;/);
});

test("the picker's current entry and the plan's target names and rows wash with the pointer and keyboard rather than brand ink", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");

    assert.match(rules(".ui-graph__picker-entry--current"), /background-color: var\(--ui-wash-hover\);\s*color: var\(--ui-color-on-surface\);/);
    assert.match(rules(".ui-graph__picker-entry:active"), /background-color: var\(--ui-wash-active\);/);
    assert.doesNotMatch(rules(".ui-graph__plan-name"), /--ui-color-primary-ink/);
    assert.match(rules(".ui-graph__plan-target > .ui-graph__plan-name:hover"), /background-color: var\(--ui-wash-hover\);/);
    assert.match(rules(".ui-graph__plan-table tbody tr:hover"), /background-color: var\(--ui-wash-hover\);/);
    assert.match(rules(".ui-graph__plan-table tbody tr:focus-visible:not([data-ui-pointer-focus])"), /background-color: var\(--ui-wash-hover\);/);
    assert.match(rules(".ui-graph__plan-table tbody tr:active"), /background-color: var\(--ui-wash-active\);/);
    assert.match(rules(".ui-graph__node-pinned:not(:disabled, [aria-disabled='true']):hover"), /background-color: var\(--ui-wash-hover\);/);
    assert.match(rules(".ui-graph__node-pinned:not(:disabled, [aria-disabled='true']):focus-visible:not([data-ui-pointer-focus])"), /background-color: var\(--ui-wash-hover\);/);
    assert.match(rules(".ui-graph:not(.ui-graph--connecting) .ui-graph__edge-label:hover"), /border-color: var\(--ui-graph-pin-color\);\s*color: var\(--ui-color-on-surface\);/);
    assert.match(rules(".ui-graph__edge-line[data-ui-graph-selected],\n.ui-graph__edge-line[data-ui-graph-edge-hover]"), /stroke-width: 3;/);
    assert.match(rules(".ui-graph:not(.ui-graph--connecting) .ui-graph__minimap:hover"), /border-color: color-mix\(/);
    assert.match(rules(".ui-graph__node-body--resizable"), /padding-bottom: 1rem;/);
    assert.doesNotMatch(css, /:has\(/);
});

test("a bubble badge has an opaque surface ground and in a production graph stands clear above the circle rim and lifts the action bar", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const bubbleBadge = rules(".ui-graph__bubble-badge");
    const productionBadge = rules('.ui-graph[data-ui-graph-kind="production"] .ui-graph__bubble-badge');
    const badgedBubble = rules('.ui-graph[data-ui-graph-kind="production"] .ui-graph__bubble[data-ui-graph-badged]');

    assert.match(bubbleBadge, /background: var\(--ui-color-surface\);/);
    assert.match(bubbleBadge, /box-shadow: inset 0 0 0 1px var\(--ui-color-border\);/);
    assert.match(bubbleBadge, /pointer-events: none;/);
    assert.match(productionBadge, /top: auto;/);
    assert.match(productionBadge, /bottom: calc\(100% \+ var\(--ui-graph-node-border\) \+ 0\.25rem\);/);
    assert.match(badgedBubble, /--ui-action-bar-gap: 28px;/);
});

test("a multiline text area in a node editor stretches to fill the growing row without leaving dead space above following pins", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const tallRow = rules(".ui-graph__row--tall");
    const area = rules(".ui-graph__editor > .ui-text-area");
    const field = rules(".ui-graph__editor > .ui-text-area > .ui-text-area__field");

    assert.match(tallRow, /flex-direction: column;\s*align-items: stretch;\s*gap: 2px;/);
    assert.match(area, /align-self: stretch;\s*height: auto;\s*min-height: var\(--ui-graph-editor-height, 0\);/);
    assert.match(field, /flex: 1 1 auto;\s*min-height: 1\.5rem;\s*padding: 0\.25rem 0\.375rem;\s*padding-inline-end: max\(0\.375rem, var\(--ui-scroll-room-y\)\);/);
    assert.match(rules(".ui-graph__editor--display"), /padding: 0\.25rem 0\.375rem;\s*padding-inline-end: max\(0\.375rem, var\(--ui-scroll-room-y\)\);/);
    assert.match(rules("html[data-ui-overlay-scrollbars] .ui-graph__editor--display"), /--ui-scroll-room-y: 0px;\s*animation: ui-scroll-room-overflowing linear both;\s*animation-timeline: scroll\(self block\);/);
});

test("grid lines overscan without composited scene texture blur, nodes isolate layout/style without paint clipping, and panning avoids wildcard restyling (#309)", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const node = rules(".ui-graph__node");
    const group = rules(".ui-graph__group");

    assert.doesNotMatch(rules(".ui-graph__scene"), /will-change/);
    assert.doesNotMatch(rules(".ui-graph__grid-lines"), /will-change/);
    assert.match(rules(".ui-graph__grid-lines"), /overflow: visible;/);
    assert.match(node, /contain: layout style;/);
    assert.doesNotMatch(node, /contain:[^;]*paint/);
    assert.match(node, /translate: calc\(var\(--ui-graph-node-x\) \* 1px\) calc\(var\(--ui-graph-node-y\) \* 1px\);/);
    assert.match(group, /translate: calc\(var\(--ui-graph-group-x\) \* 1px\) calc\(var\(--ui-graph-group-y\) \* 1px\);/);
    assert.match(rules(".ui-graph--panning .ui-graph__viewport"), /cursor: grabbing;/);
    assert.match(rules(".ui-graph--panning .ui-graph__scene"), /pointer-events: none;/);
    assert.doesNotMatch(css, /\.ui-graph--panning\s+\.ui-graph__viewport\s+\*/);
    assert.doesNotMatch(css, /\.ui-graph--connecting\s+\.ui-graph__viewport\s+\*/);
    assert.doesNotMatch(rules("dialog.ui-graph__picker"), /transition:/);
    assert.match(rules("dialog.ui-graph__picker:not([open])"), /transition:/);
    assert.match(rules(".ui-graph__picker-list"), /padding: 0\.5rem 1rem;/);
});

test("synthesized pins on missing-kind nodes are excluded from live pin hover affordances (#307)", () => {
    assert.match(
        css,
        /\.ui-graph:not\(\.ui-readonly\):not\(\.ui-graph--connecting\) \.ui-graph__node:not\(\[data-ui-graph-missing\]\) \.ui-graph__pin:not\(\[data-ui-graph-missing\]\):is\(\[data-ui-graph-pin-dir=['"]out['"]\], \.ui-graph__pin--filled\)/
    );
});

test("a graph card uses the caption line height and tight description spacing matching TextComponent", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const card = rules(".ui-graph__card");
    const description = rules(".ui-graph__card-description");

    assert.match(card, /line-height: var\(--ui-text-caption-line-height\);/);
    assert.match(description, /line-height: 1;/);
    assert.match(description, /padding-bottom: 0\.2em;/);
    assert.match(description, /overflow: clip;/);
    assert.match(description, /overflow-clip-margin: 0\.25em;/);
});

test("selected editable graph nodes keep their link handle visible without hover, and coarse pointers widen invisible pin, handle and resize hit areas", () => {
    assert.match(css, /@media \(hover: none\)[\s\S]*?\.ui-graph:not\(\.ui-readonly\):not\(\.ui-graph--connecting\) \.ui-graph__node\[data-ui-graph-selected\] > \.ui-graph__handle \{\s*opacity: 1;\s*\}/);
    assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.ui-graph__handle::after \{\s*inset: -0\.75rem;\s*\}/);
    assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.ui-graph__pin::after \{\s*inset-inline: -0\.75rem;\s*\}/);
    assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.ui-graph__resize::before \{\s*content: "";\s*position: absolute;\s*inset: -0\.5rem;\s*\}/);
});

test("typed pins and coloured graph cards, bubbles and crafts publish their colour as --ui-tooltip-accent for the page's unified tooltip bar", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");

    assert.match(rules(".ui-graph__pin"), /--ui-tooltip-accent: var\(--ui-graph-pin-color\);/);
    assert.match(rules(".ui-graph__card"), /--ui-tooltip-accent: var\(--ui-graph-node-ink\);/);
    assert.match(rules(".ui-graph__bubble"), /--ui-tooltip-accent: var\(--ui-graph-node-ink\);/);
    assert.match(rules(".ui-graph__craft"), /--ui-tooltip-accent: var\(--ui-graph-node-ink\);/);
});

test("node progress, run tracks and the bottom-right corner animate via compositor transform rather than width or bottom", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");

    assert.match(rules(".ui-graph__node-progress > i"), /transform: scaleX\(clamp\(0, var\(--ui-graph-progress\), 1\)\);[\s\S]*?transition: transform 120ms/);
    assert.match(rules(".ui-graph__run-track"), /transition: transform 120ms/);
    assert.match(rules(".ui-graph__run-track--run"), /transform: scaleX\(clamp\(0, var\(--ui-graph-run\), 1\)\);/);
    assert.match(rules(".ui-graph__run-track--step"), /transform: scaleX\(clamp\(0, var\(--ui-graph-run-step\), 1\)\);/);
    assert.match(rules(".ui-graph__corner"), /bottom: 0\.5rem;[\s\S]*?transform: translateY\(calc\(-1 \* var\(--ui-graph-foot-height\)\)\);[\s\S]*?transition: transform 120ms/);
});

test("a headed node's coloured head bleeds borderless at rest whether open or folded, its open body frames its sides and foot, and run/missing/forced-colors states frame the whole node", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const atRest = ':where(.ui-graph[data-ui-graph-kind="nodes"]) .ui-graph__node:where(:not(.ui-graph__node--compact))';
    const head = rules(".ui-graph__node-head");
    const collapsedHead = rules(".ui-graph__node[data-ui-graph-collapsed] > .ui-graph__node-head");
    const body = rules(".ui-graph__node-body");
    const collapsed = rules(".ui-graph__node[data-ui-graph-collapsed]");
    const ports = rules(".ui-graph__node-ports");
    const progress = rules(".ui-graph__node-progress");

    assert.match(rules(atRest), /--ui-graph-head-bleed: var\(--ui-graph-node-border\);\s*border-color: transparent;\s*background: transparent;/);
    assert.doesNotMatch(head, /border-bottom/);
    assert.doesNotMatch(collapsed, /border-color/);
    assert.match(head, /margin: calc\(-1 \* var\(--ui-graph-head-bleed\)\) calc\(-1 \* var\(--ui-graph-head-bleed\)\) 0;/);
    assert.match(collapsedHead, /margin-bottom: calc\(-1 \* var\(--ui-graph-head-bleed\)\);\s*padding-bottom: calc\(0\.375rem \+ var\(--ui-graph-head-bleed\)\);/);
    assert.match(ports, /inset: var\(--ui-graph-head-bleed\);/);
    // Layered over `--ui-color-surface` so a translucent node ink (`--ui-text-muted`) stays 100% opaque over the canvas grid.
    assert.match(head, /background: linear-gradient\(color-mix\(in srgb, var\(--ui-graph-node-ink\) 16%, transparent\), color-mix\(in srgb, var\(--ui-graph-node-ink\) 16%, transparent\)\) var\(--ui-color-surface\);/);
    assert.match(body, /border-width: 0 var\(--ui-graph-head-bleed\) var\(--ui-graph-head-bleed\);/);
    assert.match(body, /background: var\(--ui-color-surface\);/);
    assert.match(progress, /top: 100%;\s*left: var\(--ui-graph-head-bleed\);\s*right: var\(--ui-graph-head-bleed\);\s*z-index: 1;/);

    // Forced-colors resets `--ui-graph-head-bleed` so system borders frame the entire node cleanly.
    const forced = css.slice(css.indexOf("@media (forced-colors: active)"));

    assert.match(forced, /\.ui-graph__node \{\s*--ui-graph-head-bleed: 0px;\s*\}/);
});

test("the canvas viewport and parameters column read authored border tiers and square their default corners when unframed or stroked on one side", () => {
    const rules = (selector: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector).map(match => match[2]).join("");
    const viewport = rules(".ui-graph__viewport");
    const parameters = rules(".ui-graph-parameters");
    const squareEdges = ":is(.ui-border--none, .ui-border--left, .ui-border--top, .ui-border--right, .ui-border--bottom)";

    for (const body of [viewport, parameters]) {
        assert.match(body, /border-style: solid;/);
        assert.match(body, /border-width: var\(--ui-border-thickness-xxl,.*var\(--ui-border-thickness, var\(--ui-border-width\)\)\)+;/);
        assert.match(body, /border-radius: var\(--ui-border-radius-xxl,.*var\(--ui-border-radius, var\(--ui-radius-card\)\)\)+;/);
        assert.match(body, /border-color: var\(--ui-color-border\);/);
    }

    assert.match(rules(`.ui-graph__viewport${squareEdges}`), /border-radius: var\(--ui-border-radius-xxl,.*var\(--ui-border-radius, 0\)\)+;/);
    assert.match(rules(`.ui-graph-parameters${squareEdges}`), /border-radius: var\(--ui-border-radius-xxl,.*var\(--ui-border-radius, 0\)\)+;/);
    assert.match(parameters, /--ui-surface-fill: var\(--ui-surface-color, var\(--ui-color-surface\)\);/);
    assert.match(parameters, /background-color: var\(--ui-surface-fill\);/);
    assert.match(parameters, /background-image: var\(--ui-surface-image\);/);
});
