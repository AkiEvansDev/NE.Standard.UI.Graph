// Unified loading state for overlay surfaces (dialogs, side drawers, flyout panels): a top-center three-dot wave animated exclusively on
// the compositor (`transform` + `opacity`), either after the pending delay (`subtle`) or at once while veiling stale fields (`fresh`).

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import {
    DialogSurfaceClass,
    FlyoutClass,
    FlyoutContentClass,
    RegionAttribute,
    SheetBackClass,
    SheetHandleClass,
    SurfaceBusyAttribute,
    SurfaceLoaderClass,
    SurfaceLoaderDotClass,
    SurfaceLoadingAttribute,
    SurfaceLoadingModeAttribute,
    SurfaceRevealAttribute
} from "../addressing/dom-attributes.ts";
import type { EventRegistration } from "../events/event-descriptor.ts";
import { PendingDelayMilliseconds } from "../events/pending-mark.ts";
import { observeComponents } from "./dom-mutations.ts";

export type SurfaceLoadingMode = "subtle" | "fresh";

type SurfaceWait = {
    activeCommands: number;
    freshCommands: number;
    boundBusy: boolean;
    timer: number | null;
    shownMode: SurfaceLoadingMode | null;
    revealTimer: number | null;
    inerted: Set<HTMLElement>;
};

const waits = new WeakMap<HTMLElement, SurfaceWait>();
const pendingOpenModes = new WeakMap<HTMLElement, SurfaceLoadingMode>();
const openEventEnds = new WeakMap<Event, () => void>();
const SurfaceSelector = `.${DialogSurfaceClass}, .${FlyoutContentClass}, [${RegionAttribute}="left-side"], [${RegionAttribute}="right-side"]`;
const FreshRevealMilliseconds = 120;

export function normalizeSurfaceLoadingMode(raw: string | number | null | undefined): SurfaceLoadingMode {
    if (raw === 1)
        return "fresh";

    return typeof raw === "string" && raw.toLowerCase() === "fresh" ? "fresh" : "subtle";
}

export function defaultSurfaceLoadingMode(surface: Element): SurfaceLoadingMode {
    return normalizeSurfaceLoadingMode(surface.getAttribute(SurfaceLoadingModeAttribute));
}

export function findLoadingSurface(target: Element | null): HTMLElement | null {
    if (target === null)
        return null;

    if (target.classList.contains(FlyoutClass))
        return target.querySelector<HTMLElement>(`:scope > .${FlyoutContentClass}`);

    return target.closest<HTMLElement>(SurfaceSelector);
}

/** Remembers the mode an `OpenDialogEffect` asked for right before `"open"` dispatches on the dialog's content root. */
export function notePendingOpenMode(surface: HTMLElement, mode: SurfaceLoadingMode | undefined): void {
    if (mode === undefined)
        pendingOpenModes.delete(surface);
    else
        pendingOpenModes.set(surface, mode);
}

/** Begins command-driven loading on `surface`, returning an idempotent cleanup callback invoked when the command settles. */
export function beginSurfaceCommandLoading(surface: HTMLElement, mode?: SurfaceLoadingMode, delayMilliseconds = PendingDelayMilliseconds): () => void {
    const resolvedMode = mode ?? defaultSurfaceLoadingMode(surface);
    const wait = ensureWait(surface);

    wait.activeCommands++;

    if (resolvedMode === "fresh")
        wait.freshCommands++;

    syncSurfaceWait(surface, wait, delayMilliseconds);

    let ended = false;

    return () => {
        if (ended)
            return;

        ended = true;

        const current = waits.get(surface);

        if (current === undefined)
            return;

        if (current.activeCommands > 0)
            current.activeCommands--;

        if (resolvedMode === "fresh" && current.freshCommands > 0)
            current.freshCommands--;

        syncSurfaceWait(surface, current, PendingDelayMilliseconds);
    };
}

