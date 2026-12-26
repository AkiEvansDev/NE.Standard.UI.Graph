// The corpus both ports of the plan are held to: `plan-corpus.json` carries the catalogues, what was asked of them and the answers,
// and NE.Test.Standard.UI.Graph reads the same file against the C# port. A change to the solver that only one side got fails here
// and there.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { drawProduction, readEntry } from "../src/production/model.ts";
import type { Craft, ProductionEntry } from "../src/production/model.ts";
import { solvePlan } from "../src/production/plan.ts";
import type { PlanRequest } from "../src/production/plan.ts";

type Expected = {
    status: string;
    runs: Record<string, number>;
    workers?: Record<string, number>;
    surplus: Record<string, number>;
    time: number;
    raw: number;
    cost: number;
};

type Case = { case: string; entries: unknown[]; request: PlanRequest; expected: Expected };

const corpus = JSON.parse(readFileSync(fileURLToPath(new URL("./plan-corpus.json", import.meta.url)), "utf8")) as { cases: Case[] };
const Tolerance = 1e-6;

function close(actual: number, expected: number, name: string): void {
    assert.ok(Math.abs(actual - expected) <= Tolerance, `${name}: ${actual} is not ${expected}`);
}

for (const entry of corpus.cases) {
    test(`corpus: ${entry.case}`, () => {
        const entries = entry.entries.map(readEntry).filter((read): read is ProductionEntry => read !== null);
        const plan = solvePlan(entries, entry.request);

        assert.equal(plan.status, entry.expected.status);
        assert.deepEqual(plan.crafts.map(craft => craft.craft).sort(), Object.keys(entry.expected.runs).sort());

        for (const craft of plan.crafts) {
            close(craft.runs, entry.expected.runs[craft.craft], `${craft.craft} (runs)`);

            if (entry.expected.workers !== undefined)
                assert.equal(craft.workers, entry.expected.workers[craft.craft], `${craft.craft} (workers)`);
            else
                assert.equal(craft.workers, null);
        }

        assert.deepEqual(plan.resources.filter(resource => resource.surplus !== 0).map(resource => resource.resource).sort(), Object.keys(entry.expected.surplus).sort());

        for (const resource of plan.resources) {
            close(resource.surplus, entry.expected.surplus[resource.resource] ?? 0, `${resource.resource} (surplus)`);
            // What is made covers what is taken and what was asked: the one thing every plan has to be.
            assert.ok(resource.source || resource.produced - resource.consumed - resource.target >= -Tolerance, `${resource.resource} comes out short`);
        }

        close(plan.time, entry.expected.time, "time");
        close(plan.raw, entry.expected.raw, "raw");
        close(plan.cost, entry.expected.cost, "cost");
    });
}

test("overflowed targets or priced costs return Unsettled without NaN runs or negative workers", () => {
    const entries = [
        { kind: "resource", id: "ore", cost: 1e308 },
        { kind: "resource", id: "plate" },
        { kind: "craft", id: "smelt", ingredients: [{ resource: "ore", amount: 10 }], products: [{ resource: "plate", amount: 1 }], time: 10 }
    ].map(readEntry).filter((read): read is ProductionEntry => read !== null);

    const ignoredNonFinite = solvePlan(entries, {
        targets: [{ resource: "plate", amount: Number.NaN }, { resource: "plate", amount: Number.POSITIVE_INFINITY }],
        period: "Once",
        objective: "LeastRaw",
        bought: []
    });
    assert.equal(ignoredNonFinite.status, "Empty");

    const overflowedTargets = solvePlan(entries, {
        targets: [{ resource: "plate", amount: 1e308 }, { resource: "plate", amount: 1e308 }],
        period: "Minute",
        objective: "LeastRaw",
        bought: []
    });
    assert.equal(overflowedTargets.status, "Unsettled");
    assert.equal(overflowedTargets.crafts.length, 0);

    const overflowedCost = solvePlan(entries, {
        targets: [{ resource: "plate", amount: 2 }],
        period: "Minute",
        objective: "LeastCost",
        bought: []
    });
    assert.equal(overflowedCost.status, "Unsettled");
    assert.equal(overflowedCost.crafts.length, 0);

    const nonFiniteWorkersPlan = solvePlan(
        [
            { kind: "resource", id: "ore", title: null, icon: null, color: null, tooltip: null, image: null, category: null, unit: null, cost: null },
            { kind: "resource", id: "plate", title: null, icon: null, color: null, tooltip: null, image: null, category: null, unit: null, cost: null },
            {
                kind: "craft",
                id: "smelt",
                title: null,
                icon: null,
                color: null,
                tooltip: null,
                image: null,
                ingredients: [{ resource: "ore", amount: 1 }],
                products: [{ resource: "plate", amount: 1 }],
                time: 30,
                workers: Number.NaN
            }
        ],
        {
            targets: [{ resource: "plate", amount: 2 }],
            period: "Minute",
            objective: "LeastRaw",
            bought: []
        }
    );
    assert.equal(nonFiniteWorkersPlan.status, "Solved");
    assert.equal(nonFiniteWorkersPlan.crafts[0]?.workers, 1);
});

test("solvePlan and drawProduction deduplicate repeated craft references and duplicate craft ids by first seen id", () => {
    const primary: Craft = {
        kind: "craft",
        id: "smelt",
        title: null,
        icon: null,
        color: null,
        tooltip: null,
        image: null,
        ingredients: [{ resource: "ore", amount: 2 }],
        products: [{ resource: "plate", amount: 1 }],
        time: 30,
        workers: 1
    };
    const duplicateIdCheaper: Craft = {
        ...primary,
        ingredients: [{ resource: "ore", amount: 1 }],
        products: [{ resource: "plate", amount: 10 }],
        time: 5
    };
    const entries: readonly ProductionEntry[] = [
        { kind: "resource", id: "ore", title: null, icon: null, color: null, tooltip: null, image: null, category: null, unit: null, cost: null },
        { kind: "resource", id: "plate", title: null, icon: null, color: null, tooltip: null, image: null, category: null, unit: null, cost: null },
        primary,
        duplicateIdCheaper,
        primary
    ];

    const plan = solvePlan(entries, {
        targets: [{ resource: "plate", amount: 4 }],
        period: "Minute",
        objective: "LeastRaw",
        bought: []
    });

    assert.equal(plan.status, "Solved");
    assert.equal(plan.crafts.length, 1);
    assert.equal(plan.crafts[0]?.runs, 4);
    assert.equal(plan.raw, 8);

    const drawing = drawProduction(entries);
    assert.equal(drawing.collapsed.has("smelt"), true);
    assert.equal(drawing.edges.length, 1);
});
