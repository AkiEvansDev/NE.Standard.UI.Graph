// Drags nodes, groups and selections of them across the sheet, and resizes a node or a group's frame from its corner; grid-snapping
// on release lives here too, since it settles the same nodes and groups.

import type { Rect } from "./geometry.ts";
import { contains, snap } from "./geometry.ts";
import type { CanvasGroup, CanvasItem, Point } from "./canvas-model.ts";
import type { CanvasSelection } from "./canvas-selection.ts";
import { adds } from "./canvas-selection.ts";
import type { CanvasSettings } from "./canvas-settings.ts";
import type { Drag } from "./canvas.ts";
import { CollapsedAttribute, GroupAttribute, NodeAttribute, ResizingAttribute } from "./canvas-dom.ts";
import type { CanvasKind } from "./canvas-kind.ts";

type Size = { readonly width: number; readonly height: number };

/** What a resize may come down to: a node's floors are the stylesheet's (the kind's least width, the contents' height). */
const NodeLeast: Size = { width: 1, height: 1 };
const ZeroOffset: Point = { x: 0, y: 0 };

/**
 * A frame's least width in canvas units: a folded node's, the narrowest that still reads as a box with a name, so a frame can at
 * least hold one; its least height is its band and a step under it, worked out on the press.
 */
const GroupLeastWidth = 120;

/** What the drag reaches on the coordinator: the items and groups it moves, the element registry, and the redraws that follow. */
export type DragHost = {
    readonly nodeElements: ReadonlyMap<string, HTMLElement>;
    kind(): CanvasKind;
    zoom?(): number;
    items(): readonly CanvasItem[];
    groups(): readonly CanvasGroup[];
    nodeRect(id: string): Rect | null;
    drawEdges(): void;
    drawMinimap(): void;
    drawGroups(): void;
};

export class CanvasDrag {
    private readonly selection: CanvasSelection;
    private readonly host: DragHost;
    private readonly settings: CanvasSettings;

    public constructor(selection: CanvasSelection, host: DragHost, settings: CanvasSettings) {
        this.selection = selection;
        this.host = host;
        this.settings = settings;
    }

    public beginNodeDrag(event: PointerEvent, nodeId: string, scene: Point): Drag | null {
        if (!this.selection.has(nodeId))
            this.selection.select(nodeId, adds(event));
        else if (adds(event))
            this.selection.select(nodeId, true);

        if (this.settings.readOnly)
            return null;

        const moving = new Map<string, Point>();
        const items = this.itemsById();

        for (const id of this.selection.nodeIds) {
            const node = items.get(id);

            if (node !== undefined && node.pinned !== true)
                moving.set(id, { x: node.x, y: node.y });
        }

        return { kind: "nodes", nodeId, startX: scene.x, startY: scene.y, moved: false, moving };
    }

    /** The items by id, read afresh: a document the server sends mid-drag replaces the objects, and the drag goes on over the new ones. */
    private itemsById(): Map<string, CanvasItem> {
        return new Map(this.host.items().map(item => [item.id, item]));
    }

    /**
     * The corner of a node or of a group's frame: its own width and height, from what it stands at now rather than from what was
     * last stored, and the least it may come to; the corner wears its held look until the drag ends.
     */
    public beginResize(element: HTMLElement, grip: HTMLElement, scene: Point): Drag {
        const groupId = element.getAttribute(GroupAttribute);
        const id = groupId ?? element.getAttribute(NodeAttribute)!;
        const prior = groupId === null ? this.itemsById().get(id) : this.findGroup(id);

        grip.setAttribute(ResizingAttribute, "");

        return {
            kind: "resize",
            of: groupId === null ? "node" : "group",
            id,
            grip,
            startX: scene.x,
            startY: scene.y,
            moved: false,
            width: element.offsetWidth,
            height: element.offsetHeight,
            priorWidth: prior?.width,
            priorHeight: prior?.height,
            inlineWidth: element.style.getPropertyValue("--ui-graph-node-w"),
            inlineHeight: element.style.getPropertyValue("--ui-graph-node-h"),
            least: groupId === null ? NodeLeast : this.groupLeast(element)
        };
    }

    /**
     * A frame never closes over its band: the band, a grid step of inside under it and the frame's own border. The band is measured,
     * since its height is the page's caption type.
     */
    private groupLeast(element: HTMLElement): Size {
        const band = element.querySelector<HTMLElement>(".ui-graph__group-band")?.offsetHeight ?? 0;

        return { width: GroupLeastWidth, height: band + this.settings.gridSize + (element.offsetHeight - element.clientHeight) };
    }

