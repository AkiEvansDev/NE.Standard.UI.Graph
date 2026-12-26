// One graph node as a card (icon or picture, title, description, badge) or a circle (picture or icon, titled under it and in its
// tooltip). The title carries the rename field's class; the root the attribute every canvas finds an item by.

import type { DomNames, Icons, Tooltips, Urls } from "ne-standard-ui";
import { hoverTooltip, ItemTitleSelector, nodeRoot } from "../canvas/canvas-dom.ts";
import type { CanvasItem } from "../canvas/canvas-model.ts";
import type { DraftConflict } from "./draft.ts";
import { appendLinkHandles } from "./link-drag.ts";
import type { GraphNode, GraphNodeShape } from "./model.ts";

export type CardViewOptions = {
    readonly names: Pick<DomNames, "badgeClass" | "badgeSurfaceClass" | "badgeTitle" | "badgeTitleClass">;
    readonly icons: Icons;
    readonly tooltips: Tooltips;
    /** The framework's address rule, which a picture is fetched by only where it holds, as the picker and the panel read it. */
    readonly urls: Urls;
    /** The graph's shape, for a node that names none of its own. */
    readonly shape: GraphNodeShape;
    /** Whether the node wears the handle a link is pulled out of. */
    readonly connectable: boolean;
    /** How the server moved this node under the viewer's draft, if it did. */
    readonly conflict: DraftConflict | null;
};

const TitleClass = ItemTitleSelector.slice(1);

export function renderCard(placement: CanvasItem, node: GraphNode, options: CardViewOptions): HTMLElement {
    const round = (node.shape ?? options.shape) === "icon";
    const title = node.title ?? node.id;
    const root = nodeRoot(round ? "ui-graph__node ui-graph__bubble" : "ui-graph__node ui-graph__card", node.id, placement, node.color, options.conflict);

    const face = renderFace(node, round ? "ui-graph__bubble-face" : "ui-graph__card-icon", options);

    if (face !== null)
        root.append(face);

    if (round)
        root.append(renderTitle(title, "ui-graph__bubble-title"));
    else
        root.append(renderText(node, title));

    if (node.badgeTitle !== null) {
        root.setAttribute("data-ui-graph-badged", "");
        root.append(renderBadge(node.badgeTitle, options.names, round ? "ui-graph__bubble-badge" : "ui-graph__card-badge"));
    }

    if (options.connectable)
        appendLinkHandles(root);

    // A circle's title is also what the pointer reads where the node names no words of its own — escaped: a name is no markup.
    const words = node.tooltip ?? (round ? options.tooltips.escape(title) : null);

    if (words !== null)
        hoverTooltip(root, words, options.tooltips);

    return root;
}

/** The node's picture when it has one, else its icon; a circle with neither still draws its face, in the node's colour. */
function renderFace(node: GraphNode, className: string, options: CardViewOptions): HTMLElement | null {
    const round = className === "ui-graph__bubble-face";
    const image = node.image !== null && options.urls.isImageSource(node.image) ? node.image : null;

    if (image === null && node.icon === null && !round)
        return null;

    const face = document.createElement("span");

    face.className = className;
    face.setAttribute("aria-hidden", "true");

    if (image !== null) {
        const picture = document.createElement("img");

        picture.src = image;
        picture.alt = "";
        picture.draggable = false;
        picture.addEventListener("error", () => {
            picture.remove();
            face.removeAttribute("data-ui-graph-picture");

            if (node.icon !== null) {
                const glyph = document.createElement("span");

                options.icons.apply(glyph, node.icon);
                face.append(glyph);
            }
            else if (!round) {
                face.remove();
            }
        }, { once: true });
        face.setAttribute("data-ui-graph-picture", "");
        face.append(picture);
    }
    else if (node.icon !== null) {
        const glyph = document.createElement("span");

        options.icons.apply(glyph, node.icon);
        face.append(glyph);
    }

    return face;
}

function renderText(node: GraphNode, title: string): HTMLElement {
    const text = document.createElement("div");

    text.className = "ui-graph__card-text";
    text.append(renderTitle(title, null));

    if (node.description !== null) {
        const description = document.createElement("span");

        description.className = "ui-graph__card-description";
        description.textContent = node.description;
        text.append(description);
    }

    return text;
}

function renderTitle(title: string, className: string | null): HTMLElement {
    const element = document.createElement("span");

    element.className = className === null ? TitleClass : `${TitleClass} ${className}`;
    element.textContent = title;

    return element;
}

/** The framework's own badge, drawn in its classes, as the log's count is. */
function renderBadge(value: string, names: CardViewOptions["names"], className: string): HTMLElement {
    const badge = document.createElement("span");
    const text = document.createElement("span");

    badge.className = `${names.badgeClass} ${names.badgeSurfaceClass} ${className}`;
    badge.setAttribute(names.badgeTitle, "");
    text.className = names.badgeTitleClass;
    text.textContent = value;
    badge.append(text);

    return badge;
}
