// Clipboard, editing commands, context/action-bar menu syncing, and pin menu handling for `NodesKind`.

import { NodeAttribute } from "../canvas/canvas-dom.ts";
import { itemsInFrame } from "../canvas/canvas-drag.ts";
import type { CanvasServices, MenuTarget } from "../canvas/canvas-kind.ts";
import { checkMenuEntries, enableMenuEntries, showMenuEntries } from "../canvas/canvas-menus.ts";
import type { Point } from "../canvas/canvas-model.ts";
import { newId } from "../canvas/canvas-model.ts";
import { canResetPin, canResetValues, cloneDefault, createNode, disconnect, duplicate, hasEdges, resetPin, resetValues, slice } from "./model.ts";
import type { DocumentEdge, DocumentNode, GraphDocument, NodeType, Pin } from "./model.ts";
import { PinMenuAttribute, PinMenuDirectionAttribute, PinMenuName } from "./node-view.ts";
import type { NodesLog } from "./nodes-log.ts";
import type { NodesParameters } from "./nodes-parameters.ts";
import type { NodesPickerBinding } from "./nodes-picker-binding.ts";

// The kind every catalogue carries (`RerouteNode` on the server), which a wire's menu puts on the wire.
const RerouteKey = "graph.reroute";
// Half a reroute's box at its least, so the one a menu puts down is centred on where the menu was opened.
const RerouteHalfWidth = 30;
const RerouteHalfHeight = 12;
const AddParameterCommand = "graph:add-parameter";
const RemoveParameterCommand = "graph:remove-parameter";
const ResetPinCommand = "graph:reset-pin";
const DisableCommand = "graph:disable";
const ResetValuesCommand = "graph:reset-values";

/** The pin a pin's menu was opened on. */
type PinTarget = { readonly node: string; readonly pin: string; readonly direction: "in" | "out" };

export type NodesMenusHost = {
    readonly services: CanvasServices<GraphDocument>;
    readonly types: ReadonlyMap<string, NodeType>;
    readonly log: NodesLog;
    readonly pickerBinding: NodesPickerBinding;
    readonly parameters: NodesParameters;
};

/** Shared across node canvases in the same window so nodes copied on one sheet can be pasted onto another. */
let sharedClipboard: { nodes: DocumentNode[]; edges: DocumentEdge[] } | null = null;

export function clearNodesClipboard(): void {
    sharedClipboard = null;
}

export class NodesMenus {
    private readonly services: CanvasServices<GraphDocument>;
    private readonly types: ReadonlyMap<string, NodeType>;
    private readonly log: NodesLog;
    private readonly pickerBinding: NodesPickerBinding;
    private readonly parameters: NodesParameters;
    // What the pin menu was last opened on; its entries act on it.
    private pinTarget: PinTarget | null = null;
    private stopMenuListener: (() => void) | null = null;

    public constructor(host: NodesMenusHost) {
        this.services = host.services;
        this.types = host.types;
        this.log = host.log;
        this.pickerBinding = host.pickerBinding;
        this.parameters = host.parameters;
    }

    private get document(): GraphDocument {
        return this.services.documentState.document;
    }

    public listen(): void {
        if (this.stopMenuListener !== null)
            return;

        const menuOpeningEvent = this.services.context.names.menuOpeningEvent;
        const onMenuOpening = (event: Event): void => this.pinMenuOpening(event);

        this.services.root.addEventListener(menuOpeningEvent, onMenuOpening);
        this.stopMenuListener = () => this.services.root.removeEventListener(menuOpeningEvent, onMenuOpening);
    }

    public dispose(): void {
        this.stopMenuListener?.();
        this.stopMenuListener = null;
    }

