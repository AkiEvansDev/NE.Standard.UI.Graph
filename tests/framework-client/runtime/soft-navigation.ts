import { cssAttributeValue, HydrationAttribute, RootAttribute } from "../addressing/dom-attributes";
import { EntryKey, readEntry } from "../effects/address-history";
import { waitForClosingDrawersAsync } from "../interactions/side-drawer-engine";
import { logElapsed, logWarn } from "../metadata/logger";
import { clientStrings } from "../rendering/client-strings";
import { pageSessionKey } from "../state/session-key";
import type { SoftNavigationMode, WebUIRuntimeOptions } from "./runtime-options";
import { contentRegion, showFromStart } from "./runtime-words";
import { loadWebUIMetadataAsync, prefetchWebUIMetadataBaseline } from "./metadata-reader";
import {
    captureSideScroll, ClientWindowHeader, collectInitialModules, discardSoftNavigationPrefetch, isSoftNavigableUrl,
    MetadataHeader, ModulesHeader, prefetchSoftNavigationAssets, restoreSideScroll, SessionIssuedHeader,
    SoftNavigationHeader, StylesHeader, swapDocumentBody, syncDocumentHeadAsync, tryParseUrl
} from "./soft-navigation-dom";
import type { SoftNavigationAssetPrefetch } from "./soft-navigation-dom";
import { WebUIRuntime } from "./web-ui-runtime";

/** Starts the browser runtime and coordinates cross-route soft navigation over one persistent SignalR connection. */
export async function startManagedWebUIAsync(options: WebUIRuntimeOptions = {}): Promise<WebUIRuntime> {
    const initialRoot = options.root ?? document;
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
        let prefetchedAssets: SoftNavigationAssetPrefetch | undefined;

        if (leaving === null)
            return;

        try {
            const savedScroll = captureSideScroll(document);
            const closingDrawers = waitForClosingDrawersAsync(initialRoot, controller.signal);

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

            const importModule = (href: string): Promise<unknown> => import(/* @vite-ignore */ href);
            const metadataHint = response.headers.get(MetadataHeader);

            if (metadataHint !== null && metadataHint.length > 0)
                prefetchWebUIMetadataBaseline(metadataHint, controller.signal);

            prefetchedAssets = prefetchSoftNavigationAssets(
                document,
                response.headers.get(StylesHeader),
                response.headers.get(ModulesHeader),
                loadedModules,
                importModule
            );

            const html = await response.text();
            await closingDrawers;

            if (controller.signal.aborted || sequence !== activeSequence) {
                discardSoftNavigationPrefetch(prefetchedAssets);
                return;
            }

            const nextDoc = new DOMParser().parseFromString(html, "text/html");

            if (nextDoc.querySelector(`form[${RootAttribute}]`) === null) {
                discardSoftNavigationPrefetch(prefetchedAssets);
                fallbackLoad(target.href);
                return;
            }

            const nextWordsHref = readWordsHrefHint(nextDoc);

            if (nextWordsHref !== null && !clientStrings.holdsTable(nextWordsHref))
                void clientStrings.loadTableAsync(nextWordsHref);

            const [headReady, nextMetadata] = await Promise.all([
                syncDocumentHeadAsync(document, nextDoc, loadedModules, importModule, prefetchedAssets),
                loadWebUIMetadataAsync(nextDoc, controller.signal)
            ]);
            prefetchedAssets = undefined;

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
            discardSoftNavigationPrefetch(prefetchedAssets);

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
    const initialWordsHref = readWordsHrefHint(initialRoot);

    if (initialWordsHref !== null && !clientStrings.holdsTable(initialWordsHref))
        void clientStrings.loadTableAsync(initialWordsHref);

    const initialMetadata = options.metadata ?? await loadWebUIMetadataAsync(initialRoot);
    const initial = new WebUIRuntime({ ...options, metadata: initialMetadata, softNavigate });
    currentRuntime = initial;
    logElapsed("runtime built", initialStarted);

    await initial.startAsync();

    return initial;
}

function readWordsHrefHint(root: ParentNode): string | null {
    const script = root.querySelector<HTMLScriptElement>(`script[type='application/json'][${HydrationAttribute}]`);
    const text = script?.textContent?.trim() ?? "";

    if (text.length === 0)
        return null;

    try {
        const parsed = JSON.parse(text) as { readonly words?: { readonly href?: unknown } | null } | null;
        return typeof parsed?.words?.href === "string" && parsed.words.href.length > 0 ? parsed.words.href : null;
    }
    catch {
        return null;
    }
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
