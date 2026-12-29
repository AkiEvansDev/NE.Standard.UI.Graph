// Every canvas on the page — viewport, items, groups, edges and the gestures that edit them; nothing reaches the server until a save.
// `Canvas` holds the state its concerns (`CanvasView`, `CanvasDrag`, `CanvasPointer`, …) share; a `CanvasKind` owns what an item looks like and does.

import type { ComponentStates, EffectContext, PluginEngineContext } from "ne-standard-ui";
import { CatalogAttribute, PinChoicesAttribute } from "../nodes/nodes-kind.ts";
import { CanvasDocumentState } from "./canvas-document.ts";
import { chromeButtonSelector, GridAttribute, KindAttribute, MenuPanelAttribute, MinimapAttribute, passRootFocusToSheet, RootSelector } from "./canvas-dom.ts";
import { CanvasDrag } from "./canvas-drag.ts";
import type { CanvasKind, CanvasKindDefinition } from "./canvas-kind.ts";
import { CanvasMenus, CommandPrefix } from "./canvas-menus.ts";
import type { CanvasDocument, CanvasItem, Point } from "./canvas-model.ts";
import { CanvasPointer } from "./canvas-pointer.ts";
import type { CanvasPointerHost, Drag } from "./canvas-pointer.ts";
import { CanvasRender } from "./canvas-render.ts";
import { CanvasSelection } from "./canvas-selection.ts";
import { CanvasSettings, DirectionAttribute, EdgeShapeAttribute, EditStructureAttribute, ModeAttribute, NodeShapeAttribute, SnapAttribute } from "./canvas-settings.ts";
import { CanvasView } from "./canvas-view.ts";