    /** A pin's menu about to open: the pin it was opened on is remembered, and the entries set for it. */
    private pinMenuOpening(event: Event): void {
        const menuAttribute = this.services.context.names.contextMenu;
        const menu = event.target instanceof Element ? event.target.closest(`[${menuAttribute}]`) : null;
        const pressed = event instanceof CustomEvent ? (event.detail as { readonly target?: Element } | null)?.target ?? null : null;

        // A disabled canvas's root still takes the pointer, but opens nothing of the sheet's.
        if (menu?.getAttribute(menuAttribute) !== PinMenuName || !(pressed instanceof Element) || this.services.context.states.isInert(this.services.root))
            return;

        const part = pressed.closest<HTMLElement>(`[${PinMenuAttribute}]`);
        const node = part?.closest<HTMLElement>(`[${NodeAttribute}]`)?.getAttribute(NodeAttribute) ?? null;

        this.pinTarget = part === null || node === null ? null : {
            node,
            pin: part.getAttribute(PinMenuAttribute) ?? "",
            direction: part.getAttribute(PinMenuDirectionAttribute) === "out" ? "out" : "in"
        };

        this.syncPinMenu();
    }

    /**
     * The pin menu's entries for the pin it was opened on: Add or Remove only for an input that may be a parameter, Reset for any pin,
     * enabled only while it has something to reset. Nothing is enabled on a read-only canvas.
     */
    private syncPinMenu(): void {
        const scope = this.services;
        const target = this.pinTarget;
        const editable = !this.services.settings.readOnly;
        const allowed = target !== null && target.direction === "in" && this.parameters.allows(target.node, target.pin);
        const chosen = allowed && this.parameters.has(target.node, target.pin);

        showMenuEntries(scope, AddParameterCommand, allowed && !chosen);
        showMenuEntries(scope, RemoveParameterCommand, chosen);
        enableMenuEntries(scope, AddParameterCommand, editable);
        enableMenuEntries(scope, RemoveParameterCommand, editable);
        enableMenuEntries(scope, ResetPinCommand, editable && target !== null && canResetPin(this.document, this.types, target.node, target.pin, target.direction));
    }

    public copy(ids: ReadonlySet<string>): void {
        const cut = slice(this.document, ids);

        if (cut.nodes.length > 0)
            sharedClipboard = cut;
    }

    public canCopy(id: string): boolean {
        return this.document.nodes.some(node => node.id === id);
    }

    public canPaste(): boolean {
        return sharedClipboard !== null && sharedClipboard.nodes.length > 0;
    }

    public paste(at?: Point): readonly string[] | null {
        if (sharedClipboard === null || sharedClipboard.nodes.length === 0)
            return null;

        let offsetX = this.services.settings.gridSize * 2;
        let offsetY = offsetX;

        if (at !== undefined) {
            let leadX = sharedClipboard.nodes[0];
            let leadY = sharedClipboard.nodes[0];

            for (const node of sharedClipboard.nodes) {
                if (node.x < leadX.x)
                    leadX = node;

                if (node.y < leadY.y)
                    leadY = node;
            }

            offsetX = this.services.snapPlace(leadX.id, at).x - leadX.x;
            offsetY = this.services.snapPlace(leadY.id, at).y - leadY.y;
        }

        const copy = duplicate(sharedClipboard, offsetX, offsetY);

        this.document.nodes.push(...copy.nodes);
        this.document.edges.push(...copy.edges);

        // The pasted copy becomes the clipboard, so pasting again steps further rather than landing on the same spot — a copy of it,
        // not the nodes now on the sheet, or an edit to them would ride along into the next paste.
        sharedClipboard = slice(this.document, new Set(copy.nodes.map(node => node.id)));

        return copy.nodes.map(node => node.id);
    }

    /** A paste of the nodes straight away, a step off, the clipboard left alone. */
    public duplicate(itemIds: ReadonlySet<string>): readonly string[] | null {
        const step = this.services.settings.gridSize * 2;
        const copy = duplicate(slice(this.document, itemIds), step, step);

        if (copy.nodes.length === 0)
            return null;

        this.document.nodes.push(...copy.nodes);
        this.document.edges.push(...copy.edges);

        return copy.nodes.map(node => node.id);
    }

