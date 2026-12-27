// A name — a node's, a resource's, a pin's or its type's — reads as written in the page's tooltip, which reads its words as inline
// markup: the words composed of such a name are escaped, while a node's or a craft's own tooltip stays the application's markup.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Icons, Tooltips, Urls } from "ne-standard-ui";
import type { NodeViewOptions } from "../src/nodes/node-view.ts";
import { FakeElement, FakeEvent, installFakeDom, real } from "./fake-dom.ts";

installFakeDom({ CSS: { escape: (text: string) => text }, getComputedStyle: () => ({ getPropertyValue: () => "" }) });

const { renderCard } = await import("../src/graph/card-view.ts");
const { renderCraft } = await import("../src/production/craft-view.ts");
const { PlanPanel } = await import("../src/production/plan-panel.ts");
const { renderNode } = await import("../src/nodes/node-view.ts");

const here = dirname(fileURLToPath(import.meta.url));
const monorepoClient = resolve(here, "../../../../../../src/Platforms/Web/NE.Standard.UI.Web/Client/src");
const client = existsSync(monorepoClient) ? monorepoClient : resolve(here, "../../../../tests/framework-client");
const markup = resolve(client, "rendering/inline-markup.ts");
const urlSafety = resolve(client, "rendering/url-safety.ts");
const { escapeInlineMarkup, inlineMarkupToPlainText } = await import(pathToFileURL(markup).href) as {
    readonly escapeInlineMarkup: (text: string) => string;
    readonly inlineMarkupToPlainText: (text: string) => string;
};
const { isImageSource } = await import(pathToFileURL(urlSafety).href) as {
    readonly isImageSource: (value: unknown) => boolean;
};

// A name a viewer could type, which read as markup would lose its stars and turn into a link.
const Named = "*Ore* [x](https://example.test)";

/** The page's tooltip as the plugin surface hands it over, keeping the words it was last shown. */
function recordingTooltips(): { readonly tooltips: Tooltips; readonly shown: () => string } {
    let shown = "";
    const tooltips = real<Tooltips>({
        show: (_target: Element, words: string) => {
            shown = words;
        },
        hide: () => {},
        escape: escapeInlineMarkup
    });

    return { tooltips, shown: () => shown };
}

function hover(element: HTMLElement): void {
    real<FakeElement>(element).dispatchEvent(new FakeEvent("pointerenter"));
}

function node(title: string, tooltip: string | null) {
    return { id: "ore", title, description: null, icon: null, image: null, shape: "icon" as const, color: null, badgeTitle: null, tooltip, links: [] };
}

function resource(id: string, title: string) {
    return { kind: "resource" as const, id, title, icon: null, color: null, tooltip: null, image: null, category: null, unit: null, cost: null };
}

function craft(tooltip: string | null, icon: string | null = null, image: string | null = null) {
    return { kind: "craft" as const, id: "smelt", title: null, icon, color: null, tooltip, image, ingredients: [{ resource: "ore", amount: 1 }], products: [{ resource: "ingot", amount: 2 }], time: 2, workers: 1 };
}

function cardOptions(tooltips: Tooltips) {
    return { names: real<Parameters<typeof renderCard>[2]["names"]>({}), icons: real<Icons>({ apply: () => {} }), tooltips, urls: real<Urls>({ isImageSource: () => false }), shape: "icon" as const, connectable: false, conflict: null };
}

function craftOptions(tooltips: Tooltips, icons: Icons = real<Icons>({ apply: () => {} }), urls: Urls = real<Urls>({ isImageSource })) {
    const resources = new Map([["ore", resource("ore", Named)], ["ingot", resource("ingot", "Ingot")]]);

    return { icons, tooltips, urls, word: "Recipe", connectable: false, conflict: null, resource: (id: string) => resources.get(id), number: (value: number) => String(value) };
}

test("a circle's title the viewer gave reads as written in its tooltip", () => {
    const { tooltips, shown } = recordingTooltips();

    hover(renderCard({ id: "ore", x: 0, y: 0 }, node(Named, null), cardOptions(tooltips)));

    assert.equal(inlineMarkupToPlainText(shown()), Named);
});

test("a node's own tooltip stays the application's markup", () => {
    const { tooltips, shown } = recordingTooltips();

    hover(renderCard({ id: "ore", x: 0, y: 0 }, node(Named, "**Mined** ore"), cardOptions(tooltips)));

    assert.equal(shown(), "**Mined** ore");
});

test("a craft's words read a resource's name as written", () => {
    const { tooltips, shown } = recordingTooltips();

    hover(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null), craftOptions(tooltips)));

    assert.equal(inlineMarkupToPlainText(shown()), `×1 ${Named} → ×2 Ingot`);
});

test("a craft's own tooltip stays the application's markup", () => {
    const { tooltips, shown } = recordingTooltips();

    hover(renderCraft({ id: "smelt", x: 0, y: 0 }, craft("**Smelts** ore"), craftOptions(tooltips)));

    assert.equal(shown(), "**Smelts** ore");
});

