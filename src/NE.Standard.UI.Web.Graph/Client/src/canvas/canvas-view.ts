// The viewport: pan, zoom, fit, and the corner minimap. Every coordinate a pointer gesture needs — canvas point, viewport point —
// is read off here.

import type { ClientStore, PluginEngineContext } from "ne-standard-ui";
import type { Rect, View } from "./geometry.ts";
import { bounds, fitClearOf, showsAny } from "./geometry.ts";
import type { CanvasGroup, CanvasItem, Point } from "./canvas-model.ts";
import type { CanvasSettings } from "./canvas-settings.ts";
import { GridAttribute, MinimapAttribute, percentText, SideAttribute, topChromeSelector } from "./canvas-dom.ts";

/** What the view reaches on the coordinator: the items and groups on the sheet, and the boxes it measures them by. */
export type CanvasViewHost = {
    items(): readonly CanvasItem[];
    groups(): readonly CanvasGroup[];
    itemColor(item: CanvasItem): string;
    nodeRect(id: string): Rect | null;
    /** A node with what it wears outside its own box — a name under a circle, a chip over it — which Fit has to keep in view too. */
    nodeExtent(id: string): Rect | null;
};

const GridSelector = ".ui-graph__grid";
const GridDrawnAttribute = "data-ui-graph-grid-drawn";
/** Every fourth grid line is a major line; minor lines fade out down to `MinorFadeFloor` as the sheet is zoomed out. */
const MajorCells = 4;
const MinorFadeFloor = 0.16;
/** Duration of the ease-out camera transition for toolbar zoom buttons, Fit, and go-to-node jumps, in milliseconds. */
export const CameraTransitionMs = 160;

/** Extra pixels drawn around the viewport while panning so the SVG grid layer translates on the compositor between redraws. */
const GridOverscan = 256;
/** How long the view rests before it is kept: a pan or a zoom writes it once it stops, not on every frame of it. */
const KeepDelay = 250;

/** Active ease-out camera transition interpolated via `requestAnimationFrame`. */
type CameraTransition = {
    readonly from: View;
    readonly to: View;
    startAt: number | null;
    frame: number;
};

/** How the sheet's own coordinates land in the map's box: one scale, and the drawing centred in what is left over. */
type MinimapPlacement = { readonly scale: number; readonly offsetX: number; readonly offsetY: number };

export class CanvasView {
    private readonly root: HTMLElement;
    private readonly settings: CanvasSettings;
    private readonly context: PluginEngineContext;
    private readonly store: ClientStore;
    private readonly host: CanvasViewHost;

    private readonly viewport: HTMLElement;
    private readonly scene: HTMLElement;
    private readonly grid: HTMLElement | null;
    private readonly gridLines: SVGSVGElement | null;
    private readonly gridMinor: SVGPathElement | null;
    private readonly gridMajor: SVGPathElement | null;
    private readonly zoomLabel: HTMLElement | null;
    private readonly minimap: HTMLElement | null;
    private readonly minimapNodes: HTMLElement | null;
    private readonly minimapView: HTMLElement | null;
    // Cached from the last minimap draw; a pan only writes the scene's transform and must not re-measure the sheet, or every pan
    // frame would force a layout.
    private minimapContent: Rect | null = null;
    private minimapPlace: MinimapPlacement | null = null;
    private minimapBox: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null = null;
    private readonly minimapStyles = new WeakMap<HTMLElement, { left: string; top: string; width: string; height: string; background: string }>();

    private zoomValue = 1;
    // The share the zoom's label last said: a pan writes nothing, and a language switch forgets it so the label is written again.
    private zoomShare = Number.NaN;
    private panXValue = 0;
    private panYValue = 0;
    private gridBaseZoom: number | null = null;
    private gridBasePanX: number | null = null;
    private gridBasePanY: number | null = null;
    private gridStyleZoom = Number.NaN;
    private inGesture = false;
    private gestureViewportRect: DOMRect | null = null;
    private gestureClientLeft = 0;
    private gestureClientTop = 0;
    private gestureViewportWidth = 0;
    private gestureViewportHeight = 0;
    private gestureVisibleWidth = 0;
    private keepPending = false;
    private keepTimer: ReturnType<typeof setTimeout> | undefined;
    // A fit the reader has not panned, zoomed or centred since: fitted again for every new size of the canvas, where a view they
    // moved stays as they left it. The size is the one it was fitted for; a fitted view kept from a visit before stands where it
    // opens at the size it was kept at, and is fitted again at any other (a phone's canvas, after a visit on a desktop).
    private fitted = false;
    private fittedWidth = 0;
    private fittedHeight = 0;
    private stopSizeWatch: (() => void) | null = null;
    // Whether the viewer had a view of this canvas kept before it was first drawn, read before a draw writes one: the sheet's
    // first fit leaves it standing.
    private readonly viewKept: boolean;
    private opened = false;
    private fitPending = false;
    // Watches a canvas asked to fit while it has no size yet, to fit it once it has one.
    private stopOpenWatch: (() => void) | null = null;
    private transition: CameraTransition | null = null;

