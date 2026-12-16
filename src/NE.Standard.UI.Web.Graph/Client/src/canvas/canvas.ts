// Every canvas on the page — viewport, items, groups, edges and the gestures that edit them; nothing reaches the server until a save.
// `Canvas` holds the state its concerns (`CanvasView`, `CanvasDrag`, …) share; a `CanvasKind` owns what an item looks like and does.

import type { ComponentStates, EffectContext, PluginEngineContext, WheelReading } from "ne-standard-ui";
import type { CanvasDocument, CanvasItem, Point } from "./canvas-model.ts";
import type { CanvasKind, CanvasKindDefinition, KindDrag } from "./canvas-kind.ts";
import { chromeButtonSelector, doubleClickAim, EdgeAttribute, FoldAttribute, GroupAttribute, KindAttribute, MenuPanelAttribute, MinimapAttribute, NodeAttribute, passRootFocusToSheet, PinToggleAttribute, ReroutAttribute, ResizeAttribute, ResizingAttribute, RootSelector } from "./canvas-dom.ts";
import { CanvasDocumentState } from "./canvas-document.ts";
import { CanvasDrag } from "./canvas-drag.ts";
import { CanvasMenus, CommandPrefix } from "./canvas-menus.ts";
import { CanvasRender } from "./canvas-render.ts";
import { CanvasSelection, adds } from "./canvas-selection.ts";
import { CatalogAttribute, MaxImageSizeAttribute, PinChoicesAttribute } from "../nodes/nodes-kind.ts";
import { CanvasSettings, DirectionAttribute, EdgeShapeAttribute, EditStructureAttribute, ModeAttribute, NodeShapeAttribute, SnapAttribute } from "./canvas-settings.ts";
import { CanvasView } from "./canvas-view.ts";
import { CanvasPinch } from "./pinch.ts";
import type { View } from "./geometry.ts";
import { distanceToSegment, pressedInPlace, snap, WheelPagePixels, wheelZoom } from "./geometry.ts";

/** On the root while the sheet is panned: the hand holds it. */
const PanningClass = "ui-graph--panning";

/** A node's own pin and fold marks, which the canvas answers rather than the node. */
const HeadMarkSelector = `[${PinToggleAttribute}], [${FoldAttribute}]`;

/** The kind a document patched from the server arrives under, and the kind its value is read back by. */
export const DocumentValueKind = "graph-document";

/** The effect kind a command's request to commit the document travels under. */
export const SaveEffectKind = "graph.save-document";

/** Every canvas under the runtime's root: one `Canvas` per `.ui-graph`, drawn by the kind its root names and addressed by the effects. */
export class GraphEngine {
    private readonly context: PluginEngineContext;
    private readonly kinds = new Map<string, CanvasKindDefinition<CanvasDocument>>();
    private readonly canvases = new WeakMap<HTMLElement, Canvas>();
    // Every live canvas, so one whose root left the page can let its watches go; a WeakMap alone cannot be walked.
    private readonly live = new Set<Canvas>();
    private readonly cleanups: (() => void)[] = [];

    public constructor(context: PluginEngineContext, kinds: readonly CanvasKindDefinition<CanvasDocument>[]) {
        this.context = context;

        for (const kind of kinds)
            this.kinds.set(kind.name, kind);

        this.attach(context.root.querySelectorAll<HTMLElement>(RootSelector));

        // Two observers, not one: a childList watch that also redrew would feed itself; this one only takes up a canvas that just arrived.
        const attachObserver = context.observeComponents(context.root, RootSelector, { childList: true, removed: () => this.prune() }, roots => this.attach(roots));

        // The settings, which only the server writes: none of them is an attribute the engine itself touches.
        const settingsObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [EdgeShapeAttribute, SnapAttribute, MinimapAttribute, DirectionAttribute, NodeShapeAttribute, EditStructureAttribute, ModeAttribute] }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.draw();
        });

        const catalogObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [CatalogAttribute] }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.catalogChanged();
        });

        const pinChoicesObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [PinChoicesAttribute, MaxImageSizeAttribute] }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.nodeAttributesChanged();
        });

        // The read-only mark is the family's class on the root, which the engine toggles classes beside: only a change of it redraws.
        const readOnlyObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: ["class"], relevant: mutation => mutation.target instanceof Element && mutation.target.matches(RootSelector) }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.readOnlyMoved();
        });

        // Disabled or loading, a canvas's parts are inert: a picker left open would stand modal over a page nothing in it answers.
        const inertObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: ["aria-disabled", "aria-busy"] }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.refuseEdits();
        });

        // What a canvas draws itself — a node's marks, a group's word, a kind's panel — is drawn again in the page's new words.
        const stopStrings = context.strings.onChange(() => {
            for (const canvas of this.live) {
                if (canvas.connected)
                    canvas.wordsChanged();
            }
        });

        // A document the server pushed replaces what is on the canvas; the viewer's own edit came through the engine already.
        const stopPatch = context.propertyPatchEngine.addValueChangeHandler(change => {
            if (change.local || change.propertyName !== "Value")
                return;

            for (const component of change.components)
                this.ensureAttached(component)?.load(change.value);
        });

        this.cleanups.push(
            () => attachObserver?.disconnect(),
            () => settingsObserver?.disconnect(),
            () => catalogObserver?.disconnect(),
            () => pinChoicesObserver?.disconnect(),
            () => readOnlyObserver?.disconnect(),
            () => inertObserver?.disconnect(),
            () => {
                if (typeof stopStrings === "function")
                    stopStrings();
            },
            () => {
                if (typeof stopPatch === "function")
                    stopPatch();
            }
        );
    }

    private attach(roots: Iterable<HTMLElement>): void {
        this.prune();

        for (const root of roots) {
            const kind = this.kinds.get(root.getAttribute(KindAttribute) ?? "");
            const known = this.canvases.get(root);

            // A root back on the page keeps the canvas it had: its listeners are still on it, so a second canvas would answer twice.
            if (known !== undefined && !this.live.has(known)) {
                known.revive();
                this.live.add(known);
            }
            else if (kind !== undefined && known === undefined) {
                const canvas = new Canvas(root, this.context, kind);

                this.canvases.set(root, canvas);
                this.live.add(canvas);
            }
        }
    }

    /** Disposes every observer, subscription and live canvas when the engine is disposed. */
    public dispose(): void {
        for (const cleanup of this.cleanups)
            cleanup();

        this.cleanups.length = 0;

        for (const canvas of [...this.live]) {
            this.live.delete(canvas);
            canvas.dispose();
        }
    }

    /** A canvas whose root left the page is disposed: its size watches would otherwise keep the whole canvas alive. */
    private prune(): void {
        for (const canvas of this.live) {
            if (!canvas.connected) {
                this.live.delete(canvas);
                canvas.dispose();
            }
        }
    }

    /** The kind drawing the canvas an effect is addressed to, when it is the kind the effect is for. */
    public kindOf<TKind extends CanvasKind>(component: Element, type: abstract new (...args: never[]) => TKind): TKind | null {
        const kind = this.ensureAttached(component)?.kind;

        return kind instanceof type ? kind : null;
    }

    /** What became of the command a save raised: it is clean only once the server has taken it. */
    public saveCompleted(component: Element, success: boolean, id: number | undefined, reason: string, dispatched = true): void {
        const canvas = this.ensureAttached(component);

        if (canvas === undefined)
            return;

        if (!dispatched && success) {
            canvas.documentState.settleFromValue(id, reason);
            return;
        }

        canvas.documentState.saveCompleted(success, id);
        canvas.kind.saveCompleted?.(success, reason);
    }

    /** The save effect: a command asking the canvas to commit what the viewer is looking at, under a reason it names. */
    public requestSave(component: Element, reason: string): void {
        this.ensureAttached(component)?.documentState.requestSave(reason);
    }

    private ensureAttached(component: Element): Canvas | undefined {
        if (!(component instanceof HTMLElement))
            return undefined;

        const existing = this.canvases.get(component);

        if (existing !== undefined || !component.isConnected || !component.matches(RootSelector))
            return existing;

        this.attach([component]);

        return this.canvases.get(component);
    }
}

