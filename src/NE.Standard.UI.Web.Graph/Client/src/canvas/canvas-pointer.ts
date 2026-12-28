// Pointer, wheel, touch-pinch, drag, reroute, click, and double-click gestures on the canvas viewport.

import type { ComponentStates, WheelReading } from "ne-standard-ui";
import type { CanvasDocumentState } from "./canvas-document.ts";
import { doubleClickAim, EdgeAttribute, FoldAttribute, GroupAttribute, NodeAttribute, PinToggleAttribute, ReroutAttribute, ResizeAttribute, ResizingAttribute } from "./canvas-dom.ts";
import type { CanvasDrag } from "./canvas-drag.ts";
import type { CanvasKind, KindDrag } from "./canvas-kind.ts";
import type { CanvasMenus } from "./canvas-menus.ts";
import type { CanvasDocument, Point } from "./canvas-model.ts";
import type { CanvasRender } from "./canvas-render.ts";
import type { CanvasSelection } from "./canvas-selection.ts";
import { adds } from "./canvas-selection.ts";
import type { CanvasSettings } from "./canvas-settings.ts";
import type { CanvasView } from "./canvas-view.ts";
import type { View } from "./geometry.ts";
import { distanceToSegment, pressedInPlace, snap, WheelPagePixels, wheelZoom } from "./geometry.ts";
import { CanvasPinch } from "./pinch.ts";

/** On the root while the sheet is panned: the hand holds it. */
const PanningClass = "ui-graph--panning";

/** A node's own pin and fold marks, which the canvas answers rather than the node. */
const HeadMarkSelector = `[${PinToggleAttribute}], [${FoldAttribute}]`;

export type Drag =
    | { kind: "pan"; startX: number; startY: number; panX: number; panY: number }
    | { kind: "nodes"; nodeId: string; startX: number; startY: number; moved: boolean; moving: Map<string, Point> }
    | { kind: "group"; startX: number; startY: number; moved: boolean; groupId: string; origin: Point; moving: Map<string, Point> }
    | { kind: "marquee"; startX: number; startY: number }
    | { kind: "reroute"; startX: number; startY: number; moved: boolean; edge: string; index: number; origin: Point }
    | { kind: "resize"; of: "node" | "group"; id: string; grip: HTMLElement; startX: number; startY: number; moved: boolean; width: number; height: number; priorWidth: number | null | undefined; priorHeight: number | null | undefined; inlineWidth: string; inlineHeight: string; least: { readonly width: number; readonly height: number } }
    | { kind: "map" }
    | KindDrag;

export type CanvasPointerHost = {
    readonly root: HTMLElement;
    readonly viewport: HTMLElement;
    readonly states: ComponentStates;
    readonly wheelReading: WheelReading;
    readonly nodeElements: ReadonlyMap<string, HTMLElement>;
    readonly settings: CanvasSettings;
    readonly documentState: CanvasDocumentState<CanvasDocument>;
    readonly selection: CanvasSelection;
    readonly view: CanvasView;
    readonly dragging: CanvasDrag;
    readonly menus: CanvasMenus;
    readonly render: CanvasRender;
    kind(): CanvasKind;
    isPanel(target: Element): boolean;
    renameNode(id: string): void;
};

export class CanvasPointer {
    private readonly host: CanvasPointerHost;
    private drag: Drag | null = null;
    private pendingPinch: View | null = null;
    private pendingMove: PointerEvent | null = null;
    private moveFrame: number | null = null;
    private readonly pinch = new CanvasPinch();
    private pointerX = 0;
    private pointerY = 0;

    public constructor(host: CanvasPointerHost) {
        this.host = host;
    }

    public pointerScene(): Point {
        return { x: this.pointerX, y: this.pointerY };
    }

    public isDragging(): boolean {
        return this.drag !== null;
    }

    public isMovingNode(id: string): boolean {
        if (this.drag === null || !("moved" in this.drag) || !this.drag.moved)
            return false;

        if (this.drag.kind === "nodes" || this.drag.kind === "group")
            return this.drag.moving.has(id);

        return this.drag.kind === "resize" && this.drag.of === "node" && this.drag.id === id;
    }

