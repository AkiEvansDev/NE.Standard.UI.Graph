// `.ts` on value imports and `import type` for types so `node --test` loads this module directly.
import { ComponentIdAttribute, cssAttributeValue } from "../addressing/dom-attributes.ts";
import type { DomRegistry } from "../addressing/dom-registry.ts";
import { endsWithDynamicParameters } from "../addressing/dynamic-parameters.ts";
import type { ItemsTemplateRenderer } from "../items/items-template-renderer.ts";
import { logElapsed } from "../metadata/logger.ts";
import { getIdValue } from "../metadata/metadata-index.ts";
import type { MetadataIndex } from "../metadata/metadata-index.ts";
import { clientStrings, forEachSubtree } from "../rendering/client-strings.ts";
import { applyPageCultures } from "../rendering/page-culture.ts";
import type { PropertyPatchEngine } from "../updates/property-patch-engine.ts";
import type { WebHydrationPayload } from "./web-hydration.ts";

/**
 * Writes the page's words again in the table's language — marks, rendered values, sent values, built rows — then the title and
 * lang; with `only`, only the words holding what it reads — a moment, or any value the page writes itself.
 */
export function rewritePageWords(
    root: ParentNode,
    dom: DomRegistry,
    metadata: MetadataIndex,
    hydration: WebHydrationPayload | null,
    culturesLanguage: string,
    propertyPatchEngine: PropertyPatchEngine,
    itemsRenderer: ItemsTemplateRenderer,
    only?: (value: unknown) => boolean
): string {
    const started = performance.now();
    let nextCulturesLanguage = culturesLanguage;

    // A package may have put parts on the page meanwhile (a grid's open detail) that the index has not seen; on a periodic `only` tick
    // (`holdsMoment`), invalidate lazily only when a static or pushed non-row value actually matches.
    let domInvalidated = false;
    const ensureDomInvalidated = (): void => {
        if (!domInvalidated) {
            domInvalidated = true;
            dom.invalidate();
        }
    };

    if (only === undefined)
        ensureDomInvalidated();

    // First: the packs are what a number field and a package's cells draw again by, as they hear the change.
    if (clientStrings.language !== nextCulturesLanguage) {
        nextCulturesLanguage = clientStrings.language;
        forEachSubtree(root, subtree => applyPageCultures(subtree, clientStrings.number, clientStrings.temporal));
    }

    // Later over earlier: a row's own words last.
    clientStrings.rewriteMarks(root, only);
    const rewroteTemplates = rewriteStaticWords(root, dom, metadata, propertyPatchEngine, only, ensureDomInvalidated);

    if (only === undefined || rewroteTemplates)
        itemsRenderer.invalidateTemplatePlans();

    propertyPatchEngine.rewriteWords(only, ensureDomInvalidated);
    itemsRenderer.rewriteRowWords(root, only);

    const title = hydration?.title ?? null;

    if (title !== null && (only === undefined || only(title))) {
        const words = String(clientStrings.resolve(title, true));

        if (document.title !== words)
            document.title = words;
    }

    if (clientStrings.language.length > 0 && document.documentElement.lang !== clientStrings.language)
        document.documentElement.lang = clientStrings.language;

    logElapsed(only === undefined ? "page's words written again" : "page's written values written again", started, { language: clientStrings.language });
    return nextCulturesLanguage;
}

/** The values the page was rendered with — only those `only` names, where given — on every instance and inside the templates rows are built from. */
function rewriteStaticWords(
    root: ParentNode,
    dom: DomRegistry,
    metadata: MetadataIndex,
    propertyPatchEngine: PropertyPatchEngine,
    only?: (value: unknown) => boolean,
    beforeMatch?: () => void
): boolean {
    const words = only === undefined ? metadata.getWords() : metadata.getWords().filter(word => only(word.key));

    if (words.length === 0)
        return false;

    beforeMatch?.();

    const templates: ParentNode[] = [];
    let rewroteTemplates = false;

    forEachSubtree(root, subtree => {
        if (subtree !== root)
            templates.push(subtree);
    });

    for (const word of words) {
        const componentId = getIdValue(word.componentId);
        const reference = { componentId, propertyId: word.propertyId };
        const parameters = word.dynamicParameters ?? [];

        for (const component of findWordInstances(dom, componentId, parameters))
            propertyPatchEngine.rewriteStatic(component, reference, word.key);

        for (const template of templates) {
            for (const component of template.querySelectorAll(`[${ComponentIdAttribute}="${cssAttributeValue(componentId)}"]`)) {
                if (endsWithDynamicParameters(component, parameters)) {
                    propertyPatchEngine.rewriteStatic(component, reference, word.key);
                    rewroteTemplates = true;
                }
            }
        }
    }

    return rewroteTemplates;
}

/** The instances a recorded word belongs to: every copy for one without row keys, else those whose rows end with its keys. */
function findWordInstances(dom: DomRegistry, componentId: number, parameters: readonly unknown[]): Element[] {
    // A word with no row keys is every copy's: a package's clones of the component as well as the one the server drew.
    if (parameters.length === 0)
        return dom.findEveryComponent(componentId);

    const exact = dom.findAllComponents(componentId, parameters);

    if (exact.length > 0)
        return exact;

    // A word inside a template names only its inner rows' keys (a cell editor's option): it is that option in every row's copy.
    return dom.findAllComponents(componentId, []).filter(component => endsWithDynamicParameters(component, parameters));
}
