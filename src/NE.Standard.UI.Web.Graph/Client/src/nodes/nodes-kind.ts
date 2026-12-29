// The node canvas as a kind of canvas: typed nodes and pins, the edges between them, and what a run paints over them. Its concerns:
// `NodesWiring`, `NodesLog` (run status and log), `NodesPickerBinding`, `NodesImageUpload`, `NodesParameters`, `NodesMenus`.

import { cloneTemplate } from "../canvas/canvas-dom.ts";
import { snapBoxes } from "../canvas/canvas-drag.ts";
import type { CanvasKind, CanvasKindDefinition, CanvasServices, EdgeEnds, KindDrag, MenuTarget } from "../canvas/canvas-kind.ts";
import type { CanvasEdge, CanvasItem, Point } from "../canvas/canvas-model.ts";
import { readJson } from "../canvas/canvas-model.ts";
import { assignLanes } from "../canvas/lanes.ts";
import { arrange } from "./layout.ts";
import type { DocumentEdge, DocumentNode, GraphDocument, NodeType } from "./model.ts";
import { AnyType, edgeInto, findPin, readDocument, readMaxImageSize, readPinChoices, resolveOutputType, resolvePinOptions, synthesizeMissingPins } from "./model.ts";
import { applyImageSizeLimit, HeadAttribute, PinAttribute, PinDirectionAttribute, readPinValue, renderNode, ValueAttribute } from "./node-view.ts";
import { LogNodeAttribute, NodesLog } from "./nodes-log.ts";
import { NodesMenus } from "./nodes-menus.ts";
import type { NodesMenusHost } from "./nodes-menus.ts";
import { NodesParameters } from "./nodes-parameters.ts";
import { NodesPickerBinding } from "./nodes-picker-binding.ts";
import { NodesRunPanel } from "./nodes-run-panel.ts";
import { NodesImageUpload } from "./nodes-upload.ts";
import { NodesWiring } from "./nodes-wiring.ts";

// A node's editor — the framework's own component, its open list among it — whose pointer, wheel and keys are its own.
const EditorSelector = ".ui-graph__editor";
// The panels a node canvas stands over its sheet: the log, the run line and the run panel.
const PanelSelector = "[data-ui-graph-log], [data-ui-graph-run], .ui-graph__run-panel";
export const CatalogAttribute = "data-ui-graph-catalog";
export const PinChoicesAttribute = "data-ui-graph-pin-choices";

export const NodesKindDefinition: CanvasKindDefinition<GraphDocument> = {
    name: "nodes",
    readDocument,
    create: services => new NodesKind(services)
};

export class NodesKind implements CanvasKind {
    private readonly services: CanvasServices<GraphDocument>;
    private readonly types = new Map<string, NodeType>();
    // How a person reads an enum's or an application's class's pin type, by its id, as the catalogue names it.
    private readonly typeTitles = new Map<string, string>();
    private readonly wiring: NodesWiring;
    // Where every wire ends and turns, by its id; read with the first wire of a draw and let go with the next draw.
    private wires: Map<string, EdgeEnds> | null = null;
    private readonly pinOffsets = new Map<string, Map<string, Point>>();
    private nodesById: Map<string, DocumentNode> | null = null;
    private seriesCount: number | null = null;
    private readonly log: NodesLog;
    private readonly pickerBinding: NodesPickerBinding;
    private readonly upload: NodesImageUpload;
    private readonly runPanel: NodesRunPanel;
    private readonly parameters: NodesParameters;
    private readonly menus: NodesMenus;
    // Whether the sheet was opened whole yet: once, by the first draw with a node on it.
    private fittedOnce = false;
    private signatureEpoch = 0;
    private catalogWaitingOn: Element | null = null;

