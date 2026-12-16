// Android's system Back gesture (`CloseWatcher`), wired as one watcher over the stack of open layers — a phone's sheet, an anchored
// popup, a dismissible dialog or lightbox, a side drawer — so one Back closes only the topmost layer even when a command opened two
// layers without separate user activations between them. On fine-pointer desktops `Escape` is already judged by the DOM key pipeline.

// `.ts` on the value imports: `node --test` loads callers of this module directly.
import { registerRuntimeCleanup } from "../runtime/cleanup-scope.ts";

export const BackRankDrawer = 1;
export const BackRankDialog = 2;
export const BackRankPopup = 3;
export const BackRankSheet = 4;

type NativeCloseWatcher = {
    addEventListener(type: "close", listener: () => void, options?: { readonly once?: boolean }): void;
    destroy(): void;
};

type CloseWatcherHost = {
    readonly CloseWatcher?: new () => NativeCloseWatcher;
};

type BackLayer = {
    readonly rank: number;
    readonly close: () => void;
    readonly canAct?: () => boolean;
    readonly element?: Element;
};

const layers: BackLayer[] = [];
let activeWatcher: NativeCloseWatcher | null = null;
let closingFromBack = false;

/**
 * Registers an open layer for Android's Back gesture and answers the cleanup that removes it when the layer closes by any path.
 * Higher `rank` closes ahead of lower `rank`; within one `rank`, the most recently opened layer closes first.
 */
export function pushBackLayer(rank: number, close: () => void, options?: { readonly canAct?: () => boolean; readonly element?: Element }): () => void {
    const layer: BackLayer = { rank, close, canAct: options?.canAct, element: options?.element };

    layers.push(layer);
    registerRuntimeCleanup(() => removeLayer(layer));
    syncWatcher();

    return () => removeLayer(layer);
}

function removeLayer(layer: BackLayer): void {
    const index = layers.indexOf(layer);

    if (index < 0)
        return;

    layers.splice(index, 1);

    if (!closingFromBack)
        syncWatcher();
}

function syncWatcher(): void {
    pruneDisconnected();

    const hasActive = topLayer() !== null;
    const Constructor = hasActive ? watcherConstructor() : undefined;

    if (Constructor === undefined) {
        if (activeWatcher !== null) {
            const current = activeWatcher;

            activeWatcher = null;
            current.destroy();
        }

        return;
    }

    if (activeWatcher !== null)
        return;

    const watcher = new Constructor();

    watcher.addEventListener("close", () => handleWatcherClose(watcher), { once: true });
    activeWatcher = watcher;
}

function handleWatcherClose(watcher: NativeCloseWatcher): void {
    if (activeWatcher !== watcher)
        return;

    activeWatcher = null;

    const target = topLayer();

    if (target === null)
        return;

    const index = layers.indexOf(target);

    if (index >= 0)
        layers.splice(index, 1);

    closingFromBack = true;

    try {
        target.close();
    }
    finally {
        closingFromBack = false;
        syncWatcher();
    }
}

function topLayer(): BackLayer | null {
    let best: BackLayer | null = null;

    for (const layer of layers) {
        if (layer.canAct !== undefined && !layer.canAct())
            continue;

        if (best === null || layer.rank >= best.rank)
            best = layer;
    }

    return best;
}

function pruneDisconnected(): void {
    for (let index = layers.length - 1; index >= 0; index--) {
        const element = layers[index].element;

        if (element !== undefined && (!element.isConnected || element.hasAttribute("hidden")))
            layers.splice(index, 1);
    }
}

function watcherConstructor(): (new () => NativeCloseWatcher) | undefined {
    if (typeof window === "undefined")
        return undefined;

    const Constructor = (window as unknown as CloseWatcherHost).CloseWatcher;

    if (typeof Constructor !== "function")
        return undefined;

    if (typeof matchMedia === "function" && !matchMedia("(pointer: coarse)").matches)
        return undefined;

    return Constructor;
}
