// The draft both layered kinds keep over their bound collection: a conflict answered, an item the viewer added under a key the
// server has since taken kept as theirs under another key, and a removal that leaves nothing behind naming the removed key — the
// next item added under it would otherwise inherit it.

import assert from "node:assert/strict";
import test from "node:test";
import type { CanvasServices } from "../src/canvas/canvas-kind.ts";
import { conflicts } from "../src/graph/draft.ts";
import type { DraftEntry, DraftModel } from "../src/graph/draft.ts";
import { DraftedCollection, NodesAttribute } from "../src/graph/drafted-collection.ts";
import { GraphEditing } from "../src/graph/graph-editing.ts";
import type { GraphDocument, GraphNode, GraphNodeDraft } from "../src/graph/model.ts";
import { copiedLinks, GraphDraftModel, graphEdges, readGraphNode, toDraft } from "../src/graph/model.ts";
import type { Craft, CraftDraft, ProductionDocument, Resource, ResourceDraft } from "../src/production/model.ts";
import { ProductionDraftModel, craftDraft, readEntry, resourceDraft } from "../src/production/model.ts";
import { ProductionEditing } from "../src/production/production-editing.ts";
import { real } from "./fake-dom.ts";

/** A collection over the server's items and a document, with the canvas's services stood in for. */
function stage<TDocument extends { nodes: GraphDocument["nodes"]; edges: GraphDocument["edges"]; groups: GraphDocument["groups"]; draft: { removed: string[] } }, TItem extends { readonly id: string }, TEntry extends DraftEntry & { title: string | null; color: string | null }>(server: readonly unknown[], document: TDocument, model: DraftModel<TDocument, TItem, TEntry>): { items: DraftedCollection<TDocument, TItem, TEntry>; services: CanvasServices<TDocument> } {
    const state = { document, version: 0, edited: () => state.version++ };
    const services = real<CanvasServices<TDocument>>({
        root: { getAttribute: (name: string) => (name === NodesAttribute ? JSON.stringify(server) : null) },
        context: { strings: { text: (key: string) => key }, numbers: { readCulture: () => ({ decimalSeparator: "." }), format: (value: number) => String(value) } },
        documentState: state,
        settings: { readOnly: false },
        selection: { selectOnly: () => undefined },
        draw: () => undefined,
        pointerScene: () => ({ x: 0, y: 0 }),
        renameItem: () => undefined
    });
    const items = new DraftedCollection(services, model, (id, at) => document.nodes.push({ id, x: at.x, y: at.y }));

    items.refresh();

    return { items, services };
}

function node(id: string, title: string, ...to: string[]): GraphNode {
    return readGraphNode({ id, title, links: to.map(target => ({ id: `${id}>${target}`, to: target })) })!;
}

function graphDocument(nodes: GraphNodeDraft[], removed: string[] = []): GraphDocument {
    return { nodes: [], edges: [], groups: [], draft: { nodes, removed }, key: null };
}

test("a conflict is answered: the server's taken lets the change go, one's own kept ties it to the server as it now stands", () => {
    const later = [node("a", "A changed there", "b"), node("b", "B")];
    const document = graphDocument([
        { ...toDraft(node("a", "mine", "b")), baseline: JSON.stringify(node("a", "A", "b")) },
        { ...toDraft(node("gone", "Gone")), title: "kept", baseline: "{}" }
    ]);
    const { items, services } = stage(later, document, GraphDraftModel);

    assert.equal(items.answerConflict("graph:keep-mine", "a"), true);
    assert.equal(items.answerConflict("graph:keep-mine", "gone"), true);
    items.refresh();

    assert.equal(conflicts(later, document.draft.nodes).size, 0);
    assert.equal(items.item("a")!.title, "mine");
    // The one the server dropped is the viewer's to add now.
    assert.equal(document.draft.nodes.find(entry => entry.id === "gone")!.created, true);

    // Taken: the entry leaves the draft, and the node is the server's again.
    assert.equal(items.resolve("a", false), true);
    services.documentState.edited();
    items.refresh();
    assert.equal(items.item("a")!.title, "A changed there");
    assert.equal(items.resolve("a", false), false);
});