    public constructor(services: CanvasServices<GraphDocument>) {
        const catalog = readCatalog(services.root.getAttribute(CatalogAttribute));

        this.services = services;
        this.applyCatalog(catalog);

        this.pickerBinding = new NodesPickerBinding(services, catalog);
        this.wiring = new NodesWiring(services, {
            pinPoint: (nodeId, pinName, direction) => this.pinPoint(nodeId, pinName, direction),
            pinColor: type => this.pinColor(type),
            dropOnNothing: wire => this.pickerBinding.openFor(wire)
        }, this.types);
        this.log = new NodesLog(services, this.types);
        this.upload = new NodesImageUpload(services);
        this.runPanel = new NodesRunPanel(services);
        this.parameters = new NodesParameters(services, {
            types: this.types,
            setValue: (nodeId, pinName, value) => this.setValue(nodeId, pinName, value, true),
            readValue: (pin, field) => readPinValue(pin, services.context.values.read(field)),
            show: nodeId => this.log.goToNode(nodeId),
            cloneEditor: region => cloneTemplate(services.root, region),
            pinChoices: () => readPinChoices(services.root.getAttribute(PinChoicesAttribute))
        });

        const menusHost: NodesMenusHost = {
            services,
            types: this.types,
            log: this.log,
            pickerBinding: this.pickerBinding,
            parameters: this.parameters
        };

        this.menus = new NodesMenus(menusHost);

        this.syncPinChoices();
        this.log.setLogOpen(services.context.store.read(services.root, "log") === "open");
        this.log.drawRun();
        this.menus.listen();
    }

    private applyCatalog(catalog: readonly NodeType[]): void {
        this.signatureEpoch++;
        this.types.clear();
        this.typeTitles.clear();

        for (const type of catalog) {
            this.types.set(type.key, type);

            for (const pin of [...type.inputs, ...type.outputs]) {
                if (pin.typeTitle !== null && pin.typeTitle !== undefined)
                    this.typeTitles.set(elementType(pin.type), pin.typeTitle);
            }
        }
    }

    public dispose(): void {
        this.menus.dispose();
        this.catalogWaitingOn = null;
        this.pickerBinding.dispose();
        this.runPanel.dispose();
        this.parameters.dispose();
    }

    public revive(): void {
        this.menus.listen();
        this.pickerBinding.revive();
        this.runPanel.listen();
        this.parameters.draw();
    }

    public inertChanged(): void {
        this.parameters.syncInert();
    }

    private get document(): GraphDocument {
        return this.services.documentState.document;
    }

    // --- the sheet -------------------------------------------------------------------------------------------------------------

    public items(): readonly CanvasItem[] {
        return this.document.nodes;
    }

    public edges(): readonly CanvasEdge[] {
        // The wires are about to be drawn again, over nodes that may have moved: where they end and turn is read afresh.
        this.wires = null;
        this.nodesById = null;

        return this.document.edges;
    }

    public renderItem(item: CanvasItem): HTMLElement {
        const node = item as DocumentNode;
        const context = this.services.context;

        return renderNode(node, this.types.get(node.type), {
            words: context.strings,
            names: context.names,
            states: context.states,
            typeTitles: this.typeTitles,
            icons: context.icons,
            readOnly: this.services.settings.readOnly,
            pinColor: type => this.pinColor(type),
            outputType: (nodeId, pinName) => resolveOutputType(this.document, this.types, nodeId, pinName),
            feedTitle: (nodeId, pinName) => this.feedTitle(nodeId, pinName, new Set()),
            isConnected: (nodeId, pinName, direction) => direction === "in"
                ? edgeInto(this.document, nodeId, pinName) !== undefined
                : this.document.edges.some(edge => edge.fromNode === nodeId && edge.fromPin === pinName),
            onValueChanged: (nodeId, pinName, value) => this.setValue(nodeId, pinName, value),
            onPickImage: (nodeId, pinName) => this.upload.pickImage(nodeId, pinName),
            onImageUploaded: (nodeId, pinName, selectionId, fileName) => this.upload.announce(nodeId, pinName, selectionId, fileName),
            tooltips: context.tooltips,
            number: (value, format) => this.log.formatNumber(value, format),
            date: (value, format) => this.log.formatDate(value, format),
            temporal: context.temporal,
            urls: context.urls,
            cloneEditor: region => cloneTemplate(this.services.root, region),
            setProperty: (component, propertyName, value) => context.properties.set(component, propertyName, value),
            readValue: component => context.values.read(component),
            isRefused: component => context.values.isRefused(component),
            pinChoices: () => readPinChoices(this.services.root.getAttribute(PinChoicesAttribute)),
            maxImageSize: () => readMaxImageSize(this.services.root.getAttribute(context.names.fileMaxSize)),
            missingPins: nodeId => synthesizeMissingPins(this.document, nodeId)
        });
    }