/** The words a reroute's way in says on the pointer, its pin named `__init__` — an underline, read as markup — over a value of `type`. */
function pinWords(type: string, typeTitles: ReadonlyMap<string, string>): string {
    const { tooltips, shown } = recordingTooltips();
    const templates: Readonly<Record<string, string>> = { "ui.graph.pin-type": "{name} ({type})" };
    const options = real<NodeViewOptions>({
        words: { text: (key: string) => key, format: (key: string, values: Readonly<Record<string, string>>) => (templates[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "") },
        names: { contextMenuUse: "data-ui-context-menu" },
        tooltips,
        typeTitles,
        pinColor: () => "red",
        outputType: () => type,
        isConnected: () => false,
        feedTitle: () => null
    });
    const pin = { name: "value", title: "__init__", type, editor: "None" as const, description: "**Kept** as written" };
    const root = renderNode({ id: "reroute", x: 0, y: 0, type: "reroute", values: {} }, { key: "reroute", title: "Reroute", compact: true, inputs: [pin], outputs: [{ ...pin, name: "out" }] }, options);

    hover(real(real<FakeElement>(root).querySelectorAll("[data-ui-graph-pin]").find(mark => mark.getAttribute("data-ui-graph-pin-dir") === "in")));

    return shown();
}

test("a pin's name and its type's read as written in the pin's tooltip, the pin's own line as the application's markup", () => {
    const enumWords = pinWords("enum:__Kind__", new Map());
    const classWords = pinWords("shape", new Map([["shape", "Shape *of* x"]]));

    assert.equal(inlineMarkupToPlainText(enumWords), "__init__ (__Kind__)\nKept as written");
    assert.ok(enumWords.endsWith("\n**Kept** as written"));
    assert.equal(inlineMarkupToPlainText(classWords), "__init__ (Shape *of* x)\nKept as written");
});

test("a plan's row names its item as written in the tooltip its attribute carries", () => {
    const { tooltips } = recordingTooltips();
    const targets = FakeElement.of("", { "data-ui-graph-plan-targets": "" });
    const root = FakeElement.of("ui-graph").append(FakeElement.of("", { "data-ui-graph-plan": "" }).append(targets));
    const services = {
        root,
        settings: { readOnly: false },
        context: {
            names: { tooltip: "data-ui-tooltip" },
            tooltips,
            icons: { apply: () => {} },
            urls: { isImageSource },
            numbers: { readCulture: () => null, format: (value: number) => String(value) },
            store: { read: () => null, write: () => {} },
            strings: { text: (key: string) => key, format: (key: string) => key },
            properties: { set: () => true }
        }
    };
    const host = {
        request: () => ({ targets: [{ resource: "ore", amount: 5 }], period: "Once", objective: "LeastRaw" }),
        reading: () => null,
        failure: () => null,
        resource: (id: string) => (id === "ore" ? resource("ore", Named) : undefined),
        craft: () => undefined,
        change: () => {},
        target: () => {},
        pick: () => {},
        show: () => {}
    };

    new PlanPanel(real(services), real(host)).draw("one");

    assert.equal(inlineMarkupToPlainText(targets.querySelector("[data-ui-graph-plan-item]")!.getAttribute("data-ui-tooltip")!), Named);
});

test("a craft pill and plan row prefer a valid image over icon, support bare relative image filenames, and fall back to icon when image is invalid", () => {
    const { tooltips } = recordingTooltips();
    const applied: string[] = [];
    const icons = real<Icons>({
        apply: (_element: Element, value: unknown) => {
            applied.push(String(value));
        }
    });

    const plainPill = real<FakeElement>(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null, null, null), craftOptions(tooltips, icons)));
    assert.equal(plainPill.querySelector(".ui-graph__craft-icon"), null);

    const iconPill = real<FakeElement>(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null, "ms-bolt", null), craftOptions(tooltips, icons)));
    assert.notEqual(iconPill.querySelector(".ui-graph__craft-icon"), null);

    // Both rooted `/img/smelter.png` and bare relative `smelter.png` render `<img>` inside `[data-ui-graph-picture]` without invoking `icons.apply`.
    const imagePill = real<FakeElement>(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null, "ms-bolt", "/img/smelter.png"), craftOptions(tooltips, icons)));
    assert.equal(imagePill.querySelector(".ui-graph__craft-icon")?.hasAttribute("data-ui-graph-picture"), true);
    assert.equal((imagePill.querySelector(".ui-graph__craft-icon > img") as unknown as { src?: string })?.src, "/img/smelter.png");

    const bareImagePill = real<FakeElement>(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null, "ms-bolt", "smelter.png"), craftOptions(tooltips, icons)));
    assert.equal(bareImagePill.querySelector(".ui-graph__craft-icon")?.hasAttribute("data-ui-graph-picture"), true);
    assert.equal((bareImagePill.querySelector(".ui-graph__craft-icon > img") as unknown as { src?: string })?.src, "smelter.png");

    // An unsafe/invalid image falls back to `craft.icon` via `icons.apply`.
    const refusedImagePill = real<FakeElement>(renderCraft({ id: "smelt", x: 0, y: 0 }, craft(null, "ms-bolt", "javascript:alert(1)"), craftOptions(tooltips, icons)));
    assert.equal(refusedImagePill.querySelector(".ui-graph__craft-icon")?.hasAttribute("data-ui-graph-picture"), false);
    assert.deepEqual(applied, ["ms-bolt", "ms-bolt"]);

    // A runtime image load failure (`error` event) strips `[data-ui-graph-picture]` and falls back to `craft.icon`.
    (imagePill.querySelector(".ui-graph__craft-icon > img") as unknown as FakeElement).dispatchEvent(new FakeEvent("error"));
    assert.equal(imagePill.querySelector(".ui-graph__craft-icon")?.hasAttribute("data-ui-graph-picture"), false);
    assert.equal(imagePill.querySelector(".ui-graph__craft-icon > img"), null);
    assert.deepEqual(applied, ["ms-bolt", "ms-bolt", "ms-bolt"]);

    applied.length = 0;
    const craftsRows = FakeElement.of("", { "data-ui-graph-plan-rows": "crafts" });
    const craftsSection = FakeElement.of("", { "data-ui-graph-plan-section": "crafts" }).append(craftsRows);
    const root = FakeElement.of("ui-graph").append(FakeElement.of("", { "data-ui-graph-plan": "" }).append(craftsSection));
    const shownIds: string[] = [];
    const services = {
        root,
        settings: { readOnly: false },
        context: {
            names: { tooltip: "data-ui-tooltip" },
            tooltips,
            icons,
            urls: { isImageSource },
            numbers: { readCulture: () => null, format: (value: number) => String(value) },
            store: { read: () => null, write: () => {} },
            strings: { text: (key: string) => key, format: (key: string) => key },
            properties: { set: () => true },
            shortcuts: { isPlainKey: () => true }
        }
    };
    const host = {
        request: () => ({ targets: [{ resource: "ingot", amount: 2 }], period: "Minute", objective: "LeastRaw" }),
        reading: () => ({
            plan: {
                status: "Solved",
                crafts: [
                    { craft: "smelt", runs: 1, time: 2, workers: 2 },
                    { craft: "cast", runs: 1, time: 2, workers: 1 },
                    { craft: "press", runs: 1, time: 2, workers: 1 }
                ],
                resources: [],
                time: 6,
                raw: 1,
                cost: 1
            },
            period: "Minute",
            crafts: new Map(),
            resources: new Map()
        }),
        failure: () => null,
        resource: (id: string) => (id === "ingot" ? { ...resource("ingot", "Ingot"), image: "ingot.png" } : undefined),
        craft: (id: string) => {
            if (id === "smelt")
                return craft(null, "ms-bolt", "smelter.png");
            if (id === "cast")
                return { ...craft(null, "ms-fire", "javascript:alert(1)"), id: "cast" };
            if (id === "press")
                return { ...craft(null, null, "javascript:alert(1)"), id: "press" };

            return undefined;
        },
        change: () => {},
        target: () => {},
        pick: () => {},
        show: (id: string) => {
            shownIds.push(id);
        }
    };

    new PlanPanel(real(services), real(host)).draw("crafts-image");

    const rows = craftsRows.querySelectorAll(".ui-graph__plan-icon");
    assert.equal(rows.length, 3);
    // `smelt` renders `<img>` for bare relative `smelter.png`.
    assert.equal(rows[0]?.hasAttribute("data-ui-graph-picture"), true);
    assert.equal((rows[0]?.querySelector("img") as unknown as { src?: string })?.src, "smelter.png");
    // `cast` refuses `javascript:` and falls back to its own `ms-fire` glyph.
    assert.equal(rows[1]?.hasAttribute("data-ui-graph-picture"), false);
    assert.deepEqual(applied, ["ms-fire"]);
    // `press` refuses `javascript:`, has no icon of its own, and falls back to `made.image` (`ingot.png`).
    assert.equal(rows[2]?.hasAttribute("data-ui-graph-picture"), true);
    assert.equal((rows[2]?.querySelector("img") as unknown as { src?: string })?.src, "ingot.png");

    // Table rows carry `tabindex="0"` and inline `<span>` captions (no nested `<button>` inside `<th>`), activating on Enter/Space.
    const tableRow = craftsRows.querySelector("tr[data-ui-graph-plan-item]")!;

    assert.equal(tableRow.tabIndex, 0);
    assert.equal(tableRow.querySelector("button"), null);
    assert.equal(tableRow.querySelector(".ui-graph__plan-name")?.tagName.toLowerCase(), "span");

    for (const key of ["Enter", " "]) {
        const event = new FakeEvent("keydown", key);

        tableRow.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true);
    }

    assert.deepEqual(shownIds, ["smelt", "smelt"]);
});