    public canDuplicate(id: string): boolean {
        return this.document.nodes.some(node => node.id === id);
    }

    public disconnect(itemIds: ReadonlySet<string>): boolean {
        return disconnect(this.document, itemIds);
    }

    public canDisconnect(id: string): boolean {
        return hasEdges(this.document, id);
    }

    public remove(itemIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): boolean {
        const document = this.document;

        document.nodes = document.nodes.filter(node => !itemIds.has(node.id));
        document.edges = document.edges.filter(edge => !edgeIds.has(edge.id) && !itemIds.has(edge.fromNode) && !itemIds.has(edge.toNode));
        this.parameters.forget(itemIds);

        return true;
    }

    public runCommand(key: string, target: MenuTarget | null): boolean {
        switch (key) {
            case "graph:add-node":
                if (!this.services.settings.readOnly)
                    this.pickerBinding.open();

                return true;

            case "graph:add-reroute":
                if (target === null || target.kind === "edge")
                    this.addReroute(target?.id ?? null);

                return true;

            case "graph:reset-state":
                if (target?.kind === "node")
                    this.resetState(target.id);

                return true;

            case DisableCommand:
                if (target?.kind === "node")
                    this.toggleEnabled(target.id);
                else if (target?.kind === "group")
                    this.toggleGroupEnabled(target.id);

                return true;

            case ResetValuesCommand:
                if (target?.kind === "node")
                    this.resetValues(target.id);

                return true;

            case AddParameterCommand:
            case RemoveParameterCommand:
                if (this.pinTarget !== null)
                    this.parameters.toggle(this.pinTarget.node, this.pinTarget.pin);

                return true;

            case ResetPinCommand:
                this.resetPin();
                return true;

            case "graph:delete-edge":
                if (target?.kind === "edge" && !this.services.settings.readOnly) {
                    this.document.edges = this.document.edges.filter(edge => edge.id !== target.id);
                    this.services.documentState.edited();
                }

                return true;

            default:
                return false;
        }
    }

    /** A reroute where the menu was opened: on an edge, taking the edge through it; on the empty sheet, standing unwired. */
    private addReroute(edgeId: string | null): void {
        const edge = edgeId === null ? null : this.document.edges.find(candidate => candidate.id === edgeId);
        const type = this.types.get(RerouteKey);
        const input = type?.inputs[0];
        const output = type?.outputs[0];

        if (this.services.settings.readOnly || edge === undefined || type === undefined || input === undefined || output === undefined)
            return;

        const at = this.services.pointerScene();
        const node = createNode(type, at.x - RerouteHalfWidth, at.y - RerouteHalfHeight);
        const place = this.services.snapPlace(node.id, node);

        node.x = place.x;
        node.y = place.y;
        this.document.nodes.push(node);

        if (edge !== null) {
            this.document.edges = [
                ...this.document.edges.filter(candidate => candidate.id !== edge.id),
                { id: newId("e"), fromNode: edge.fromNode, fromPin: edge.fromPin, toNode: node.id, toPin: input.name, points: [] },
                { id: newId("e"), fromNode: node.id, fromPin: output.name, toNode: edge.toNode, toPin: edge.toPin, points: [] }
            ];
        }

        this.services.selection.selectOnly(node.id);
        this.services.documentState.edited();
    }

    /** Every state value of the node back to its kind's default, as one edit of the viewer's. */
    private resetState(nodeId: string): void {
        const node = this.document.nodes.find(candidate => candidate.id === nodeId);
        const pins = this.statePins(nodeId);

        if (this.services.settings.readOnly || node === undefined || pins.length === 0)
            return;

        for (const pin of pins)
            node.values[pin.name] = cloneDefault(pin.defaultValue) ?? null;

        this.services.documentState.edited();
    }

    private statePins(nodeId: string): Pin[] {
        const node = this.document.nodes.find(candidate => candidate.id === nodeId);

        return node === undefined ? [] : (this.types.get(node.type)?.inputs.filter(pin => pin.state === true) ?? []);
    }

