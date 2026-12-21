// The collections of hosts inside an item template (a select's options in every row), kept as last sent so a row built later is
// drawn with them: the server sends such a collection once, to no row, and a row built later would clone an empty host. And a row's
// own collection for a part of it not drawn yet — its menu (`row-menus.ts`), drawn when it is wanted —, kept by the row it is
// addressed to, so the part is drawn with it.

// `node --test` loads this module as it is: `.ts` on the value imports, `import type` on the rest.
import { hasWildcardDynamicParameter, matchesDynamicParameterPrefix } from "../addressing/dynamic-parameters.ts";
import { getCollectionUpdateAction, getIdValue, rowKeysText } from "../metadata/metadata-index.ts";
import type { ServerCollectionChangeUIUpdate, ServerCollectionItemChange } from "../metadata/metadata-index";

/** One held row: its key and the item it stands for. */
export type HeldRow = {
    readonly key: string;
    readonly item: unknown;
};

/** A row's own collection held for a part not drawn yet: its component, the rows it stands in, and its rows. */
type HeldRowCollection = {
    readonly componentId: number;
    readonly dynamicParameters: readonly unknown[];
    rows: HeldRow[];
};

export class HeldCollections {
    // By component: only a collection addressed to no row is held here, which is the one every row's copy of the host shares.
    private readonly collections = new Map<number, HeldRow[]>();
    // By component and the rows it stands in: a row's own collection of a part not drawn yet.
    private readonly rowCollections = new Map<string, HeldRowCollection>();
    private readonly wildcardRowComponents = new Set<number>();
    // A row's host emptied for the collection it shares and not drawn from it yet, by that collection's component.
    private readonly waiting = new WeakMap<object, number>();
    // A row's host waiting for its own row-scoped collection to be drawn once attached to the page, unless hydrated synchronously first.
    private readonly rowWaiting = new WeakSet<object>();

    /** The collection as it now stands, in order: a refill replaces what was held. */
    public hold(componentId: number, items: readonly ServerCollectionItemChange[]): void {
        this.collections.set(componentId, toRows(items));
    }

    /** One change applied to the held collection, as a host applies it to its rows; a change to a collection not held starts one. */
    public apply(update: ServerCollectionChangeUIUpdate): void {
        const componentId = getIdValue(update.component?.id);
        let rows = this.collections.get(componentId);

        if (rows === undefined) {
            rows = [];
            this.collections.set(componentId, rows);
        }

        applyChange(rows, update);
    }

    /** Lets go of the rows held for a component (both shared and row-scoped) once its surface is mounted. */
    public forget(componentId: number): void {
        this.collections.delete(componentId);
        this.wildcardRowComponents.delete(componentId);

        for (const [key, held] of this.rowCollections) {
            if (held.componentId === componentId)
                this.rowCollections.delete(key);
        }
    }

    /** The rows held for a component, or none where nothing was. */
    public get(componentId: number): readonly HeldRow[] | undefined {
        return this.collections.get(componentId);
    }

    /** A row's own collection as it now stands, held for its part drawn later: a refill replaces what was held. */
    public holdRow(componentId: number, dynamicParameters: readonly unknown[], items: readonly ServerCollectionItemChange[]): void {
        if (hasWildcardDynamicParameter(dynamicParameters))
            this.wildcardRowComponents.add(componentId);

        this.rowCollections.set(rowCollectionKey(componentId, dynamicParameters), { componentId, dynamicParameters, rows: toRows(items) });
    }

    /** One change applied to a row's own held collection; a change to one not held starts it. */
    public applyRow(update: ServerCollectionChangeUIUpdate): void {
        const componentId = getIdValue(update.component?.id);
        const dynamicParameters = update.component?.dynamicParameters ?? [];

        if (hasWildcardDynamicParameter(dynamicParameters))
            this.wildcardRowComponents.add(componentId);

        const key = rowCollectionKey(componentId, dynamicParameters);
        let held = this.rowCollections.get(key);

        if (held === undefined) {
            held = { componentId, dynamicParameters, rows: [] };
            this.rowCollections.set(key, held);
        }

        applyChange(held.rows, update);
    }

    /** The rows a row's own collection holds, or none where nothing was. */
    public getRow(componentId: number, dynamicParameters: readonly unknown[]): readonly HeldRow[] | undefined {
        return this.rowCollections.get(rowCollectionKey(componentId, dynamicParameters))?.rows;
    }