/** The canvas an effect is addressed to: a component id travels as the number or as the record that holds it. */
export function findCanvas(context: EffectContext, effect: { target?: { id?: unknown; dynamicParameters?: readonly unknown[] } }): Element | null {
    const target = effect.target;

    if (target?.id === undefined)
        return null;

    const id = typeof target.id === "number" ? target.id : Number((target.id as { value?: unknown }).value);

    return Number.isNaN(id) ? null : context.dom.findComponent(id, target.dynamicParameters ?? []);
}

export type Drag =
    | { kind: "pan"; startX: number; startY: number; panX: number; panY: number }
    | { kind: "nodes"; nodeId: string; startX: number; startY: number; moved: boolean; moving: Map<string, Point> }
    | { kind: "group"; startX: number; startY: number; moved: boolean; groupId: string; origin: Point; moving: Map<string, Point> }
    | { kind: "marquee"; startX: number; startY: number }
    | { kind: "reroute"; startX: number; startY: number; moved: boolean; edge: string; index: number }
    | { kind: "resize"; of: "node" | "group"; id: string; grip: HTMLElement; startX: number; startY: number; moved: boolean; width: number; height: number; least: { readonly width: number; readonly height: number } }
    | { kind: "map" }
    | KindDrag;

class Canvas {
    private readonly root: HTMLElement;
    private readonly context: PluginEngineContext;
    private readonly states: ComponentStates;
    private readonly wheelReading: WheelReading;
    private readonly viewport: HTMLElement;
    private readonly scene: HTMLElement;
    private readonly groupLayer: HTMLElement;
    private readonly nodeElements = new Map<string, HTMLElement>();

    private readonly settings: CanvasSettings;
    public readonly documentState: CanvasDocumentState<CanvasDocument>;
    private readonly definition: CanvasKindDefinition<CanvasDocument>;
    private readonly selection: CanvasSelection;
    private readonly view: CanvasView;
    private readonly dragging: CanvasDrag;
    private readonly menus: CanvasMenus;
    private readonly render: CanvasRender;
    public readonly kind: CanvasKind;

    private drag: Drag | null = null;
    private pendingPinch: View | null = null;
    private pendingMove: PointerEvent | null = null;
    private moveFrame: number | null = null;
    private readonly pinch = new CanvasPinch();
    private pointerX = 0;
    private pointerY = 0;
    // Whether the sheet was last drawn read-only, so a class the engine toggles on the root beside the mark redraws nothing.
    private drawnReadOnly: boolean;
    private lastPinChoices: string | null;
    private lastMaxImageSize: string | null;
    // The field a switch of the words waits on to be let go: the element, since one a redraw replaced never says it lost the focus.
    private wordsWaitingOn: Element | null = null;
    private readonly cleanups: (() => void)[] = [];