    public constructor(root: HTMLElement, settings: CanvasSettings, context: PluginEngineContext, host: CanvasViewHost) {
        this.root = root;
        this.settings = settings;
        this.context = context;
        this.store = context.store;
        this.host = host;
        this.viewport = root.querySelector<HTMLElement>(".ui-graph__viewport")!;
        this.scene = root.querySelector<HTMLElement>(".ui-graph__scene")!;
        this.grid = root.querySelector<HTMLElement>(GridSelector);
        this.gridLines = this.grid?.querySelector<SVGSVGElement>(".ui-graph__grid-lines") ?? null;
        this.gridMinor = this.grid?.querySelector<SVGPathElement>(".ui-graph__grid-minor") ?? null;
        this.gridMajor = this.grid?.querySelector<SVGPathElement>(".ui-graph__grid-major") ?? null;
        this.zoomLabel = root.querySelector<HTMLElement>("[data-ui-graph-zoom]");
        this.minimap = root.querySelector<HTMLElement>("[data-ui-graph-map]");
        this.minimapNodes = root.querySelector<HTMLElement>("[data-ui-graph-map-nodes]");
        this.minimapView = root.querySelector<HTMLElement>("[data-ui-graph-map-view]");
        this.viewKept = context.store.readJson(root, "view") !== null;
        this.watchSize();
    }

    /** Watches the canvas's size, from the start and again once a root that left the page is back on it. */
    public watchSize(): void {
        this.stopSizeWatch ??= this.context.observeSize(this.viewport, () => this.viewportResized());

        if (this.fitPending)
            this.fitSheet();
    }

    /** The canvas took another size: a fit the reader left alone is made again for it; a canvas with no size (hidden) waits. */
    private viewportResized(): void {
        this.cancelTransition();
        this.clearGesture();
        this.minimapBox = null;

        const width = this.viewport.clientWidth;
        const height = this.viewport.clientHeight;

        if (width === 0 || height === 0)
            return;

        if (!this.fitted || (width === this.fittedWidth && height === this.fittedHeight)) {
            this.resetGridTransform();
            this.drawGrid();
            this.drawMinimap();
            return;
        }

        // A kept fit meets its first size: it stands there, as a returning viewer's kept view opens.
        if (this.fittedWidth === 0) {
            this.fittedWidth = width;
            this.fittedHeight = height;
            this.resetGridTransform();
            this.drawGrid();
            this.drawMinimap();
            return;
        }

        this.fit(false);
    }

    private clearGesture(): void {
        this.inGesture = false;
        this.gestureViewportRect = null;
        this.gestureClientLeft = 0;
        this.gestureClientTop = 0;
        this.gestureViewportWidth = 0;
        this.gestureViewportHeight = 0;
        this.gestureVisibleWidth = 0;
    }

    private resetGridTransform(): void {
        this.gridBaseZoom = null;
        this.gridBasePanX = null;
        this.gridBasePanY = null;

        if (this.gridLines !== null && Boolean(this.gridLines.style.transform))
            this.gridLines.style.transform = "";

        if (this.gridLines !== null && Boolean(this.gridLines.style.transformOrigin))
            this.gridLines.style.transformOrigin = "";
    }

