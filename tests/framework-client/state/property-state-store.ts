import { getIdValue, rowKeysText } from "../metadata/metadata-index.ts";
import type { WebRenderPropertyReferenceMetadata } from "../metadata/metadata-index.ts";
import { areValuesEqual } from "./value-equality.ts";

/** A row an entry was written under: the items host's component, the host's own dynamic parameters and the row's key. */
export type PropertyStateRow = {
    readonly host: number;
    // Outermost first; a templated host shares its id with every copy, so these tell one outer row's list from another's.
    readonly hostParameters: readonly unknown[];
    readonly key: string;
};

/** One recorded value with the address it was written at — the value as it came, a translatable key or a phrase included. */
export type PropertyStateEntry = {
    readonly reference: WebRenderPropertyReferenceMetadata;
    readonly dynamicParameters: readonly unknown[];
    readonly value: unknown;
};

type RowState = {
    readonly entries: Set<string>;
    // The hosts drawn inside this row, which leave with it.
    readonly innerScopes: Set<string>;
};

// A row known only by its address — its element was not on the page when the value came (a virtualized row not drawn).
type UnplacedRow = {
    readonly parent: string | null;
    readonly entries: Set<string>;
    readonly children: Set<string>;
};

export class PropertyStateStore {
    private readonly values = new Map<string, PropertyStateEntry>();
    // Unconfirmed local watched-source edits: read by client rules/filters immediately while keeping `values` as the server baseline.
    private readonly editedValues = new Map<string, unknown>();
    // Rows by host instance, each with the entries written under it, so a row that leaves takes its entries with it.
    private readonly scopes = new Map<string, Map<string, RowState>>();
    // Entries written with no row element, by their keys' path: a leaving row takes them, or a later equal push reads as no change.
    // The path names no host, so a sibling host's row of the same key goes too; its next value merely counts as a first one.
    private readonly unplaced = new Map<string, UnplacedRow>();
    private readonly unplacedPathByEntry = new Map<string, string>();

    public get(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): unknown {
        const key = this.createKey(reference, dynamicParameters);

        return this.editedValues.has(key) ? this.editedValues.get(key) : this.values.get(key)?.value;
    }

    public has(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): boolean {
        const key = this.createKey(reference, dynamicParameters);

        return this.editedValues.has(key) || this.values.has(key);
    }

    /** Latest server-confirmed value, unaffected by uncommitted local watched-source edits (`DiscardForm`, `unchangedSince`). */
    public getConfirmed(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): unknown {
        return this.values.get(this.createKey(reference, dynamicParameters))?.value;
    }

    /** Whether a server-confirmed value is recorded for `reference` and `dynamicParameters`. */
    public hasConfirmed(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): boolean {
        return this.values.has(this.createKey(reference, dynamicParameters));
    }

    /** Records a local watched-source edit without overwriting the confirmed server baseline; true when the effective value changed. */
    public setEdited(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown): boolean {
        const key = this.createKey(reference, dynamicParameters);
        const current = this.editedValues.has(key) ? this.editedValues.get(key) : this.values.get(key)?.value;
        const hasCurrent = this.editedValues.has(key) || this.values.has(key);

        if (hasCurrent && areValuesEqual(current, value))
            return false;

        this.editedValues.set(key, value);
        return true;
    }

    /** Drops any uncommitted local watched-source edit so `get` falls back to the confirmed server value. */
    public clearEdited(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[] = []): boolean {
        return this.editedValues.delete(this.createKey(reference, dynamicParameters));
    }