    public constructor(root: HTMLElement, context: PluginEngineContext, definition: CanvasKindDefinition<CanvasDocument>) {
        this.root = root;
        this.context = context;
        this.states = context.states;
        this.wheelReading = context.wheel;
        this.definition = definition;
        this.viewport = root.querySelector<HTMLElement>(".ui-graph__viewport")!;
        this.groupLayer = root.querySelector<HTMLElement>(".ui-graph__groups")!;
        this.scene = root.querySelector<HTMLElement>(".ui-graph__scene")!;

        const scene = this.scene;
        const nodeLayer = root.querySelector<HTMLElement>(".ui-graph__nodes")!;
        const edgeLayer = root.querySelector<SVGSVGElement>(".ui-graph__edges")!;
        const labelLayer = root.querySelector<HTMLElement>(".ui-graph__labels")!;
        const valueElement = root.querySelector<HTMLElement>(".ui-graph__value")!;

        // Every concern reaches the kind through here, lazily: the kind is made last, once everything it is lent stands.
        const host = {
            nodeElements: this.nodeElements,
            kind: () => this.kind,
            zoom: () => this.view.zoom,
            items: () => this.kind.items(),
            groups: () => this.documentState.document.groups,
            itemColor: (item: CanvasItem) => this.kind.itemColor(item),
            nodeRect: (id: string) => this.render.nodeRect(id),
            nodeExtent: (id: string) => this.render.nodeExtent(id),
            pointerScene: () => ({ x: this.pointerX, y: this.pointerY }),
            snapPlace: (id: string, point: Point) => (this.settings.snapping ? this.dragging.snapPlace(id, point) : point),
            drawEdges: () => this.render.drawEdges(),
            drawGroups: () => this.render.drawGroups(),
            drawMinimap: () => this.view.drawMinimap(),
            deleteSelection: () => this.deleteSelection(),
            duplicate: (itemIds: ReadonlySet<string>) => this.duplicate(itemIds),
            // While something stands chosen the sheet's Escape is its own, letting go of it: a dialog or a drawer around the canvas stays.
            chosenChanged: (any: boolean) => this.viewport.toggleAttribute(context.names.ownsKeys, any)
        };

        this.settings = new CanvasSettings(root, context.names.readOnlyClass, context.store);
        this.drawnReadOnly = this.settings.readOnly;
        this.lastPinChoices = root.getAttribute(PinChoicesAttribute);
        this.lastMaxImageSize = root.getAttribute(MaxImageSizeAttribute);
        this.documentState = new CanvasDocumentState(root, valueElement, this.settings, value => definition.readDocument(value), {
            clearSelectionSets: () => this.selection.clearSets(),
            redraw: () => this.render.draw(),
            redrawEdges: () => this.render.drawEdges(),
            saveSettled: (success, reason) => this.kind?.saveCompleted?.(success, reason)
        }, context.values);
        this.selection = new CanvasSelection(root, this.nodeElements, this.groupLayer, host);
        this.view = new CanvasView(root, this.settings, context, host);
        this.dragging = new CanvasDrag(this.selection, host, this.settings);
        this.menus = new CanvasMenus(root, context, this.documentState, this.selection, this.view, this.settings, host, this.groupLayer);
        this.render = new CanvasRender(context, scene, nodeLayer, this.groupLayer, edgeLayer, labelLayer, this.nodeElements, this.documentState, this.selection, this.settings, this.view, () => this.kind);
        this.kind = definition.create({
            root,
            context,
            scene,
            nodeLayer,
            settings: this.settings,
            documentState: this.documentState,
            selection: this.selection,
            view: this.view,
            nodeElements: this.nodeElements,
            draw: () => this.render.draw(),
            refreshItemSignature: item => this.render.refreshItemSignature(item),
            syncMenus: () => this.menus.syncMenus(),
            drawEdges: () => this.render.drawEdges(),
            drawPending: (from, to, color) => this.render.drawPending(from, to, color),
            clearPending: () => this.render.clearPending(),
            nodeRect: id => this.render.nodeRect(id),
            nodeExtent: id => this.render.nodeExtent(id),
            centerOf: element => this.render.centerOf(element),
            pointerScene: host.pointerScene,
            snapPlace: host.snapPlace,
            renameItem: id => this.menus.renameNode(id)
        });

        this.view.restoreView();
        this.listen();
        this.render.draw();
        // The corner menu stands open in its panel: its entries say what they may do from the first frame, not from a press.
        this.menus.syncMenus();
    }

    /** A setting the server moved: the sheet drawn again, and the menus' entries brought to it even while one stands open. */
    public draw(): void {
        this.settings.syncServerSettings();
        this.drawnReadOnly = this.settings.readOnly;
        this.render.invalidateItems();
        this.render.draw();
        this.menus.syncMenus();
        this.refuseEdits();
    }

    /** The root's classes changed: drawn again only when the read-only mark came or went. */
    public readOnlyMoved(): void {
        if (this.settings.readOnly !== this.drawnReadOnly)
            this.draw();
    }

    public catalogChanged(): void {
        this.kind.catalogChanged?.();
    }

    public pinChoicesChanged(): void {
        this.lastPinChoices = this.root.getAttribute(PinChoicesAttribute);
        this.kind.pinChoicesChanged?.();
    }

    public maxImageSizeChanged(): void {
        this.lastMaxImageSize = this.root.getAttribute(MaxImageSizeAttribute);
        this.kind.maxImageSizeChanged?.();
    }

    public nodeAttributesChanged(): void {
        if (this.root.getAttribute(PinChoicesAttribute) !== this.lastPinChoices)
            this.pinChoicesChanged();

        if (this.root.getAttribute(MaxImageSizeAttribute) !== this.lastMaxImageSize)
            this.maxImageSizeChanged();
    }

    public wordsChanged(): void {
        this.kind.wordsChanged?.();
        this.view.wordsChanged();
        this.menus.syncMenus();
        this.drawWords();
    }

    /**
     * Redraws every item in the new words (each carries some: a pin's type, an empty value) once no field is being typed into — a
     * redraw would take the caret.
     */
    private drawWords(): void {
        const active = document.activeElement;

        if (active === null || !this.scene.contains(active) || !this.kind.isEditor(active)) {
            this.wordsWaitingOn = null;
            this.render.invalidateItems();
            this.render.draw();
            return;
        }

        if (this.wordsWaitingOn === active)
            return;

        this.wordsWaitingOn = active;
        // After the focus has landed: a Tab to the next field of the item waits on.
        active.addEventListener("focusout", () => setTimeout(() => {
            if (this.wordsWaitingOn !== active)
                return;

            this.wordsWaitingOn = null;
            this.drawWords();
        }), { once: true });
    }