/** Clears transient command loading when a surface closes before its in-flight command finishes. */
export function clearSurfaceLoading(surface: HTMLElement | null): void {
    if (surface === null)
        return;

    pendingOpenModes.delete(surface);

    const wait = waits.get(surface);

    if (wait === undefined)
        return;

    wait.activeCommands = 0;
    wait.freshCommands = 0;
    syncSurfaceWait(surface, wait, PendingDelayMilliseconds, false);
}

/** Watches `[data-ui-surface-busy]` on surface roots so controller-bound `SurfaceLoading` drives the same top-center three-dot wave. */
export function startSurfaceBusyObserver(root: ParentNode): () => void {
    const syncRoot = (element: HTMLElement): void => {
        const surface = findLoadingSurface(element);

        if (surface === null)
            return;

        const busy = isSurfaceBoundBusy(surface);
        const wait = waits.get(surface);

        if (!busy && wait === undefined)
            return;

        const target = wait ?? ensureWait(surface);

        target.boundBusy = busy;
        syncSurfaceWait(surface, target, 0);
    };

    for (const busy of root.querySelectorAll<HTMLElement>(`[${SurfaceBusyAttribute}]`))
        syncRoot(busy);

    const observer = observeComponents(root, `[${SurfaceBusyAttribute}], .${FlyoutClass}`, {
        childList: true,
        attributeFilter: [SurfaceBusyAttribute]
    }, elements => {
        for (const element of elements)
            syncRoot(element);
    });

    return () => observer?.disconnect();
}

/** Pipeline hook for `"open"` on dialogs, side drawers, and flyouts carrying a server command (`UIDialog.OnOpen`, `OnDrawerOpen`, `Flyout.OnOpen`). */
export const OpenEvent: { readonly name: string; readonly registration: Omit<EventRegistration, "name"> } = {
    name: "open",
    registration: {
        started: context => {
            if (context.metadata === undefined || context.metadata.showsPending === false)
                return;

            const surface = findLoadingSurface(context.component);

            if (surface === null)
                return;

            const mode = pendingOpenModes.get(surface);

            pendingOpenModes.delete(surface);
            openEventEnds.set(context.domEvent, beginSurfaceCommandLoading(surface, mode));
        },
        completed: context => {
            const end = openEventEnds.get(context.domEvent);

            if (end !== undefined) {
                openEventEnds.delete(context.domEvent);
                end();
            }
        }
    }
};

function isSurfaceBoundBusy(surface: HTMLElement): boolean {
    if (surface.classList.contains(FlyoutContentClass) && surface.parentElement?.hasAttribute(SurfaceBusyAttribute) === true)
        return true;

    for (const child of surface.children) {
        if (child.hasAttribute(SurfaceBusyAttribute))
            return true;
    }

    return false;
}

function ensureWait(surface: HTMLElement): SurfaceWait {
    let wait = waits.get(surface);

    if (wait === undefined) {
        wait = {
            activeCommands: 0,
            freshCommands: 0,
            boundBusy: false,
            timer: null,
            shownMode: null,
            revealTimer: null,
            inerted: new Set<HTMLElement>()
        };
        waits.set(surface, wait);
    }

    return wait;
}

function syncSurfaceWait(surface: HTMLElement, wait: SurfaceWait, delayMilliseconds: number, allowReveal = true): void {
    const busy = wait.activeCommands > 0 || wait.boundBusy;

    if (!busy) {
        cancelTimer(wait);

        const wasFresh = wait.shownMode === "fresh";

        releaseInerted(wait);
        wait.shownMode = null;
        surface.removeAttribute("aria-busy");
        surface.removeAttribute(SurfaceLoadingAttribute);
        removeLoaderElement(surface);

        if (wasFresh && allowReveal && surface.isConnected)
            triggerFreshReveal(surface, wait);

        if (wait.revealTimer === null)
            waits.delete(surface);

        return;
    }

    clearReveal(surface, wait);
    surface.setAttribute("aria-busy", "true");

    const desiredMode: SurfaceLoadingMode = wait.freshCommands > 0 || (wait.boundBusy && defaultSurfaceLoadingMode(surface) === "fresh")
        ? "fresh"
        : "subtle";

    if (desiredMode === "fresh") {
        cancelTimer(wait);
        showSurfaceLoader(surface, wait, "fresh");
        return;
    }

    releaseInerted(wait);

    if (wait.shownMode !== null) {
        showSurfaceLoader(surface, wait, "subtle");
        return;
    }

    if (delayMilliseconds <= 0 || wait.boundBusy) {
        cancelTimer(wait);
        showSurfaceLoader(surface, wait, "subtle");
        return;
    }

    if (wait.timer === null) {
        wait.timer = window.setTimeout(() => {
            wait.timer = null;

            if (wait.activeCommands > 0 || wait.boundBusy)
                showSurfaceLoader(surface, wait, "subtle");
        }, delayMilliseconds);
    }
}