    /** Finds the most specific held row-scoped or ancestor/scope-wildcard collection matching `dynamicParameters`. */
    public resolveRow(componentId: number, dynamicParameters: readonly unknown[]): { readonly parameters: readonly unknown[]; readonly items: readonly HeldRow[] } | undefined {
        for (let length = dynamicParameters.length; length >= 1; length--) {
            const candidate = length === dynamicParameters.length ? dynamicParameters : dynamicParameters.slice(0, length);
            const items = this.getRow(componentId, candidate);

            if (items !== undefined)
                return { parameters: candidate, items };
        }

        if (!this.wildcardRowComponents.has(componentId))
            return undefined;

        let best: HeldRowCollection | undefined;
        let bestConcrete = -1;

        for (const held of this.rowCollections.values()) {
            if (held.componentId !== componentId || !matchesDynamicParameterPrefix(dynamicParameters, held.dynamicParameters))
                continue;

            const concrete = countConcreteParameters(held.dynamicParameters);

            if (best === undefined
                || held.dynamicParameters.length > best.dynamicParameters.length
                || (held.dynamicParameters.length === best.dynamicParameters.length && concrete > bestConcrete)) {
                best = held;
                bestConcrete = concrete;
            }
        }

        return best === undefined ? undefined : { parameters: best.dynamicParameters, items: best.rows };
    }

    /** Whether any row's own collection is currently held for `componentId`. */
    public hasRows(componentId: number): boolean {
        for (const held of this.rowCollections.values()) {
            if (held.componentId === componentId)
                return true;
        }

        return false;
    }

    /** Lets go of one row's own held collection once its host has been mounted and populated. */
    public forgetRow(componentId: number, dynamicParameters: readonly unknown[]): void {
        this.rowCollections.delete(rowCollectionKey(componentId, dynamicParameters));
    }

    /** Drops row-scoped collections whose component no longer waits in any unmounted surface, lazy row menu, ancestor-shared template, or virtualized host. */
    public pruneRows(canDrop: (componentId: number, dynamicParameters: readonly unknown[]) => boolean): void {
        for (const [key, held] of this.rowCollections) {
            if (canDrop(held.componentId, held.dynamicParameters))
                this.rowCollections.delete(key);
        }
    }

    /**
     * Lets go of the rows' own collections held under rows taken away: those of the components `belongs` names, standing in the row
     * `prefix` keys or in one below it.
     */
    public forgetRows(prefix: readonly unknown[], belongs: (componentId: number) => boolean, minLength = prefix.length): boolean {
        let removed = false;

        for (const [key, held] of this.rowCollections) {
            if (belongs(held.componentId) && matchesOwnedPrefix(held.dynamicParameters, prefix, minLength)) {
                this.rowCollections.delete(key);
                removed = true;
            }
        }

        return removed;
    }

    /**
     * Writes `key`'s held item anew in a component's collection — shared where `dynamicParameters` names no row, else that row's own
     * — as a patch to the part writes the item a drawn row holds; false where none holds it.
     */
    public writeItem(componentId: number, dynamicParameters: readonly unknown[], key: string, write: (item: unknown) => unknown): boolean {
        const rows = dynamicParameters.length === 0 ? this.collections.get(componentId) : this.rowCollections.get(rowCollectionKey(componentId, dynamicParameters))?.rows;
        const at = rows === undefined ? -1 : rows.findIndex(row => row.key === key);

        if (rows === undefined || at < 0)
            return false;

        rows[at] = { key, item: write(cloneItemValue(rows[at].item)) };

        return true;
    }

    /** Every held row, shared or a row's own, with the component holding it. */
    public forEachRow(visit: (componentId: number, row: HeldRow) => void): void {
        for (const [componentId, rows] of this.collections) {
            for (const row of rows)
                visit(componentId, row);
        }

        for (const held of this.rowCollections.values()) {
            for (const row of held.rows)
                visit(held.componentId, row);
        }
    }

    /** A row's host, just emptied, is to be drawn from the collection held for `componentId` once the row is on the page. */
    public markWaiting(host: object, componentId: number): void {
        this.waiting.set(host, componentId);
    }

    /** Whether a host waits to be drawn: a change to its collection passes it by, since the held rows have taken it already. */
    public isWaiting(host: object): boolean {
        return this.waiting.has(host);
    }

    /** The rows a waiting host is drawn from, as they stand now with every change since it was emptied, the host no longer waiting. */
    public takeWaiting(host: object): readonly HeldRow[] | undefined {
        const componentId = this.waiting.get(host);

        if (componentId === undefined)
            return undefined;

        this.waiting.delete(host);

        return this.collections.get(componentId);
    }