    public beginGroupDrag(event: PointerEvent, groupId: string, scene: Point): Drag | null {
        const group = this.findGroup(groupId);

        if (group === undefined)
            return null;

        this.selection.select(groupId, adds(event));

        if (this.settings.readOnly || group.pinned === true)
            return null;

        const moving = new Map<string, Point>();

        for (const node of itemsInFrame(group, this.host.items(), id => this.host.nodeRect(id))) {
            if (node.pinned !== true)
                moving.set(node.id, { x: node.x, y: node.y });
        }

        return { kind: "group", startX: scene.x, startY: scene.y, moved: false, groupId, origin: { x: group.x, y: group.y }, moving };
    }

    // By its id at every step, as the nodes are: a document the server sends mid-drag replaces the objects, and the drag goes on
    // over the new ones.
    private findGroup(groupId: string): CanvasGroup | undefined {
        return this.host.groups().find(candidate => candidate.id === groupId);
    }

    public moveNodes(moving: ReadonlyMap<string, Point>, dx: number, dy: number): void {
        // Asked for once a move, not once a node: a layered kind builds its list afresh on every call.
        const items = this.itemsById();

        for (const [id, origin] of moving) {
            const node = items.get(id);

            if (node === undefined)
                continue;

            node.x = origin.x + dx;
            node.y = origin.y + dy;

            this.placeNode(id, node);
        }

        // The map follows a node as it goes, as it follows the view: a box left where the node was is a map of another sheet.
        this.host.drawEdges();
        this.host.drawMinimap();
    }

    public moveGroup(drag: Extract<Drag, { kind: "group" }>, scene: Point): void {
        const dx = scene.x - drag.startX;
        const dy = scene.y - drag.startY;
        const group = this.findGroup(drag.groupId);

        if (group !== undefined) {
            group.x = drag.origin.x + dx;
            group.y = drag.origin.y + dy;
        }

        this.moveNodes(drag.moving, dx, dy);
        this.host.drawGroups();
    }

    /** The corner followed: the width and height grow by how far the pointer went, down to the least the press worked out. */
    public resize(drag: Extract<Drag, { kind: "resize" }>, scene: Point): void {
        const width = Math.max(drag.least.width, drag.width + (scene.x - drag.startX));
        const height = Math.max(drag.least.height, drag.height + (scene.y - drag.startY));

        if (drag.of === "node")
            this.resizeNode(drag.id, width, height);
        else
            this.resizeGroup(drag.id, width, height);
    }

    /** Restores a node's or group's pre-drag dimensions and inline CSS properties when an in-flight resize is cancelled. */
    public cancelResize(drag: Extract<Drag, { kind: "resize" }>): void {
        if (drag.of === "group") {
            this.resizeGroup(drag.id, drag.priorWidth ?? drag.width, drag.priorHeight ?? drag.height);
            return;
        }

        const node = this.itemsById().get(drag.id);
        const element = this.host.nodeElements.get(drag.id);

        if (element !== undefined) {
            if (drag.inlineWidth.length > 0)
                element.style.setProperty("--ui-graph-node-w", drag.inlineWidth);
            else
                element.style.removeProperty("--ui-graph-node-w");

            if (drag.inlineHeight.length > 0)
                element.style.setProperty("--ui-graph-node-h", drag.inlineHeight);
            else
                element.style.removeProperty("--ui-graph-node-h");
        }

        if (node !== undefined) {
            node.width = drag.priorWidth;
            node.height = drag.priorHeight;
            this.host.kind?.().nodeResized?.(node.id);
        }

        this.host.drawEdges();
        this.host.drawMinimap();
    }

    /** The size asked for, then the size it actually came to: the kind's least width and the contents' height have the last word. */
    private resizeNode(nodeId: string, width: number, height: number): void {
        const node = this.itemsById().get(nodeId);
        const element = this.host.nodeElements.get(nodeId);

        if (node !== undefined && element !== undefined)
            this.resizeItem(node, element, width, height);
    }