    /**
     * Draws the sheet's minor and major grid lines on whole pixels of the viewport, so a fractional zoom never splits one line across
     * two pixels while landing its neighbour on one.
     */
    private drawGrid(overscan = 0, panX = this.panXValue, panY = this.panYValue): void {
        if (this.grid === null || this.gridMinor === null || this.gridMajor === null || !this.root.hasAttribute(GridAttribute))
            return;

        const width = this.gestureViewportWidth > 0 ? this.gestureViewportWidth : this.viewport.clientWidth;
        const height = this.gestureViewportHeight > 0 ? this.gestureViewportHeight : this.viewport.clientHeight;
        const step = this.settings.gridSize * this.zoomValue;

        if (width <= 0 || height <= 0 || !(step > 0))
            return;

        const minX = -overscan;
        const maxX = width + overscan;
        const minY = -overscan;
        const maxY = height + overscan;
        const startColumn = Math.floor((minX - panX) / step);
        const endColumn = Math.ceil((maxX - panX) / step);
        const startRow = Math.floor((minY - panY) / step);
        const endRow = Math.ceil((maxY - panY) / step);
        const drawMinor = this.zoomValue > MinorFadeFloor;
        let minor = "";
        let major = "";

        for (let column = startColumn; column <= endColumn; column++) {
            const isMajor = column % MajorCells === 0;

            if (!isMajor && !drawMinor)
                continue;

            const x = Math.round(panX + column * step) + 0.5;

            if (isMajor)
                major += `M${x} ${minY}V${maxY}`;
            else
                minor += `M${x} ${minY}V${maxY}`;
        }

        for (let row = startRow; row <= endRow; row++) {
            const isMajor = row % MajorCells === 0;

            if (!isMajor && !drawMinor)
                continue;

            const y = Math.round(panY + row * step) + 0.5;

            if (isMajor)
                major += `M${minX} ${y}H${maxX}`;
            else
                minor += `M${minX} ${y}H${maxX}`;
        }

        this.gridMinor.setAttribute("d", minor);
        this.gridMajor.setAttribute("d", major);
        this.grid.setAttribute(GridDrawnAttribute, "");
    }

    /** Caches the viewport's box at the start of a pointer gesture so move frames read coordinates without forcing layout. */
    public beginGesture(): void {
        this.cancelTransition();
        this.inGesture = true;

        const width = this.viewport.clientWidth;
        const height = this.viewport.clientHeight;

        if (width <= 0 || height <= 0)
            return;

        this.gestureViewportRect = this.viewport.getBoundingClientRect();
        this.gestureClientLeft = this.viewport.clientLeft;
        this.gestureClientTop = this.viewport.clientTop;
        this.gestureViewportWidth = width;
        this.gestureViewportHeight = height;
        this.gestureVisibleWidth = this.visibleRect().width;
    }

    public endGesture(): void {
        this.clearGesture();

        if (this.gridBasePanX !== null) {
            this.resetGridTransform();
            this.drawGrid();
        }

        if (this.keepPending) {
            this.keepPending = false;
            this.scheduleKeepView();
        }
    }

    /** Cancels any in-flight camera transition immediately, leaving the camera at its current interpolated position. */
    public cancelTransition(): void {
        if (this.transition === null)
            return;

        const frame = this.transition.frame;

        this.transition = null;

        if (typeof globalThis.cancelAnimationFrame === "function")
            globalThis.cancelAnimationFrame(frame);
    }

    /** Lets go of the watches on the canvas's size; the canvas is leaving the page. */
    public dispose(): void {
        this.cancelTransition();
        this.clearGesture();
        this.resetGridTransform();
        this.keepPending = false;
        clearTimeout(this.keepTimer);
        this.keepTimer = undefined;
        this.stopSizeWatch?.();
        this.stopSizeWatch = null;
        this.stopOpenWatch?.();
        this.stopOpenWatch = null;
    }

    public get zoom(): number {
        return this.zoomValue;
    }

    public get panX(): number {
        return this.panXValue;
    }

    public get panY(): number {
        return this.panYValue;
    }

    public get viewportElement(): HTMLElement {
        return this.viewport;
    }

    public restoreView(): void {
        this.cancelTransition();

        const stored = this.store.readJson<{ zoom: number; panX: number; panY: number; fitted?: boolean; width?: number; height?: number }>(this.root, "view");

        if (stored === null)
            return;

        this.zoomValue = Math.min(this.settings.maxZoom, Math.max(this.settings.minZoom, Number(stored.zoom) || 1));
        this.panXValue = Number(stored.panX) || 0;
        this.panYValue = Number(stored.panY) || 0;
        this.fitted = stored.fitted === true;
        // The size a kept fit was made for; one kept before the size was, or a canvas still hidden (no size), takes the one it is
        // first shown at.
        this.fittedWidth = this.fitted ? Number(stored.width) || this.viewport.clientWidth : 0;
        this.fittedHeight = this.fitted ? Number(stored.height) || this.viewport.clientHeight : 0;
    }