    /** Marks a newly cloned row host to check for a held row-scoped collection once attached, unless hydrated synchronously first. */
    public markRowWaiting(host: object): void {
        this.rowWaiting.add(host);
    }

    /** Whether a newly cloned row host still waits for its held row-scoped or ancestor-shared collection to hydrate on microtask. */
    public isRowWaiting(host: object): boolean {
        return this.rowWaiting.has(host);
    }

    /** Clears a pending row-scoped waiting mark when `hydrateMountedHosts` populates the host synchronously. */
    public clearRowWaiting(host: object): void {
        this.rowWaiting.delete(host);
    }

    /** Consumes a pending row-scoped waiting mark, returning true when the host still needs microtask hydration. */
    public takeRowWaiting(host: object): boolean {
        if (!this.rowWaiting.has(host))
            return false;

        this.rowWaiting.delete(host);
        return true;
    }
}

/** One change applied to held rows, as a host applies it to its own. */
function applyChange(rows: HeldRow[], update: ServerCollectionChangeUIUpdate): void {
    switch (getCollectionUpdateAction(update.action)) {
        case "Insert":
            for (const change of update.items ?? [])
                insertRow(rows, change);
            break;
        case "Remove":
            for (const change of update.items ?? [])
                removeRow(rows, change.key);
            break;
        case "Replace":
            for (const change of update.items ?? [])
                replaceRow(rows, change);
            break;
        case "Move":
            for (const move of update.moves ?? [])
                moveRow(rows, move.key, move.newIndex);
            break;
        case "Reset":
            rows.length = 0;
            break;
        default:
            break;
    }
}

function rowCollectionKey(componentId: number, dynamicParameters: readonly unknown[]): string {
    return `${componentId}:${rowKeysText(dynamicParameters)}`;
}

function matchesOwnedPrefix(parameters: readonly unknown[], prefix: readonly unknown[], minLength: number): boolean {
    if (parameters.length < Math.max(prefix.length, minLength))
        return false;

    if (minLength > prefix.length && (parameters[minLength - 1] === null || parameters[minLength - 1] === undefined))
        return false;

    return matchesDynamicParameterPrefix(parameters, prefix);
}

function countConcreteParameters(parameters: readonly unknown[]): number {
    let count = 0;

    for (let index = 0; index < parameters.length; index++) {
        if (parameters[index] !== null && parameters[index] !== undefined)
            count++;
    }

    return count;
}

function toRows(items: readonly ServerCollectionItemChange[]): HeldRow[] {
    const rows: HeldRow[] = [];

    for (const change of items) {
        if (typeof change.key === "string")
            rows.push({ key: change.key, item: change.item });
    }

    return rows;
}

// At its index, as a host places a row by source index; past the end, or with none, at the end.
function insertRow(rows: HeldRow[], change: ServerCollectionItemChange): void {
    if (typeof change.key !== "string")
        return;

    removeRow(rows, change.key);
    rows.splice(clampIndex(change.index, rows.length), 0, { key: change.key, item: change.item });
}

function removeRow(rows: HeldRow[], key: string | null | undefined): void {
    const at = rows.findIndex(row => row.key === key);

    if (at >= 0)
        rows.splice(at, 1);
}

// In the old row's place; a row the collection did not hold goes where the change says, as an insert.
function replaceRow(rows: HeldRow[], change: ServerCollectionItemChange): void {
    if (typeof change.key !== "string")
        return;

    const at = rows.findIndex(row => row.key === (change.oldKey ?? change.key));

    if (at < 0) {
        insertRow(rows, change);
        return;
    }

    rows[at] = { key: change.key, item: change.item };
}

function moveRow(rows: HeldRow[], key: string | null | undefined, newIndex: number | null | undefined): void {
    const at = rows.findIndex(row => row.key === key);

    if (at < 0)
        return;

    const [row] = rows.splice(at, 1);

    rows.splice(clampIndex(newIndex, rows.length), 0, row);
}

function clampIndex(index: number | null | undefined, length: number): number {
    return typeof index === "number" && index >= 0 && index < length ? index : length;
}

function cloneItemValue(value: unknown): unknown {
    if (Array.isArray(value))
        return value.map(cloneItemValue);

    if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const copy: Record<string, unknown> = {};

        for (const [key, entry] of Object.entries(value))
            copy[key] = cloneItemValue(entry);

        return copy;
    }

    return value;
}