    /** Lets go of what stood open for an edit once the canvas may not be edited: the picker, and a kind's gesture whose drop would edit. */
    public refuseEdits(): void {
        if (!this.settings.readOnly && !this.states.isInert(this.root))
            return;

        this.kind.escape();

        if (this.drag?.kind === "kind") {
            this.drag.cancel?.();
            this.endDrag();
        }
    }

    public get connected(): boolean {
        return this.root.isConnected;
    }

    /** Lets go of what would outlive the root: its listeners, the watch on every node's size and on the canvas's own. */
    public dispose(): void {
        this.cancelPendingMove();

        if (this.root.isConnected)
            this.documentState.flushAutoSave();
        else
            this.documentState.cancelAutoSave();

        for (const cleanup of this.cleanups)
            cleanup();

        this.cleanups.length = 0;
        this.wordsWaitingOn = null;
        this.render.dispose();
        this.view.dispose();
        this.kind.dispose?.();
    }

    /** The root is back on the page: its listeners and size watches restored, and the sheet drawn anew. */
    public revive(): void {
        this.listen();
        this.kind.revive?.();
        this.view.watchSize();
        this.draw();
    }

    /**
     * Loads a document from the server. A drag of nodes, a group, a size or a bend carries on (it finds what it moves by id, and its
     * drop saves onto the new document); a kind's own gesture, a wire being pulled, holds the old parts, so it is let go first.
     */
    public load(value: unknown): void {
        if (this.drag?.kind === "kind") {
            this.drag.cancel?.();
            this.endDrag();
        }

        this.documentState.load(this.definition.readDocument(value));
    }

    // --- editing, shared by the keys and the menus -----------------------------------------------------------------------------

    private copy(): void {
        if (this.selection.size > 0)
            this.kind.copy(this.selection.nodeIds);
    }

    private paste(): void {
        if (this.settings.readOnly)
            return;

        const pasted = this.kind.paste();

        if (pasted === null)
            return;

        this.selection.selectOnlyMany(pasted);
        this.documentState.edited();
    }

    /** Copies of the items, chosen in their place, as a paste leaves its copy — without going through the clipboard. */
    private duplicate(itemIds: ReadonlySet<string>): void {
        if (this.settings.readOnly || itemIds.size === 0)
            return;

        const copies = this.kind.duplicate(itemIds);

        if (copies === null || copies.length === 0)
            return;

        this.selection.selectOnlyMany(copies);
        this.documentState.edited();
    }

    private deleteSelection(): void {
        const itemIds = this.selection.nodeIds;
        const edgeIds = this.selection.edgeIds;

        if (this.settings.readOnly || (itemIds.size === 0 && edgeIds.size === 0))
            return;

        const document = this.documentState.document;
        const groups = document.groups.length;

        document.groups = document.groups.filter(group => !itemIds.has(group.id));

        // What the kind refuses (a structure it does not let change, a plan) leaves the selection, and the document unedited.
        if (!this.kind.remove(itemIds, edgeIds) && document.groups.length === groups)
            return;

        this.selection.clearSets();
        this.documentState.edited();
    }

    // --- listening ---------------------------------------------------------------------------------------------------------

    private listen(): void {
        if (this.cleanups.length > 0)
            return;

        const onWheel = (event: WheelEvent): void => this.wheel(event);
        const onPointerDown = (event: PointerEvent): void => this.pointerDown(event);
        const onPointerMove = (event: PointerEvent): void => this.pointerMove(event);
        const onPointerUp = (event: PointerEvent): void => this.pointerUp(event);
        const onPointerCancel = (event: PointerEvent): void => this.fingerTaken(event);
        const onPointerLeave = (): void => this.render.setFocusItem(null);
        const onDoubleClick = (event: MouseEvent): void => this.doubleClick(event);
        const onKeyDown = (event: KeyboardEvent): void => this.key(event);
        const onClick = (event: MouseEvent): void => this.click(event);
        const onChromeClick = (event: MouseEvent): void => this.chrome(event);
        const onMenuOpening = (event: Event): void => this.menuOpening(event);
        const menuOpeningEvent = this.context.names.menuOpeningEvent;

        this.viewport.addEventListener("wheel", onWheel, { passive: false });
        this.viewport.addEventListener("pointerdown", onPointerDown);
        this.viewport.addEventListener("pointermove", onPointerMove);
        this.viewport.addEventListener("pointerup", onPointerUp);
        this.viewport.addEventListener("pointercancel", onPointerCancel);
        // The item the pointer rests on: its edges stand out while it does, and nothing stands out while a drag is under way.
        this.viewport.addEventListener("pointerleave", onPointerLeave);
        this.viewport.addEventListener("dblclick", onDoubleClick);
        this.viewport.addEventListener("keydown", onKeyDown);
        this.viewport.addEventListener("click", onClick);

        this.root.addEventListener("click", onChromeClick);
        this.root.addEventListener(menuOpeningEvent, onMenuOpening);

        const stopRootFocus = passRootFocusToSheet(this.root, this.viewport);
        const onOutsidePointerDown = (event: Event): void => {
            if (event.target instanceof Node && !this.root.contains(event.target))
                this.documentState.flushAutoSave();
        };
        const onPageHide = (): void => this.documentState.flushAutoSave();
        const doc = typeof document === "object" && typeof document.addEventListener === "function" ? document : null;
        const win = typeof window === "object" && typeof window.addEventListener === "function" ? window : null;

        doc?.addEventListener("pointerdown", onOutsidePointerDown, true);
        win?.addEventListener("pagehide", onPageHide);

        this.cleanups.push(
            () => this.viewport.removeEventListener("wheel", onWheel),
            () => this.viewport.removeEventListener("pointerdown", onPointerDown),
            () => this.viewport.removeEventListener("pointermove", onPointerMove),
            () => this.viewport.removeEventListener("pointerup", onPointerUp),
            () => this.viewport.removeEventListener("pointercancel", onPointerCancel),
            () => this.viewport.removeEventListener("pointerleave", onPointerLeave),
            () => this.viewport.removeEventListener("dblclick", onDoubleClick),
            () => this.viewport.removeEventListener("keydown", onKeyDown),
            () => this.viewport.removeEventListener("click", onClick),
            () => this.root.removeEventListener("click", onChromeClick),
            () => this.root.removeEventListener(menuOpeningEvent, onMenuOpening),
            () => doc?.removeEventListener("pointerdown", onOutsidePointerDown, true),
            () => win?.removeEventListener("pagehide", onPageHide),
            stopRootFocus
        );
    }