    public applyView(): void {
        const dpr = typeof globalThis.devicePixelRatio === "number" && Number.isFinite(globalThis.devicePixelRatio) && globalThis.devicePixelRatio > 0 ? globalThis.devicePixelRatio : 1;
        const tx = Math.round(this.panXValue * dpr) / dpr;
        const ty = Math.round(this.panYValue * dpr) / dpr;

        this.scene.style.transform = `translate(${tx}px, ${ty}px) scale(${this.zoomValue})`;

        // On the grid, the one element that reads them: set on the root, they would restyle every node of the sheet each frame.
        if (this.grid !== null && this.root.hasAttribute(GridAttribute)) {
            if (this.gridStyleZoom !== this.zoomValue) {
                this.gridStyleZoom = this.zoomValue;
                this.grid.style.setProperty("--ui-graph-zoom", String(this.zoomValue));
            }

            if (!this.grid.hasAttribute(GridDrawnAttribute)) {
                this.grid.style.setProperty("--ui-graph-pan-x", `${this.panXValue}px`);
                this.grid.style.setProperty("--ui-graph-pan-y", `${this.panYValue}px`);
            }
        }

        this.resetGridTransform();
        this.drawGrid();
        this.drawZoom();
        this.placeMinimapView();
        // The sheet moved under what floats over it — a node's action bar, a tooltip — with no scroll of its own: told as one, which
        // the page's anchored popups follow and close by as they do a scrolling box's.
        this.viewport.dispatchEvent(new Event("scroll"));
        this.scheduleKeepView();
    }

    private scheduleKeepView(): void {
        if (this.inGesture) {
            this.keepPending = true;
            return;
        }

        clearTimeout(this.keepTimer);
        this.keepTimer = setTimeout(() => this.keepView(), KeepDelay);
    }

    /** The zoom's label, written only when the share it says moved. */
    private drawZoom(): void {
        const share = Math.round(this.zoomValue * 100);

        if (this.zoomLabel === null || share === this.zoomShare)
            return;

        this.zoomShare = share;
        this.zoomLabel.textContent = percentText(this.context, this.zoomLabel, share);
    }

    /** The page's words changed: the zoom's label is written again in them. */
    public wordsChanged(): void {
        this.zoomShare = Number.NaN;
        this.drawZoom();
    }

    /** The view into the browser's store, and the grid's place for the boot script to paint before the engine starts. */
    private keepView(): void {
        this.keepTimer = undefined;
        this.store.write(this.root, "view", JSON.stringify({ zoom: this.zoomValue, panX: this.panXValue, panY: this.panYValue, fitted: this.fitted, width: this.fittedWidth, height: this.fittedHeight }), {
            selector: GridSelector,
            styles: {
                "--ui-graph-zoom": String(this.zoomValue),
                "--ui-graph-pan-x": `${this.panXValue}px`,
                "--ui-graph-pan-y": `${this.panYValue}px`
            }
        });
    }

    /**
     * Whether the present view shows any of the sheet's nodes. A view kept from before the sheet changed under it — its nodes placed
     * anew, or another sheet under the same name — can show none of them, and is let go for a fit.
     */
    public showsAnyItem(): boolean {
        const rects = this.host.items().flatMap(item => this.host.nodeRect(item.id) ?? []);

        const visible = this.visibleRect();

        return showsAny(rects, { zoom: this.zoomValue, panX: this.panXValue, panY: this.panYValue }, visible.width, visible.height);
    }

    /**
     * Shows the sheet whole (Fit), at once where the canvas is shown and else as soon as it is — except the first time a returning
     * viewer opens it: the view they kept stands while it shows some of the sheet. Every later call fits.
     */
    public fitSheet(): void {
        if (this.root.offsetWidth > 0) {
            this.fitPending = false;
            this.fitUnlessKept();
            return;
        }

        this.fitPending = true;
        this.stopOpenWatch ??= this.context.observeSize(this.root, () => {
            if (this.root.offsetWidth === 0)
                return;

            this.fitPending = false;
            this.stopOpenWatch?.();
            this.stopOpenWatch = null;
            this.fitUnlessKept();
        });
    }

    private fitUnlessKept(): void {
        if (this.opened || !this.viewKept || !this.showsAnyItem())
            this.fit(false);

        this.opened = true;
    }

    public fit(animate = true): void {
        const content = this.contentBounds(true);

        if (content === null)
            return;

        const visible = this.visibleRect();
        // Never past its own size: a sheet of three nodes blown up to fill the view reads as a mistake, not as the whole of it.
        const view = fitClearOf(content, visible.width, visible.height, this.settings.minZoom, Math.min(1, this.settings.maxZoom), this.topChrome());

        this.moveTo(view, true, this.viewport.clientWidth, this.viewport.clientHeight, animate);
    }

