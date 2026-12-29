// What the node canvas registers beyond the canvas's own: events and effects for a run and an upload, each addressed by the
// canvas and the node they're about.

import type { EffectContext, GlobalApi, PluginEngineContext } from "ne-standard-ui";
import type { GraphEngine } from "../canvas/canvas.ts";
import { findCanvas } from "../canvas/canvas.ts";
import { RunEventName } from "../canvas/canvas-document.ts";
import { NodesKind } from "./nodes-kind.ts";
import { enclosingRowKeys, ParametersTargetAttribute } from "./nodes-parameters.ts";
import { StopEventName } from "./nodes-run-panel.ts";
import { UploadEventName } from "./nodes-upload.ts";

/** The effect kind a node's status travels under. */
const StatusEffectKind = "graph.set-node-status";

/** The effect kind a display pin's value travels under. */
const DisplayEffectKind = "graph.set-node-display";

/** The effect kind a pin's saved value travels under — the answer to an upload. */
const ValueEffectKind = "graph.set-node-value";

/** The effect kind a line of a run's log travels under. */
const LogEffectKind = "graph.add-node-log";

/** The effect kind a run's progress travels under. */
const RunProgressEffectKind = "graph.set-run-progress";

/** The effect kind a run's beginning and end travel under. */
const RunningEffectKind = "graph.set-running";

type NodeEffect = {
    target?: { id?: unknown; dynamicParameters?: readonly unknown[] };
    level?: unknown;
    completed?: unknown;
    total?: unknown;
    running?: unknown;
    nodeId?: string;
    pinName?: string;
    value?: unknown;
    committed?: unknown;
    state?: string;
    progress?: unknown;
    message?: unknown;
    refusal?: unknown;
};

export function registerNodesEvents(api: GlobalApi): void {
    // A click on a node: the command's key is the node's id, appended after any enclosing row keys.
    api.registerEvent<CustomEvent<{ nodeId: string }>>("node-click", {
        ownTarget: true,
        dynamicParameters: context => [...context.dynamicParameters, context.domEvent.detail?.nodeId ?? ""]
    });

    // A file chosen on a picture pin, once it has reached the server: four keys, the node, the pin, the selection and the file.
    api.registerEvent<CustomEvent<{ keys: readonly string[] }>>(UploadEventName, {
        ownTarget: true,
        dynamicParameters: context => [...context.dynamicParameters, ...(context.domEvent.detail?.keys ?? [])]
    });

    // The run panel's Run and Run all: commits only an editable canvas's own document before running, and touches no form when read-only.
    api.registerEvent<CustomEvent<{ reason: string; id?: number; handled?: boolean }>>(RunEventName, {
        settlesValue: true,
        ownTarget: true,
        submitsComponent: true,
        dynamicParameters: context => [...context.dynamicParameters, context.domEvent.detail?.reason ?? ""],
        started: context => {
            if (context.domEvent.detail !== null && typeof context.domEvent.detail === "object")
                context.domEvent.detail.handled = true;
        }
    });

    // The run panel's Stop, while a run is on.
    api.registerEvent<CustomEvent>(StopEventName, {
        ownTarget: true
    });
}

export function registerNodesRuntime(context: PluginEngineContext, engine: GraphEngine): () => void {
    // The node canvas an effect is addressed to, by the canvas it names; none when that canvas is not a node canvas.
    const nodesOf = (effectContext: EffectContext, effect: NodeEffect): NodesKind | null => {
        const component = findCanvas(effectContext, effect);

        return component === null ? null : engine.kindOf(component, NodesKind) ?? null;
    };

    const withNodes = (effectContext: EffectContext, apply: (kind: NodesKind, nodeId: string, effect: NodeEffect) => void): void => {
        const effect = effectContext.effect as NodeEffect;
        const kind = nodesOf(effectContext, effect);

        if (kind !== null && effect.nodeId !== undefined)
            apply(kind, effect.nodeId, effect);
    };

    // One node's status, addressed by the canvas and the node's id: state, progress and a message, never a patch of the document.
    context.effects.register({
        kind: StatusEffectKind,
        handler: effectContext => withNodes(effectContext, (kind, nodeId, effect) => kind.setStatus(nodeId, effect.state ?? "Idle", typeof effect.progress === "number" ? effect.progress : null, effect.message ?? null))
    });

    // What a display pin shows, and what a picture pin was finally stored as: both addressed the same way the status is.
    context.effects.register({
        kind: DisplayEffectKind,
        handler: effectContext => withNodes(effectContext, (kind, nodeId, effect) => kind.setDisplay(nodeId, effect.pinName ?? "", effect.value))
    });

    context.effects.register({
        kind: ValueEffectKind,
        handler: effectContext => withNodes(effectContext, (kind, nodeId, effect) => kind.setPinValue(nodeId, effect.pinName ?? "", effect.value, effect.committed === true))
    });

    // A line of a run's log, addressed by the canvas and the node it came from; a click on it takes the view to that node.
    context.effects.register({
        kind: LogEffectKind,
        handler: effectContext => withNodes(effectContext, (kind, nodeId, effect) => kind.addLog(nodeId, String(effect.level ?? "Info"), effect.message ?? null))
    });

    // How far a run has come: none through begins it (and clears the log), all through ends it; a refusal says why none ran.
    context.effects.register({
        kind: RunProgressEffectKind,
        handler: effectContext => {
            const effect = effectContext.effect as NodeEffect;

            nodesOf(effectContext, effect)?.setRunProgress(Number(effect.completed) || 0, Number(effect.total) || 0, effect.refusal ?? null);
        }
    });

    // A run of the sheet has begun or ended: the run panel holds its Run buttons and offers Stop in between.
    context.effects.register({
        kind: RunningEffectKind,
        handler: effectContext => {
            const effect = effectContext.effect as NodeEffect;

            nodesOf(effectContext, effect)?.setRunning(effect.running === true);
        }
    });

    // A parameters column that arrives on the page — drawn after its canvas, or drawn again — takes its rows from the canvas it is
    // aimed at; one drawn before its canvas is found by the canvas's first draw. Internal childList edits inside the panel are ignored.
    const PanelSelector = `[${ParametersTargetAttribute}]`;
    const observer = context.observeComponents(context.root, PanelSelector, {
        childList: true,
        addedOnly: true,
        ignoreInside: true
    }, panels => {
        for (const panel of panels) {
            const id = Number(panel.getAttribute(ParametersTargetAttribute));
            const panelScope = enclosingRowKeys(panel, context.names.key, context.names.itemsHost);
            const canvas = Number.isInteger(id) && id > 0 ? context.dom.findComponent(id, panelScope) : null;

            if (canvas !== null)
                engine.kindOf(canvas, NodesKind)?.parametersArrived();
        }
    });

    return () => observer?.disconnect();
}