    /** Marks the entries for the menu key before the menu shows (a right press marked them on its press); a disabled canvas opens none of the sheet's. */
    private menuOpening(event: Event): void {
        const detail = event instanceof CustomEvent ? event.detail as { readonly target?: Element; readonly actionBar?: boolean } | null : null;

        if (detail?.actionBar === true) {
            this.barOpening(event, detail.target ?? null);
            return;
        }

        if (!this.states.isInert(this.root))
            this.menus.prepareMenus(detail?.target ?? null);
    }

    /**
     * An action bar about to show a node's entries: brought up to date for it without choosing it. A read-only or disabled canvas
     * shows none — its menu still opens — and nor does one in the middle of a drag: a press beginning one keeps the bar away until
     * the press ends, when the framework asks again.
     */
    private barOpening(event: Event, host: Element | null): void {
        if (!(host instanceof HTMLElement) || this.settings.readOnly || this.states.isInert(this.root) || this.drag !== null) {
            event.preventDefault();
            return;
        }

        this.menus.prepareBar(host);
    }

    private wheel(event: WheelEvent): void {
        if (this.states.isInert(this.root))
            return;

        // A panel over the sheet scrolls its own lines, and an editor its own list: a wheel over either is not a zoom of the sheet.
        if (event.target instanceof Element && (this.isPanel(event.target) || this.kind.isEditor(event.target)))
            return;

        event.preventDefault();

        const factor = wheelZoom(this.wheelReading.pixels(event, WheelPagePixels), this.wheelReading.notch);

        if (factor === 1)
            return;

        const at = this.view.toViewport(event);

        this.view.zoomBy(factor, at.x, at.y);
    }

    private pointerDown(event: PointerEvent): void {
        if (this.states.isInert(this.root))
            return;

        if (event.button === 2) {
            // Where the menu opens is where what it adds goes — a reroute on a wire.
            const at = this.view.toViewport(event);
            const scene = this.view.toScene(at.x, at.y);

            this.pointerX = scene.x;
            this.pointerY = scene.y;
            this.menus.prepareMenus(event.target);
            return;
        }

        if (event.button !== 0 || !(event.target instanceof Element))
            return;

        // An editor's own pointer work is its: the canvas does not drag what the viewer is typing into, nor a select's open list.
        if (isControl(event.target) || this.kind.isEditor(event.target))
            return;

        // A panel stands over the canvas and is not the sheet: a press there selects a line's text, pans nothing.
        if (this.isPanel(event.target))
            return;

        // The map before anything else: it stands over the canvas, and a press on it is a press on the sheet somewhere else.
        if (event.target.closest("[data-ui-graph-map]") !== null) {
            this.drag = { kind: "map" };
            this.view.beginGesture();
            this.viewport.setPointerCapture(event.pointerId);
            this.view.minimapPan(event);

            return;
        }

        // A second finger on the sheet: what the first began is let go, and the two pinch; a third while pinching starts no single-pointer drag.
        if (event.pointerType === "touch") {
            this.flushPendingMove();

            if (this.pinch.down(event.pointerId, this.view.toViewport(event), { zoom: this.view.zoom, panX: this.view.panX, panY: this.view.panY })) {
                event.preventDefault();
                this.pointerCancel();
                this.view.beginGesture();
                this.viewport.setPointerCapture(event.pointerId);
                return;
            }

            if (this.pinch.pinching) {
                event.preventDefault();
                return;
            }
        }

        const at = this.view.toViewport(event);
        const scene = this.view.toScene(at.x, at.y);

        this.pointerX = scene.x;
        this.pointerY = scene.y;

        // Refusing the browser's own drag (a selection, a dragged-out picture) also refuses the focus it would bring, so the canvas
        // takes the keyboard itself — Delete and Ctrl+S are its own.
        event.preventDefault();
        this.viewport.focus({ preventScroll: true });

        // This runs on the press, not the click, because an item's press captures the pointer to the viewport — a click listener
        // here would never see the head's own controls.
        const mark = event.target.closest(HeadMarkSelector);

        if (mark !== null) {
            this.pressMark(mark, false);
            return;
        }

        const own = this.kind.pointerDown(event, event.target);

        if (own !== false) {
            if (own !== true)
                this.beginDrag(own, event.pointerId);

            return;
        }

        const reroute = event.target.closest<SVGElement>(`[${ReroutAttribute}]`);

        if (reroute !== null && !this.settings.readOnly) {
            this.beginDrag({ kind: "reroute", startX: scene.x, startY: scene.y, moved: false, edge: reroute.getAttribute(ReroutAttribute)!, index: Number(reroute.getAttribute("data-ui-graph-reroute-index")) }, event.pointerId);
            return;
        }

        const grip = event.target.closest<HTMLElement>(`[${ResizeAttribute}]`);
        const nodeElement = event.target.closest<HTMLElement>(`[${NodeAttribute}]`);

        if (nodeElement !== null) {
            if (grip !== null && !this.settings.readOnly) {
                this.beginDrag(this.dragging.beginResize(nodeElement, grip, scene), event.pointerId);
            }
            else {
                const drag = this.dragging.beginNodeDrag(event, nodeElement.getAttribute(NodeAttribute)!, scene);

                if (drag !== null)
                    this.beginDrag(drag, event.pointerId);
            }

            return;
        }

        const groupElement = event.target.closest<HTMLElement>(`[${GroupAttribute}]`);

        // A frame's corner sizes it and its band moves it; the rest of its inside is the sheet, which pans or draws a band.
        if (groupElement !== null && grip !== null && !this.settings.readOnly) {
            this.beginDrag(this.dragging.beginResize(groupElement, grip, scene), event.pointerId);
            return;
        }

        if (groupElement !== null && event.target.closest(".ui-graph__group-band") !== null) {
            const drag = this.dragging.beginGroupDrag(event, groupElement.getAttribute(GroupAttribute)!, scene);

            if (drag !== null)
                this.beginDrag(drag, event.pointerId);

            return;
        }

        // A drag begins: nothing stands out while the sheet is being worked on.
        this.render.setFocusItem(null);

        // The background: a held Ctrl (Cmd) draws a band, everything else pans.
        if (adds(event)) {
            this.selection.beginMarquee();
            this.beginDrag({ kind: "marquee", startX: scene.x, startY: scene.y }, event.pointerId);
        }
        else {
            this.selection.clearSelection();
            this.root.classList.add(PanningClass);
            this.beginDrag({ kind: "pan", startX: at.x, startY: at.y, panX: this.view.panX, panY: this.view.panY }, event.pointerId);
        }
    }