    /**
     * Records a value; `rows` are the rows its element stands in, innermost first — read only where they can change what is recorded,
     * since finding them walks up the page, and most pushes repeat a value already placed.
     */
    public set(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown, rows: readonly PropertyStateRow[] | (() => readonly PropertyStateRow[]) = []): boolean {
        const key = this.createKey(reference, dynamicParameters);
        const hadEdited = this.editedValues.has(key);
        const editedValue = hadEdited ? this.editedValues.get(key) : undefined;
        this.editedValues.delete(key);

        const previous = this.values.get(key);
        const unchangedConfirmed = previous !== undefined && areValuesEqual(previous.value, value);
        const effectiveChanged = hadEdited ? !areValuesEqual(editedValue, value) : !unchangedConfirmed;

        // The same value again has its rows recorded already, unless it came while its row was not drawn and this one places it.
        if (unchangedConfirmed && !effectiveChanged && !this.unplacedPathByEntry.has(key))
            return false;

        const standsIn = typeof rows === "function" ? rows() : rows;

        if (standsIn.length > 0) {
            this.recordRows(key, standsIn);
            this.removeUnplaced(key);
        }
        else if (dynamicParameters.length > 0 && !this.unplacedPathByEntry.has(key)) {
            this.recordUnplaced(key, dynamicParameters);
        }

        if (!unchangedConfirmed)
            this.values.set(key, { reference, dynamicParameters, value });

        return effectiveChanged;
    }

    /** Every value recorded, with its address: what a language switch writes again from the keys it holds. */
    public entries(): IterableIterator<PropertyStateEntry> {
        return this.values.values();
    }

    /** Forgets what the named rows of one host instance held, once the rows are gone (or their own depth alone when surviving child rows remain). */
    public forgetRows(host: number, hostParameters: readonly unknown[], keys: Iterable<string>, includeDescendants = true): void {
        const scope = scopeKey(host, hostParameters);

        for (const key of keys) {
            this.forgetRow(scope, key, includeDescendants);
            this.forgetUnplaced(rowKeysText(concreteParameters([...hostParameters, key])), includeDescendants);
        }
    }

    /** Forgets every row one host instance held: a reset. */
    public forgetHost(host: number, hostParameters: readonly unknown[]): void {
        this.forgetScope(scopeKey(host, hostParameters));

        const node = this.unplaced.get(rowKeysText(concreteParameters(hostParameters)));

        for (const child of [...node?.children ?? []])
            this.forgetUnplaced(child);
    }

    public clear(): void {
        this.values.clear();
        this.editedValues.clear();
        this.scopes.clear();
        this.unplaced.clear();
        this.unplacedPathByEntry.clear();
    }

    private recordRows(entry: string, rows: readonly PropertyStateRow[]): void {
        let inner: string | null = null;

        for (const [index, row] of rows.entries()) {
            const scope = scopeKey(row.host, row.hostParameters);
            const state = this.rowState(scope, row.key);

            // The entry belongs to its innermost row; an outer row holds the inner host, and forgetting it forgets that too.
            if (index === 0)
                state.entries.add(entry);

            if (inner !== null)
                state.innerScopes.add(inner);

            inner = scope;
        }
    }

    private forgetRow(scope: string, key: string, includeDescendants = true): void {
        const byKey = this.scopes.get(scope);
        const state = byKey?.get(key);

        if (byKey === undefined || state === undefined)
            return;

        for (const entry of state.entries) {
            this.values.delete(entry);
            this.editedValues.delete(entry);
            this.removeUnplaced(entry);
        }

        state.entries.clear();

        if (!includeDescendants) {
            if (state.innerScopes.size === 0)
                byKey.delete(key);

            return;
        }

        byKey.delete(key);

        for (const inner of state.innerScopes)
            this.forgetScope(inner);
    }

    private forgetScope(scope: string): void {
        const byKey = this.scopes.get(scope);

        if (byKey === undefined)
            return;

        for (const key of [...byKey.keys()])
            this.forgetRow(scope, key);

        this.scopes.delete(scope);
    }

    /** Files the entry under its address's concrete key path, each shorter path a parent of the next, down from the page's. */
    private recordUnplaced(entry: string, dynamicParameters: readonly unknown[]): void {
        const concrete = concreteParameters(dynamicParameters);

        if (concrete.length === 0)
            return;

        let parent = this.unplacedNode(rowKeysText([]), null);
        let path = "";

        for (let length = 1; length <= concrete.length; length++) {
            path = rowKeysText(concrete.slice(0, length));
            parent.children.add(path);
            parent = this.unplacedNode(path, rowKeysText(concrete.slice(0, length - 1)));
        }

        parent.entries.add(entry);
        this.unplacedPathByEntry.set(entry, path);
    }