    private resizeItem(node: CanvasItem, element: HTMLElement, width: number, height: number): void {
        element.style.setProperty("--ui-graph-node-w", String(Math.max(1, Math.round(width))));
        element.style.setProperty("--ui-graph-node-h", String(Math.max(1, Math.round(height))));

        node.width = element.offsetWidth;
        node.height = element.offsetHeight;

        this.host.kind?.().nodeResized?.(node.id);
        this.host.drawEdges();
        this.host.drawMinimap();
    }

    /** A frame resized moves nothing: what stands inside it is whatever its new edges take in (`itemsInFrame`). */
    private resizeGroup(groupId: string, width: number, height: number): void {
        const group = this.findGroup(groupId);

        if (group === undefined)
            return;

        group.width = Math.round(width);
        group.height = Math.round(height);

        this.host.drawGroups();
        this.host.drawMinimap();
    }

    public snapNodes(ids: Iterable<string>): void {
        // Read once: the grid size is a computed style, and a selection of many nodes would ask for it twice per node.
        const gridSize = this.settings.gridSize;
        const items = this.itemsById();
        const moving = new Set(ids);
        const runs = moving.size > 1 ? this.host.kind().levelRuns?.(moving) : undefined;

        if (runs === undefined) {
            for (const id of moving)
                this.snapSingleNode(id, items.get(id), moving, gridSize);

            return;
        }

        const handled = new Set<string>();

        for (const run of runs) {
            if (run.length <= 1) {
                for (const id of run) {
                    handled.add(id);
                    this.snapSingleNode(id, items.get(id), moving, gridSize);
                }

                continue;
            }

            let bestShift: number | null = null;

            for (const id of run) {
                const node = items.get(id);

                if (node === undefined)
                    continue;

                const target = this.levelTop(id, node.y, moving, gridSize);

                if (target !== null && (bestShift === null || Math.abs(target - node.y) < Math.abs(bestShift)))
                    bestShift = target - node.y;
            }

            if (bestShift === null) {
                const anchorId = run.find(id => items.has(id));

                if (anchorId !== undefined) {
                    const anchor = items.get(anchorId)!;

                    bestShift = this.snapPlace(anchorId, anchor, gridSize).y - anchor.y;
                }
            }

            const dy = bestShift ?? 0;

            for (const id of run) {
                handled.add(id);

                const node = items.get(id);

                if (node === undefined)
                    continue;

                const nextY = node.y + dy;

                node.x = this.snapPlace(id, node, gridSize).x;
                node.y = Math.abs(nextY - Math.round(nextY)) < 1e-6 ? Math.round(nextY) : nextY;

                this.placeNode(id, node, true);
            }
        }

        for (const id of moving) {
            if (!handled.has(id))
                this.snapSingleNode(id, items.get(id), moving, gridSize);
        }
    }

    private snapSingleNode(id: string, node: CanvasItem | undefined, moving: ReadonlySet<string>, gridSize: number): void {
        if (node === undefined)
            return;

        const place = this.snapPlace(id, node, gridSize);

        node.y = this.levelTop(id, node.y, moving, gridSize) ?? place.y;
        node.x = place.x;

        this.placeNode(id, node, true);
    }

    /**
     * The top nearest the drop at which one of the node's wires runs level, within half a grid step of it, else null: the kind's pins
     * stand at depths no grid step divides, so a level wire is off the grid, and the grid alone could never set it level again.
     */
    private levelTop(id: string, dropped: number, moving: ReadonlySet<string>, gridSize: number): number | null {
        let nearest: number | null = null;

        for (const top of this.host.kind().levelTops?.(id, moving) ?? []) {
            if (Math.abs(top - dropped) <= gridSize / 2 && (nearest === null || Math.abs(top - dropped) < Math.abs(nearest - dropped)))
                nearest = top;
        }

        return nearest;
    }

    /** Where the grid puts an item standing at a point: by its corner, or by the offset inside its box the kind aligns on the grid. */
    public snapPlace(id: string, point: Point, gridSize = this.settings.gridSize): Point {
        const element = id.length > 0 ? this.host.nodeElements.get(id) : undefined;
        const offset = element === undefined ? ZeroOffset : this.host.kind().snapOffset?.(id, element.offsetWidth, element.offsetHeight) ?? ZeroOffset;

        return { x: snap(point.x + offset.x, gridSize, true) - offset.x, y: snap(point.y + offset.y, gridSize, true) - offset.y };
    }

