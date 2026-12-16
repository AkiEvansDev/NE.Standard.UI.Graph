// The canvas's own attributes, read straight off the root — server-written only — with per-canvas viewer overrides from the corner
// menu persisted in `ClientStore` and cleared whenever the server pushes a new attribute value.

import type { ClientStore } from "ne-standard-ui";
import type { EdgeShape } from "./geometry.ts";

export const EdgeShapeAttribute = "data-ui-graph-edge-shape";
export const SnapAttribute = "data-ui-graph-snap";
/** Whether the item under the pointer brings out what it is joined to; read at every move, so nothing is redrawn when it changes. */
const HighlightAttribute = "data-ui-graph-highlight";
/** Whether every edit is saved as it is made; read at each edit. */
const AutoSaveAttribute = "data-ui-graph-auto-save";
/** Which way a layered kind runs its layers; the core only redraws when it changes. */
export const DirectionAttribute = "data-ui-graph-direction";
/** How a kind draws an item that names no shape of its own; the core only redraws when it changes. */
export const NodeShapeAttribute = "data-ui-graph-node-shape";
/** Whether a kind lets an item's own state be edited beside its place; the core only redraws when it changes. */
export const EditStructureAttribute = "data-ui-graph-edit-structure";
/** Which of its uses a kind with more than one is put to — a production graph's constructor or its plan. */
export const ModeAttribute = "data-ui-graph-mode";
/** Whether every node carries the framework's action bar. */
const NodeActionBarAttribute = "data-ui-graph-node-action-bar";
/** Whether a node bar's "…" opens the whole node menu rather than the rest of it. */
const NodeActionBarRepeatAttribute = "data-ui-graph-node-action-bar-repeat";
const MinZoomAttribute = "data-ui-graph-min-zoom";
const MaxZoomAttribute = "data-ui-graph-max-zoom";
const EdgeShapeSlot = "edge-shape";
const SnapSlot = "snap";

export class CanvasSettings {
    private readonly root: HTMLElement;
    private readonly readOnlyClass: string;
    private readonly store: ClientStore | undefined;
    private defaultGridSize: number | null = null;
    private seenEdgeShapeAttribute: string | null;
    private seenSnapAttribute: boolean;
    private edgeShapeOverride: EdgeShape | null = null;
    private snappingOverride: boolean | null = null;

    /** `readOnlyClass` is the family's read-only mark on the root (`RenderIsReadOnlyMark`), the plugin surface's name for it. */
    public constructor(root: HTMLElement, readOnlyClass: string, store?: ClientStore) {
        this.root = root;
        this.readOnlyClass = readOnlyClass;
        this.store = store;
        this.seenEdgeShapeAttribute = root.getAttribute(EdgeShapeAttribute);
        this.seenSnapAttribute = root.hasAttribute(SnapAttribute);

        const storedShape = parseEdgeShape(store?.read(root, EdgeShapeSlot) ?? null);
        const storedSnap = store?.read(root, SnapSlot) ?? null;

        if (storedShape !== null && storedShape !== this.serverEdgeShape())
            this.edgeShapeOverride = storedShape;

        if ((storedSnap === "true" || storedSnap === "false") && (storedSnap === "true") !== this.serverSnapping())
            this.snappingOverride = storedSnap === "true";
    }

    public get readOnly(): boolean {
        return this.root.classList.contains(this.readOnlyClass);
    }

    public get edgeShape(): EdgeShape {
        return this.edgeShapeOverride ?? this.serverEdgeShape();
    }

    public get snapping(): boolean {
        return this.snappingOverride ?? this.serverSnapping();
    }

    /** Sets the viewer's edge-shape choice from the corner menu without touching the server-owned root attribute. */
    public setEdgeShape(shape: EdgeShape): void {
        this.edgeShapeOverride = shape === this.serverEdgeShape() ? null : shape;
        this.store?.write(this.root, EdgeShapeSlot, this.edgeShapeOverride);
    }

    /** Sets the viewer's grid-snapping choice from the corner menu without touching the server-owned root attribute. */
    public setSnapping(snapping: boolean): void {
        this.snappingOverride = snapping === this.serverSnapping() ? null : snapping;
        this.store?.write(this.root, SnapSlot, this.snappingOverride === null ? null : String(this.snappingOverride));
    }

    /** Drops any viewer override whose underlying server attribute changed since the last draw. */
    public syncServerSettings(): void {
        const edgeShapeAttribute = this.root.getAttribute(EdgeShapeAttribute);

        if (edgeShapeAttribute !== this.seenEdgeShapeAttribute) {
            this.seenEdgeShapeAttribute = edgeShapeAttribute;
            this.edgeShapeOverride = null;
            this.store?.write(this.root, EdgeShapeSlot, null);
        }

        const snapAttribute = this.root.hasAttribute(SnapAttribute);

        if (snapAttribute !== this.seenSnapAttribute) {
            this.seenSnapAttribute = snapAttribute;
            this.snappingOverride = null;
            this.store?.write(this.root, SnapSlot, null);
        }
    }

    private serverEdgeShape(): EdgeShape {
        return parseEdgeShape(this.root.getAttribute(EdgeShapeAttribute)) ?? "orthogonal";
    }

    private serverSnapping(): boolean {
        return this.root.hasAttribute(SnapAttribute);
    }

    public get highlightOnHover(): boolean {
        return this.root.hasAttribute(HighlightAttribute);
    }

    public get autoSave(): boolean {
        return this.root.hasAttribute(AutoSaveAttribute);
    }

    public get gridSize(): number {
        const inline = this.root.style?.getPropertyValue("--ui-graph-grid-size") ?? "";

        if (inline.length > 0)
            return Number(inline) || 32;

        this.defaultGridSize ??= Number(getComputedStyle(this.root).getPropertyValue("--ui-graph-grid-size")) || 32;

        return this.defaultGridSize;
    }

    /** Whether every node drawn carries an action bar. */
    public get nodeActionBar(): boolean {
        return this.root.hasAttribute(NodeActionBarAttribute);
    }

    /** Whether a node bar's "…" repeats the entries the bar shows. */
    public get nodeActionBarRepeats(): boolean {
        return this.root.hasAttribute(NodeActionBarRepeatAttribute);
    }

    public get minZoom(): number {
        return Number(this.root.getAttribute(MinZoomAttribute)) || 0.25;
    }

    public get maxZoom(): number {
        return Number(this.root.getAttribute(MaxZoomAttribute)) || 2.5;
    }
}

function parseEdgeShape(value: string | null): EdgeShape | null {
    return value === "orthogonal" || value === "bezier" || value === "straight" ? value : null;
}