export type { Drag };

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

        // Two observers, not one: a childList watch that also redrew would feed itself; internal canvas childList edits are ignored.
        const attachObserver = context.observeComponents(context.root, RootSelector, {
            childList: true,
            addedOnly: true,
            ignoreInside: true,
            removed: () => this.prune()
        }, roots => this.attach(roots));

        // The settings, which only the server writes: none of them is an attribute the engine itself touches.
        const settingsObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [EdgeShapeAttribute, SnapAttribute, GridAttribute, MinimapAttribute, DirectionAttribute, NodeShapeAttribute, EditStructureAttribute, ModeAttribute], ownAttributes: true }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.draw();
        });

        const catalogObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [CatalogAttribute], ownAttributes: true }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.catalogChanged();
        });

        const pinChoicesObserver = context.observeComponents(context.root, RootSelector, { attributeFilter: [PinChoicesAttribute, context.names.fileMaxSize], ownAttributes: true }, roots => {
            for (const root of roots)
                this.canvases.get(root)?.nodeAttributesChanged();
        });

        // The read-only mark is the family's class on the root, which the engine toggles classes beside: only a change of it redraws.
        const stopReadOnly = context.states.observeReadOnly(context.root, RootSelector, roots => {
            for (const root of roots)
                this.canvases.get(root)?.readOnlyMoved();
        });

        // Disabled, loading or inert — on the canvas or an ancestor holding it — a picker left open would stand modal over a page nothing in it answers, and an edit drag in flight must be let go.
        const stopInert = context.states.observeInert(context.root, RootSelector, () => {
            for (const canvas of this.live) {
                if (canvas.connected)
                    canvas.inertChanged();
            }
        });

        // What a canvas draws itself — a node's marks, a group's word, a kind's panel — is drawn again in the page's new words.
        const stopStrings = context.strings.onChange(() => {
            for (const canvas of this.live) {
                if (canvas.connected)
                    canvas.wordsChanged();
            }
        });

        // A document the server pushed replaces what is on the canvas; the viewer's own edit came through the engine already.
        const stopPatch = context.properties.onChange(change => {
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
            stopReadOnly,
            stopInert,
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

    /** A canvas whose root left the page is disposed: its size watches would otherwise keep the whole canvas alive. */
    private prune(): void {
        for (const canvas of this.live) {
            if (!canvas.connected) {
                this.live.delete(canvas);
                canvas.dispose();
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

class Canvas {
    private readonly root: HTMLElement;
    private readonly context: PluginEngineContext;
    private readonly states: ComponentStates;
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
    private readonly pointer: CanvasPointer;
    public readonly kind: CanvasKind;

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
        this.definition = definition;
        this.viewport = root.querySelector<HTMLElement>(".ui-graph__viewport")!;
        this.groupLayer = root.querySelector<HTMLElement>(".ui-graph__groups")!;
        this.scene = root.querySelector<HTMLElement>(".ui-graph__scene")!;

        const scene = this.scene;
        const nodeLayer = root.querySelector<HTMLElement>(".ui-graph__nodes")!;
        const edgeLayer = root.querySelector<SVGSVGElement>(".ui-graph__edges")!;
        const labelLayer = root.querySelector<HTMLElement>(".ui-graph__labels")!;
        const valueElement = root.querySelector<HTMLElement>(".ui-graph__value")!;

        let pointer: CanvasPointer;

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
            pointerScene: () => pointer.pointerScene(),
            snapPlace: (id: string, point: Point) => (this.settings.snapping ? this.dragging.snapPlace(id, point) : point),
            drawEdges: () => this.render.drawEdges(),
            drawGroups: () => this.render.drawGroups(),
            drawMinimap: () => this.view.drawMinimap(),
            deleteSelection: () => this.deleteSelection(),
            copy: (itemIds: ReadonlySet<string>) => this.copy(itemIds),
            paste: (at?: Point) => this.paste(at),
            duplicate: (itemIds: ReadonlySet<string>) => this.duplicate(itemIds),
            // While something stands chosen the sheet's Escape is its own, letting go of it: a dialog or a drawer around the canvas stays.
            chosenChanged: (any: boolean) => this.viewport.toggleAttribute(context.names.ownsKeys, any)
        };

        this.settings = new CanvasSettings(root, context.names.readOnlyClass, context.store);
        this.drawnReadOnly = this.settings.readOnly;
        this.lastPinChoices = root.getAttribute(PinChoicesAttribute);
        this.lastMaxImageSize = root.getAttribute(context.names.fileMaxSize);
        this.documentState = new CanvasDocumentState(root, valueElement, this.settings, value => definition.readDocument(value), {
            clearSelectionSets: () => this.selection.clearSets(),
            redraw: () => this.render.draw(),
            redrawEdges: () => this.render.drawEdges(),
            saveSettled: (success, reason) => this.kind?.saveCompleted?.(success, reason)
        }, context.values, () => context.states.isInert(root));
        this.selection = new CanvasSelection(root, this.nodeElements, this.groupLayer, host);
        this.view = new CanvasView(root, this.settings, context, host);
        this.dragging = new CanvasDrag(this.selection, host, this.settings);
        this.menus = new CanvasMenus(root, context, this.documentState, this.selection, this.view, this.settings, host, this.groupLayer);
        this.render = new CanvasRender(context, scene, nodeLayer, this.groupLayer, edgeLayer, labelLayer, this.nodeElements, this.documentState, this.selection, this.settings, this.view, () => this.kind);

        const pointerHost: CanvasPointerHost = {
            root,
            viewport: this.viewport,
            states: context.states,
            wheelReading: context.wheel,
            nodeElements: this.nodeElements,
            settings: this.settings,
            documentState: this.documentState,
            selection: this.selection,
            view: this.view,
            dragging: this.dragging,
            menus: this.menus,
            render: this.render,
            kind: () => this.kind,
            isPanel: target => this.isPanel(target),
            renameNode: id => this.renameNode(id)
        };

        pointer = new CanvasPointer(pointerHost);
        this.pointer = pointer;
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
            isMovingNode: id => pointer.isMovingNode(id),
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
        this.lastMaxImageSize = this.root.getAttribute(this.context.names.fileMaxSize);
        this.kind.maxImageSizeChanged?.();
    }

    public nodeAttributesChanged(): void {
        if (this.root.getAttribute(PinChoicesAttribute) !== this.lastPinChoices)
            this.pinChoicesChanged();

        if (this.root.getAttribute(this.context.names.fileMaxSize) !== this.lastMaxImageSize)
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

    public inertChanged(): void {
        this.refuseEdits();
        this.documentState.inertChanged();
        this.kind.inertChanged?.();
    }

    /** Lets go of what stood open for an edit once the canvas may not be edited: the picker, and any gesture whose drop would edit. */
    public refuseEdits(): void {
        const inert = this.states.isInert(this.root);

        if (!this.settings.readOnly && !inert)
            return;

        this.kind.escape();
        this.pointer.cancelEditDrag(inert);
    }

    public get element(): HTMLElement {
        return this.root;
    }

    public get connected(): boolean {
        return this.root.isConnected;
    }

    /** Lets go of what would outlive the root: its listeners, the watch on every node's size and on the canvas's own. */
    public dispose(): void {
        this.pointer.cancelPendingMove();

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
        this.pointer.cancelKindDrag();
        this.documentState.load(this.definition.readDocument(value));
    }

    // --- editing, shared by the keys and the menus -----------------------------------------------------------------------------

    private copy(itemIds: ReadonlySet<string> = this.selection.nodeIds): void {
        if (itemIds.size === 0)
            return;

        this.kind.copy(itemIds);
        this.menus.syncMenus();
    }

    private paste(at?: Point): void {
        if (this.settings.readOnly)
            return;

        const pasted = this.kind.paste(at);

        if (pasted === null || pasted.length === 0)
            return;

        this.selection.selectOnlyMany(pasted);
        this.documentState.edited();
        this.menus.syncMenus();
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

        const onWheel = (event: WheelEvent): void => this.pointer.wheel(event);
        const onPointerDown = (event: PointerEvent): void => this.pointer.pointerDown(event);
        const onPointerMove = (event: PointerEvent): void => this.pointer.pointerMove(event);
        const onPointerUp = (event: PointerEvent): void => this.pointer.pointerUp(event);
        const onPointerCancel = (event: PointerEvent): void => this.pointer.fingerTaken(event);
        const onPointerLeave = (): void => {
            this.render.setFocusItem(null);
            this.render.setHoveredEdge(null);
        };
        const onDoubleClick = (event: MouseEvent): void => this.pointer.doubleClick(event);
        const onKeyDown = (event: KeyboardEvent): void => this.key(event);
        const onClick = (event: MouseEvent): void => this.pointer.click(event);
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
        if (!(host instanceof HTMLElement) || this.settings.readOnly || this.states.isInert(this.root) || this.pointer.isDragging()) {
            event.preventDefault();
            return;
        }

        this.menus.prepareBar(host);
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
