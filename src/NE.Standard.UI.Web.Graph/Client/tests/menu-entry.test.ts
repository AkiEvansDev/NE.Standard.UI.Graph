// An application's entry of a canvas's menu is picked as that menu's own: `menu-entry` is raised on the entry's own component element,
// the template root the renderer marks with its id inside the keyed row, so the server holds the pick to the entries the menu offers;
// what the menu was opened on rides as the id after the entry's keys, empty where the menu is not that item's.

import assert from "node:assert/strict";
import test from "node:test";
import type { DomNames, PluginEngineContext } from "ne-standard-ui";
import { FakeElement, installFakeDom, real } from "./fake-dom.ts";

installFakeDom({ CSS: { escape: (value: string) => value }, getComputedStyle: () => ({ getPropertyValue: () => "" }) });

const { CanvasMenus } = await import("../src/canvas/canvas-menus.ts");
const { CanvasSettings, EdgeShapeAttribute, SnapAttribute } = await import("../src/canvas/canvas-settings.ts");
const { NodesMenus, clearNodesClipboard } = await import("../src/nodes/nodes-menus.ts");

const names = real<DomNames>({
    componentId: "data-ui-id",
    key: "data-ui-key",
    contextMenu: "data-ui-context-menu",
    menuItemClass: "ui-menu-item",
    menuItemCheckedClass: "ui-menu-item--checked",
    menuItemValueClass: "ui-menu-item__value",
    readOnlyClass: "ui-readonly"
});

/** A menu's row as the renderer writes it: the keyed row, and in it the entry's own component — the template root, by its id. */
function row(key: string, id: number): FakeElement {
    return FakeElement.of("ui-menu__item", { "data-ui-key": key })
        .append(FakeElement.of("ui-menu-item ui-button", { "data-ui-id": String(id), "data-ui-pc": "1", role: "menuitem" }, "a"));
}

/** A sub-entry's row: its menu is the one the entry's sub-entries are shown through, nested in the entry's row. */
function group(key: string, id: number, subKey: string, subId: number): FakeElement {
    const sub = FakeElement.of("ui-menu__item", { "data-ui-key": subKey })
        .append(FakeElement.of("ui-menu-item ui-button", { "data-ui-id": String(subId), "data-ui-pc": "2", role: "menuitem" }, "a"));

    return row(key, id).append(FakeElement.of("ui-menu", { "data-ui-id": String(id + 100) }).append(FakeElement.of("ui-menu__host").append(sub)));
}

function canvas() {
    const open = row("open", 15);
    const share = group("share", 16, "share-mail", 21);
    const run = row("run", 30);
    const node = FakeElement.of("ui-graph__node", { "data-ui-graph-node": "n1" });
    const root = FakeElement.of("ui-graph").append(
        FakeElement.of("ui-context-menu", { "data-ui-context-menu": "graph-node-menu" }).append(FakeElement.of("ui-menu__host").append(open, share)),
        FakeElement.of("ui-context-menu", { "data-ui-context-menu": "graph-canvas-menu" }).append(FakeElement.of("ui-menu__host").append(run)),
        node
    );
    const context = real<PluginEngineContext>({
        names,
        states: { setDisabled: () => undefined },
        store: { read: () => null, write: () => undefined }
    });
    const kind = { items: () => [{ id: "n1" }], syncMenus: () => undefined, canEditItems: () => true, hasEdgeMenu: () => false, canDuplicate: () => false, canDisconnect: () => false };
    const selection = { size: 1, any: true, nodeIds: new Set(["n1"]), has: (id: string) => id === "n1", chooseForMenu: () => undefined };
    const host = { nodeElements: new Map(), kind: () => kind, drawEdges: () => undefined };
    const menus = new CanvasMenus(
        real(root),
        context,
        real({ document: { groups: [] } }),
        real(selection),
        real({}),
        real({ readOnly: false }),
        real(host),
        real(FakeElement.of("ui-graph__groups"))
    );
    // Where the event was raised — the one entry element that heard it first — and what reached the canvas's root by bubbling.
    const heard: FakeElement[] = [];
    const targets: unknown[] = [];

    root.addEventListener("menu-entry", event => targets.push((event as unknown as CustomEvent<{ target: unknown }>).detail.target));

    for (const element of root.querySelectorAll(".ui-menu-item"))
        element.addEventListener("menu-entry", () => heard.push(element));

    return { menus, node, open, share, run, heard, targets };
}

test("a node menu's entry is raised on its own component element, naming the node the menu was opened on", () => {
    const at = canvas();

    at.menus.prepareMenus(real(at.node));
    at.menus.raiseEntry(real(at.open), "graph-node-menu");

    assert.deepEqual(at.heard, [at.open.children[0]]);
    assert.equal(at.heard[0].getAttribute("data-ui-id"), "15");
    // Bubbling up from the entry, it carries the node's id, which the registration puts after the entry's keys.
    assert.deepEqual(at.targets, ["n1"]);
});