test("Keep mine on a node the viewer added under a key the server has since taken keeps it theirs, under another key, with its links and place", () => {
    const later = [node("a", "A"), node("node-1", "The server's", "a")];
    const document = graphDocument([
        { ...toDraft(node("node-1", "Mine", "a")), created: true },
        { ...toDraft(node("a", "A", "node-1")), baseline: JSON.stringify(node("a", "A")) }
    ]);

    document.nodes.push({ id: "node-1", x: 40, y: 80 });
    document.edges.push({ id: "a>node-1", points: [{ x: 1, y: 2 }] });

    const { items } = stage(later, document, GraphDraftModel);

    assert.equal(items.conflict("node-1"), "changed");
    assert.equal(items.answerConflict("graph:keep-mine", "node-1"), true);
    items.refresh();

    // Both stand now: the server's under its key, the viewer's under a free one, still added rather than written over the server's.
    assert.equal(items.item("node-1")!.title, "The server's");
    assert.equal(items.item("node-2")!.title, "Mine");
    assert.equal(document.draft.nodes.find(entry => entry.id === "node-2")!.created, true);
    assert.equal(items.conflict("node-2"), null);
    assert.deepEqual(graphEdges(items.items).map(edge => edge.id).sort(), ["a>node-2", "node-1>a", "node-2>a"]);
    assert.deepEqual(document.nodes, [{ id: "node-2", x: 40, y: 80 }]);
    assert.deepEqual(document.edges.map(edge => edge.id), ["a>node-2"]);
});

test("a removed node takes the links into it out of the draft, so a node added under its key next is not linked", () => {
    const document = graphDocument([
        { ...toDraft(node("node-1", "Added")), created: true },
        { ...toDraft(node("a", "A", "node-1")), baseline: JSON.stringify(node("a", "A")) }
    ]);
    const { items, services } = stage([node("a", "A")], document, GraphDraftModel);
    const editing = new GraphEditing(services, items, () => undefined);

    editing.removeNodes(new Set(["node-1"]));
    assert.deepEqual(document.draft.nodes.find(entry => entry.id === "a")!.links, []);

    editing.addNode();
    items.refresh();

    assert.equal(items.item("node-1")?.title, "ui.graph.new-node");
    assert.deepEqual(graphEdges(items.items), []);
});

test("duplicated nodes are the viewer's own under free keys, a step off their originals, linked only to one another", () => {
    const document = graphDocument([]);

    document.nodes.push({ id: "a", x: 40, y: 80 }, { id: "b", x: 200, y: 80 });

    const { items, services } = stage([node("a", "A", "b", "c"), node("b", "B", "c"), node("c", "C")], document, GraphDraftModel);
    const taken = new Set(graphEdges(items.items).map(link => link.id));
    const copies = items.duplicate(["a", "b", "missing"], 40, (entry, keys) => {
        entry.links = copiedLinks(entry, keys, taken);
    });

    services.documentState.edited();
    items.refresh();

    assert.deepEqual(copies, ["node-1", "node-2"]);
    assert.equal(items.item("node-1")!.title, "A");
    assert.deepEqual(document.draft.nodes.map(entry => [entry.id, entry.created, entry.baseline]), [["node-1", true, null], ["node-2", true, null]]);
    assert.deepEqual(document.nodes.slice(2), [{ id: "node-1", x: 80, y: 120 }, { id: "node-2", x: 240, y: 120 }]);
    // The originals keep their links; the copies carry only the one between them.
    assert.deepEqual(graphEdges(items.items).map(link => `${link.from}>${link.to}`), ["a>b", "a>c", "b>c", "node-1>node-2"]);
});

function productionDocument(resources: ResourceDraft[], crafts: CraftDraft[], plan: ProductionDocument["plan"]): ProductionDocument {
    return { nodes: [], edges: [], groups: [], draft: { resources, crafts, removed: [] }, plan, key: null };
}

function resource(id: string): Resource {
    return readEntry({ kind: "Resource", id }) as Resource;
}

function craft(id: string, from: string, to: string): Craft {
    return readEntry({ kind: "Craft", id, time: 1, ingredients: [{ resource: from, amount: 1 }], products: [{ resource: to, amount: 1 }] }) as Craft;
}

