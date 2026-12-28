// The client's half of ItemsCollectionRendererBase.RenderRowContextMenuButton, and the shared trigger button constructor used by
// menu-row-decorator.ts as well: mirrors WebComponentRendererBase.RenderContextMenuTriggerButton.

// `.ts` on the value imports: `node --test` loads this module as it is.
import { ContextMenuTriggerAttribute, EventBoundaryAttribute, RowMoreClass, SmallGhostButtonClasses } from "../addressing/dom-attributes.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import type { RowDecoratorContext, RowDecoratorRegistration } from "./row-decorators.ts";

export const RowMoreDecorator: RowDecoratorRegistration = { kind: "more", decorate: decorateRowMore };

function decorateRowMore(context: RowDecoratorContext): void {
    context.row.append(createContextMenuTriggerButton(RowMoreClass));
}

/** Creates the always-visible trailing `⋮` button opening the nearest owner's `ContextMenu` on click. */
export function createContextMenuTriggerButton(className: string): HTMLButtonElement {
    const more = document.createElement("button");

    more.className = `${className} ${SmallGhostButtonClasses}`;
    more.setAttribute("type", "button");
    more.setAttribute(ContextMenuTriggerAttribute, "");
    more.setAttribute(EventBoundaryAttribute, "");
    more.setAttribute("tabindex", "-1");
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    clientStrings.write(more, "aria-label", "ui.actionbar.more");

    return more;
}
