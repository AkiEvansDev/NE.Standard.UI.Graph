// The document on the canvas, its undo history, and the moment it travels to the server; every edit — the viewer's own or one
// the server pushed — goes through here, so undo and the dirty mark cover all of them alike.

import type { ValueReading } from "ne-standard-ui";
import { DocumentHistory, rewrite } from "./history.ts";
import type { CanvasDocument } from "./canvas-model.ts";
import { readJson } from "./canvas-model.ts";
import { DocumentAttribute } from "./canvas-dom.ts";
import type { CanvasSettings } from "./canvas-settings.ts";

/** What a save the canvas sends by itself after an edit says it is for (`UIGraphArguments.AutoSaveReason`). */
const AutoSaveReason = "auto";
/** Idle delay before an automatic save sends its snapshot, coalescing rapid edits and drags without blocking explicit saves. */
export const AutoSaveDelayMs = 400;
// `GraphEvents.Save` on the server: the package's own name, since another package's plain `save` would take its registration.
const SaveEventName = "graph-save";

const liveDocumentValues = new WeakMap<Element, unknown>();

/** Reads the latest committed or server-pushed document for a value element without re-parsing a multi-kilobyte DOM attribute on every save. */
export function readLiveDocumentValue(element: Element): unknown {
    return liveDocumentValues.has(element) ? liveDocumentValues.get(element) : readJson(element.getAttribute(DocumentAttribute));
}

/** Stores the latest committed or server-pushed document value in memory for `ValueReaderRegistration`. */
export function setLiveDocumentValue(element: Element, value: unknown): void {
    liveDocumentValues.set(element, value);
}

/** What the document state calls back into the coordinator for: a redraw, and clearing the viewer's current choice. */
export type DocumentStateCallbacks = {
    readonly clearSelectionSets: () => void;
    readonly redraw: () => void;
    readonly redrawEdges: () => void;
    readonly saveSettled?: (success: boolean, reason: string) => void;
};

/** The document, its history, and the save that carries it to the server; every other concern edits through this one. */
export class CanvasDocumentState<TDocument extends CanvasDocument> {
    private readonly root: HTMLElement;
    private readonly valueElement: HTMLElement;
    private readonly settings: CanvasSettings;
    private readonly callbacks: DocumentStateCallbacks;
    private readonly values: ValueReading;

    private documentValue: TDocument;
    /** Counts every change of the document, edit and replacement alike: a reader compares it rather than the document's text. */
    public version = 0;
    private readonly history: DocumentHistory<TDocument>;
    // The document a save put on the wire, held until the command answers: the canvas is clean only when the server has it.
    private sent: string | null = null;
    // A save asked for while one was on its way, by its reason: it goes when the first has answered, rather than being dropped.
    private queuedSave: string | null = null;
    // Every save is numbered, so an answer is matched to the save it answers: one settled early — a run began on it — answers late.
    private saves = 0;
    private sentId = 0;
    private holdingValue = false;
    private autoSaveTimer: ReturnType<typeof setTimeout> | undefined;

    public constructor(root: HTMLElement, valueElement: HTMLElement, settings: CanvasSettings, read: (value: unknown) => TDocument, callbacks: DocumentStateCallbacks, values: ValueReading) {
        this.root = root;
        this.valueElement = valueElement;
        this.settings = settings;
        this.callbacks = callbacks;
        this.values = values;
        this.documentValue = read(readLiveDocumentValue(this.valueElement));
        this.history = new DocumentHistory(this.documentValue, read);
    }

    public get document(): TDocument {
        return this.documentValue;
    }

    /** Replaces the document with one from the server and restarts undo history; the framework never delivers one while dirty. */
    public load(document: TDocument): void {
        this.cancelAutoSave();

        // The server echoes the saved document straight back; resetting history for it would end the history at every save.
        if (JSON.stringify(document) === this.history.snapshot) {
            this.history.markSaved();
            this.markClean();

            return;
        }

        this.documentValue = document;
        this.version++;
        this.history.reset(document, true);
        this.callbacks.clearSelectionSets();
        this.markClean();
        this.callbacks.redraw();
    }