    public itemSignature(item: CanvasItem): string {
        const node = item as DocumentNode;
        const type = this.types.get(node.type);
        const collapsed = node.collapsed === true;
        const size = collapsed ? "" : `${node.width ?? ""},${node.height ?? ""}`;
        let connectivity = "";

        if (type === undefined) {
            connectivity = this.document.edges
                .filter(edge => edge.fromNode === node.id || edge.toNode === node.id)
                .map(edge => (edge.fromNode === node.id ? `out:${edge.fromPin}` : `in:${edge.toPin}`))
                .join("|");
        }
        else if (type.compact === true) {
            const input = type.inputs[0];
            const output = type.outputs[0];
            const inConnected = input !== undefined && edgeInto(this.document, node.id, input.name) !== undefined ? "1" : "0";
            const outConnected = output !== undefined && this.document.edges.some(edge => edge.fromNode === node.id && edge.fromPin === output.name) ? "1" : "0";
            const feed = input === undefined ? "" : (this.feedTitle(node.id, input.name, new Set()) ?? "");
            const outType = output === undefined ? "" : resolveOutputType(this.document, this.types, node.id, output.name);

            connectivity = `${inConnected}:${outConnected}:${feed}:${outType}`;
        }
        else {
            const inputs = type.inputs
                .map(pin => (pin.hasPin !== false && edgeInto(this.document, node.id, pin.name) !== undefined ? "1" : "0"))
                .join("");
            const outputs = type.outputs
                .map(pin => `${this.document.edges.some(edge => edge.fromNode === node.id && edge.fromPin === pin.name) ? "1" : "0"}:${resolveOutputType(this.document, this.types, node.id, pin.name)}`)
                .join("|");

            connectivity = `${inputs};${outputs}`;
        }

        return [
            this.signatureEpoch,
            this.services.settings.readOnly ? 1 : 0,
            node.type,
            node.title ?? "",
            node.color ?? "",
            collapsed ? 1 : 0,
            node.pinned === true ? 1 : 0,
            node.enabled === false ? 0 : 1,
            size,
            connectivity,
            JSON.stringify(node.values)
        ].join("\u001f");
    }

    public updateItemInPlace(item: CanvasItem, element: HTMLElement): void {
        const nextX = String(item.x);
        const nextY = String(item.y);

        if (element.style.getPropertyValue("--ui-graph-node-x") !== nextX)
            element.style.setProperty("--ui-graph-node-x", nextX);

        if (element.style.getPropertyValue("--ui-graph-node-y") !== nextY)
            element.style.setProperty("--ui-graph-node-y", nextY);
    }

    public wordsChanged(): void {
        this.signatureEpoch++;
        this.log.wordsChanged();
        this.pickerBinding.wordsChanged();
    }

    public catalogChanged(): void {
        const catalog = readCatalog(this.services.root.getAttribute(CatalogAttribute));

        this.applyCatalog(catalog);
        this.pickerBinding.setCatalog(catalog);
        this.drawCatalog();
    }

    /** Redraws every node against the new catalogue once no inline editor holds the focus — a redraw would take the caret. */
    private drawCatalog(): void {
        const active = document.activeElement;

        if (active === null || this.services.scene?.contains(active) !== true || !this.isEditor(active)) {
            this.catalogWaitingOn = null;
            this.services.draw();
            this.services.syncMenus?.();
            return;
        }

        this.services.syncMenus?.();

        if (this.catalogWaitingOn === active)
            return;

        this.catalogWaitingOn = active;
        active.addEventListener("focusout", () => setTimeout(() => {
            if (this.catalogWaitingOn !== active)
                return;

            this.catalogWaitingOn = null;
            this.drawCatalog();
        }), { once: true });
    }

    public pinChoicesChanged(): void {
        this.syncPinChoices();
    }