    /** The boxes of the chrome over the sheet's top edge, in the viewport's own pixels; a hidden part measures as nothing and is passed over. */
    private topChrome(): Rect[] {
        const origin = this.viewport.getBoundingClientRect();
        const left = origin.left + this.viewport.clientLeft;
        const top = origin.top + this.viewport.clientTop;

        return Array.from(this.viewport.querySelectorAll<HTMLElement>(topChromeSelector(this.context.names)), part => {
            const box = part.getBoundingClientRect();

            return { x: box.left - left, y: box.top - top, width: box.width, height: box.height };
        });
    }

    /**
     * What of the viewport the sheet is seen through, in its own pixels: all of it but the trailing side an open side panel (a
     * production graph's plan) covers. Fit, centring, the zoom buttons and the minimap's frame all keep to it.
     */
    public visibleRect(): Rect {
        const side = this.viewport.querySelector<HTMLElement>(`[${SideAttribute}]:not([${this.context.names.collapsed}])`);
        const covered = side === null || side.offsetWidth === 0 ? 0 : this.viewport.clientWidth - side.offsetLeft;

        return { x: 0, y: 0, width: this.viewport.clientWidth - covered, height: this.viewport.clientHeight };
    }

    public zoomBy(factor: number, atX: number, atY: number, animate = false): void {
        const base = animate && this.transition !== null ? this.transition.to : { zoom: this.zoomValue, panX: this.panXValue, panY: this.panYValue };
        const next = Math.min(this.settings.maxZoom, Math.max(this.settings.minZoom, base.zoom * factor));

        if (next === base.zoom)
            return;

        // The point under the pointer stays under it: the pan takes up what the scale moved.
        const sceneX = (atX - base.panX) / base.zoom;
        const sceneY = (atY - base.panY) / base.zoom;

        this.moveTo({ zoom: next, panX: atX - sceneX * next, panY: atY - sceneY * next }, false, 0, 0, animate);
    }

    /** Moves the camera to `target`, interpolating over `CameraTransitionMs` unless synchronous snapping is requested or required. */
    private moveTo(target: View, fitted: boolean, fittedWidth: number, fittedHeight: number, animate: boolean): void {
        this.fitted = fitted;
        this.fittedWidth = fittedWidth;
        this.fittedHeight = fittedHeight;

        const reducedMotion = this.context.motion !== undefined
            ? this.context.motion.prefersReducedMotion()
            : typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches === true;

        if (!animate || typeof globalThis.requestAnimationFrame !== "function" || reducedMotion) {
            this.cancelTransition();
            this.zoomValue = target.zoom;
            this.panXValue = target.panX;
            this.panYValue = target.panY;
            this.applyView();
            return;
        }

        this.cancelTransition();

        if (target.zoom === this.zoomValue && target.panX === this.panXValue && target.panY === this.panYValue) {
            this.scheduleKeepView();
            return;
        }

        const scheduledAt = typeof performance === "object" && typeof performance.now === "function" ? performance.now() : 0;
        const state: CameraTransition = {
            from: { zoom: this.zoomValue, panX: this.panXValue, panY: this.panYValue },
            to: target,
            startAt: null,
            frame: 0
        };

        const step = (timestamp: number): void => {
            if (this.transition !== state)
                return;

            if (state.startAt === null)
                state.startAt = timestamp >= scheduledAt && timestamp - scheduledAt <= CameraTransitionMs ? scheduledAt : timestamp;

            const progress = Math.min(1, Math.max(0, (timestamp - state.startAt) / CameraTransitionMs));

            if (progress >= 1) {
                this.transition = null;
                this.zoomValue = state.to.zoom;
                this.panXValue = state.to.panX;
                this.panYValue = state.to.panY;
                this.applyView();
                return;
            }

            const eased = 1 - (1 - progress) ** 3;

            this.zoomValue = state.from.zoom + (state.to.zoom - state.from.zoom) * eased;
            this.panXValue = state.from.panX + (state.to.panX - state.from.panX) * eased;
            this.panYValue = state.from.panY + (state.to.panY - state.from.panY) * eased;
            this.applyView();

            if (this.transition === state)
                state.frame = globalThis.requestAnimationFrame(step);
        };

        this.transition = state;
        state.frame = globalThis.requestAnimationFrame(step);
    }