    /** The node turned off for a run, or on again, and every other chosen node with it, as the first one turns; one edit. */
    private toggleEnabled(nodeId: string): void {
        const nodes = this.menuNodes(nodeId);

        if (this.services.settings.readOnly || nodes.length === 0)
            return;

        this.setEnabled(nodes, nodes[0].enabled === false);
    }

    /** The node a menu was opened on, first, and every other chosen node, as the core's Pin and Colour take them. */
    private menuNodes(nodeId: string): DocumentNode[] {
        const node = this.document.nodes.find(candidate => candidate.id === nodeId);

        return node === undefined ? [] : [node, ...this.document.nodes.filter(candidate => candidate !== node && this.services.selection.has(candidate.id))];
    }

    /** Nodes turned on or off for a run as one edit; a node turned off lets its last run's log go. */
    private setEnabled(nodes: readonly DocumentNode[], enabled: boolean): void {
        for (const node of nodes) {
            node.enabled = enabled;

            if (!enabled)
                this.log.forgetNode(node.id);
        }

        this.services.documentState.edited();
    }

    /**
     * Every node standing inside the group's frame now turned off, or on again when all of them are off; one edit. A pinned node
     * counts, since nothing moves; a node brought in later is not touched, as a group keeps no state of its own.
     */
    private toggleGroupEnabled(groupId: string): void {
        const nodes = this.groupNodes(groupId);

        if (this.services.settings.readOnly || nodes.length === 0)
            return;

        this.setEnabled(nodes, nodes.every(node => node.enabled === false));
    }

    /** The nodes inside a group's frame as drawn, by the same rule its drag carries them by. */
    private groupNodes(groupId: string): DocumentNode[] {
        const group = this.document.groups.find(candidate => candidate.id === groupId);

        return group === undefined ? [] : itemsInFrame(group, this.document.nodes, id => this.services.nodeRect(id));
    }

    /** Every input of the node, and of every other chosen node, back to its kind's default, as one edit. */
    private resetValues(nodeId: string): void {
        const nodes = this.menuNodes(nodeId).filter(node => canResetValues(this.document, this.types, node.id));

        if (this.services.settings.readOnly || nodes.length === 0)
            return;

        for (const node of nodes)
            resetValues(this.document, this.types, node.id);

        this.services.documentState.edited();
    }

    /**
     * The pin the menu was opened on, back to where a new node's stands: its wires let go and, for an input, the kind's default put
     * in — one edit of the viewer's, undone in one step.
     */
    private resetPin(): void {
        const target = this.pinTarget;

        if (this.services.settings.readOnly || target === null || !canResetPin(this.document, this.types, target.node, target.pin, target.direction))
            return;

        resetPin(this.document, this.types, target.node, target.pin, target.direction);
        this.services.documentState.edited();
    }

    public syncMenus(editable: boolean, target: MenuTarget | null): void {
        for (const key of ["graph:add-node", "graph:add-reroute", "graph:delete-edge", "graph:reset-state"])
            enableMenuEntries(this.services, key, editable);

        const node = target?.kind === "node" ? target.id : null;
        // A group's Disable stands for the nodes inside its frame now: off with none there, checked while every one is off.
        const inGroup = target?.kind === "group" ? this.groupNodes(target.id) : null;

        // Reset stands only in the menu of a node whose kind keeps a state.
        showMenuEntries(this.services, "graph:reset-state", node !== null && this.statePins(node).length > 0);
        enableMenuEntries(this.services, DisableCommand, editable && (inGroup === null || inGroup.length > 0));
        checkMenuEntries(
            this.services,
            DisableCommand,
            inGroup !== null
                ? inGroup.length > 0 && inGroup.every(candidate => candidate.enabled === false)
                : node !== null && this.document.nodes.find(candidate => candidate.id === node)?.enabled === false
        );
        enableMenuEntries(this.services, ResetValuesCommand, editable && node !== null && canResetValues(this.document, this.types, node));
        this.syncPinMenu();
    }
}