    /**
     * Records the document as an undo step, then redraws; every edit goes through here. A read-only sheet puts the change back,
     * whatever made it — a drop that outlived the switch, a value the server sent unsaved.
     */
    public edited(redrawNodes = true): void {
        if (this.settings.readOnly) {
            this.refuseEdit();
            return;
        }

        const changed = this.history.record(this.documentValue);

        this.version++;
        this.showDirty();

        if (redrawNodes)
            this.callbacks.redraw();
        else
            this.callbacks.redrawEdges();

        // Coalesced across rapid edits and drags so full JSON serialization and server disk writes do not run on every pointer release.
        if (this.settings.autoSave && changed)
            this.scheduleAutoSave();
    }

    private scheduleAutoSave(): void {
        this.cancelAutoSave();
        this.autoSaveTimer = setTimeout(() => {
            this.autoSaveTimer = undefined;
            this.save(AutoSaveReason);
        }, AutoSaveDelayMs);
    }

    /** Cancels any pending debounced automatic save without sending it. */
    public cancelAutoSave(): void {
        if (this.autoSaveTimer !== undefined) {
            clearTimeout(this.autoSaveTimer);
            this.autoSaveTimer = undefined;
        }
    }

    /** Sends any pending automatic save immediately so leaving the canvas or hiding the page never drops a recent edit. */
    public flushAutoSave(): void {
        if (this.autoSaveTimer === undefined)
            return;

        this.cancelAutoSave();
        this.save(AutoSaveReason);
    }

    private refuseEdit(): void {
        this.cancelAutoSave();

        const present = this.history.revert(this.documentValue);

        if (present === null)
            return;

        this.documentValue = present;
        this.version++;
        this.callbacks.redraw();
    }

    /**
     * Applies a change the server already holds (a node's state after a run) to the document and any save in flight, with no undo
     * step and no new dirt. `redraw` false leaves the drawing to a caller updating one field, so a run doesn't rebuild the node being typed into.
     */
    public committed(change: (document: TDocument) => void, redraw = true): void {
        const clean = !this.history.dirty;

        change(this.documentValue);
        this.version++;
        this.history.commit(change);
        this.history.absorb(JSON.stringify(this.documentValue));

        // The save in flight carries the same change, so its answer marks this document saved rather than the one before it.
        if (this.sent !== null)
            this.sent = rewrite(this.sent, change);
        else if (clean) {
            this.history.markSaved();
        }

        this.showDirty();

        if (redraw)
            this.callbacks.redraw();
    }

    /** The one moment the value travels: the document goes onto the value element and `change` carries it to the server. */
    public save(reason = ""): void {
        if (this.settings.readOnly)
            return;

        this.cancelAutoSave();

        // One save in flight at a time: a second is queued, so its answer can't clear the first's bookkeeping early. A save with a
        // reason of its own (a run) is not replaced by a plain or automatic one, which it saves as well.
        if (this.sent !== null) {
            if (this.queuedSave === null || !hasOwnReason(this.queuedSave) || hasOwnReason(reason))
                this.queuedSave = reason;

            return;
        }

        const sent = JSON.stringify(this.documentValue);

        this.history.absorb(sent);
        setLiveDocumentValue(this.valueElement, JSON.parse(sent));
        this.valueElement.dispatchEvent(new Event("change", { bubbles: true }));

        const id = ++this.saves;

        // Still dirty, and marked as being sent: what was saved is what the server took, which it has not said yet.
        this.sent = sent;
        this.sentId = id;
        this.root.classList.add("ui-graph--saving");
        this.showDirty();

        if (!this.raiseSave(reason, id))
            this.settleFromValue(id, reason);
    }

    /** The event a command waits on; its one key says what the save was for, so a handler can tell Ctrl+S from a run. */
    private raiseSave(reason: string, id: number): boolean {
        const detail = { reason, id, handled: false };

        this.valueElement.dispatchEvent(new CustomEvent(SaveEventName, { bubbles: true, detail }));

        return detail.handled;
    }