    public cancelKindDrag(): void {
        if (this.drag?.kind === "kind") {
            this.drag.cancel?.();
            this.endDrag();
        }
    }

    public cancelEditDrag(includeNavigationDrags = false): void {
        const drag = this.drag;

        if (drag === null)
            return;

        this.cancelPendingMove();

        switch (drag.kind) {
            case "kind":
                drag.cancel?.();
                this.endDrag();
                return;

            case "nodes":
                if (drag.moved)
                    this.host.dragging.moveNodes(drag.moving, 0, 0);
                this.endDrag();
                return;

            case "group":
                if (drag.moved)
                    this.host.dragging.moveGroup(drag, { x: drag.startX, y: drag.startY });
                this.endDrag();
                return;

            case "resize":
                if (drag.moved)
                    this.host.dragging.cancelResize(drag);
                this.endDrag();
                return;

            case "reroute":
                if (drag.moved)
                    this.updateReroute(drag, drag.origin);
                this.endDrag();
                return;

            case "pan":
            case "marquee":
            case "map":
                if (includeNavigationDrags)
                    this.endDrag();
                return;
        }
    }

    public cancelPendingMove(): void {
        this.pendingPinch = null;
        this.pendingMove = null;

        if (this.moveFrame !== null) {
            if (typeof cancelAnimationFrame === "function")
                cancelAnimationFrame(this.moveFrame);

            this.moveFrame = null;
        }
    }

    private endDrag(): void {
        this.cancelPendingMove();

        const drag = this.drag;

        this.drag = null;

        if (drag?.kind === "kind")
            drag.end();

        if (drag?.kind === "resize")
            drag.grip.removeAttribute(ResizingAttribute);

        this.host.root.classList.remove(PanningClass);
        this.host.selection.hideMarquee();
        this.host.render.clearPending();

        if (!this.pinch.pinching)
            this.host.view.endGesture();
    }

    private updateReroute(drag: Extract<Drag, { kind: "reroute" }>, scene: Point): void {
        const edge = this.host.kind().edges().find(candidate => candidate.id === drag.edge);

        if (edge !== undefined && edge.points[drag.index] !== undefined) {
            edge.points[drag.index] = { x: scene.x, y: scene.y };
            this.host.render.drawEdges();
        }
    }

    public wheel(event: WheelEvent): void {
        if (this.host.states.isInert(this.host.root))
            return;

        // A panel over the sheet scrolls its own lines, and an editor its own list: a wheel over either is not a zoom of the sheet.
        if (event.target instanceof Element && (this.host.isPanel(event.target) || this.host.kind().isEditor(event.target)))
            return;

        event.preventDefault();

        const factor = wheelZoom(this.host.wheelReading.pixels(event, WheelPagePixels), this.host.wheelReading.notch);

        if (factor === 1)
            return;

        const at = this.host.view.toViewport(event);

        this.host.view.zoomBy(factor, at.x, at.y);
    }