    private syncPinChoices(): void {
        const pinChoices = readPinChoices(this.services.root.getAttribute(PinChoicesAttribute));
        const setProperty = this.services.context.properties.set;

        for (const type of this.types.values()) {
            for (const pin of type.inputs) {
                const options = resolvePinOptions(pin, pinChoices);

                if (options === null)
                    continue;

                for (const node of this.document.nodes) {
                    if (node.type !== type.key || node.collapsed === true)
                        continue;

                    const box = this.services.nodeElements.get(node.id)?.querySelector<HTMLElement>(`[${ValueAttribute}="${CSS.escape(pin.name)}"]`);

                    if (box === null || box === undefined)
                        continue;

                    if (pin.editor === "List") {
                        for (const row of box.querySelectorAll<HTMLElement>(".ui-graph__list-row")) {
                            if (row.firstElementChild !== null)
                                setProperty(row.firstElementChild, "Items", options);
                        }
                    }
                    else if (box.firstElementChild !== null) {
                        setProperty(box.firstElementChild, "Items", options);
                    }
                }

                this.parameters.syncFieldOptions(type.key, pin.name, options);
            }
        }
    }

    public maxImageSizeChanged(): void {
        const fileMaxSizeAttribute = this.services.context.names.fileMaxSize;
        const canvasMaxImageSize = readMaxImageSize(this.services.root.getAttribute(fileMaxSizeAttribute));

        for (const type of this.types.values()) {
            for (const pin of type.inputs) {
                if (pin.editor !== "Image")
                    continue;

                for (const node of this.document.nodes) {
                    if (node.type !== type.key || node.collapsed === true)
                        continue;

                    const field = this.services.nodeElements.get(node.id)?.querySelector<HTMLElement>(`[${ValueAttribute}="${CSS.escape(pin.name)}"]`)?.firstElementChild ?? null;

                    if (field !== null)
                        applyImageSizeLimit(field, fileMaxSizeAttribute, pin, canvasMaxImageSize);
                }
            }
        }
    }

    public itemsDrawn(drawn: ReadonlySet<string>): void {
        this.itemsRedrawn(drawn, drawn);
    }

    public itemsRedrawn(redrawn: ReadonlySet<string>, drawn: ReadonlySet<string>): void {
        this.log.reapplyToNodes(redrawn, drawn);

        // A node's far corner lands on the grid as its near one does, whatever gave it its size — its contents, the kind's least
        // width, a folded head.
        if (this.services.settings.snapping && redrawn.size > 0) {
            const elements: HTMLElement[] = [];

            for (const id of redrawn) {
                const element = this.services.nodeElements.get(id);

                if (element !== undefined)
                    elements.push(element);
            }

            snapBoxes(elements, this.services.settings.gridSize);
        }

        for (const id of [...this.pinOffsets.keys()]) {
            if (!drawn.has(id) || redrawn.has(id))
                this.pinOffsets.delete(id);
        }

        this.nodesById = null;
        this.parameters.draw();
        this.fitFirstDraw();
    }

    /**
     * The first document that holds a node opens whole, as Arrange leaves one and as the layered sheet opens (`CanvasView.fitSheet`:
     * a returning viewer's kept view stands, a hidden canvas fits once shown). An empty first document fits nothing, so a sheet
     * pushed into it later still opens whole.
     */
    private fitFirstDraw(): void {
        if (this.fittedOnce || this.document.nodes.length === 0)
            return;

        this.fittedOnce = true;
        this.services.view.fitSheet();
    }

    public nodeResized(id: string): void {
        this.pinOffsets.delete(id);

        if (this.services.settings.snapping) {
            const element = this.services.nodeElements.get(id);

            if (element !== undefined && element.offsetWidth > 0 && element.offsetHeight > 0)
                snapBoxes([element], this.services.settings.gridSize);
        }
    }

    /** A parameters column aimed at this canvas arrived on the page — drawn after the canvas, or drawn again: its rows are written. */
    public parametersArrived(): void {
        this.parameters.draw();
    }

    public itemColor(item: CanvasItem): string {
        return item.color ?? this.types.get((item as DocumentNode).type)?.color ?? "";
    }

    public edgeEnds(edge: CanvasEdge): EdgeEnds | null {
        this.wires ??= this.readWires();

        return this.wires.get(edge.id) ?? null;
    }

