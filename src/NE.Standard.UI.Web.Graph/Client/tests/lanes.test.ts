// Where the stepped edges of a layered sheet turn: a lane per fork and per merge, in the order that crosses least, and the drawing
// that follows them — a sheet whose layers run backwards included.

import assert from "node:assert/strict";
import test from "node:test";

import { drawEdge } from "../src/canvas/geometry.ts";
import { assignLanes } from "../src/canvas/lanes.ts";
import type { LaneBox, LaneLeg } from "../src/canvas/lanes.ts";

const leg = (source: string, target: string, from: number, to: number, along = 0, until = 100): LaneLeg =>
    ({ id: `${source}>${target}`, from: { along, across: from }, to: { along: until, across: to }, source, target });

test("the edges that cross one gap between different nodes do not turn on one line", () => {
    // Three powders into two crafts, as the capsule's sheet has them: the middle one forks to both.
    const lanes = assignLanes([leg("iron", "dense", 0, 50), leg("leaf", "dense", 100, 50), leg("leaf", "ground", 100, 150), leg("flower", "ground", 200, 150)]);

    assert.equal(lanes.get("leaf>dense"), lanes.get("leaf>ground"), "a fork keeps one lane");
    assert.equal(new Set(lanes.values()).size, 3);

    for (const at of lanes.values())
        assert.ok(at > 14 && at < 86, `${at} keeps clear of both layers`);
});

test("a straight leg takes no lane, and neither does one too short to turn in", () => {
    const lanes = assignLanes([leg("a", "b", 10, 10), leg("c", "d", 0, 40, 0, 30), leg("e", "f", 0, 80)]);

    assert.deepEqual([...lanes.keys()], ["e>f"]);
    assert.equal(lanes.get("e>f"), 50);
});

test("the legs that enter one node from apart share the lane they merge in", () => {
    const lanes = assignLanes([leg("a", "sum", 0, 50), leg("b", "sum", 100, 50)]);

    assert.equal(lanes.get("a>sum"), lanes.get("b>sum"));
});

test("two single-leg turns that only touch at one level from opposite sides both keep the middle of their gap", () => {
    const lanes = assignLanes([leg("mid", "top", 100, 0), leg("bottom", "mid2", 200, 100)]);

    assert.equal(lanes.get("mid>top"), 50);
    assert.equal(lanes.get("bottom>mid2"), 50);
});

test("the legs a card sets apart along its side each take a lane of their own", () => {
    // One node sends three edges out at three points of its side, and a second one enters the third's target beside it.
    const lanes = assignLanes([leg("runtime", "api", 40, 0), leg("runtime", "web", 50, 80), leg("runtime", "sessions", 60, 150), leg("accounts", "sessions", 150, 158)]);

    assert.equal(new Set([lanes.get("runtime>api"), lanes.get("runtime>web"), lanes.get("runtime>sessions"), lanes.get("accounts>sessions")]).size, 4);
});

test("the lanes stand in the order that crosses least", () => {
    // Both run downwards, the upper one ending below where the lower one sets out. With the upper one turning first, its flat run on
    // crosses the lower one's upright and the lower one's flat run out crosses its own: two crossings that the other order has none of.
    const lanes = assignLanes([leg("upper", "b", 0, 120), leg("lower", "d", 100, 200)]);

    assert.ok(lanes.get("lower>d")! < lanes.get("upper>b")!, "the lower one turns first");
});

test("wires that never stand level turn in their own gaps, so moving one leaves the other where it was", () => {
    // Side by side along, far apart across: nothing either does can bring their uprights together.
    const apart = assignLanes([leg("a", "b", 0, 50, 0, 100), leg("c", "d", 400, 450, 40, 200)]);
    const moved = assignLanes([leg("a", "b", 0, 50, 0, 100), leg("c", "d", 400, 450, 70, 260)]);

    assert.equal(apart.get("a>b"), 50);
    assert.equal(moved.get("a>b"), 50);
});

test("a wire that reaches two sets of wires makes them one, so none of their uprights meet", () => {
    const lanes = assignLanes([leg("a", "b", 0, 50), leg("c", "d", 300, 350), leg("e", "f", 40, 310)]);

    assert.equal(new Set(lanes.values()).size, 3);
});

test("a long wire keeps its turn when a short one comes to stand level with it, since they turn far apart", () => {
    const alone = assignLanes([leg("size", "resize", 450, 480, 580, 900)]);
    const beside = assignLanes([leg("size", "resize", 450, 480, 580, 900), leg("sum", "total", 290, 700, 540, 620)]);

    assert.equal(alone.get("size>resize"), 740);
    assert.equal(beside.get("size>resize"), 740);
    assert.equal(beside.get("sum>total"), 580);
});

test("two gaps are shared out apart", () => {
    const lanes = assignLanes([leg("a", "b", 0, 50, 0, 100), leg("c", "d", 0, 50, 200, 300)]);

    assert.equal(lanes.get("a>b"), 50);
    assert.equal(lanes.get("c>d"), 250);
});