    private unplacedNode(path: string, parent: string | null): UnplacedRow {
        let node = this.unplaced.get(path);

        if (node === undefined) {
            node = { parent, entries: new Set(), children: new Set() };
            this.unplaced.set(path, node);
        }

        return node;
    }

    /** An entry now placed under a drawn row leaves the unplaced index, and the paths it alone kept go with it. */
    private removeUnplaced(entry: string): void {
        const path = this.unplacedPathByEntry.get(entry);

        if (path === undefined)
            return;

        this.unplacedPathByEntry.delete(entry);
        this.unplaced.get(path)?.entries.delete(entry);
        this.pruneUnplaced(path);
    }

    private pruneUnplaced(path: string): void {
        let current: string | null = path;

        while (current !== null) {
            const node = this.unplaced.get(current);

            if (node === undefined || node.entries.size > 0 || node.children.size > 0 || node.parent === null)
                return;

            this.unplaced.delete(current);
            this.unplaced.get(node.parent)?.children.delete(current);
            current = node.parent;
        }
    }

    /** Forgets the entries under an address path, and every path below it when the row itself left (`includeDescendants`). */
    private forgetUnplaced(path: string, includeDescendants = true): void {
        const node = this.unplaced.get(path);

        if (node === undefined)
            return;

        for (const entry of node.entries) {
            this.values.delete(entry);
            this.editedValues.delete(entry);
            this.unplacedPathByEntry.delete(entry);
        }

        node.entries.clear();

        if (includeDescendants) {
            for (const child of [...node.children])
                this.forgetUnplaced(child, true);
        }

        this.pruneUnplaced(path);
    }

    private rowState(scope: string, key: string): RowState {
        let byKey = this.scopes.get(scope);

        if (byKey === undefined) {
            byKey = new Map();
            this.scopes.set(scope, byKey);
        }

        let state = byKey.get(key);

        if (state === undefined) {
            state = { entries: new Set(), innerScopes: new Set() };
            byKey.set(key, state);
        }

        return state;
    }

    // The parameters as text, as every other key is: a push naming a row by a number and a local edit naming it by its digits are one value.
    private createKey(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[]): string {
        return `${getIdValue(reference.componentId)}:${reference.propertyId}:${rowKeysText(dynamicParameters)}`;
    }
}

function concreteParameters(parameters: readonly unknown[]): readonly unknown[] {
    for (let i = 0; i < parameters.length; i++) {
        if (parameters[i] === null || parameters[i] === undefined)
            return parameters.filter(parameter => parameter !== null && parameter !== undefined);
    }

    return parameters;
}

function scopeKey(host: number, hostParameters: readonly unknown[]): string {
    return `${host}:${rowKeysText(hostParameters)}`;
}

export type PropertyValueChange = {
    readonly reference: WebRenderPropertyReferenceMetadata;
    readonly propertyName: string;
    readonly dynamicParameters: readonly unknown[];
    /** The value as the page shows it: a key looked up, a phrase filled. */
    readonly value: unknown;
    readonly local: boolean;
    /** The elements the patch landed on; empty when the component only exists inside an item template. */
    readonly components: readonly Element[];
};

export type PropertyValueChangeHandler = (change: PropertyValueChange) => void;

export type PropertyPatchTarget = {
    addValueChangeHandler(handler: PropertyValueChangeHandler): () => void;
    applyPropertyValue(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown, local: boolean): void;
    writeBoundValue(element: Element, value: unknown, bindingId?: number): boolean;
    restoreBoundValue(element: Element, dynamicParameters: readonly unknown[]): void;
    isHeldTarget(element: Element): boolean;
};