    /** Every wire's two pins, read off the page once per draw, plus each stepped wire's lane (`canvas/lanes.ts`) so wires between two columns don't all turn on one line. */
    private readWires(): Map<string, EdgeEnds> {
        const wires = new Map<string, EdgeEnds>();

        for (const wire of this.document.edges) {
            const from = this.pinPoint(wire.fromNode, wire.fromPin, "out");
            const to = this.pinPoint(wire.toNode, wire.toPin, "in");

            if (from !== null && to !== null)
                wires.set(wire.id, { from, to });
        }

        if (this.services.settings.edgeShape !== "orthogonal")
            return wires;

        const boxes = this.document.nodes.flatMap(node => {
            if (this.services.isMovingNode?.(node.id) === true)
                return [];

            const rect = this.services.nodeRect(node.id);

            return rect === null ? [] : [{ id: node.id, alongStart: rect.x, alongEnd: rect.x + rect.width, acrossStart: rect.y, acrossEnd: rect.y + rect.height }];
        });
        const lanes = assignLanes(this.document.edges.flatMap(wire => {
            const ends = wires.get(wire.id);

            return ends === undefined ? [] : [{
                id: wire.id,
                from: { along: ends.from.x, across: ends.from.y },
                to: { along: ends.to.x, across: ends.to.y },
                source: `${wire.fromNode}:${wire.fromPin}`,
                target: `${wire.toNode}:${wire.toPin}`,
                sourceBox: wire.fromNode,
                targetBox: wire.toNode,
                moving: this.services.isMovingNode?.(wire.fromNode) === true || this.services.isMovingNode?.(wire.toNode) === true
            }];
        }), { boxes });

        for (const [id, lane] of lanes)
            wires.set(id, { ...wires.get(id)!, turns: [lane] });

        return wires;
    }

    /** Every wire that leaves or enters one node, whichever of its pins it hangs on, and the nodes at their other ends. */
    public related(itemId: string): { edges: readonly string[]; items: readonly string[] } {
        const wires = this.document.edges.filter(edge => edge.fromNode === itemId || edge.toNode === itemId);

        return { edges: wires.map(edge => edge.id), items: [itemId, ...wires.map(edge => (edge.fromNode === itemId ? edge.toNode : edge.fromNode))] };
    }

    public edgeColor(edge: CanvasEdge): string {
        const wire = edge as DocumentEdge;

        return this.pinColor(resolveOutputType(this.document, this.types, wire.fromNode, wire.fromPin));
    }

    /** Where a pin sits in canvas coordinates: measured off the page once per node layout and offset from the node's corner while it moves. */
    private pinPoint(nodeId: string, pinName: string, direction: "in" | "out"): Point | null {
        const element = this.services.nodeElements.get(nodeId);

        if (element === undefined)
            return null;

        const node = this.nodeById(nodeId);
        const key = `${direction}:${pinName}`;

        if (node !== undefined) {
            const cached = this.pinOffsets.get(nodeId)?.get(key);

            if (cached !== undefined)
                return { x: node.x + cached.x, y: node.y + cached.y };
        }

        const pin = element.querySelector<HTMLElement>(`[${PinAttribute}="${CSS.escape(pinName)}"][${PinDirectionAttribute}="${direction}"]`);

        if (pin === null)
            return null;

        const center = this.services.centerOf(pin);

        if (node !== undefined && element.offsetWidth > 0 && element.offsetHeight > 0) {
            let offsets = this.pinOffsets.get(nodeId);

            if (offsets === undefined) {
                offsets = new Map<string, Point>();
                this.pinOffsets.set(nodeId, offsets);
            }

            offsets.set(key, { x: center.x - node.x, y: center.y - node.y });
        }

        return center;
    }

    private nodeById(nodeId: string): DocumentNode | undefined {
        if (this.nodesById === null) {
            this.nodesById = new Map<string, DocumentNode>();

            for (const node of this.document.nodes)
                this.nodesById.set(node.id, node);
        }

        return this.nodesById.get(nodeId);
    }