test("Keep mine on a resource whose key the server took moves the crafts, the bends and the plan that named it along", () => {
    const later = [resource("ore"), resource("resource-1"), craft("server-craft", "ore", "resource-1")];
    const document = productionDocument(
        [{ ...resourceDraft(resource("resource-1")), title: "Mine", created: true }],
        [{ ...craftDraft(craft("craft-1", "ore", "resource-1")), created: true }],
        { targets: [{ resource: "resource-1", amount: 2 }], period: "Once", objective: "LeastRaw", bought: ["resource-1"] }
    );

    document.nodes.push({ id: "resource-1", x: 5, y: 6 });
    document.edges.push({ id: "craft-1<ore", points: [] }, { id: "server-craft<ore", points: [] });

    const { items } = stage(later, document, ProductionDraftModel);

    assert.equal(items.answerConflict("graph:keep-mine", "resource-1"), true);
    items.refresh();

    assert.equal(items.item("resource-2")?.title, "Mine");
    assert.equal(items.item("resource-1")?.title, null);
    assert.deepEqual(document.draft.crafts[0].products, [{ resource: "resource-2", amount: 1 }]);
    // The server's own craft still makes the server's resource.
    assert.deepEqual((items.item("server-craft") as Craft).products, [{ resource: "resource-1", amount: 1 }]);
    assert.deepEqual(document.plan.targets, [{ resource: "resource-2", amount: 2 }]);
    assert.deepEqual(document.plan.bought, ["resource-2"]);
    assert.deepEqual(document.nodes, [{ id: "resource-2", x: 5, y: 6 }]);
    assert.deepEqual(document.edges.map(edge => edge.id), ["craft-1<ore", "server-craft<ore"]);
});

test("Keep mine on a craft whose key the server took renames the bends of its edges", () => {
    const later = [resource("ore"), resource("plate"), craft("craft-1", "plate", "ore")];
    const document = productionDocument([], [{ ...craftDraft(craft("craft-1", "ore", "plate")), created: true }], { targets: [], period: "Once", objective: "LeastRaw", bought: [] });

    document.edges.push({ id: "craft-1<ore", points: [] }, { id: "craft-1>plate", points: [] });

    const { items } = stage(later, document, ProductionDraftModel);

    items.resolve("craft-1", true);

    assert.equal(document.draft.crafts[0].id, "craft-2");
    assert.deepEqual(document.edges.map(edge => edge.id), ["craft-2<ore", "craft-2>plate"]);
});

test("a removed resource takes itself off the plan's targets and what it brings in", () => {
    const document = productionDocument(
        [{ ...resourceDraft(resource("resource-1")), created: true }],
        [],
        { targets: [{ resource: "resource-1", amount: 1 }, { resource: "ore", amount: 3 }], period: "Once", objective: "LeastRaw", bought: ["resource-1"] }
    );
    const { items, services } = stage([resource("ore")], document, ProductionDraftModel);
    const editing = new ProductionEditing(services, items, { collapsed: () => false, craftEdge: () => undefined, edge: () => undefined });

    editing.removeEntries(new Set(["resource-1"]));

    assert.deepEqual(document.draft.resources, []);
    assert.deepEqual(document.plan.targets, [{ resource: "ore", amount: 3 }]);
    assert.deepEqual(document.plan.bought, []);
});

test("SSR-matching Reset and Insert skip redraws, changed Reset+Insert coalesce to one draw, and standalone Reset draws once", async () => {
    const initial = [node("a", "A", "b"), node("b", "B")];
    const document = graphDocument([]);
    const state = { document, version: 0, edited: () => state.version++ };
    let draws = 0;
    const services = real<CanvasServices<GraphDocument>>({
        root: { getAttribute: (name: string) => (name === NodesAttribute ? JSON.stringify(initial) : null) },
        context: { strings: { text: (key: string) => key }, numbers: { readCulture: () => ({ decimalSeparator: "." }), format: (value: number) => String(value) } },
        documentState: state,
        settings: { readOnly: false },
        selection: { selectOnly: () => undefined },
        draw: () => {
            draws++;
        },
        pointerScene: () => ({ x: 0, y: 0 }),
        renameItem: () => undefined
    });
    const collection = new DraftedCollection(services, GraphDraftModel, (id, at) => document.nodes.push({ id, x: at.x, y: at.y }));

    // Case 1: Reset + identical Insert matches the SSR snapshot and performs 0 redraws.
    collection.applyChange({ componentId: 1, dynamicParameters: [], action: "Reset", component: real({}), items: [], moves: [] });
    collection.applyChange({
        componentId: 1,
        dynamicParameters: [],
        action: "Insert",
        component: real({}),
        items: [
            { key: "a", oldKey: null, index: 0, item: { id: "a", title: "A", links: [{ id: "a>b", to: "b" }] } },
            { key: "b", oldKey: null, index: 1, item: { id: "b", title: "B", links: [] } }
        ],
        moves: []
    });
    await Promise.resolve();
    assert.equal(draws, 0);

    // Case 2: Reset + changed Insert coalesces into 1 draw with no empty intermediate state.
    collection.applyChange({ componentId: 1, dynamicParameters: [], action: "Reset", component: real({}), items: [], moves: [] });
    collection.applyChange({
        componentId: 1,
        dynamicParameters: [],
        action: "Insert",
        component: real({}),
        items: [{ key: "c", oldKey: null, index: 0, item: { id: "c", title: "C", links: [] } }],
        moves: []
    });
    await Promise.resolve();
    assert.equal(draws, 1);
    collection.refresh();
    assert.deepEqual(collection.items.map(item => item.id), ["c"]);

    // Case 3: Standalone Reset on non-empty collection draws once on microtask.
    collection.applyChange({ componentId: 1, dynamicParameters: [], action: "Reset", component: real({}), items: [], moves: [] });
    await Promise.resolve();
    assert.equal(draws, 2);
    collection.refresh();
    assert.deepEqual(collection.items, []);
});