    public pointerDown(event: PointerEvent): void {
        const { root, viewport, states, settings, selection, view, dragging, menus, render } = this.host;
        const kind = this.host.kind();

        if (states.isInert(root))
            return;

        if (event.button === 2) {
            // Where the menu opens is where what it adds goes — a reroute on a wire.
            const at = view.toViewport(event);
            const scene = view.toScene(at.x, at.y);

            this.pointerX = scene.x;
            this.pointerY = scene.y;
            menus.prepareMenus(event.target);
            return;
        }

        if (event.button !== 0 || !(event.target instanceof Element))
            return;

        // An editor's own pointer work is its: the canvas does not drag what the viewer is typing into, nor a select's open list.
        if (isControl(event.target) || kind.isEditor(event.target))
            return;

        // A panel stands over the canvas and is not the sheet: a press there selects a line's text, pans nothing.
        if (this.host.isPanel(event.target))
            return;

        // The map before anything else: it stands over the canvas, and a press on it is a press on the sheet somewhere else.
        if (event.target.closest("[data-ui-graph-map]") !== null) {
            this.drag = { kind: "map" };
            view.beginGesture();
            viewport.setPointerCapture(event.pointerId);
            view.minimapPan(event);

            return;
        }

        // A second finger on the sheet: what the first began is let go, and the two pinch; a third while pinching starts no single-pointer drag.
        if (event.pointerType === "touch") {
            this.flushPendingMove();

            if (this.pinch.down(event.pointerId, view.toViewport(event), { zoom: view.zoom, panX: view.panX, panY: view.panY })) {
                event.preventDefault();
                this.pointerCancel();
                view.beginGesture();
                viewport.setPointerCapture(event.pointerId);
                return;
            }

            if (this.pinch.pinching) {
                event.preventDefault();
                return;
            }
        }

        const at = view.toViewport(event);
        const scene = view.toScene(at.x, at.y);

        this.pointerX = scene.x;
        this.pointerY = scene.y;

        // Refusing the browser's own drag (a selection, a dragged-out picture) also refuses the focus it would bring, so the canvas
        // takes the keyboard itself — Delete and Ctrl+S are its own.
        event.preventDefault();
        viewport.focus({ preventScroll: true });

        // This runs on the press, not the click, because an item's press captures the pointer to the viewport — a click listener
        // here would never see the head's own controls.
        const mark = event.target.closest(HeadMarkSelector);

        if (mark !== null) {
            this.pressMark(mark, false);
            return;
        }

        const own = kind.pointerDown(event, event.target);

        if (own !== false) {
            if (own !== true)
                this.beginDrag(own, event.pointerId);

            return;
        }

        const reroute = event.target.closest<SVGElement>(`[${ReroutAttribute}]`);

        if (reroute !== null && !settings.readOnly) {
            const edgeId = reroute.getAttribute(ReroutAttribute)!;
            const index = Number(reroute.getAttribute("data-ui-graph-reroute-index"));
            const point = kind.edges().find(candidate => candidate.id === edgeId)?.points[index];

            this.beginDrag({ kind: "reroute", startX: scene.x, startY: scene.y, moved: false, edge: edgeId, index, origin: point === undefined ? { x: scene.x, y: scene.y } : { x: point.x, y: point.y } }, event.pointerId);
            return;
        }

        const grip = event.target.closest<HTMLElement>(`[${ResizeAttribute}]`);
        const nodeElement = event.target.closest<HTMLElement>(`[${NodeAttribute}]`);

        if (nodeElement !== null) {
            if (grip !== null && !settings.readOnly) {
                this.beginDrag(dragging.beginResize(nodeElement, grip, scene), event.pointerId);
            }
            else {
                const drag = dragging.beginNodeDrag(event, nodeElement.getAttribute(NodeAttribute)!, scene);

                if (drag !== null)
                    this.beginDrag(drag, event.pointerId);
            }

            return;
        }

        const groupElement = event.target.closest<HTMLElement>(`[${GroupAttribute}]`);

        // A frame's corner sizes it and its band moves it; the rest of its inside is the sheet, which pans or draws a band.
        if (groupElement !== null && grip !== null && !settings.readOnly) {
            this.beginDrag(dragging.beginResize(groupElement, grip, scene), event.pointerId);
            return;
        }

        if (groupElement !== null && event.target.closest(".ui-graph__group-band") !== null) {
            const drag = dragging.beginGroupDrag(event, groupElement.getAttribute(GroupAttribute)!, scene);

            if (drag !== null)
                this.beginDrag(drag, event.pointerId);

            return;
        }

        // A drag begins: nothing stands out while the sheet is being worked on.
        render.setFocusItem(null);
        render.setHoveredEdge(null);

        // The background: a held Ctrl (Cmd) draws a band, everything else pans.
        if (adds(event)) {
            selection.beginMarquee();
            this.beginDrag({ kind: "marquee", startX: scene.x, startY: scene.y }, event.pointerId);
        }
        else {
            selection.clearSelection();
            root.classList.add(PanningClass);
            this.beginDrag({ kind: "pan", startX: at.x, startY: at.y, panX: view.panX, panY: view.panY }, event.pointerId);
        }
    }