    /** A point in the viewport's own pixels as a point on the canvas. */
    public toScene(x: number, y: number): Point {
        return { x: (x - this.panXValue) / this.zoomValue, y: (y - this.panYValue) / this.zoomValue };
    }

    public toViewport(event: PointerEvent | MouseEvent): Point {
        const rect = this.gestureViewportRect;

        if (rect !== null)
            return { x: event.clientX - rect.left - this.gestureClientLeft, y: event.clientY - rect.top - this.gestureClientTop };

        const current = this.viewport.getBoundingClientRect();

        return { x: event.clientX - current.left - this.viewport.clientLeft, y: event.clientY - current.top - this.viewport.clientTop };
    }

    /** A view a pinch made, its zoom already held to the limits. */
    public pinchTo(view: View): void {
        this.cancelTransition();

        if (view.zoom === this.zoomValue && view.panX === this.panXValue && view.panY === this.panYValue)
            return;

        this.zoomValue = view.zoom;
        this.panXValue = view.panX;
        this.panYValue = view.panY;
        this.fitted = false;
        this.applyPinch();
    }

    private applyPinch(): void {
        this.scene.style.transform = `translate(${this.panXValue}px, ${this.panYValue}px) scale(${this.zoomValue})`;
        this.pinchGrid();
        this.drawZoom();
        this.placeMinimapView();
        this.viewport.dispatchEvent(new Event("scroll"));
        this.scheduleKeepView();
    }

    private pinchGrid(): void {
        if (this.grid === null || this.gridMinor === null || this.gridMajor === null || !this.root.hasAttribute(GridAttribute))
            return;

        if (this.gridStyleZoom !== this.zoomValue) {
            this.gridStyleZoom = this.zoomValue;
            this.grid.style.setProperty("--ui-graph-zoom", String(this.zoomValue));
        }

        if (this.gridLines === null) {
            this.drawGrid();
            return;
        }

        const width = this.gestureViewportWidth > 0 ? this.gestureViewportWidth : this.viewport.clientWidth;
        const height = this.gestureViewportHeight > 0 ? this.gestureViewportHeight : this.viewport.clientHeight;
        let scale = this.gridBaseZoom !== null && this.gridBaseZoom > 0 ? this.zoomValue / this.gridBaseZoom : 0;
        let tx = this.gridBasePanX === null ? 0 : this.panXValue - this.gridBasePanX * scale;
        let ty = this.gridBasePanY === null ? 0 : this.panYValue - this.gridBasePanY * scale;
        const crossedMinorFloor = this.gridBaseZoom !== null && (this.zoomValue > MinorFadeFloor) !== (this.gridBaseZoom > MinorFadeFloor);
        const outOfBounds = tx > GridOverscan * scale
            || tx + (width + GridOverscan) * scale < width
            || ty > GridOverscan * scale
            || ty + (height + GridOverscan) * scale < height;

        if (this.gridBaseZoom === null || this.gridBasePanX === null || this.gridBasePanY === null || scale < 0.55 || scale > 1.8 || crossedMinorFloor || outOfBounds) {
            const roundedX = Math.round(this.panXValue);
            const roundedY = Math.round(this.panYValue);

            this.gridBaseZoom = this.zoomValue;
            this.gridBasePanX = roundedX;
            this.gridBasePanY = roundedY;
            this.drawGrid(GridOverscan, roundedX, roundedY);
            scale = 1;
            tx = this.panXValue - roundedX;
            ty = this.panYValue - roundedY;
        }

        this.gridLines.style.transformOrigin = "0 0";
        this.gridLines.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    }

    /** A pan drag: the base pan it started from, plus how far the viewport point has moved since. */
    public dragPan(base: Point, dx: number, dy: number): void {
        this.cancelTransition();

        // A press that has not moved yet leaves a fit fitted.
        if (base.x + dx === this.panXValue && base.y + dy === this.panYValue)
            return;

        this.panXValue = base.x + dx;
        this.panYValue = base.y + dy;
        this.fitted = false;
        this.applyPan();
    }

    private applyPan(): void {
        this.scene.style.transform = `translate(${this.panXValue}px, ${this.panYValue}px) scale(${this.zoomValue})`;
        this.panGrid();
        this.placeMinimapView();
        this.viewport.dispatchEvent(new Event("scroll"));
        this.scheduleKeepView();
    }