    private beginDrag(drag: Drag, pointerId: number): void {
        this.drag = drag;
        this.view.beginGesture();
        this.viewport.setPointerCapture(pointerId);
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
            this.nodeElements.get(nodeId)?.querySelector<HTMLElement>(`[${pins ? PinToggleAttribute : FoldAttribute}]`)?.focus({ preventScroll: true });
    }

    /** A pinned item stays where it is: a drag of the selection around it, an arrange and a group's move all go past it. */
    private togglePinned(nodeId: string | null | undefined): void {
        const node = this.kind.items().find(candidate => candidate.id === nodeId);

        if (node === undefined || this.settings.readOnly)
            return;

        node.pinned = node.pinned !== true;
        this.documentState.edited();
    }

    /** Folded, an item is its head: the body goes and its parts gather on the head's edges, where their edges converge. */
    private toggleCollapsed(nodeId: string | null | undefined): void {
        const node = this.kind.items().find(candidate => candidate.id === nodeId);

        if (node === undefined || this.settings.readOnly)
            return;

        node.collapsed = node.collapsed !== true;
        this.documentState.edited();
    }

    private pointerMove(event: PointerEvent): void {
        if (event.pointerType === "touch") {
            const pinched = this.pinch.move(event.pointerId, this.view.toViewport(event), this.settings.minZoom, this.settings.maxZoom);

            if (pinched !== null) {
                if (typeof requestAnimationFrame !== "function") {
                    this.view.pinchTo(pinched);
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
                this.view.pinchTo(pinch);

            if (pending !== null)
                this.applyDragMove(pending);
        });
    }

    private applyDragMove(event: PointerEvent): void {
        const drag = this.drag;

        if (drag === null)
            return;

        const at = this.view.toViewport(event);
        const scene = this.view.toScene(at.x, at.y);

        this.pointerX = scene.x;
        this.pointerY = scene.y;

        switch (drag.kind) {
            case "map":
                this.view.minimapPan(event);
                break;

            case "pan":
                this.view.dragPan({ x: drag.panX, y: drag.panY }, at.x - drag.startX, at.y - drag.startY);
                break;

            // Nothing snaps to the grid while the pointer is down (it would read as a stutter), and a press within click slop
            // leaves the item untouched so selecting an off-grid Sugiyama node never shifts or records it; `settleDrag` grids once moved.
            case "nodes":
            case "group":
            case "resize":
            case "reroute":
                if (!drag.moved && pressedInPlace({ x: drag.startX, y: drag.startY }, scene, this.view.zoom))
                    break;

                drag.moved = true;

                if (drag.kind === "nodes")
                    this.dragging.moveNodes(drag.moving, scene.x - drag.startX, scene.y - drag.startY);
                else if (drag.kind === "group")
                    this.dragging.moveGroup(drag, scene);
                else if (drag.kind === "resize")
                    this.dragging.resize(drag, scene);
                else
                    this.updateReroute(drag, scene);

                this.viewport.dispatchEvent(new Event("scroll"));
                break;

            case "marquee":
                this.selection.drawMarquee(drag.startX, drag.startY, scene.x, scene.y);
                break;

            case "kind":
                drag.move(scene, event);
                break;
        }
    }

    private flushPendingMove(): void {
        const pinch = this.pendingPinch;
        const pending = this.pendingMove;

        this.cancelPendingMove();

        if (pinch !== null)
            this.view.pinchTo(pinch);

        if (pending !== null)
            this.applyDragMove(pending);
    }

    private cancelPendingMove(): void {
        this.pendingPinch = null;
        this.pendingMove = null;

        if (this.moveFrame !== null) {
            if (typeof cancelAnimationFrame === "function")
                cancelAnimationFrame(this.moveFrame);

            this.moveFrame = null;
        }
    }

    /** What the pointer rests on, told to the render where the canvas asks for it: the item's line stands out, every other steps back. */
    private hover(event: PointerEvent): void {
        const node = this.settings.highlightOnHover && event.target instanceof Element ? event.target.closest<HTMLElement>(`[${NodeAttribute}]`) : null;

        this.render.setFocusItem(node?.getAttribute(NodeAttribute) ?? null);
    }

    private pointerUp(event: PointerEvent): void {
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

    private fingerTaken(event: PointerEvent): void {
        if (!this.liftFinger(event))
            this.pointerCancel();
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
            this.drag = { kind: "pan", startX: left.x, startY: left.y, panX: this.view.panX, panY: this.view.panY };
            this.root.classList.add(PanningClass);
        }
        else {
            this.view.endGesture();
        }

        return true;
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
            this.documentState.edited(false);
        }
    }