    private flushPendingMove(): void {
        const pinch = this.pendingPinch;
        const pending = this.pendingMove;

        this.cancelPendingMove();

        if (pinch !== null)
            this.host.view.pinchTo(pinch);

        if (pending !== null)
            this.applyDragMove(pending);
    }

    private applyDragMove(event: PointerEvent): void {
        const { root, viewport, states, selection, view, dragging } = this.host;

        if (states.isInert(root)) {
            this.cancelEditDrag(true);
            return;
        }

        const drag = this.drag;

        if (drag === null)
            return;

        const at = view.toViewport(event);
        const scene = view.toScene(at.x, at.y);

        this.pointerX = scene.x;
        this.pointerY = scene.y;

        switch (drag.kind) {
            case "map":
                view.minimapPan(event);
                break;

            case "pan":
                view.dragPan({ x: drag.panX, y: drag.panY }, at.x - drag.startX, at.y - drag.startY);
                break;

            // Nothing snaps to the grid while the pointer is down (it would read as a stutter), and a press within click slop
            // leaves the item untouched so selecting an off-grid Sugiyama node never shifts or records it; `settleDrag` grids once moved.
            case "nodes":
            case "group":
            case "resize":
            case "reroute":
                if (!drag.moved && pressedInPlace({ x: drag.startX, y: drag.startY }, scene, view.zoom))
                    break;

                drag.moved = true;

                if (drag.kind === "nodes")
                    dragging.moveNodes(drag.moving, scene.x - drag.startX, scene.y - drag.startY);
                else if (drag.kind === "group")
                    dragging.moveGroup(drag, scene);
                else if (drag.kind === "resize")
                    dragging.resize(drag, scene);
                else
                    this.updateReroute(drag, scene);

                viewport.dispatchEvent(new Event("scroll"));
                break;

            case "marquee":
                selection.drawMarquee(drag.startX, drag.startY, scene.x, scene.y);
                break;

            case "kind":
                drag.move(scene, event);
                break;
        }
    }

    /**
     * The browser took the pointer mid-drag (a touch turned scroll, a window lost focus): what moved stays and is recorded as a
     * drop, and a kind's own drag puts back what it took out.
     */
    private pointerCancel(): void {
        this.flushPendingMove();

        const drag = this.drag;

        if (drag === null)
            return;

        if (drag.kind === "kind")
            drag.cancel?.();

        this.endDrag();
        this.recordMoved(drag);
    }

    /** A move, a group's move, a reroute or a resize that left its press, settled on the grid and made a step to undo. */
    private recordMoved(drag: Drag): void {
        if ((drag.kind === "nodes" || drag.kind === "group" || drag.kind === "reroute" || drag.kind === "resize") && drag.moved) {
            this.settleDrag(drag);
            this.host.documentState.edited(false);
        }
    }

    /** Where a drag leaves what it moved: the grid takes hold as the pointer lets go, never while the hand is still moving. */
    private settleDrag(drag: Drag): void {
        if (!this.host.settings.snapping)
            return;

        switch (drag.kind) {
            case "nodes":
                this.host.dragging.snapNodes(drag.moving.keys());
                break;

            case "group":
                this.host.dragging.settleGroup(drag);
                break;

            case "reroute":
                this.settleReroute(drag);
                break;

            case "resize":
                this.host.dragging.snapSize(drag);
                this.host.view.drawMinimap();
                break;

            default:
                return;
        }

        this.host.render.drawEdges();
    }

    private settleReroute(drag: Extract<Drag, { kind: "reroute" }>): void {
        const point = this.host.kind().edges().find(candidate => candidate.id === drag.edge)?.points[drag.index];

        if (point !== undefined) {
            point.x = snap(point.x, this.host.settings.gridSize, true);
            point.y = snap(point.y, this.host.settings.gridSize, true);
        }
    }

    /** A node's pin or fold mark pressed — by the pointer, or by the keyboard, whose focus goes on to the mark the node is drawn anew with. */
    private pressMark(mark: Element, keyboard: boolean): void {
        const nodeId = mark.closest<HTMLElement>(`[${NodeAttribute}]`)?.getAttribute(NodeAttribute);
        const pins = mark.hasAttribute(PinToggleAttribute);

        if (pins)
            this.togglePinned(nodeId);
        else
            this.toggleCollapsed(nodeId);

        if (keyboard && nodeId !== null && nodeId !== undefined)
            this.host.nodeElements.get(nodeId)?.querySelector<HTMLElement>(`[${pins ? PinToggleAttribute : FoldAttribute}]`)?.focus({ preventScroll: true });
    }