    private panGrid(): void {
        if (this.grid === null || this.gridMinor === null || this.gridMajor === null || !this.root.hasAttribute(GridAttribute))
            return;

        if (this.gridStyleZoom !== this.zoomValue) {
            this.gridStyleZoom = this.zoomValue;
            this.grid.style.setProperty("--ui-graph-zoom", String(this.zoomValue));
        }

        if (this.gridLines === null) {
            this.drawGrid();
            return;
        }

        const roundedX = Math.round(this.panXValue);
        const roundedY = Math.round(this.panYValue);

        if (this.gridBaseZoom !== this.zoomValue || this.gridBasePanX === null || this.gridBasePanY === null || Math.abs(roundedX - this.gridBasePanX) > GridOverscan || Math.abs(roundedY - this.gridBasePanY) > GridOverscan) {
            this.gridBaseZoom = this.zoomValue;
            this.gridBasePanX = roundedX;
            this.gridBasePanY = roundedY;
            this.drawGrid(GridOverscan, roundedX, roundedY);
        }

        const hasOrigin = Boolean(this.gridLines.style.transformOrigin);

        if (hasOrigin)
            this.gridLines.style.transformOrigin = "";

        // 2D `translate` rather than `translate3d`: a 3D transform promotes the SVG below `.ui-graph__scene` and forces overlap compositing over node text.
        this.gridLines.style.transform = `translate(${roundedX - this.gridBasePanX}px, ${roundedY - this.gridBasePanY}px)`;
    }

    /**
     * A line's node, or a menu's, brought to the middle of what the run line and the log leave of the view; the focus stays where
     * the press left it — a panel's name keeps its keys off the sheet.
     */
    public centerOnRect(rect: Rect, topOffset: number, bottomOffset: number, animate = true): void {
        const zoom = animate && this.transition !== null ? this.transition.to.zoom : this.zoomValue;
        const panX = this.visibleRect().width / 2 - (rect.x + rect.width / 2) * zoom;
        const panY = topOffset + (this.viewport.clientHeight - topOffset - bottomOffset) / 2 - (rect.y + rect.height / 2) * zoom;

        this.moveTo({ zoom, panX, panY }, false, 0, 0, animate);
    }

    /** Everything the sheet holds, as one rectangle: what Fit fits — with what the nodes wear outside their boxes — and what the map is drawn against. */
    private contentBounds(worn = false): Rect | null {
        const rects: Rect[] = [];

        for (const node of this.host.items()) {
            const rect = worn ? this.host.nodeExtent(node.id) : this.host.nodeRect(node.id);

            if (rect !== null)
                rects.push(rect);
        }

        for (const group of this.host.groups())
            rects.push({ x: group.x, y: group.y, width: group.width, height: group.height });

        return bounds(rects);
    }

    /** Draws the minimap: a box per node against the sheet's bounds, and the in-view region marked over them, in the map's own pixels so a wide sheet isn't squared off. */
    public drawMinimap(): void {
        if (this.minimap === null || this.minimapNodes === null)
            return;

        // A canvas showing no map measures nothing for one: this runs on every frame a node is dragged.
        if (!this.root.hasAttribute(MinimapAttribute)) {
            this.minimapContent = null;
            this.minimapPlace = null;
            this.minimapBox = null;
            return;
        }

        this.minimapContent = this.contentBounds();
        // Shown before it is measured: a box the canvas is still hiding measures as nothing, and the map would hide itself for ever.
        this.minimap.hidden = this.minimapContent === null;

        if (this.minimapContent === null) {
            this.minimapNodes.replaceChildren();
            this.minimapPlace = null;
            this.minimapBox = null;
            return;
        }

        const map = this.minimapPlacement(this.minimapContent);

        this.minimapPlace = map;

        // Nowhere to draw it: a canvas on a tab nobody is looking at has no box of its own to scale against.
        if (!(map.scale > 0)) {
            this.minimapNodes.replaceChildren();
            this.minimap.hidden = true;
            return;
        }

        let cursor = this.minimapNodes.firstElementChild as HTMLElement | null;

        for (const node of this.host.items()) {
            const rect = this.host.nodeRect(node.id);

            if (rect === null)
                continue;

            let box = cursor;

            if (box !== null) {
                cursor = box.nextElementSibling as HTMLElement | null;
            }
            else {
                box = document.createElement("i");
                box.className = "ui-graph__minimap-node";
                this.minimapNodes.append(box);
            }

            const color = this.host.itemColor(node);
            const left = `${map.offsetX + (rect.x - this.minimapContent.x) * map.scale}px`;
            const top = `${map.offsetY + (rect.y - this.minimapContent.y) * map.scale}px`;
            const width = `${Math.max(2, rect.width * map.scale)}px`;
            const height = `${Math.max(2, rect.height * map.scale)}px`;
            const cached = this.minimapStyles.get(box);

            if (cached === undefined) {
                box.style.left = left;
                box.style.top = top;
                box.style.width = width;
                box.style.height = height;
                box.style.background = color;
                this.minimapStyles.set(box, { left, top, width, height, background: color });
            }
            else {
                if (cached.left !== left) {
                    box.style.left = left;
                    cached.left = left;
                }

                if (cached.top !== top) {
                    box.style.top = top;
                    cached.top = top;
                }

                if (cached.width !== width) {
                    box.style.width = width;
                    cached.width = width;
                }

                if (cached.height !== height) {
                    box.style.height = height;
                    cached.height = height;
                }

                if (cached.background !== color) {
                    box.style.background = color;
                    cached.background = color;
                }
            }
        }

        while (cursor !== null) {
            const stale = cursor;
            cursor = cursor.nextElementSibling as HTMLElement | null;
            stale.remove();
        }

        this.placeMinimapView();
    }