    /** Where a drag leaves what it moved: the grid takes hold as the pointer lets go, never while the hand is still moving. */
    private settleDrag(drag: Drag): void {
        if (!this.settings.snapping)
            return;

        switch (drag.kind) {
            case "nodes":
                this.dragging.snapNodes(drag.moving.keys());
                break;

            case "group":
                this.dragging.settleGroup(drag);
                break;

            case "reroute":
                this.settleReroute(drag);
                break;

            case "resize":
                this.dragging.snapSize(drag);
                this.view.drawMinimap();
                break;

            default:
                return;
        }

        this.render.drawEdges();
    }

    private endDrag(): void {
        this.cancelPendingMove();

        const drag = this.drag;

        this.drag = null;

        if (drag?.kind === "kind")
            drag.end();

        if (drag?.kind === "resize")
            drag.grip.removeAttribute(ResizingAttribute);

        this.root.classList.remove(PanningClass);
        this.selection.hideMarquee();
        this.render.clearPending();

        if (!this.pinch.pinching)
            this.view.endGesture();
    }

    // --- reroute points --------------------------------------------------------------------------------------------------------

    private updateReroute(drag: Extract<Drag, { kind: "reroute" }>, scene: Point): void {
        const edge = this.kind.edges().find(candidate => candidate.id === drag.edge);

        if (edge !== undefined && edge.points[drag.index] !== undefined) {
            edge.points[drag.index] = { x: scene.x, y: scene.y };
            this.render.drawEdges();
        }
    }

    private settleReroute(drag: Extract<Drag, { kind: "reroute" }>): void {
        const point = this.kind.edges().find(candidate => candidate.id === drag.edge)?.points[drag.index];

        if (point !== undefined) {
            point.x = snap(point.x, this.settings.gridSize, true);
            point.y = snap(point.y, this.settings.gridSize, true);
        }
    }

    /** A reroute point goes in where it was dropped, between the two it lies nearest. */
    private addReroute(edgeId: string, at: Point): void {
        const edge = this.kind.edges().find(candidate => candidate.id === edgeId);
        const ends = edge === undefined ? null : this.kind.edgeEnds(edge);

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

        edge.points.splice(best, 0, { x: snap(at.x, this.settings.gridSize, this.settings.snapping), y: snap(at.y, this.settings.gridSize, this.settings.snapping) });
        this.documentState.edited(false);
    }

    // --- clicks ------------------------------------------------------------------------------------------------------------

    private click(event: MouseEvent): void {
        if (!(event.target instanceof Element) || this.states.isInert(this.root))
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
            this.selection.toggleEdge(edge.getAttribute(EdgeAttribute)!, adds(event));
            this.render.drawEdges();
            return;
        }

        // A click in an editor is the editor's; an item's own click is its head, its body and its labels.
        const node = event.target.closest<HTMLElement>(`[${NodeAttribute}]`);