test("a sub-entry is raised on its own element, inside the menu its entry's sub-entries are shown through", () => {
    const at = canvas();
    const sub = at.share.querySelector("[data-ui-key='share-mail']")!;

    at.menus.prepareMenus(real(at.node));
    at.menus.raiseEntry(real(sub), "graph-node-menu");

    assert.deepEqual(at.heard.map(element => element.getAttribute("data-ui-id")), ["21"]);
    assert.deepEqual(at.targets, ["n1"]);
});

test("an entry of the sheet's menu names nothing it was opened on, though a node was pressed last", () => {
    const at = canvas();

    at.menus.prepareMenus(real(at.node));
    at.menus.raiseEntry(real(at.run), "graph-canvas-menu");

    assert.deepEqual(at.heard.map(element => element.getAttribute("data-ui-id")), ["30"]);
    assert.deepEqual(at.targets, [""]);
});

function checkRow(key: string, label: string): FakeElement {
    const button = FakeElement.of("ui-menu-item ui-button", { role: "menuitemcheckbox" }, "button");

    button.textContent = label;

    return FakeElement.of("ui-menu__item", { "data-ui-key": key }).append(button);
}

function cornerMenuCanvas() {
    const valueSpan = FakeElement.of("ui-menu-item__value", {}, "span");
    const linesButton = FakeElement.of("ui-menu-item ui-button", { role: "menuitem" }, "button").append(valueSpan);
    const orthoChoice = checkRow("graph:edge-shape:orthogonal", "Stepped");
    const bezierChoice = checkRow("graph:edge-shape:bezier", "Curved");
    const straightChoice = checkRow("graph:edge-shape:straight", "Straight");
    const linesGroup = FakeElement.of("ui-menu__item", { "data-ui-key": "graph:edge-shape" }).append(
        linesButton,
        FakeElement.of("ui-menu__submenu").append(FakeElement.of("ui-menu").append(orthoChoice, bezierChoice, straightChoice))
    );
    const snapRow = checkRow("graph:snap-to-grid", "Snap to grid");
    const panel = FakeElement.of("ui-graph__menu-panel", { "data-ui-graph-menu-panel": "graph-menu" }).append(
        FakeElement.of("ui-menu").append(linesGroup, snapRow)
    );
    const root = FakeElement.of("ui-graph", { [EdgeShapeAttribute]: "orthogonal", [SnapAttribute]: "" }).append(panel);
    const stored = new Map<string, string>();
    const disabled = new Map<Element, boolean>();
    let edgesDrawn = 0;
    const store = {
        read: (_element: Element, slot: string) => stored.get(slot) ?? null,
        write: (_element: Element, slot: string, value: string | null) => {
            if (value === null)
                stored.delete(slot);
            else
                stored.set(slot, value);
        }
    };
    const context = real<PluginEngineContext>({
        names,
        states: {
            setDisabled: (element: Element, off: boolean) => {
                disabled.set(element, off);
            }
        },
        store: real(store)
    });
    const settings = new CanvasSettings(real(root), names.readOnlyClass, real(store));
    const kind = { items: () => [], syncMenus: () => undefined, canEditItems: () => true, hasEdgeMenu: () => false, canDuplicate: () => false, canDisconnect: () => false, runCommand: () => undefined };
    const selection = { size: 0, any: false, nodeIds: new Set<string>(), has: () => false, chooseForMenu: () => undefined };
    const host = { nodeElements: new Map(), kind: () => kind, drawEdges: () => { edgesDrawn++; } };
    const menus = new CanvasMenus(
        real(root),
        context,
        real({ document: { groups: [] } }),
        real(selection),
        real({}),
        settings,
        real(host),
        real(FakeElement.of("ui-graph__groups"))
    );

    return { root, settings, menus, stored, disabled, valueSpan, orthoChoice, bezierChoice, straightChoice, snapRow, linesButton, edgesDrawn: () => edgesDrawn };
}

