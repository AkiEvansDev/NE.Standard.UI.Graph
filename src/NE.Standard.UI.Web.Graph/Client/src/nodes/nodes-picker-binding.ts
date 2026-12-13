// The canvas's side of its node picker (the dialog is `canvas/picker.ts`'s): opens it and drops the chosen kind as a node where the
// pointer last stood — or where a pulled wire was let go, wired to the new node's first input that takes it.

import type { CanvasServices } from "../canvas/canvas-kind.ts";
import { newId } from "../canvas/canvas-model.ts";
import type { Point } from "../canvas/canvas-model.ts";
import { Picker } from "../canvas/picker.ts";
import { canConnect, createNode, isPinVisible } from "./model.ts";
import type { DocumentNode, GraphDocument, NodeType } from "./model.ts";

/** A wire let go on the empty sheet: the output it comes from, the type it carries, and where it was dropped. */
export type LooseWire = { readonly fromNode: string; readonly fromPin: string; readonly fromType: string; readonly at: Point };

export class NodesPickerBinding {
    private readonly services: CanvasServices<GraphDocument>;
    private readonly picker: Picker<NodeType> | null;
    private offered: NodeType[] = [];

    // The wire the picker was opened for; the next plain opening forgets it.
    private loose: LooseWire | null = null;

    public constructor(services: CanvasServices<GraphDocument>, catalog: readonly NodeType[]) {
        const context = services.context;

        this.services = services;
        // The picker offers what the picker may offer: a hidden kind is still drawn and run, it is just no longer added by hand.
        this.offered = catalog.filter(type => type.hidden !== true);

        this.picker = Picker.create(services.root, () => this.entriesForCurrentOpen(), context.strings, context.dom, context.icons, context.roving, context.focus, context.shortcuts, type => this.addNode(type), () => {
            this.loose = null;
        });
    }

    public setCatalog(catalog: readonly NodeType[]): void {
        this.offered = catalog.filter(type => type.hidden !== true);
        this.picker?.wordsChanged();
    }

    public open(): void {
        this.loose = null;
        this.picker?.open();
    }

    /** The picker for a wire let go on nothing: filters to kinds with a compatible input and wires the chosen kind where it was dropped. */
    public openFor(wire: LooseWire): void {
        this.loose = wire;
        this.picker?.open();
    }

    public close(): void {
        this.picker?.close();
    }

    public wordsChanged(): void {
        this.picker?.wordsChanged();
    }

    public dispose(): void {
        this.picker?.dispose();
    }

    public revive(): void {
        this.picker?.listen();
    }

    private entriesForCurrentOpen(): readonly NodeType[] {
        const wire = this.loose;

        if (wire === null)
            return this.offered;

        return this.offered.filter(type => this.canAcceptWire(type, wire));
    }

    private canAcceptWire(type: NodeType, wire: LooseWire): boolean {
        const probe = createNode(type, 0, 0);

        return type.inputs.some(pin => pin.hasPin !== false && isPinVisible(pin, probe, type) && canConnect(wire.fromType, pin.type));
    }

    private addNode(type: NodeType): void {
        const settings = this.services.settings;
        const wire = this.loose;

        this.loose = null;

        if (settings.readOnly)
            return;

        const at = wire?.at ?? this.services.pointerScene();
        const node = createNode(type, at.x, at.y);
        const place = this.services.snapPlace(node.id, node);
        const document = this.services.documentState.document;

        node.x = place.x;
        node.y = place.y;

        document.nodes.push(node);

        if (wire !== null && document.nodes.some(candidate => candidate.id === wire.fromNode))
            this.wire(document, wire, node, type);

        this.services.selection.selectOnly(node.id);
        this.services.documentState.edited();
    }

    /** The wire into the first input of the new node that takes its type and draws a pin; a kind with none stands unwired. */
    private wire(document: GraphDocument, wire: LooseWire, node: DocumentNode, type: NodeType): void {
        const input = type.inputs.find(pin => pin.hasPin !== false && isPinVisible(pin, node, type) && canConnect(wire.fromType, pin.type));

        if (input !== undefined)
            document.edges.push({ id: newId("e"), fromNode: wire.fromNode, fromPin: wire.fromPin, toNode: node.id, toPin: input.name, points: [] });
    }
}