    /** A pinned item stays where it is: a drag of the selection around it, an arrange and a group's move all go past it. */
    private togglePinned(nodeId: string | null | undefined): void {
        const node = this.host.kind().items().find(candidate => candidate.id === nodeId);

        if (node === undefined || this.host.settings.readOnly)
            return;

        node.pinned = node.pinned !== true;
        this.host.documentState.edited();
    }

    /** Folded, an item is its head: the body goes and its parts gather on the head's edges, where their edges converge. */
    private toggleCollapsed(nodeId: string | null | undefined): void {
        const node = this.host.kind().items().find(candidate => candidate.id === nodeId);

        if (node === undefined || this.host.settings.readOnly)
            return;

        node.collapsed = node.collapsed !== true;
        this.host.documentState.edited();
    }

    private beginDrag(drag: Drag, pointerId: number): void {
        this.drag = drag;
        this.host.view.beginGesture();
        this.host.viewport.setPointerCapture(pointerId);
    }

    public pointerMove(event: PointerEvent): void {
        if (event.pointerType === "touch") {
            const pinched = this.pinch.move(event.pointerId, this.host.view.toViewport(event), this.host.settings.minZoom, this.host.settings.maxZoom);

            if (pinched !== null) {
                if (typeof requestAnimationFrame !== "function") {
                    this.host.view.pinchTo(pinched);
                    return;
                }

                this.pendingPinch = pinched;
                this.scheduleMoveFrame();
                return;
            }

            if (this.pinch.pinching)
                return;
        }

        const drag = this.drag;

        if (drag === null) {
            this.hover(event);
            return;
        }

        if (typeof requestAnimationFrame !== "function") {
            this.applyDragMove(event);
            return;
        }

        this.pendingMove = event;
        this.scheduleMoveFrame();
    }

    private scheduleMoveFrame(): void {
        if (this.moveFrame !== null)
            return;

        this.moveFrame = requestAnimationFrame(() => {
            this.moveFrame = null;
            const pinch = this.pendingPinch;
            const pending = this.pendingMove;

            this.pendingPinch = null;
            this.pendingMove = null;

            if (pinch !== null)
                this.host.view.pinchTo(pinch);

            if (pending !== null)
                this.applyDragMove(pending);
        });
    }

    /** What the pointer rests on, told to the render where the canvas asks for it: the item's line stands out, every other steps back. */
    private hover(event: PointerEvent): void {
        const target = event.target instanceof Element ? event.target : null;
        const node = this.host.settings.highlightOnHover ? target?.closest<HTMLElement>(`[${NodeAttribute}]`) ?? null : null;
        const label = target?.closest<HTMLElement>(`.ui-graph__edge-label[${EdgeAttribute}]`) ?? null;

        this.host.render.setFocusItem(node?.getAttribute(NodeAttribute) ?? null);
        this.host.render.setHoveredEdge(label?.getAttribute(EdgeAttribute) ?? null);
    }

    public pointerUp(event: PointerEvent): void {
        if (this.liftFinger(event))
            return;

        this.flushPendingMove();

        const drag = this.drag;

        if (drag === null)
            return;

        // Ended whatever the kind's drop does: one that throws must not leave the canvas believing the pointer is still down.
        try {
            if (drag.kind === "kind")
                drag.finish(event);
        }
        finally {
            this.endDrag();
        }

        this.recordMoved(drag);

        // A node let go where the mouse pressed it is clicked: the press captured the pointer, so the browser's click names the
        // viewport. A finger's tap is clicked on what it tapped, and `click` hears it.
        if (drag.kind === "nodes" && !drag.moved && event.pointerType !== "touch")
            this.raiseNodeClick(drag.nodeId);
    }