test("within-sheet copy snapshots items and internal links across deletions, anchors pointer paste, and cascades stepped paste", () => {
    const document = graphDocument([]);
    document.nodes.push({ id: "a", x: 100, y: 200 }, { id: "b", x: 380, y: 260 }, { id: "c", x: 640, y: 200 });

    const state = { document, version: 0, edited: () => state.version++ };
    const services = real<CanvasServices<GraphDocument>>({
        root: { getAttribute: (name: string) => (name === NodesAttribute ? JSON.stringify([node("a", "A", "b", "c"), node("b", "B"), node("c", "C")]) : null) },
        context: { strings: { text: (key: string) => key }, numbers: { readCulture: () => ({ decimalSeparator: "." }), format: (value: number) => String(value) } },
        documentState: state,
        settings: { readOnly: false },
        selection: { selectOnly: () => undefined },
        draw: () => undefined,
        nodeRect: () => null,
        pointerScene: () => ({ x: 0, y: 0 }),
        snapPlace: (_id: string, at: { x: number; y: number }) => ({ x: Math.round(at.x / 32) * 32, y: Math.round(at.y / 32) * 32 }),
        renameItem: () => undefined
    });
    const collection = new DraftedCollection(services, GraphDraftModel, (id, at) => {
        const existing = document.nodes.find(entry => entry.id === id);

        if (existing !== undefined) {
            existing.x = at.x;
            existing.y = at.y;
        }
        else {
            document.nodes.push({ id, x: at.x, y: at.y });
        }
    });

    collection.refresh();
    assert.equal(collection.hasClipboard(), false);

    collection.copy(["a", "b"]);
    assert.equal(collection.hasClipboard(), true);

    // Removing an original after Copy leaves the clipboard snapshot intact.
    collection.remove(["a"]);
    collection.refresh();

    const taken = new Set<string>(["a>b", "a>c"]);
    const firstPaste = collection.paste(64, { x: 645, y: 510 }, (entry, keys) => {
        entry.links = entry.links
            .filter(link => keys.has(link.to))
            .map(link => ({ ...link, id: `${entry.id}>${keys.get(link.to)!}`, to: keys.get(link.to)! }))
            .filter(link => !taken.has(link.id));
    });

    assert.ok(firstPaste !== null);
    assert.equal(firstPaste.length, 2);

    const [firstA, firstB] = firstPaste;
    const placeFirstA = document.nodes.find(entry => entry.id === firstA)!;
    const placeFirstB = document.nodes.find(entry => entry.id === firstB)!;

    assert.deepEqual({ x: placeFirstA.x, y: placeFirstA.y }, { x: 640, y: 512 });
    assert.deepEqual({ x: placeFirstB.x, y: placeFirstB.y }, { x: 640 + 280, y: 512 + 60 });
    assert.deepEqual(document.draft.nodes.find(entry => entry.id === firstA)?.links.map(link => link.to), [firstB]);

    // Subsequent stepped paste (Ctrl+V) cascades +64, +64 from the last pasted positions rather than stacking on top.
    const secondPaste = collection.paste(64, undefined, (entry, keys) => {
        entry.links = entry.links.filter(link => keys.has(link.to)).map(link => ({ ...link, id: `${entry.id}>${keys.get(link.to)!}`, to: keys.get(link.to)! }));
    });
    assert.ok(secondPaste !== null);
    const [secondA, secondB] = secondPaste;
    const placeSecondA = document.nodes.find(entry => entry.id === secondA)!;
    const placeSecondB = document.nodes.find(entry => entry.id === secondB)!;

    assert.deepEqual({ x: placeSecondA.x, y: placeSecondA.y }, { x: 704, y: 576 });
    assert.deepEqual({ x: placeSecondB.x, y: placeSecondB.y }, { x: 704 + 280, y: 576 + 60 });
});