    /** Rounds a resized box to the grid step: a node's by `snapNodeSize`, a frame's to the nearest step its least still fits. */
    public snapSize(drag: Extract<Drag, { kind: "resize" }>): void {
        if (drag.of === "node") {
            this.snapNodeSize(drag.id);
            return;
        }

        const group = this.findGroup(drag.id);

        if (group === undefined)
            return;

        const gridSize = this.settings.gridSize;

        group.width = Math.max(stepUp(drag.least.width, gridSize), snap(group.width, gridSize, true));
        group.height = Math.max(stepUp(drag.least.height, gridSize), snap(group.height, gridSize, true));

        this.host.drawGroups();
    }

    /** Rounds a resized node's box to the grid step, growing to the next step where the kind's minimum width or content height won't fit. */
    private snapNodeSize(nodeId: string): void {
        const node = this.itemsById().get(nodeId);
        const element = this.host.nodeElements.get(nodeId);

        if (node === undefined || element === undefined)
            return;

        const gridSize = this.settings.gridSize;

        this.resizeItem(node, element, snap(element.offsetWidth, gridSize, true), snap(element.offsetHeight, gridSize, true));
        snapBox(element, gridSize);

        node.width = element.offsetWidth;
        node.height = element.offsetHeight;
    }

    public settleGroup(drag: Extract<Drag, { kind: "group" }>): void {
        const group = this.findGroup(drag.groupId);

        if (group !== undefined) {
            group.x = snap(group.x, this.settings.gridSize, true);
            group.y = snap(group.y, this.settings.gridSize, true);
        }

        this.snapNodes(drag.moving.keys());
        this.host.drawGroups();
    }

    private placeNode(id: string, node: CanvasItem, exact = false): void {
        const element = this.host.nodeElements.get(id);

        if (element === undefined)
            return;

        if (exact) {
            element.style.setProperty("--ui-graph-node-x", String(node.x));
            element.style.setProperty("--ui-graph-node-y", String(node.y));
            return;
        }

        const scale = (globalThis.devicePixelRatio || 1) * (this.host.zoom?.() || 1);
        const x = Number.isFinite(scale) && scale > 0 ? Math.round(node.x * scale) / scale : node.x;
        const y = Number.isFinite(scale) && scale > 0 ? Math.round(node.y * scale) / scale : node.y;

        element.style.setProperty("--ui-graph-node-x", String(x));
        element.style.setProperty("--ui-graph-node-y", String(y));
    }
}

/**
 * The items standing whole inside a group's frame as they are drawn now, pinned ones among them: what the group's drag carries (less
 * the pinned) and what its Disable turns. Membership is this geometry alone: a group keeps no list of its items.
 */
export function itemsInFrame<TItem extends CanvasItem>(group: CanvasGroup, items: readonly TItem[], nodeRect: (id: string) => Rect | null): TItem[] {
    const frame: Rect = { x: group.x, y: group.y, width: group.width, height: group.height };

    return items.filter(item => {
        const rect = nodeRect(item.id);

        return rect !== null && contains(frame, rect);
    });
}

/** A length rounded up to the grid's step, so a floor that falls between two steps takes the larger. */
function stepUp(length: number, gridSize: number): number {
    return gridSize > 0 ? Math.ceil(length / gridSize) * gridSize : length;
}

/** Rounds a node's box up to the grid so its far corner lands on the grid like its near one; the size is a floor the stylesheet can still grow. */
function snapBox(element: HTMLElement, gridSize: number): void {
    snapBoxes([element], gridSize);
}

/**
 * The same for many nodes, every box read before any is written so the page lays out once. A folded node keeps its head's own
 * height (grown to the next step, the head's line would stand off centre), its place and width still on the grid.
 */
export function snapBoxes(elements: Iterable<HTMLElement>, gridSize: number): void {
    if (gridSize <= 0)
        return;

    const sizes = [...elements].map(element => ({ element, width: element.offsetWidth, height: element.offsetHeight, folded: element.hasAttribute(CollapsedAttribute) }));

    for (const { element, width, height, folded } of sizes) {
        if (width <= 0 || height <= 0)
            continue;

        const wide = Math.ceil((width - 0.5) / gridSize) * gridSize;
        const tall = Math.ceil((height - 0.5) / gridSize) * gridSize;

        if (wide !== width)
            element.style.setProperty("--ui-graph-node-w", String(wide));

        if (tall !== height && !folded)
            element.style.setProperty("--ui-graph-node-h", String(tall));
    }
}
