// A node's box brought onto the grid: rounded up, so the kind's least width and the contents' own height are never cut, and left
// alone where it stands on the grid already. A dropped node settles on the grid's line, or on a level wire's top near the drop.

import assert from "node:assert/strict";
import test from "node:test";

import type { CanvasSelection } from "../src/canvas/canvas-selection.ts";
import type { CanvasSettings } from "../src/canvas/canvas-settings.ts";
import type { DragHost } from "../src/canvas/canvas-drag.ts";
import { CanvasDrag, snapBoxes } from "../src/canvas/canvas-drag.ts";

function box(width: number, height: number, folded = false): { element: HTMLElement; written: Map<string, string> } {
    const written = new Map<string, string>();
    const element = {
        offsetWidth: width,
        offsetHeight: height,
        hasAttribute: (name: string) => folded && name === "data-ui-graph-collapsed",
        style: { setProperty: (name: string, value: string) => written.set(name, value) }
    };

    return { element: element as unknown as HTMLElement, written };
}

test("a box is rounded up to the grid's step, each side by itself", () => {
    const node = box(216, 97);

    snapBoxes([node.element], 20);

    assert.deepEqual([...node.written], [["--ui-graph-node-w", "220"], ["--ui-graph-node-h", "100"]]);
});

test("a folded box is rounded in width only, keeping its head's own height", () => {
    const folded = box(133, 35, true);

    snapBoxes([folded.element], 20);

    assert.deepEqual([...folded.written], [["--ui-graph-node-w", "140"]]);
});

test("a box that stands on the grid is left alone, and so is every box while the grid has no step", () => {
    const standing = box(220, 100);
    const loose = box(213, 97);

    snapBoxes([standing.element], 20);
    snapBoxes([loose.element], 0);

    assert.equal(standing.written.size, 0);
    assert.equal(loose.written.size, 0);
});

test("a zero-sized box in a hidden tab is left alone until it has real dimensions", () => {
    const hidden = box(0, 0);

    snapBoxes([hidden.element], 20);
    assert.equal(hidden.written.size, 0);

    Object.assign(hidden.element, { offsetWidth: 185, offsetHeight: 45 });
    snapBoxes([hidden.element], 20);
    assert.deepEqual([...hidden.written], [["--ui-graph-node-w", "200"], ["--ui-graph-node-h", "60"]]);
});

/** A node dropped at `y` on a grid of 20, whose kind says its wires run level at `levels`; answers where it settles. */
function drop(y: number, levels: readonly number[]): { x: number; y: number; asked: ReadonlySet<string>[] } {
    const node = { id: "n", x: 47, y };
    const asked: ReadonlySet<string>[] = [];
    const host = {
        nodeElements: new Map(),
        items: () => [node],
        kind: () => ({
            levelTops: (_id: string, moving: ReadonlySet<string>) => {
                asked.push(moving);

                return levels;
            }
        })
    };

    new CanvasDrag({} as CanvasSelection, host as unknown as DragHost, { gridSize: 20 } as CanvasSettings).snapNodes(["n"]);

    return { x: node.x, y: node.y, asked };
}

test("a dropped node settles on a level wire's top within half a step of the drop, else on the grid's line", () => {
    assert.deepEqual([drop(190, [193]).x, drop(190, [193]).y], [40, 193]);
    // Nearer than the grid's own line does not matter: within half a step, the level wins, and the nearest level of several.
    assert.equal(drop(200, [209, 193]).y, 193);
    assert.equal(drop(200, [211]).y, 200);
    assert.equal(drop(188, []).y, 180);
    assert.deepEqual([...drop(190, []).asked[0]], ["n"]);
});

test("a card whose kind snaps leading edge on x and middle on y lands flush on the column's grid line regardless of width", () => {
    const card = { id: "rin", x: 226, y: 641 };
    const host = {
        nodeElements: new Map([["rin", box(202, 48).element]]),
        items: () => [card],
        kind: () => ({ snapOffset: (_id: string, _width: number, height: number) => ({ x: 0, y: height / 2 }) })
    };

    new CanvasDrag({} as CanvasSelection, host as unknown as DragHost, { gridSize: 32 } as CanvasSettings).snapNodes(["rin"]);

    assert.equal(card.x, 224);
    assert.equal((card.y + 24) % 32, 0);
});

test("snapping a multi-node or group drop keeps already-level pin-aligned runs horizontal instead of stepping each node independently", () => {
    // Source out-pin at +51 and target in-pin at +75 stand level when target.y = source.y - 24; dragged together by +33.4 on y.
    const source = { id: "src", x: 65, y: 33.4 };
    const target = { id: "dst", x: 355, y: 9.4 };
    const lone = { id: "lone", x: 65, y: 205 };
    const host = {
        nodeElements: new Map(),
        items: () => [source, target, lone],
        kind: () => ({
            levelTops: () => [],
            levelRuns: () => [["src", "dst"], ["lone"]]
        })
    };

    new CanvasDrag({} as CanvasSelection, host as unknown as DragHost, { gridSize: 32 } as CanvasSettings).snapNodes(["src", "dst", "lone"]);

    assert.equal(source.x, 64);
    assert.equal(target.x, 352);
    assert.equal(source.y, 32);
    assert.equal(target.y, 8, "target shifts by the same dy as source so 32 + 51 === 8 + 75 stays level");
    assert.equal(lone.y, 192);
});