function showSurfaceLoader(surface: HTMLElement, wait: SurfaceWait, mode: SurfaceLoadingMode): void {
    wait.shownMode = mode;
    surface.setAttribute(SurfaceLoadingAttribute, mode);

    if (mode === "fresh")
        applyInertToContent(surface, wait);
    else
        releaseInerted(wait);

    ensureLoaderElement(surface);
}

function applyInertToContent(surface: HTMLElement, wait: SurfaceWait): void {
    for (const child of surface.children) {
        if (!(child instanceof HTMLElement) || isSurfaceChrome(child) || child.hasAttribute("inert"))
            continue;

        child.setAttribute("inert", "");
        wait.inerted.add(child);
    }
}

function releaseInerted(wait: SurfaceWait): void {
    for (const child of wait.inerted)
        child.removeAttribute("inert");

    wait.inerted.clear();
}

function isSurfaceChrome(element: Element): boolean {
    return element.classList.contains(SurfaceLoaderClass) ||
        element.classList.contains(SheetHandleClass) ||
        element.classList.contains(SheetBackClass);
}

function ensureLoaderElement(surface: HTMLElement): void {
    let loader = surface.querySelector<HTMLElement>(`:scope > .${SurfaceLoaderClass}`);

    if (loader === null) {
        const ownerDocument = surface.ownerDocument ?? document;

        loader = ownerDocument.createElement("div");
        loader.className = SurfaceLoaderClass;
        loader.setAttribute("aria-hidden", "true");

        for (let index = 0; index < 3; index++) {
            const dot = ownerDocument.createElement("span");

            dot.className = SurfaceLoaderDotClass;
            loader.append(dot);
        }

        const anchor = surface.querySelector(`:scope > .${SheetHandleClass}`) ?? surface.querySelector(`:scope > .${SheetBackClass}`);

        if (anchor !== null && typeof anchor.after === "function")
            anchor.after(loader);
        else
            surface.prepend(loader);
    }

    const scrollTop = surface.scrollTop;

    if (typeof scrollTop === "number" && scrollTop > 0)
        loader.style.setProperty("--ui-surface-loader-y", `${Math.round(scrollTop)}px`);
    else
        loader.style.removeProperty("--ui-surface-loader-y");
}

function removeLoaderElement(surface: HTMLElement): void {
    surface.querySelector(`:scope > .${SurfaceLoaderClass}`)?.remove();
}

function triggerFreshReveal(surface: HTMLElement, wait: SurfaceWait): void {
    clearReveal(surface, wait);
    surface.setAttribute(SurfaceRevealAttribute, "");
    wait.revealTimer = window.setTimeout(() => {
        wait.revealTimer = null;
        surface.removeAttribute(SurfaceRevealAttribute);

        if (wait.activeCommands === 0 && !wait.boundBusy && wait.shownMode === null)
            waits.delete(surface);
    }, FreshRevealMilliseconds);
}

function clearReveal(surface: HTMLElement, wait: SurfaceWait): void {
    if (wait.revealTimer !== null) {
        window.clearTimeout(wait.revealTimer);
        wait.revealTimer = null;
    }

    surface.removeAttribute(SurfaceRevealAttribute);
}

function cancelTimer(wait: SurfaceWait): void {
    if (wait.timer !== null) {
        window.clearTimeout(wait.timer);
        wait.timer = null;
    }
}