    /** The caption of the output that feeds an input, looking through reroutes to the output the wire first left. */
    private feedTitle(nodeId: string, pinName: string, seen: Set<string>): string | null {
        const edge = edgeInto(this.document, nodeId, pinName);

        if (edge === undefined || seen.has(edge.fromNode))
            return null;

        seen.add(nodeId);

        const from = this.document.nodes.find(candidate => candidate.id === edge.fromNode);
        const type = from === undefined ? undefined : this.types.get(from.type);
        const through = type?.compact === true ? type.inputs[0] : undefined;

        return through !== undefined ? this.feedTitle(edge.fromNode, through.name, seen) : findPin(type, edge.fromPin, true)?.title ?? null;
    }

    /**
     * The colour a pin type wears: a theme series picked by the type's name, cycled by the theme's current series count; the universal
     * pin wears neutral instead.
     */
    private pinColor(type: string): string {
        if (type === AnyType)
            return "var(--ui-text-muted)";

        const known: Record<string, number> = { image: 1, text: 3, boolean: 4, array: 5, number: 6, date: 7, time: 7, datetime: 7 };
        const count = (this.seriesCount ??= this.services.context.colors.count(this.services.root));

        return this.services.context.colors.color((known[type] ?? hash(type) + 1) - 1, count);
    }

    // --- values ------------------------------------------------------------------------------------------------------------------

    /** One value typed into a node's field or the parameters column's; the other is updated in place. */
    private setValue(nodeId: string, pinName: string, value: unknown, fromPanel = false): void {
        const node = this.document.nodes.find(candidate => candidate.id === nodeId);

        if (node === undefined)
            return;

        node.values[pinName] = value;

        const affectsVisibility = this.types.get(node.type)?.inputs.some(pin => pin.visibleWhen === pinName) === true;

        if (fromPanel) {
            const redraw = affectsVisibility || (!node.collapsed && !this.showCommitted(nodeId, pinName, value));

            if (!redraw)
                this.services.refreshItemSignature?.(node);

            this.services.documentState.edited(redraw);
            return;
        }

        this.parameters.showValue(nodeId, pinName, value);

        if (!affectsVisibility)
            this.services.refreshItemSignature?.(node);

        // The nodes redraw only when a pin shown beside this one depends on it.
        this.services.documentState.edited(affectsVisibility);
    }

    /**
     * The value effect: one pin's value, from the server — an edit like any other, undone and saved like one, unless the server
     * already holds it (a node's state as a run left it), when it is no edit at all.
     */
    public setPinValue(nodeId: string, pinName: string, value: unknown, committed: boolean): void {
        const write = (document: GraphDocument): void => {
            const node = document.nodes.find(candidate => candidate.id === nodeId);

            if (node !== undefined)
                node.values[pinName] = value;
        };

        if (!this.document.nodes.some(candidate => candidate.id === nodeId))
            return;

        if (committed) {
            // In place when the pin's own field shows it and nothing hangs on it: a run writes state after every run of a Run all.
            const inPlace = this.showCommitted(nodeId, pinName, value);

            this.parameters.showValue(nodeId, pinName, value);
            this.services.documentState.committed(document => write(document), !inPlace);

            if (inPlace) {
                const updated = this.document.nodes.find(candidate => candidate.id === nodeId);

                if (updated !== undefined)
                    this.services.refreshItemSignature?.(updated);
            }

            return;
        }

        write(this.document);
        this.services.documentState.edited();
    }

    /** Writes a committed value into the field already drawn for it; false when there is none, or another pin's showing hangs on it. */
    private showCommitted(nodeId: string, pinName: string, value: unknown): boolean {
        const node = this.document.nodes.find(candidate => candidate.id === nodeId);
        const type = node === undefined ? undefined : this.types.get(node.type);
        const field = this.services.nodeElements.get(nodeId)?.querySelector<HTMLElement>(`[${ValueAttribute}="${CSS.escape(pinName)}"] > *`);

        if (type === undefined || field === null || field === undefined || type.inputs.some(pin => pin.visibleWhen === pinName))
            return false;

        this.services.context.properties.set(field, "Value", value ?? type.inputs.find(pin => pin.name === pinName)?.defaultValue ?? null);

        return true;
    }

    // --- the run's channel -------------------------------------------------------------------------------------------------------

    /** The status effect: a node's state, progress and message. */
    public setStatus(nodeId: string, state: string, progress: number | null, message: unknown): void {
        this.log.setStatus(nodeId, state, progress, message);
    }