test("a stepped edge turns in its lane, and half way along with none", () => {
    const from = { x: 0, y: 0 };
    const to = { x: 100, y: 40 };

    assert.equal(drawEdge("orthogonal", from, to, [], { turns: [30] }).path, "M0,0 L30,0 L30,40 L100,40");
    assert.equal(drawEdge("orthogonal", from, to).path, "M0,0 L50,0 L50,40 L100,40");
    // A lane is never so close to an end that the arrow's head has nowhere to stand.
    assert.equal(drawEdge("orthogonal", from, to, [], { turns: [99] }).path, "M0,0 L88,0 L88,40 L100,40");
});

test("an edge running towards its axis's start is the mirror of one running towards its end", () => {
    assert.equal(drawEdge("orthogonal", { x: 100, y: 0 }, { x: 0, y: 40 }, [], { reversed: true, turns: [70] }).path, "M100,0 L70,0 L70,40 L0,40");
    assert.equal(drawEdge("orthogonal", { x: 0, y: 100 }, { x: 40, y: 0 }, [], { axis: "vertical", reversed: true }).path, "M0,100 L0,50 L40,50 L40,0");

    const arrow = drawEdge("orthogonal", { x: 100, y: 0 }, { x: 0, y: 40 }, [], { reversed: true, arrow: true }).arrow;

    assert.ok(arrow !== null && arrow.startsWith("M0,40 L9,"), "the head points the way the edge arrives");
});

test("cards of differing widths merging into one target share a single centered vertical trunk", () => {
    const widths = [196, 184, 212, 248, 192, 188, 196, 204, 192, 196, 168];
    const targetAlong = 352;
    const targetAcross = 320;
    const boxes: LaneBox[] = widths.map((width, index) => ({
        alongStart: 0,
        alongEnd: width,
        acrossStart: index * 64,
        acrossEnd: index * 64 + 48
    }));
    const legs = widths
        .map((width, index) => leg(`card-${index}`, "noko", index * 64 + 24, targetAcross, width, targetAlong))
        .filter(candidate => Math.abs(candidate.from.across - candidate.to.across) > 0.5);
    const lanes = assignLanes(legs, { boxes });
    const distinct = [...new Set(lanes.values())];

    assert.equal(distinct.length, 1, `expected one shared trunk, got ${distinct.join(", ")}`);
    assert.equal(distinct[0], (248 + targetAlong) / 2);
});

test("an unrelated wide sibling between narrower cards shifts their vertical lane clear of its body", () => {
    const boxes: LaneBox[] = [
        { alongStart: 0, alongEnd: 150, acrossStart: 0, acrossEnd: 48 },
        { alongStart: 0, alongEnd: 260, acrossStart: 80, acrossEnd: 128 },
        { alongStart: 0, alongEnd: 150, acrossStart: 160, acrossEnd: 208 },
        { alongStart: 360, alongEnd: 520, acrossStart: 160, acrossEnd: 208 }
    ];
    const lanes = assignLanes([leg("top-narrow", "sink", 24, 184, 150, 360)], { boxes });

    assert.equal(lanes.get("top-narrow>sink"), (260 + 360) / 2);
});

test("an unconnected node placed across a gap at any offset outside the endpoints' columns never shifts stationary wires", () => {
    const baseBoxes: LaneBox[] = [
        { id: "source", alongStart: 0, alongEnd: 160, acrossStart: 0, acrossEnd: 64 },
        { id: "target", alongStart: 384, alongEnd: 544, acrossStart: 160, acrossEnd: 224 }
    ];
    const stationary: LaneLeg = {
        id: "source>target",
        from: { along: 160, across: 32 },
        to: { along: 384, across: 192 },
        source: "source:out",
        target: "target:in",
        sourceBox: "source",
        targetBox: "target"
    };
    const baseline = assignLanes([stationary], { boxes: baseBoxes }).get("source>target");

    assert.equal(baseline, (160 + 384) / 2);

    for (let x = -120; x <= 480; x += 3) {
        if (Math.abs(x) <= 1 || Math.abs(x - 384) <= 1)
            continue;

        const withFloating = [
            ...baseBoxes,
            { id: "floating", alongStart: x, alongEnd: x + 220, acrossStart: 72, acrossEnd: 152 }
        ];

        assert.equal(assignLanes([stationary], { boxes: withFloating }).get("source>target"), baseline, `stationary lane shifted when floating node stood at x=${x}`);
    }
});

test("a moving wire sweeping across stationary corridors never shifts any stationary wire's turn", () => {
    const stationaryFirst: LaneLeg = { ...leg("a", "b", 20, 140, 160, 380), moving: false };
    const stationarySecond: LaneLeg = { ...leg("c", "d", 40, 180, 160, 380), moving: false };
    const baseline = assignLanes([stationaryFirst, stationarySecond]);

    for (let along = 40; along <= 360; along += 5) {
        const movingLeg: LaneLeg = { ...leg("dragged", "sink", 30, 170, along, along + 180), moving: true };
        const duringDrag = assignLanes([stationaryFirst, stationarySecond, movingLeg]);

        assert.equal(duringDrag.get("a>b"), baseline.get("a>b"), `a>b shifted while dragged wire stood at ${along}`);
        assert.equal(duringDrag.get("c>d"), baseline.get("c>d"), `c>d shifted while dragged wire stood at ${along}`);
    }
});
