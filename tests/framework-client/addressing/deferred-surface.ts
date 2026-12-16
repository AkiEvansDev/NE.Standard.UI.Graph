import { DialogTemplateAttribute, DrawerTemplateAttribute, FlyoutTemplateAttribute, TabTemplateAttribute } from "./dom-attributes.ts";

/** Whether a `<template>` holds a closed dialog, flyout, unselected tab, or closed side drawer deferred until first shown. */
export function isDeferredSurfaceTemplate(element: Element): boolean {
    return element.hasAttribute(DialogTemplateAttribute) ||
        element.hasAttribute(FlyoutTemplateAttribute) ||
        element.hasAttribute(TabTemplateAttribute) ||
        element.hasAttribute(DrawerTemplateAttribute);
}
