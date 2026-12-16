// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { AddressKeyAttribute, TabsDefaultAttribute, TabsSelectedAttribute } from "../addressing/dom-attributes.ts";

export type AddressQuerySync = {
    readonly search: () => string;
    readonly mergeQuery: (patch: Readonly<Record<string, unknown>>) => void;
};

function readTabAddressKey(root: Element): string | null {
    const raw = root.getAttribute(AddressKeyAttribute)?.trim() ?? "";

    return raw.length > 0 ? raw : null;
}

/** Seeds a strip's initial selected key from the page's current query string once, before the strip first applies. */
export function seedInitialTabFromQuery(root: HTMLElement, initialized: WeakSet<HTMLElement>, sync: AddressQuerySync | undefined): void {
    if (initialized.has(root))
        return;

    initialized.add(root);

    const addressKey = readTabAddressKey(root);

    if (addressKey === null || sync === undefined)
        return;

    const requested = new URLSearchParams(sync.search()).get(addressKey);

    if (requested !== null && requested.length > 0 && root.getAttribute(TabsSelectedAttribute) !== requested)
        root.setAttribute(TabsSelectedAttribute, requested);
}

/** Writes the strip's settled key into the page's query string (removing the parameter when returning to the strip's default tab). */
export function syncTabToAddressQuery(
    root: HTMLElement,
    selected: string,
    shownKeys: readonly string[],
    revisiting: boolean,
    sync: AddressQuerySync | undefined
): void {
    if (revisiting || sync === undefined || shownKeys.length === 0)
        return;

    const addressKey = readTabAddressKey(root);

    if (addressKey === null)
        return;

    const defaultKey = defaultTabKeyOf(root, shownKeys);

    sync.mergeQuery({ [addressKey]: selected === defaultKey ? null : selected });
}

/** Applies a strip's query key from the initial page URL after hydration when that key was explicitly present in `parameters`. */
export function syncInitialTabAddressKey(
    root: HTMLElement,
    shownKeys: readonly string[],
    parameters: Readonly<Record<string, unknown>> | null,
    select: (key: string) => void
): void {
    const addressKey = readTabAddressKey(root);

    if (addressKey === null)
        return;

    const requested = readRequestedTabKey(parameters, addressKey);

    if (requested === undefined || requested.length === 0)
        return;

    if (shownKeys.length === 0) {
        if (root.getAttribute(TabsSelectedAttribute) !== requested)
            root.setAttribute(TabsSelectedAttribute, requested);

        return;
    }

    const defaultKey = defaultTabKeyOf(root, shownKeys);
    const target = shownKeys.includes(requested) ? requested : defaultKey;

    select(target);
}

/** Restores a strip's selected tab from a popped query parameter map without echoing back into history. */
export function revisitTabAddressKey(
    root: HTMLElement,
    shownKeys: readonly string[],
    parameters: Readonly<Record<string, unknown>> | null,
    select: (key: string) => void
): void {
    const addressKey = readTabAddressKey(root);

    if (addressKey === null)
        return;

    const requested = readRequestedTabKey(parameters, addressKey) ?? "";

    if (shownKeys.length === 0) {
        if (requested.length > 0 && root.getAttribute(TabsSelectedAttribute) !== requested)
            root.setAttribute(TabsSelectedAttribute, requested);

        return;
    }

    const defaultKey = defaultTabKeyOf(root, shownKeys);
    const target = requested.length > 0 && shownKeys.includes(requested) ? requested : defaultKey;

    select(target);
}

function readRequestedTabKey(parameters: Readonly<Record<string, unknown>> | null, addressKey: string): string | undefined {
    if (parameters === null || !Object.hasOwn(parameters, addressKey))
        return undefined;

    const raw = parameters[addressKey];

    if (typeof raw === "string")
        return raw;

    if (Array.isArray(raw) && raw.length > 0) {
        const last: unknown = raw[raw.length - 1];

        return typeof last === "string" ? last : "";
    }

    return "";
}

function defaultTabKeyOf(root: Element, shownKeys: readonly string[]): string {
    const authored = root.getAttribute(TabsDefaultAttribute) ?? "";

    return authored.length > 0 && shownKeys.includes(authored) ? authored : shownKeys[0];
}