    /** A finger off the sheet: true where it ended a pinch, the finger left down panning on from where it stands. */
    private liftFinger(event: PointerEvent): boolean {
        if (event.pointerType !== "touch")
            return false;

        const { ended, left } = this.pinch.up(event.pointerId);

        if (!ended)
            return false;

        this.flushPendingMove();

        if (left !== null) {
            this.drag = { kind: "pan", startX: left.x, startY: left.y, panX: this.host.view.panX, panY: this.host.view.panY };
            this.host.root.classList.add(PanningClass);
        }
        else {
            this.host.view.endGesture();
        }

        return true;
    }

    /** An item's click reaches the server with the item's id as the command's key. */
    private raiseNodeClick(nodeId: string): void {
        this.host.root.dispatchEvent(new CustomEvent("node-click", { bubbles: true, detail: { nodeId } }));
    }

    public fingerTaken(event: PointerEvent): void {
        if (!this.liftFinger(event))
            this.pointerCancel();
    }

    public click(event: MouseEvent): void {
        if (!(event.target instanceof Element) || this.host.states.isInert(this.host.root))
            return;

        // A head mark answered the pointer on its press; a click no pointer counted is the keyboard's Enter or Space. Neither is the node's.
        const mark = event.target.closest(HeadMarkSelector);

        if (mark !== null) {
            if (event.detail === 0)
                this.pressMark(mark, true);

            return;
        }

        const edge = event.target.closest<SVGElement>(`[${EdgeAttribute}]`);

        if (edge !== null) {
            this.host.selection.toggleEdge(edge.getAttribute(EdgeAttribute)!, adds(event));
            this.host.render.drawEdges();
            return;
        }

        // A click in an editor is the editor's; an item's own click is its head, its body and its labels.
        const node = event.target.closest<HTMLElement>(`[${NodeAttribute}]`);

        if (node !== null && !isControl(event.target) && !this.host.kind().isEditor(event.target))
            this.raiseNodeClick(node.getAttribute(NodeAttribute)!);
    }

    public doubleClick(event: MouseEvent): void {
        if (this.host.settings.readOnly || this.host.states.isInert(this.host.root) || !(event.target instanceof Element))
            return;

        // A press on an item captures the pointer to the viewport, which the browser then names the double click's target: what was
        // double-clicked is what stands under the pointer.
        const target = this.host.viewport.ownerDocument.elementFromPoint(event.clientX, event.clientY) ?? event.target;
        const aim = doubleClickAim(target, element => this.host.isPanel(element));

        if (aim === null)
            return;

        switch (aim.to) {
            case "reroute": {
                const at = this.host.view.toViewport(event);

                this.addReroute(aim.id, this.host.view.toScene(at.x, at.y));
                break;
            }
            case "rename":
                this.host.renameNode(aim.id);
                break;
            case "sheet":
                this.host.kind().backgroundDoubleClick();
                break;
        }
    }

    /** A reroute point goes in where it was dropped, between the two it lies nearest. */
    private addReroute(edgeId: string, at: Point): void {
        const kind = this.host.kind();
        const edge = kind.edges().find(candidate => candidate.id === edgeId);
        const ends = edge === undefined ? null : kind.edgeEnds(edge);

        if (edge === undefined || ends === null)
            return;

        const stops = [ends.from, ...edge.points, ends.to];
        let best = 0;
        let closest = Number.POSITIVE_INFINITY;

        for (let index = 1; index < stops.length; index++) {
            const distance = distanceToSegment(at, stops[index - 1], stops[index]);

            if (distance < closest) {
                closest = distance;
                best = index - 1;
            }
        }

        edge.points.splice(best, 0, { x: snap(at.x, this.host.settings.gridSize, this.host.settings.snapping), y: snap(at.y, this.host.settings.gridSize, this.host.settings.snapping) });
        this.host.documentState.edited(false);
    }
}

/** A control of its own under the press — a field, a button — other than an item's own pin and fold marks, which the canvas answers. */
function isControl(target: Element): boolean {
    const control = target.closest("input, textarea, select, button");

    return control !== null && !control.matches(`[${PinToggleAttribute}], [${FoldAttribute}]`);
}