        if (node !== null && !isControl(event.target) && !this.kind.isEditor(event.target))
            this.raiseNodeClick(node.getAttribute(NodeAttribute)!);
    }

    /** An item's click reaches the server with the item's id as the command's key. */
    private raiseNodeClick(nodeId: string): void {
        this.root.dispatchEvent(new CustomEvent("node-click", { bubbles: true, detail: { nodeId } }));
    }

    private doubleClick(event: MouseEvent): void {
        if (this.settings.readOnly || this.states.isInert(this.root) || !(event.target instanceof Element))
            return;

        // A press on an item captures the pointer to the viewport, which the browser then names the double click's target: what was
        // double-clicked is what stands under the pointer.
        const target = this.viewport.ownerDocument.elementFromPoint(event.clientX, event.clientY) ?? event.target;
        const aim = doubleClickAim(target, element => this.isPanel(element));

        if (aim === null)
            return;

        switch (aim.to) {
            case "reroute": {
                const at = this.view.toViewport(event);

                this.addReroute(aim.id, this.view.toScene(at.x, at.y));
                break;
            }
            case "rename":
                this.renameNode(aim.id);
                break;
            case "sheet":
                this.kind.backgroundDoubleClick();
                break;
        }
    }

    /** The name the node menu's Rename would change, opened by a double click or F2, where the kind lets one be changed. */
    private renameNode(id: string): void {
        if (!this.settings.readOnly && this.kind.canEditItems())
            this.menus.renameNode(id);
    }

    // --- the keyboard ------------------------------------------------------------------------------------------------------

    private key(event: KeyboardEvent): void {
        if (event.defaultPrevented || this.context.shortcuts.isComposing(event) || this.states.isInert(this.root))
            return;

        // A key a field keeps — typing, its caret, its own clipboard and undo — is the field's, and any key in an editor of the kind's;
        // the save is the canvas's wherever the focus is.
        const typing = this.context.shortcuts.isFieldKey(event) || (event.target instanceof Element && this.kind.isEditor(event.target));
        // A chord is the framework's: every modifier exact, so a page's Ctrl+Shift+A or an AltGr letter is never the sheet's.
        const chord = (shortcut: string): boolean => this.context.shortcuts.matches(event, shortcut);

        if (chord("Ctrl+S")) {
            event.preventDefault();
            this.documentState.save();
            return;
        }

        if (typing)
            return;

        // A key in a part that keeps its events to itself (an event boundary: the action bar the framework draws over a node, its
        // arrows and its Escape) is that part's, never the sheet's Delete, copy or paste; the save above holds everywhere.
        if (event.target instanceof Element && event.target.closest(`[${this.context.names.eventBoundary}]`) !== null && this.onSheet(event.target))
            return;

        // Keys act on the sheet from the sheet and the canvas's own buttons only — not a panel's contents (Backspace on a parameter's
        // select), nor the corner menu's entries.
        if (!this.onSheet(event.target) && !(event.target instanceof Element && event.target.matches(chromeButtonSelector(this.context.names))))
            return;

        // By the key rather than its place, so the keypad's Delete counts; a command held with it is another key's.
        if ((event.key === "Delete" || event.key === "Backspace") && this.context.shortcuts.isPlainKey(event, { shift: true })) {
            event.preventDefault();
            this.deleteSelection();
        }
        else if (chord("Ctrl+C")) {
            event.preventDefault();
            this.copy();
        }
        else if (chord("Ctrl+V")) {
            event.preventDefault();
            this.paste();
        }
        else if (chord("Ctrl+D")) {
            // Held here before the page's own chord of the menus' Duplicate, which would copy a second time.
            event.preventDefault();
            this.duplicate(this.selection.nodeIds);
        }
        else if (chord("Ctrl+Z")) {
            event.preventDefault();
            this.replay(this.documentState.undo());
        }
        else if (chord("Ctrl+Y") || chord("Ctrl+Shift+Z")) {
            event.preventDefault();
            this.replay(this.documentState.redo());
        }
        else if (chord("Ctrl+A")) {
            event.preventDefault();
            this.selection.selectAll(this.kind.items().map(node => node.id));
        }
        else if (event.key === "Escape") {
            // Spent where it let go of a choice, which claimed it (`chosenChanged`), as each step of the framework's Escape is.
            if (this.selection.any)
                event.preventDefault();

            this.kind.escape();
            this.selection.clearSelection();
        }
        else if (chord("F2") && this.selection.nodeIds.size === 1) {
            // As a tree's row and a tab take it: the one chosen node's name.
            event.preventDefault();
            this.renameNode(this.selection.nodeIds.values().next().value!);
        }
    }

    /** The sheet itself or something drawn on it, rather than what stands over it. */
    private onSheet(target: EventTarget | null): boolean {
        return target === this.viewport || (target instanceof Node && this.scene.contains(target));
    }

    /** Something standing over the sheet rather than on it: the corner menu, or one of the kind's own panels. */
    private isPanel(target: Element): boolean {
        return standsOver(target) || this.kind.isPanel(target);
    }

    private replay(document: CanvasDocument | null): void {
        if (document !== null)
            this.documentState.replay(document);
    }

    // --- the commands ------------------------------------------------------------------------------------------------------

    /** A click anywhere in the canvas's chrome: the menu button, the zoom bar's buttons, the kind's own panels, and the menu entries. */
    private chrome(event: MouseEvent): void {
        // A disabled canvas's root stays hit-testable for its tooltip, and a disabled entry keeps its place: neither runs anything.
        if (!(event.target instanceof Element) || this.states.isInert(event.target))
            return;

        if (this.menus.foldCorner(event.target))
            return;

        if (this.kind.chrome(event.target))
            return;

        // About the middle of what is seen of the sheet, so an open plan panel does not slide the view along at every press.
        const visible = this.view.visibleRect();

        if (event.target.closest("[data-ui-graph-zoom-in]") !== null) {
            this.view.zoomBy(1.2, visible.width / 2, visible.height / 2, true);
            return;
        }

        if (event.target.closest("[data-ui-graph-zoom-out]") !== null) {
            this.view.zoomBy(1 / 1.2, visible.width / 2, visible.height / 2, true);
            return;
        }

        if (event.target.closest("[data-ui-graph-fit]") !== null) {
            this.view.fit();
            return;
        }

        const names = this.context.names;
        const entry = event.target.closest<HTMLElement>(`[${names.key}]`);
        const key = entry?.getAttribute(names.key) ?? "";

        // The corner menu's panel stays open after an entry runs, as the plan's does, until the viewer folds it.
        const panel = event.target.closest<HTMLElement>(`[${MenuPanelAttribute}]`);

        if (key.length === 0 || (panel === null && event.target.closest(`[${names.contextMenu}]`) === null))
            return;

        const menuName = panel?.getAttribute(MenuPanelAttribute) ?? entry!.closest<HTMLElement>(`[${names.contextMenu}]`)?.getAttribute(names.contextMenu) ?? "";

        // The canvas's own entries are done here; one of the application's is told to it, with what the menu was opened on.
        if (key.startsWith(CommandPrefix))
            this.menus.run(key, menuName);
        else
            this.menus.raiseEntry(entry!, menuName);

        // A node deleted from its own bar took the keyboard with it: the sheet takes it, as the Delete key leaves it, so Ctrl+Z undoes.
        const active = document.activeElement;

        if (!(active instanceof HTMLElement) || active === document.body || !active.isConnected)
            this.viewport.focus({ preventScroll: true });
    }
}

/** The corner menu, or a panel of the kind's, standing over the sheet. */
function standsOver(target: Element): boolean {
    return target.closest(`[${MenuPanelAttribute}]`) !== null;
}

/** A control of its own under the press — a field, a button — other than an item's own pin and fold marks, which the canvas answers. */
function isControl(target: Element): boolean {
    const control = target.closest("input, textarea, select, button");

    return control !== null && !control.matches(`[${PinToggleAttribute}], [${FoldAttribute}]`);
}
