/** Resolves once the document is parsed and its deferred and module scripts have run: at once if DOMContentLoaded has already fired. */
export function documentParsedAsync(): Promise<void> {
    const navigation = typeof performance === "object" && typeof performance.getEntriesByType === "function"
        ? performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
        : undefined;

    if ((document.readyState !== "loading" && document.readyState !== "interactive") || (navigation !== undefined && navigation.domContentLoadedEventStart > 0))
        return Promise.resolve();

    return new Promise(resolve => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }));
}
