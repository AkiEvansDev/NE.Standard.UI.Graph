import { cssAttributeValue, RootAttribute } from "../addressing/dom-attributes";
import { EntryKey, readEntry } from "../effects/address-history";
import { logElapsed, logWarn } from "../metadata/logger";
import { pageSessionKey } from "../state/session-key";
import type { SoftNavigationMode, WebUIRuntimeOptions } from "./runtime-options";
import { contentRegion, showFromStart } from "./runtime-words";
import { loadWebUIMetadataAsync } from "./metadata-reader";
import {
    captureSideScroll, ClientWindowHeader, collectInitialModules, isSoftNavigableUrl, restoreSideScroll,
    SessionIssuedHeader, SoftNavigationHeader, swapDocumentBody, syncDocumentHeadAsync, tryParseUrl
} from "./soft-navigation-dom";
import { WebUIRuntime } from "./web-ui-runtime";

/** Starts the browser runtime and coordinates cross-route soft navigation over one persistent SignalR connection. */
export async function startManagedWebUIAsync(options: WebUIRuntimeOptions = {}): Promise<WebUIRuntime> {
    const loadedModules = collectInitialModules(document);
    let currentRuntime: WebUIRuntime | null = null;
    let activeAbort: AbortController | null = null;
    let activeSequence = 0;

    const fallbackLoad = (url: string): void => {
        pageSessionKey.load(() => window.location.assign(url));
    };

    const softNavigate = (url: string, mode: SoftNavigationMode): boolean => {
        if (currentRuntime === null)
            return false;

        const target = mode === "popstate"
            ? tryParseUrl(url, window.location.href)
            : isSoftNavigableUrl(url, window.location);

        if (target === null || target.origin !== window.location.origin)
            return false;

        activeAbort?.abort();
        const controller = new AbortController();
        activeAbort = controller;
        const sequence = ++activeSequence;
        const stopProgress = currentRuntime.startSoftNavigationProgress();

        void performSoftNavigationAsync(target, mode, sequence, controller, stopProgress);
        return true;
    };

    const performSoftNavigationAsync = async (
        target: URL,
        mode: SoftNavigationMode,
        sequence: number,
        controller: AbortController,
        stopProgress: () => void
    ): Promise<void> => {
        const started = performance.now();
        const leaving = currentRuntime;

        if (leaving === null)
            return;

        try {
            const savedScroll = captureSideScroll(document);

            await leaving.prepareSoftSwapAsync();
            await pageSessionKey.settled();

            if (controller.signal.aborted || sequence !== activeSequence)
                return;

            const response = await fetch(`${target.pathname}${target.search}`, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    [SoftNavigationHeader]: "1",
                    [ClientWindowHeader]: leaving.windowId
                },
                signal: controller.signal
            });

            if (controller.signal.aborted || sequence !== activeSequence)
                return;

            const contentType = response.headers.get("content-type") ?? "";
            const responseUrl = tryParseUrl(response.url || target.href, window.location.origin);

            if (response.headers.get(SessionIssuedHeader) === "1" || !contentType.includes("text/html") || responseUrl === null || responseUrl.origin !== window.location.origin) {
                fallbackLoad(target.href);
                return;
            }

            const html = await response.text();

            if (controller.signal.aborted || sequence !== activeSequence)
                return;

            const nextDoc = new DOMParser().parseFromString(html, "text/html");

            if (nextDoc.querySelector(`form[${RootAttribute}]`) === null) {
                fallbackLoad(target.href);
                return;
            }

            const [headReady, nextMetadata] = await Promise.all([
                syncDocumentHeadAsync(document, nextDoc, loadedModules, href => import(/* @vite-ignore */ href)),
                loadWebUIMetadataAsync(nextDoc, controller.signal)
            ]);

            if (controller.signal.aborted || sequence !== activeSequence)
                return;

            if (!headReady) {
                fallbackLoad(target.href);
                return;
            }

            const sharedTransport = leaving.sharedTransport;

            leaving.dispose({ keepTransport: true });

            const nextAddress = `${responseUrl.pathname}${responseUrl.search}${target.hash}`;

            if (mode === "push") {
                const nextEntry = (readEntry(window.history.state) ?? 0) + 1;
                window.history.pushState({ [EntryKey]: nextEntry }, "", nextAddress);
            }
            else if (response.redirected) {
                window.history.replaceState(window.history.state, "", nextAddress);
            }

            if (!swapDocumentBody(document, nextDoc, responseUrl.search)) {
                fallbackLoad(target.href);
                return;
            }

            const nextRuntime = new WebUIRuntime({
                ...options,
                metadata: nextMetadata,
                sharedTransport,
                crossRouteSwitch: true,
                softNavigate
            });
            currentRuntime = nextRuntime;

            const startPromise = nextRuntime.startAsync();

            restoreSideScroll(document, savedScroll);
            scrollTargetIntoView(target.hash);
            logElapsed("soft navigation swapped route", started, { route: responseUrl.pathname });

            await startPromise;

            if (currentRuntime === nextRuntime)
                restoreSideScroll(document, savedScroll);
        }
        catch (error) {
            if (controller.signal.aborted || sequence !== activeSequence)
                return;

            logWarn("soft navigation failed; falling back to a full page load.", error);
            fallbackLoad(target.href);
        }
        finally {
            if (activeAbort === controller)
                activeAbort = null;

            stopProgress();
        }
    };

    const initialStarted = performance.now();
    const initialMetadata = options.metadata ?? await loadWebUIMetadataAsync(options.root ?? document);
    const initial = new WebUIRuntime({ ...options, metadata: initialMetadata, softNavigate });
    currentRuntime = initial;
    logElapsed("runtime built", initialStarted);

    await initial.startAsync();

    return initial;
}

function scrollTargetIntoView(hash: string): void {
    if (hash.length > 1) {
        const rawId = hash.slice(1);
        let decoded = rawId;

        try {
            decoded = decodeURIComponent(rawId);
        }
        catch {
            // Keep raw fragment when percent-encoding is malformed.
        }

        const anchor = document.getElementById(decoded) ?? document.querySelector<HTMLElement>(`#${cssAttributeValue(decoded)}`);

        if (anchor !== null) {
            anchor.scrollIntoView({ block: "start", behavior: "instant" });
            return;
        }
    }

    showFromStart(contentRegion(), true);
}