    /** The display effect: what one display pin shows, drawn by the shape the value turns out to have. */
    public setDisplay(nodeId: string, pinName: string, value: unknown): void {
        this.log.setDisplay(nodeId, pinName, value);
    }

    /** The log effect: one line from one node, appended to the canvas's log. */
    public addLog(nodeId: string, level: string, message: unknown): void {
        this.log.addLog(nodeId, level, message);
    }

    /** The run effect: how many of a run's nodes are through, of how many, or why the run was refused whole. */
    public setRunProgress(completed: number, total: number, refusal: unknown = null): void {
        this.log.setRunProgress(completed, total, refusal);
    }

    /**
     * The running effect: a run began or ended. Begun, the save it was asked with has landed (the server runs what it took) though
     * the command answers only at the run's end, so the canvas counts it saved and its other saves go on.
     */
    public setRunning(running: boolean): void {
        if (running)
            this.services.documentState.settle();

        this.runPanel.setRunning(running);
        this.log.setRunning(running);
    }

    public saveCompleted(_success: boolean, reason: string): void {
        this.runPanel.saveCompleted(reason);
    }

    // --- presses -------------------------------------------------------------------------------------------------------------------

    public isEditor(target: Element): boolean {
        // The head's own parts are the node's, not an editor's: a press there drags the node.
        return target.closest(EditorSelector) !== null && target.closest(`[${HeadAttribute}]`) === null;
    }

    public isPanel(target: Element): boolean {
        return target.closest(PanelSelector) !== null;
    }

    public pointerDown(_event: PointerEvent, target: Element): KindDrag | boolean {
        const pin = target.closest<HTMLElement>(`[${PinAttribute}]`);

        if (pin === null || this.services.settings.readOnly)
            return false;

        // A press on a pin is the pin's even when it pulls nothing — an input nothing feeds — rather than a drag of its node.
        return this.wiring.beginConnect(pin) ?? true;
    }

    public chrome(target: Element): boolean {
        if (target.closest("[data-ui-graph-log-toggle]") !== null) {
            this.log.setLogOpen(!this.log.isLogOpen(), true);
            return true;
        }

        const clear = target.closest<HTMLElement>("[data-ui-graph-log-clear]");

        if (clear !== null) {
            if (!this.services.context.states.isInert(clear))
                this.log.clearLog();

            return true;
        }

        const logged = target.closest<HTMLElement>(`[${LogNodeAttribute}]`);

        if (logged !== null) {
            this.log.goToNode(logged.getAttribute(LogNodeAttribute)!);
            return true;
        }

        return false;
    }

    public backgroundDoubleClick(): void {
        this.pickerBinding.open();
    }

    public escape(): void {
        this.pickerBinding.close();
    }

    // --- editing & menus -----------------------------------------------------------------------------------------------------------

    public copy(ids: ReadonlySet<string>): void {
        this.menus.copy(ids);
    }

    public canCopy(id: string): boolean {
        return this.menus.canCopy(id);
    }

    public paste(at?: Point): readonly string[] | null {
        return this.menus.paste(at);
    }

    public canPaste(): boolean {
        return this.menus.canPaste();
    }

    public duplicate(itemIds: ReadonlySet<string>): readonly string[] | null {
        return this.menus.duplicate(itemIds);
    }

    public canDuplicate(id: string): boolean {
        return this.menus.canDuplicate(id);
    }

    public disconnect(itemIds: ReadonlySet<string>): boolean {
        return this.menus.disconnect(itemIds);
    }

    public canDisconnect(id: string): boolean {
        return this.menus.canDisconnect(id);
    }

    public remove(itemIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): boolean {
        return this.menus.remove(itemIds, edgeIds);
    }

    public arrange(sizes: ReadonlyMap<string, { width: number; height: number }>, only: ReadonlySet<string> | undefined): Map<string, Point> {
        const settings = this.services.settings;

        return arrange(this.document, { sizes, only, pinOffset: (nodeId, pinName, direction) => this.pinOffset(nodeId, pinName, direction), gridSize: settings.snapping ? settings.gridSize : 0 });
    }