    /**
     * Where the content sits inside the map: one scale for both axes, and the drawing centred in what its padding leaves, so no box
     * touches the map's edge or its rounded corners. Offsets count from the map's padding box, where its layers stand.
     */
    private minimapPlacement(content: Rect): MinimapPlacement {
        const minimap = this.minimap;

        if (minimap === null)
            return { scale: 0, offsetX: 0, offsetY: 0 };

        let box = this.minimapBox;

        if (box === null) {
            const clientWidth = minimap.clientWidth;
            const clientHeight = minimap.clientHeight;

            if (clientWidth <= 0 || clientHeight <= 0)
                return { scale: 0, offsetX: 0, offsetY: 0 };

            const style = getComputedStyle(minimap);
            const left = Number.parseFloat(style.paddingLeft) || 0;
            const top = Number.parseFloat(style.paddingTop) || 0;

            box = {
                left,
                top,
                width: clientWidth - left - (Number.parseFloat(style.paddingRight) || 0),
                height: clientHeight - top - (Number.parseFloat(style.paddingBottom) || 0)
            };
            this.minimapBox = box;
        }

        const scale = Math.min(box.width / Math.max(1, content.width), box.height / Math.max(1, content.height));

        return { scale, offsetX: box.left + (box.width - content.width * scale) / 2, offsetY: box.top + (box.height - content.height * scale) / 2 };
    }

    /** The part of the sheet now on screen, over the map. Follows every pan and zoom, which is all a pan has to redraw. */
    private placeMinimapView(): void {
        const map = this.minimapPlace;

        if (this.minimapView === null || this.minimapContent === null || map === null)
            return;

        const visibleWidth = this.gestureVisibleWidth > 0 ? this.gestureVisibleWidth : this.visibleRect().width;
        const viewportHeight = this.gestureViewportHeight > 0 ? this.gestureViewportHeight : this.viewport.clientHeight;
        const view: Rect = {
            x: -this.panXValue / this.zoomValue,
            y: -this.panYValue / this.zoomValue,
            width: visibleWidth / this.zoomValue,
            height: viewportHeight / this.zoomValue
        };

        this.minimapView.style.left = `${map.offsetX + (view.x - this.minimapContent.x) * map.scale}px`;
        this.minimapView.style.top = `${map.offsetY + (view.y - this.minimapContent.y) * map.scale}px`;
        this.minimapView.style.width = `${view.width * map.scale}px`;
        this.minimapView.style.height = `${view.height * map.scale}px`;
    }

    /** The canvas point under a press on the map, which the view is then centred on. */
    public minimapPan(event: PointerEvent): void {
        this.cancelTransition();

        const map = this.minimapPlace;

        if (this.minimap === null || this.minimapContent === null || map === null)
            return;

        // The placement counts from the padding box, inside the map's border.
        const box = this.minimap.getBoundingClientRect();
        const x = this.minimapContent.x + (event.clientX - box.left - this.minimap.clientLeft - map.offsetX) / map.scale;
        const y = this.minimapContent.y + (event.clientY - box.top - this.minimap.clientTop - map.offsetY) / map.scale;

        const visible = this.visibleRect();

        // In the middle of what an open side panel leaves in view, as Fit and centring keep to.
        this.panXValue = visible.width / 2 - x * this.zoomValue;
        this.panYValue = visible.height / 2 - y * this.zoomValue;
        this.fitted = false;
        this.applyView();
    }
}
