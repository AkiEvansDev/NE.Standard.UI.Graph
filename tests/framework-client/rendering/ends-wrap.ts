// Tracks whether a wrapping leading/trailing container (`data-ui-ends-wrap`) has actually wrapped its trailing child onto a second
// line (`data-ui-ends-wrapped`), ONLY for hosts whose children carry single-row vertical offsets (`AlignWithFieldBoxes`,
// `FirstLineOnControl`, `ControlOnTextLine`). Ordinary ends rows run purely in CSS with zero ResizeObserver overhead.

import {
    EndsWrapAttribute, EndsWrappedAttribute, FieldAlignedClass, HasRowBoxAttribute, SliderClass, StackPanelClass,
    StackPanelLineOnLargeClass, StackPanelLineOnMediumClass, StackPanelLineOnSmallClass, StackPanelOnLineBodyClass,
    StackPanelOnLineCaptionClass, StackPanelOnLineDisplayClass, StackPanelOnLineOverlineClass, StackPanelOnLineSubtitleClass,
    StackPanelOnLineTitleClass, VisibilityTierAttributes, writeAttribute
} from "../addressing/dom-attributes.ts";
import { observeComponents } from "../interactions/dom-mutations.ts";
import { observeSize } from "../interactions/element-size.ts";
import { onTierChange } from "./responsive-tier.ts";

const EndsWrapSelector = `[${EndsWrapAttribute}]`;

const OnLineClasses: readonly string[] = [
    StackPanelOnLineDisplayClass,
    StackPanelOnLineTitleClass,
    StackPanelOnLineSubtitleClass,
    StackPanelOnLineBodyClass,
    StackPanelOnLineCaptionClass,
    StackPanelOnLineOverlineClass
];

const WrapStateClasses: readonly string[] = [
    FieldAlignedClass,
    StackPanelLineOnSmallClass,
    StackPanelLineOnMediumClass,
    StackPanelLineOnLargeClass,
    ...OnLineClasses
];

const ObservedAttributes: readonly string[] = [
    "class",
    "hidden",
    EndsWrapAttribute,
    HasRowBoxAttribute,
    ...VisibilityTierAttributes
];

/** Returns whether `host` carries single-row vertical alignment hooks or a pinned row-1 sibling that must adjust when wrapped. */
export function needsEndsWrapState(host: Element): boolean {
    if (hasOnLineClass(host.nextElementSibling))
        return true;

    for (const child of host.children) {
        if (hasWrapStateClass(child) || hasNestedFieldAlignment(child) || hasSoleSliderRowBox(child))
            return true;
    }

    return false;
}

function hasOnLineClass(element: Element | null): boolean {
    if (element === null)
        return false;

    for (const className of OnLineClasses) {
        if (element.classList.contains(className))
            return true;
    }

    return false;
}

function hasWrapStateClass(element: Element): boolean {
    for (const className of WrapStateClasses) {
        if (element.classList.contains(className))
            return true;
    }

    return false;
}

function hasNestedFieldAlignment(child: Element): boolean {
    return child.classList.contains(StackPanelClass)
        && child.children.length === 1
        && child.children[0].classList.contains(FieldAlignedClass);
}

function hasSoleSliderRowBox(element: Element): boolean {
    let current: Element = element;

    while (current.classList.contains(StackPanelClass) && current.children.length === 1)
        current = current.children[0];

    if (!current.classList.contains(SliderClass))
        return false;

    for (const part of current.children) {
        if (part.hasAttribute(HasRowBoxAttribute))
            return true;
    }

    return false;
}

/** Stamps or clears `data-ui-ends-wrapped` on `host` from the rendered vertical positions of its leading and trailing children. */
export function fitEndsWrap(host: Element): boolean {
    if (!needsEndsWrapState(host) || host.children.length < 2) {
        writeAttribute(host, EndsWrappedAttribute, null);
        return false;
    }

    const first = host.children[0];
    const far = host.children[host.children.length - 1];
    const firstRect = first.getBoundingClientRect();
    const farRect = far.getBoundingClientRect();
    const firstShown = firstRect.width > 0 && firstRect.height > 0;
    const farShown = farRect.width > 0 && farRect.height > 0;
    const wrapped = firstShown !== farShown || (firstShown && farShown && farRect.top >= firstRect.bottom - 1);

    writeAttribute(host, EndsWrappedAttribute, wrapped ? "" : null);
    return wrapped;
}

/** Observes only ends-wrap containers with single-row vertical alignment hooks, keeping `data-ui-ends-wrapped` live across resizes and DOM updates. */
export class EndsWrapEngine {
    private readonly root: ParentNode;
    private readonly watched = new Map<Element, () => void>();
    private readonly stopTier: () => void;

    public constructor(options: { root: ParentNode }) {
        this.root = options.root;

        this.scan();
        this.stopTier = onTierChange(() => {
            for (const host of this.watched.keys())
                fitEndsWrap(host);
        });

        observeComponents(this.root, EndsWrapSelector, {
            childList: true,
            attributeFilter: ObservedAttributes,
            removed: () => this.prune()
        }, hosts => {
            for (const host of hosts)
                this.sync(host);
        });
    }

    public dispose(): void {
        this.stopTier();

        for (const stop of this.watched.values())
            stop();

        this.watched.clear();
    }

    private scan(): void {
        if (this.root instanceof Element && this.root.hasAttribute(EndsWrapAttribute))
            this.sync(this.root);

        for (const host of this.root.querySelectorAll(EndsWrapSelector))
            this.sync(host);
    }

    private sync(host: Element): void {
        if (!needsEndsWrapState(host)) {
            this.unwatch(host);
            writeAttribute(host, EndsWrappedAttribute, null);
            return;
        }

        if (!this.watched.has(host))
            this.watched.set(host, observeSize(host, target => fitEndsWrap(target)));

        fitEndsWrap(host);
    }

    private prune(): void {
        for (const host of [...this.watched.keys()]) {
            if (!host.isConnected)
                this.unwatch(host);
        }
    }

    private unwatch(host: Element): void {
        const stop = this.watched.get(host);

        if (stop === undefined)
            return;

        this.watched.delete(host);
        stop();
    }
}