    public levelTops(id: string, moving: ReadonlySet<string>): number[] {
        const tops: number[] = [];

        for (const edge of this.document.edges) {
            const out = edge.fromNode === id;

            if (!out && edge.toNode !== id)
                continue;

            const partner = this.document.nodes.find(node => node.id === (out ? edge.toNode : edge.fromNode));

            // A wire to a node moving with it keeps its slope whatever the drop; a wire looping back to the node has no level.
            if (partner === undefined || partner.id === id || moving.has(partner.id))
                continue;

            const own = out ? this.pinOffset(id, edge.fromPin, "out") : this.pinOffset(id, edge.toPin, "in");
            const across = out ? this.pinOffset(partner.id, edge.toPin, "in") : this.pinOffset(partner.id, edge.fromPin, "out");

            if (own !== null && across !== null)
                tops.push(partner.y + across - own);
        }

        return tops;
    }

    public levelRuns(moving: ReadonlySet<string>): readonly (readonly string[])[] {
        const order = new Map<string, number>();
        const roots = new Map<string, string>();

        for (const node of this.document.nodes) {
            if (moving.has(node.id)) {
                order.set(node.id, order.size);
                roots.set(node.id, node.id);
            }
        }

        const find = (id: string): string => {
            const parent = roots.get(id)!;

            if (parent === id)
                return id;

            const root = find(parent);

            roots.set(id, root);

            return root;
        };

        for (const edge of this.document.edges) {
            if (edge.fromNode === edge.toNode || !roots.has(edge.fromNode) || !roots.has(edge.toNode))
                continue;

            const fromNode = this.nodeById(edge.fromNode);
            const toNode = this.nodeById(edge.toNode);
            const out = this.pinOffset(edge.fromNode, edge.fromPin, "out");
            const into = this.pinOffset(edge.toNode, edge.toPin, "in");

            if (fromNode === undefined || toNode === undefined || out === null || into === null)
                continue;

            if (Math.abs(fromNode.y + out - (toNode.y + into)) >= 0.5)
                continue;

            const left = find(edge.fromNode);
            const right = find(edge.toNode);

            if (left !== right) {
                const [first, second] = order.get(left)! < order.get(right)! ? [left, right] : [right, left];

                roots.set(second, first);
            }
        }

        const groups = new Map<string, string[]>();

        for (const id of roots.keys()) {
            const root = find(id);
            const list = groups.get(root);

            if (list === undefined)
                groups.set(root, [id]);
            else
                list.push(id);
        }

        return [...groups.values()];
    }

    /** How far below its node's top a pin's middle stands, in canvas units, off the page as the node is drawn now — folded, its pins sit on its head. */
    private pinOffset(nodeId: string, pinName: string, direction: "in" | "out"): number | null {
        const cached = this.pinOffsets.get(nodeId)?.get(`${direction}:${pinName}`);

        if (cached !== undefined)
            return Math.round(cached.y);

        const element = this.services.nodeElements.get(nodeId);
        const pin = this.pinPoint(nodeId, pinName, direction);

        // Whole pixels: read back through the zoom, the offset carries float dust, which would land in the document as a place.
        return element === undefined || pin === null ? null : Math.round(pin.y - (this.services.centerOf(element).y - element.offsetHeight / 2));
    }

    public canEditItems(): boolean {
        return true;
    }

    public renameItem(): boolean {
        return false;
    }

    public paintItem(): boolean {
        return false;
    }

    public hasEdgeMenu(): boolean {
        return true;
    }

    public runCommand(key: string, target: MenuTarget | null): boolean {
        return this.menus.runCommand(key, target);
    }

    public syncMenus(editable: boolean, target: MenuTarget | null): void {
        this.menus.syncMenus(editable, target);
    }
}

function readCatalog(value: string | null): NodeType[] {
    const read = readJson(value);

    return Array.isArray(read) ? (read as NodeType[]) : [];
}

function hash(value: string): number {
    let result = 0;

    for (let index = 0; index < value.length; index++)
        result = (result * 31 + value.charCodeAt(index)) >>> 0;

    return result;
}

/** The type a list's pin holds at its innermost: the element's, which is what the catalogue names. */
function elementType(type: string): string {
    return type.startsWith("array:") ? elementType(type.slice("array:".length)) : type;
}
