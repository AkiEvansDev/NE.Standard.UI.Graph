// The canvas's local undo stack. Stores whole documents rather than an operation log: documents are small, and an edit often
// touches several parts at once, which an op log would have to stay correct through.

const DefaultDepth = 100;
const CompactCommitThreshold = 64;
const MaxPendingCommits = 512;

type HistoryEntry = {
    snapshot: string;
    version: number;
};

export class DocumentHistory<TDocument> {
    private readonly read: (value: unknown) => TDocument;
    private readonly depth: number;
    private readonly past: HistoryEntry[] = [];
    private readonly future: HistoryEntry[] = [];
    private readonly commits: ((document: unknown) => void)[] = [];
    private present: string;
    private saved: HistoryEntry;

    public constructor(document: TDocument, read: (value: unknown) => TDocument, depth: number = DefaultDepth) {
        this.read = read;
        this.depth = depth;
        this.present = JSON.stringify(document);
        // What was loaded is what is saved: the canvas is clean until the viewer edits it.
        this.saved = { snapshot: this.present, version: 0 };
    }

    public get canUndo(): boolean {
        return this.past.length > 0;
    }

    public get canRedo(): boolean {
        return this.future.length > 0;
    }

    /** Whether anything has been recorded since the last `markSaved`. */
    public get dirty(): boolean {
        return this.present !== this.materialize(this.saved);
    }

    /** Serialized snapshot of the present step, so callers can compare without re-stringifying the present document. */
    public get snapshot(): string {
        return this.present;
    }

    /** Records a document as the present one and answers whether it was a step; an edit that changed nothing is not one. */
    public record(document: TDocument): boolean {
        const next = JSON.stringify(document);

        if (next === this.present)
            return false;

        this.past.push({ snapshot: this.present, version: this.commits.length });

        if (this.past.length > this.depth)
            this.past.shift();

        this.future.length = 0;
        this.present = next;
        this.trimCommits();

        return true;
    }

    /**
     * Takes what the canvas changed on its own since the last step — a layout placing what it had not placed yet — into that step
     * rather than a step of its own, so a save of it leaves the canvas clean.
     */
    public absorb(document: string): void {
        this.present = document;
    }

    /**
     * Writes a change the server already holds — a node's state as a run left it — into every step behind and ahead and into what
     * is saved, so neither undo nor redo takes the canvas back to a value the server has moved on from.
     */
    public commit(change: (document: TDocument) => void): void {
        this.commits.push(change as (document: unknown) => void);

        if (this.commits.length >= MaxPendingCommits)
            this.flushCommits();
    }

    /** The present step, read afresh, when a document strayed from it — what a refused edit puts back; null when it did not stray. */
    public revert(document: TDocument): TDocument | null {
        return JSON.stringify(document) === this.present ? null : this.read(JSON.parse(this.present));
    }

    /** Replaces the whole history — a document the server pushed is a new beginning, not a step. */
    public reset(document: TDocument, saved: boolean): void {
        this.past.length = 0;
        this.future.length = 0;
        this.present = JSON.stringify(document);

        if (saved) {
            this.commits.length = 0;
            this.saved = { snapshot: this.present, version: 0 };
        }
        else {
            this.trimCommits();
        }
    }

    /** The document now on the server: the present one, or the one a save sent if the viewer has edited since it went. */
    public markSaved(saved: string = this.present): void {
        this.saved = { snapshot: saved, version: this.commits.length };
        this.trimCommits();
    }

    public undo(): TDocument | null {
        const entry = this.past.pop();

        if (entry === undefined)
            return null;

        const previous = this.materialize(entry);

        this.future.push({ snapshot: this.present, version: this.commits.length });
        this.present = previous;
        this.trimCommits();

        return this.read(JSON.parse(previous));
    }

    public redo(): TDocument | null {
        const entry = this.future.pop();

        if (entry === undefined)
            return null;

        const next = this.materialize(entry);

        this.past.push({ snapshot: this.present, version: this.commits.length });
        this.present = next;
        this.trimCommits();

        return this.read(JSON.parse(next));
    }

    /** Applies any pending committed changes to `entry` in a single parse/stringify pass. */
    private materialize(entry: HistoryEntry): string {
        if (entry.version === this.commits.length)
            return entry.snapshot;

        const document = JSON.parse(entry.snapshot) as TDocument;

        for (let index = entry.version; index < this.commits.length; index++)
            this.commits[index](document);

        entry.snapshot = JSON.stringify(document);
        entry.version = this.commits.length;

        return entry.snapshot;
    }

    /** Drops committed callbacks that every held snapshot has already caught up past. */
    private trimCommits(): void {
        if (this.commits.length === 0)
            return;

        let min = this.saved.version;

        for (let index = 0; index < this.past.length; index++)
            min = Math.min(min, this.past[index].version);

        for (let index = 0; index < this.future.length; index++)
            min = Math.min(min, this.future[index].version);

        if (min === this.commits.length) {
            this.commits.length = 0;
            this.saved.version = 0;

            for (let index = 0; index < this.past.length; index++)
                this.past[index].version = 0;

            for (let index = 0; index < this.future.length; index++)
                this.future[index].version = 0;

            return;
        }

        if (min < CompactCommitThreshold)
            return;

        this.commits.splice(0, min);
        this.saved.version -= min;

        for (let index = 0; index < this.past.length; index++)
            this.past[index].version -= min;

        for (let index = 0; index < this.future.length; index++)
            this.future[index].version -= min;
    }

    private flushCommits(): void {
        this.materialize(this.saved);

        for (let index = 0; index < this.past.length; index++)
            this.materialize(this.past[index]);

        for (let index = 0; index < this.future.length; index++)
            this.materialize(this.future[index]);

        this.commits.length = 0;
        this.saved.version = 0;

        for (let index = 0; index < this.past.length; index++)
            this.past[index].version = 0;

        for (let index = 0; index < this.future.length; index++)
            this.future[index].version = 0;
    }
}

/**
 * One stored document with a change made to it, as the text it was kept as: read back as plain JSON rather than through the kind's
 * reader, which would rewrite a document the change left alone into text of another shape.
 */
export function rewrite<TDocument>(snapshot: string, change: (document: TDocument) => void): string {
    const document = JSON.parse(snapshot) as TDocument;

    change(document);

    return JSON.stringify(document);
}