    /** Settles an in-flight save from the bound value's own round trip when no `graph-save` server command was dispatched. */
    public settleFromValue(id: number | undefined, reason = ""): void {
        const settled = this.values.whenSettled?.(this.valueElement);

        void Promise.resolve(settled).then(
            () => {
                if (id !== undefined && id !== this.sentId)
                    return;

                const ok = this.values.isRefused?.(this.valueElement) !== true;

                this.saveCompleted(ok, id);
                this.callbacks.saveSettled?.(ok, reason);
            },
            () => {
                if (id !== undefined && id !== this.sentId)
                    return;

                this.saveCompleted(false, id);
                this.callbacks.saveSettled?.(false, reason);
            }
        );
    }

    /** Saves at the server's request, for a command that needs the sheet as shown rather than the last committed one (`SaveDocumentEffect`). */
    public requestSave(reason: string): void {
        // Read-only: nothing on the canvas can differ from what the server holds, so the event goes with no value behind it.
        if (this.settings.readOnly)
            this.raiseSave(reason, ++this.saves);
        else
            this.save(reason);
    }

    /** The save command has answered: what it took is clean, and anything edited since it went is not. */
    public saveCompleted(success: boolean, id: number | undefined): void {
        // An answer to a save already settled — a run began on it and the canvas moved on — has nothing left to say here.
        if (id !== undefined && id !== this.sentId)
            return;

        this.finishSend(success);
    }

    /**
     * Treats the save in flight as landed while its command waits on the run the server began on it: the canvas is clean of it,
     * and later saves go without waiting for the run.
     */
    public settle(): void {
        if (this.sent !== null)
            this.finishSend(true);
    }

    private finishSend(success: boolean): void {
        const sent = this.sent;

        this.sent = null;
        this.sentId = 0;
        this.root.classList.remove("ui-graph--saving");

        if (success && sent !== null)
            this.history.markSaved(sent);

        this.showDirty();

        const queued = this.queuedSave;

        if (queued !== null) {
            this.queuedSave = null;
            this.save(queued);
        }
    }

    /** Marks the canvas dirty and holds/releases the value against a framework push accordingly; held while a save is in flight. */
    private showDirty(): void {
        const dirty = this.history.dirty;

        this.root.classList.toggle("ui-graph--dirty", dirty);

        if (dirty || this.sent !== null) {
            this.holdingValue = true;
            this.values.hold(this.valueElement);
        }
        else if (this.holdingValue) {
            this.holdingValue = false;
            this.values.release(this.valueElement);
        }
    }

    private markClean(): void {
        this.sent = null;
        this.root.classList.remove("ui-graph--dirty", "ui-graph--saving");

        if (this.holdingValue) {
            this.holdingValue = false;
            this.values.release(this.valueElement);
        }
    }

    /** The step before, or nothing on a read-only canvas: a step taken back is an edit, which a read-only sheet takes none of. */
    public undo(): TDocument | null {
        return this.settings.readOnly ? null : this.history.undo();
    }

    public redo(): TDocument | null {
        return this.settings.readOnly ? null : this.history.redo();
    }

    /** What undo or redo landed on becomes the present document; neither touches the viewer's choice. */
    public replay(document: TDocument): void {
        this.documentValue = document;
        this.version++;
        this.showDirty();
        this.callbacks.redraw();

        // A step taken back is an edit like any other to a canvas that saves each one: coalesced across rapid undo/redo steps, and
        // cancelled when undo returns an unsent edit to the saved baseline.
        if (this.settings.autoSave) {
            if (this.history.dirty || this.sent !== null)
                this.scheduleAutoSave();
            else
                this.cancelAutoSave();
        }
    }
}

/** Whether a save was asked for something of its own — a run — rather than as a plain or an automatic save. */
function hasOwnReason(reason: string): boolean {
    return reason !== "" && reason !== AutoSaveReason;
}
