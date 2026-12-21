import { DeferredAssetsAttribute, DialogTemplateAttribute, DrawerTemplateAttribute, FlyoutTemplateAttribute, TabTemplateAttribute } from "./dom-attributes.ts";

const pendingDeferredAssetSurfaces = new WeakSet<Element>();

/** Whether a `<template>` holds a closed dialog, flyout, unselected tab, or closed side drawer deferred until first shown. */
export function isDeferredSurfaceTemplate(element: Element): boolean {
    return element.hasAttribute(DialogTemplateAttribute) ||
        element.hasAttribute(FlyoutTemplateAttribute) ||
        element.hasAttribute(TabTemplateAttribute) ||
        element.hasAttribute(DrawerTemplateAttribute);
}

/** Marks or clears a surface whose deferred add-on stylesheets or modules are currently loading asynchronously. */
export function markDeferredAssetsPending(surface: Element, pending: boolean): void {
    if (pending)
        pendingDeferredAssetSurfaces.add(surface);
    else
        pendingDeferredAssetSurfaces.delete(surface);
}

/** Whether `element` sits inside a surface whose deferred add-on bundles have not finished loading yet. */
export function isAwaitingDeferredAssets(element: Element): boolean {
    let current: Element | null = element;

    while (current !== null) {
        if (pendingDeferredAssetSurfaces.has(current) || current.hasAttribute(DeferredAssetsAttribute))
            return true;

        current = current.parentElement;
    }

    return false;
}
