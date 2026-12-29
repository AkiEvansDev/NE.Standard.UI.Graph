import "./styles/ui-graph.less";
import type { CanvasDocument } from "./canvas/canvas-model.ts";
import type { CanvasKindDefinition } from "./canvas/canvas-kind.ts";
import { readLiveDocumentValue, RunEventName, setLiveDocumentValue } from "./canvas/canvas-document.ts";
import { DocumentValueKind, GraphEngine, SaveEffectKind, findCanvas } from "./canvas/canvas.ts";
import { frameworkApi } from "./framework-api.ts";
import { LayeredKind, LayeredKindDefinition } from "./graph/layered-kind.ts";
import { NodesKindDefinition } from "./nodes/nodes-kind.ts";
import { ProductionKind, ProductionKindDefinition } from "./production/production-kind.ts";
import { registerNodesEvents, registerNodesRuntime } from "./nodes/nodes.ts";

const GraphComponentTypes: readonly string[] = [
    "graph.canvas.nodes",
    "graph.nodes-parameters",
    "graph.canvas.layered",
    "graph.canvas.production"
];

const api = frameworkApi();

// Every kind of canvas the package draws, by the name its renderer writes on the root.
const kinds = [NodesKindDefinition, LayeredKindDefinition, ProductionKindDefinition] as readonly CanvasKindDefinition<CanvasDocument>[];

// Ctrl+S, the menu's Save, or a command's save request, raised on the value element after its `change`; the command waits for
// the document first and, bound `OnSubmit`, submits the canvas's form — the canvas counts itself saved once it answers.
// Written out, as every registration is, for the server's tests to read: `SaveEventName`, which the document dispatches.
api.registerEvent<CustomEvent<{ reason: string; id?: number; handled?: boolean }>>("graph-save", {
    settlesValue: true,
    ownTarget: true,
    submitsForm: true,
    dynamicParameters: context => [...context.dynamicParameters, context.domEvent.detail?.reason ?? ""],
    started: context => {
        if (context.domEvent.detail !== null && typeof context.domEvent.detail === "object")
            context.domEvent.detail.handled = true;
    }
});

// An entry an application put into one of the canvas's menus, raised on the entry as its menu's own event: the entry's keys, which
// the server checks against the menu, then the id of what the menu was opened on (`CanvasMenus.raiseEntry`).
api.registerEvent<CustomEvent<{ target?: string }>>("menu-entry", {
    ownTarget: true,
    dynamicParameters: context => [...context.dynamicParameters, context.domEvent.detail?.target ?? ""]
});

registerNodesEvents(api);

// A canvas's one writable value: the document, kept in memory so saves do not mutate a multi-kilobyte DOM attribute.
api.registerValueReader({
    kind: DocumentValueKind,
    read: element => readLiveDocumentValue(element)
});

// A document the server pushed: stored in memory for the value reader; the engine's value-change handler redraws it.
api.registerDomOperation({
    kind: DocumentValueKind,
    handler: context => setLiveDocumentValue(context.target, context.value ?? null)
});

api.registerConverter("graph-edge-shape", value => String(value ?? "Orthogonal").toLowerCase());
api.registerConverter("graph-rem", value => (typeof value === "number" && value > 0 ? `${value}rem` : ""));
api.registerConverter("graph-direction", value => {
    const named = String(value ?? "");

    return named === "TopToBottom" ? "down" : named === "RightToLeft" ? "left" : named === "BottomToTop" ? "up" : "right";
});
api.registerConverter("graph-node-shape", value => (String(value ?? "") === "Icon" ? "icon" : "card"));
api.registerConverter("graph-production-mode", value => (String(value ?? "") === "Plan" ? "plan" : "constructor"));
// A node canvas's NodeCornerRadius, a corner each: CSS cannot take one corner out of a four-value radius.
api.registerConverter("graph-corner-top-left", value => cornerCss(value, "topLeft"));
api.registerConverter("graph-corner-top-right", value => cornerCss(value, "topRight"));
api.registerConverter("graph-corner-bottom-right", value => cornerCss(value, "bottomRight"));
api.registerConverter("graph-corner-bottom-left", value => cornerCss(value, "bottomLeft"));
api.registerConverter("graph-catalog", value => {
    if (Array.isArray(value))
        return JSON.stringify(value);

    const types = value !== null && typeof value === "object" ? (value as { types?: unknown }).types : null;

    return JSON.stringify(Array.isArray(types) ? types : []);
});
api.registerConverter("graph-pin-choices", value => {
    if (value === null || value === undefined || typeof value !== "object")
        return null;

    return Object.keys(value).length === 0 ? null : JSON.stringify(value);
});

api.registerEngine(context => {
    const engine = new GraphEngine(context, kinds);

    context.events.onCompleted<CustomEvent<{ reason: string; id?: number; handled?: boolean }>>("graph-save", completion => {
        engine.saveCompleted(completion.component, completion.success, completion.domEvent.detail?.id, completion.domEvent.detail?.reason ?? "", completion.dispatched);
    });
    context.events.onCompleted<CustomEvent<{ reason: string; id?: number; handled?: boolean }>>(RunEventName, completion => {
        engine.saveCompleted(completion.component, completion.success, completion.domEvent.detail?.id, completion.domEvent.detail?.reason ?? "", completion.dispatched);
    });

    // A command asking for the sheet the viewer has: the canvas commits it and its save event follows, carrying the reason given here.
    context.effects.register({
        kind: SaveEffectKind,
        handler: effectContext => {
            const effect = effectContext.effect as { target?: { id?: unknown; dynamicParameters?: readonly unknown[] }; reason?: unknown };
            const component = findCanvas(effectContext, effect);

            if (component !== null)
                engine.requestSave(component, typeof effect.reason === "string" ? effect.reason : "");
        }
    });

    const stopNodes = registerNodesRuntime(context, engine);

    // A graph's nodes: its bound collection reaches the canvas as values, the initial reset and insert among them.
    context.collectionSinks.register({ kind: "layered", handler: change => engine.kindOf(change.component, LayeredKind)?.applyChange(change) });

    // A production graph's catalogue: resources and crafts in one bound collection, reaching the canvas the same way.
    context.collectionSinks.register({ kind: "production", handler: change => engine.kindOf(change.component, ProductionKind)?.applyChange(change) });

    return {
        dispose(): void {
            stopNodes();
            engine.dispose();
        }
    };
}, { componentTypes: GraphComponentTypes });

// One corner of a corner radius as the wire carries it, in px; unset clears the variable, and the stylesheet's radius stands.
function cornerCss(value: unknown, corner: "topLeft" | "topRight" | "bottomRight" | "bottomLeft"): string {
    if (value === null || typeof value !== "object")
        return "";

    const length = (value as Partial<Record<typeof corner, unknown>>)[corner];

    return `${typeof length === "number" ? length : 0}px`;
}