test("corner menu settings override edgeShape and snapping in ClientStore, respect readOnly, refresh words, and yield to server pushes", () => {
    const at = cornerMenuCanvas();
    const snapButton = at.snapRow.children[0];
    const bezierButton = at.bezierChoice.children[0];

    at.menus.syncMenus();
    assert.equal(at.valueSpan.textContent, "Stepped");
    assert.equal(snapButton.getAttribute("aria-checked"), "true");
    assert.equal(at.disabled.get(real(snapButton)), false);

    // Picking Curved updates settings, redraws edges, writes ClientStore without mutating server attributes, and updates the label.
    at.menus.run("graph:edge-shape:bezier", "graph-menu");
    assert.equal(at.settings.edgeShape, "bezier");
    assert.equal(at.stored.get("edge-shape"), "bezier");
    assert.equal(at.root.getAttribute(EdgeShapeAttribute), "orthogonal");
    assert.equal(at.edgesDrawn(), 1);
    assert.equal(at.valueSpan.textContent, "Curved");
    assert.equal(bezierButton.getAttribute("aria-checked"), "true");

    // Language switch updates choice text in DOM, and syncMenus refreshes the displayed select value.
    bezierButton.textContent = "Плавные";
    at.menus.syncMenus();
    assert.equal(at.valueSpan.textContent, "Плавные");

    // Toggling Snap to grid updates settings and ClientStore.
    at.menus.run("graph:snap-to-grid", "graph-menu");
    assert.equal(at.settings.snapping, false);
    assert.equal(at.stored.get("snap"), "false");
    assert.equal(snapButton.getAttribute("aria-checked"), "false");

    // In read-only mode, Lines still switches while Snap to grid is disabled and refuses toggles.
    at.root.classList.add(names.readOnlyClass);
    at.menus.syncMenus();
    assert.equal(at.disabled.get(real(snapButton)), true);
    at.menus.run("graph:snap-to-grid", "graph-menu");
    assert.equal(at.settings.snapping, false);

    at.menus.run("graph:edge-shape:straight", "graph-menu");
    assert.equal(at.settings.edgeShape, "straight");
    assert.equal(at.edgesDrawn(), 2);

    // Server pushing new attribute values clears the viewer overrides and ClientStore slots.
    at.root.setAttribute(EdgeShapeAttribute, "bezier");
    at.root.removeAttribute(SnapAttribute);
    at.settings.syncServerSettings();
    assert.equal(at.settings.edgeShape, "bezier");
    assert.equal(at.settings.snapping, false);
    assert.equal(at.stored.has("edge-shape"), false);
    assert.equal(at.stored.has("snap"), false);
});

test("copy and paste work across node canvases, anchor sheet-menu paste to the pointer, and cascade node-menu / shortcut pastes", () => {
    clearNodesClipboard();

    const firstDoc = {
        nodes: [
            { id: "n1", type: "Number", x: 64, y: 128, values: { Value: 7 } },
            { id: "n2", type: "Add", x: 352, y: 104, values: {} },
            { id: "n3", type: "Result", x: 640, y: 128, values: {} }
        ],
        edges: [
            { id: "e1", fromNode: "n1", fromPin: "Result", toNode: "n2", toPin: "Left", points: [] },
            { id: "e2", fromNode: "n2", fromPin: "Result", toNode: "n3", toPin: "Value", points: [] }
        ],
        groups: [],
        key: null,
        parameters: []
    };
    const secondDoc = { nodes: [] as typeof firstDoc.nodes, edges: [] as typeof firstDoc.edges, groups: [], key: null, parameters: [] };
    const snap32 = (_id: string, at: { x: number; y: number }) => ({ x: Math.round(at.x / 32) * 32, y: Math.round(at.y / 32) * 32 });
    const makeSheetMenus = (doc: typeof firstDoc, readOnly: boolean) =>
        new NodesMenus({
            services: real({
                root: FakeElement.of("ui-graph"),
                context: { names, states: { isInert: () => false, setDisabled: () => undefined } },
                settings: { readOnly, gridSize: 32 },
                documentState: { document: doc, edited: () => undefined },
                selection: { selectOnly: () => undefined },
                pointerScene: () => ({ x: 515, y: 318 }),
                snapPlace: snap32
            }),
            types: new Map(),
            log: real({}),
            pickerBinding: real({}),
            parameters: real({ allows: () => false, has: () => false, forget: () => undefined, toggle: () => undefined })
        });

    const sourceSheet = makeSheetMenus(firstDoc, true);
    const targetSheet = makeSheetMenus(secondDoc, false);

    assert.equal(targetSheet.canPaste(), false);
    assert.equal(sourceSheet.canCopy("n1"), true);

    // Copying from a read-only source canvas populates the shared clipboard for an editable target canvas.
    sourceSheet.copy(new Set(["n1", "n2"]));
    assert.equal(targetSheet.canPaste(), true);

    // Pasting at pointer coordinates (from CanvasMenu) snaps the anchor while keeping internal pin-aligned Y offset (-24 px) intact.
    const firstIds = targetSheet.paste({ x: 515, y: 318 });
    assert.ok(firstIds !== null);
    assert.equal(firstIds.length, 2);
    assert.equal(secondDoc.edges.length, 1);

    const pasted1 = secondDoc.nodes.find(node => node.id === firstIds[0])!;
    const pasted2 = secondDoc.nodes.find(node => node.id === firstIds[1])!;

    assert.equal(pasted1.x, 512);
    assert.equal(pasted2.x, 512 + (352 - 64));
    assert.equal(pasted2.y - pasted1.y, 104 - 128);
    assert.equal(pasted2.y, 320);

    // Pasting without pointer coordinates (Ctrl+V or NodeMenu Paste) steps +64, +64 from the previous paste.
    const secondIds = targetSheet.paste();
    assert.ok(secondIds !== null);
    const cascaded1 = secondDoc.nodes.find(node => node.id === secondIds[0])!;
    const cascaded2 = secondDoc.nodes.find(node => node.id === secondIds[1])!;

    assert.equal(cascaded1.x, pasted1.x + 64);
    assert.equal(cascaded1.y, pasted1.y + 64);
    assert.equal(cascaded2.x, pasted2.x + 64);
    assert.equal(cascaded2.y, pasted2.y + 64);

    clearNodesClipboard();
});
