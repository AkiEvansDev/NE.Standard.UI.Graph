// Verifies `GraphEngine` and `registerNodes` `observeComponents` subscriptions enable `addedOnly: true` and ignore internal
// `childList` edits inside `.ui-graph` and `[data-ui-graph-parameters-for]` during node drags and parameter row updates.

import assert from "node:assert/strict";
import test from "node:test";
import type { PluginEngineContext, SubtreeObserverInit } from "ne-standard-ui";
import { GraphEngine } from "../src/canvas/canvas.ts";
import type { CanvasKind, CanvasKindDefinition } from "../src/canvas/canvas-kind.ts";
import type { CanvasDocument } from "../src/canvas/canvas-model.ts";
import { registerNodesRuntime } from "../src/nodes/nodes.ts";
import { ParametersTargetAttribute } from "../src/nodes/nodes-parameters.ts";
import { FakeElement, fakeDocument, fakeWindowGlobals, installFakeDom, real } from "./fake-dom.ts";

installFakeDom(fakeWindowGlobals);

const stubKind = real<CanvasKindDefinition<CanvasDocument>>({
    name: "stub",
    create: () => real<CanvasKind>({
        items: () => [],
        edges: () => [],
        groups: () => [],
        canEditItems: () => true,
        renderItem: () => FakeElement.of("stub") as unknown as HTMLElement,
        dispose: () => undefined
    })
});

test("GraphEngine attachObserver and registerNodes parameters observer filter out internal childList edits", () => {
    const page = FakeElement.of("page");
    const canvasRoot = FakeElement.of("ui-graph", { "data-ui-id": "2", "data-ui-graph-kind": "stub" });
    const scene = FakeElement.of("ui-graph__scene");
    const viewport = FakeElement.of("ui-graph__viewport").append(scene);
    canvasRoot.append(viewport);
    fakeDocument.body.replaceChildren(page);

    const capturedInits: SubtreeObserverInit[] = [];
    const context = {
        root: page,
        names: { disabledClass: "ui-disabled", loadingClass: "ui-loading", readOnlyClass: "ui-readonly" },
        dom: { findComponent: () => null, ensureId: () => "id-1" },
        states: { isInert: () => false, isReadOnly: () => false, observeInert: () => () => undefined, observeReadOnly: () => () => undefined },
        shortcuts: { isComposing: () => false, isPlainKey: () => true },
        strings: { text: (k: string) => k, format: (k: string) => k, resolve: (k: string) => k, onChange: () => () => undefined },
        values: { write: () => undefined, hold: () => undefined, release: () => undefined },
        properties: { set: () => undefined, onChange: () => () => undefined },
        effects: { register: () => undefined },
        popups: { open: () => () => undefined },
        focus: { first: () => null },
        colors: { count: () => 8, at: () => "#006E64" },
        tooltips: { escape: (t: string) => t, hide: () => undefined },
        observeSize: () => () => undefined,
        observeComponents: (_root: unknown, _selector: string, init: SubtreeObserverInit) => {
            capturedInits.push(init);
            return { disconnect: () => undefined };
        }
    };

    const engine = new GraphEngine(real<PluginEngineContext>(context), [stubKind]);
    page.append(canvasRoot);
    const attachInit = capturedInits[0];

    assert.ok(attachInit !== undefined);
    assert.equal(attachInit.childList, true);
    assert.equal(attachInit.addedOnly, true);
    assert.equal(attachInit.ignoreInside, true);

    let panelInit: SubtreeObserverInit | null = null;
    const stopNodes = registerNodesRuntime(real<PluginEngineContext>({
        ...context,
        observeComponents: (_root: unknown, _selector: string, init: SubtreeObserverInit) => {
            panelInit = init;
            return { disconnect: () => undefined };
        }
    }), engine);
    stopNodes();

    const panel = FakeElement.of("ui-graph-parameters", { [ParametersTargetAttribute]: "2" });
    const innerRow = FakeElement.of("ui-graph-parameters__row");
    panel.append(innerRow);
    page.append(panel);

    const resolvedPanelInit = panelInit as SubtreeObserverInit | null;
    assert.ok(resolvedPanelInit !== null);
    assert.equal(resolvedPanelInit.childList, true);
    assert.equal(resolvedPanelInit.addedOnly, true);
    assert.equal(resolvedPanelInit.ignoreInside, true);

    engine.dispose();
});
