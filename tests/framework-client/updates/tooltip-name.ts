// The name a control's tooltip gives back when its bound title is pushed empty (*An icon-only button's tooltip name follows the
// tooltip*): an operation of the title's, since the title's value says nothing of the tooltip, reading the words the tooltip's own
// operations last wrote on the component's root.

import { TooltipAttribute, TooltipTitleAttribute } from "../addressing/dom-attributes.ts";
import { inlineMarkupToPlainText } from "../rendering/inline-markup.ts";
import { forgetWords } from "../rendering/client-strings.ts";

/** The operation's kind, as `TextContentRendererBase.TooltipNameOperationKind` spells it on the server. */
export const TooltipNameOperationKind = "tooltip-name";

/** Names `target` by its component's tooltip title or plain tooltip words, or takes the name off where it has neither. */
export function writeTooltipName(component: Element, target: Element, attribute: string): void {
    const title = (component.getAttribute(TooltipTitleAttribute) ?? "").trim();
    const name = title.length > 0 ? title : inlineMarkupToPlainText(component.getAttribute(TooltipAttribute));

    forgetWords(target, attribute);

    if (name.trim().length === 0) {
        if (target.hasAttribute(attribute))
            target.removeAttribute(attribute);

        return;
    }

    if (target.getAttribute(attribute) !== name)
        target.setAttribute(attribute, name);
}
