import assert from "node:assert/strict";
import test from "node:test";
import type { ValueReading } from "ne-standard-ui";
import { AutoSaveDelayMs, CanvasDocumentState, readLiveDocumentValue } from "../src/canvas/canvas-document.ts";
import { CanvasSettings } from "../src/canvas/canvas-settings.ts";
import { emptyDocument, readDocument } from "../src/nodes/model.ts";
import type { GraphDocument } from "../src/nodes/model.ts";

// The family's read-only mark, as the plugin surface names it.
const ReadOnlyClass = "ui-readonly";

/** A canvas's root as the document state reads it: its attributes and its classes, nothing drawn. */
function canvasRoot(): { root: HTMLElement; attributes: Set<string>; classes: Set<string> } {
    const attributes = new Set<string>();
    const classes = new Set<string>();
    const root = {
        hasAttribute: (name: string) => attributes.has(name),
        getAttribute: () => null,
        classList: {
            contains: (name: string) => classes.has(name),
            add: (...names: string[]) => names.forEach(name => classes.add(name)),
            toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
            remove: (...names: string[]) => names.forEach(name => classes.delete(name))
        }
    };

    return { root: root as unknown as HTMLElement, attributes, classes };
}

function documentState(root: HTMLElement): CanvasDocumentState<GraphDocument> {
    const value = { getAttribute: () => JSON.stringify(emptyDocument()) } as unknown as HTMLElement;
    const values = { read: () => null, hold: () => undefined, release: () => undefined } as unknown as ValueReading;

    return new CanvasDocumentState(root, value, new CanvasSettings(root, ReadOnlyClass), readDocument, { clearSelectionSets: () => undefined, redraw: () => undefined, redrawEdges: () => undefined }, values);
}

test("a read-only canvas takes no step back or forward, and keeps both for when it may be edited again", () => {
    const { root, classes } = canvasRoot();
    const state = documentState(root);

    state.document.nodes.push({ id: "n0", type: "Number", x: 0, y: 0, values: {} });
    state.edited();
    classes.add(ReadOnlyClass);

    assert.equal(state.undo(), null);
    assert.equal(state.redo(), null);

    classes.delete(ReadOnlyClass);

    assert.equal(state.undo()?.nodes.length, 0);
    assert.equal(state.redo()?.nodes.length, 1);
});

test("an edit that reaches a read-only canvas is put back, dirtying nothing", () => {
    const { root, classes } = canvasRoot();
    const state = documentState(root);

    state.document.nodes.push({ id: "n0", type: "Number", x: 0, y: 0, values: {} });
    state.edited();
    classes.add(ReadOnlyClass);
    state.document.nodes.push({ id: "n1", type: "Number", x: 40, y: 0, values: {} });
    state.edited();

    assert.deepEqual(state.document.nodes.map(node => node.id), ["n0"]);
    assert.equal(state.undo(), null);

    classes.delete(ReadOnlyClass);

    assert.equal(state.undo()?.nodes.length, 0);
});

test("saving without a wired graph-save handler settles via whenSettled and re-holds the value across edits and in-flight saves", async () => {
    const { root, classes } = canvasRoot();
    let storedAttr = JSON.stringify(emptyDocument());
    let settleResolve!: () => void;
    let refused = false;
    let holdCalls = 0;
    let releaseCalls = 0;
    let settledResult: { success: boolean; reason: string } | null = null;
    const listeners = new Map<string, ((event: Event) => void)[]>();

    const valueElement = {
        getAttribute: () => storedAttr,
        setAttribute: (_name: string, next: string) => {
            storedAttr = next;
        },
        addEventListener: (type: string, handler: (event: Event) => void) => {
            const list = listeners.get(type) ?? [];
            list.push(handler);
            listeners.set(type, list);
        },
        dispatchEvent: (event: Event) => {
            for (const handler of listeners.get(event.type) ?? [])
                handler(event);
            return true;
        }
    } as unknown as HTMLElement;

    const values = {
        read: () => null,
        hold: () => {
            holdCalls++;
        },
        release: () => {
            releaseCalls++;
        },
        isRefused: () => refused,
        whenSettled: () => new Promise<void>(resolve => {
            settleResolve = resolve;
        })
    } as unknown as ValueReading;

    const state = new CanvasDocumentState(
        root,
        valueElement,
        new CanvasSettings(root, ReadOnlyClass),
        readDocument,
        {
            clearSelectionSets: () => undefined,
            redraw: () => undefined,
            redrawEdges: () => undefined,
            saveSettled: (success, reason) => {
                settledResult = { success, reason };
            }
        },
        values
    );

    // Every dirty edit re-asserts `values.hold(valueElement)` rather than only on the false -> true edge.
    state.document.nodes.push({ id: "n0", type: "Number", x: 0, y: 0, values: {} });
    state.edited();
    assert.equal(holdCalls, 1);

    state.document.nodes.push({ id: "n1", type: "Number", x: 40, y: 0, values: {} });
    state.edited();
    assert.equal(holdCalls, 2);

    // With no `graph-save` listener setting `detail.handled = true`, `save()` awaits `whenSettled`.
    state.save("run");
    assert.equal(classes.has("ui-graph--saving"), true);
    assert.equal(classes.has("ui-graph--dirty"), true);
    assert.equal(holdCalls, 3);

    settleResolve();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    assert.equal(classes.has("ui-graph--saving"), false);
    assert.equal(classes.has("ui-graph--dirty"), false);
    assert.equal(releaseCalls, 1);
    assert.deepEqual(settledResult, { success: true, reason: "run" });

    // If the bound value write is refused on the server, `whenSettled` leaves the canvas dirty and re-held.
    refused = true;
    state.document.nodes.push({ id: "n2", type: "Number", x: 80, y: 0, values: {} });
    state.edited();
    state.save();
    const holdBeforeRefusal: number = holdCalls;
    settleResolve();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    assert.equal(classes.has("ui-graph--saving"), false);
    assert.equal(classes.has("ui-graph--dirty"), true);
    assert.equal(holdCalls, holdBeforeRefusal + 1);
    assert.deepEqual(settledResult, { success: false, reason: "" });

    // When a `graph-save` command is wired (`detail.handled = true`), `whenSettled` does not prematurely clear `.ui-graph--saving`.
    refused = false;
    valueElement.addEventListener("graph-save", event => {
        const detail = (event as CustomEvent<{ handled?: boolean }>).detail;
        detail.handled = true;
    });
    state.save("manual");
    settleResolve?.();
    await new Promise<void>(resolve => queueMicrotask(resolve));
    assert.equal(classes.has("ui-graph--saving"), true);

    state.saveCompleted(true, undefined);
    assert.equal(classes.has("ui-graph--saving"), false);
    assert.equal(classes.has("ui-graph--dirty"), false);
});

test("auto-save debounces rapid edits, flushes immediately on flushAutoSave, and keeps the live value in memory without rewriting data-ui-graph-document", async () => {
    const { root, attributes } = canvasRoot();
    attributes.add("data-ui-graph-auto-save");

    const initialJson = JSON.stringify(emptyDocument());
    let attrWrites = 0;
    let changeEvents = 0;
    const saveReasons: string[] = [];
    const listeners = new Map<string, ((event: Event) => void)[]>();

    const valueElement = {
        getAttribute: () => initialJson,
        setAttribute: () => {
            attrWrites++;
        },
        addEventListener: (type: string, handler: (event: Event) => void) => {
            const list = listeners.get(type) ?? [];
            list.push(handler);
            listeners.set(type, list);
        },
        dispatchEvent: (event: Event) => {
            if (event.type === "change")
                changeEvents++;

            for (const handler of listeners.get(event.type) ?? [])
                handler(event);

            return true;
        }
    } as unknown as HTMLElement;

    valueElement.addEventListener("graph-save", event => {
        const detail = (event as CustomEvent<{ reason: string; handled: boolean }>).detail;
        detail.handled = true;
        saveReasons.push(detail.reason);
    });

    const values = {
        read: () => null,
        hold: () => undefined,
        release: () => undefined
    } as unknown as ValueReading;

    const state = new CanvasDocumentState(
        root,
        valueElement,
        new CanvasSettings(root, ReadOnlyClass),
        readDocument,
        { clearSelectionSets: () => undefined, redraw: () => undefined, redrawEdges: () => undefined },
        values
    );

    assert.equal(AutoSaveDelayMs, 400);

    // Three rapid edits within the debounce window schedule a single auto-save rather than three immediate saves.
    state.document.nodes.push({ id: "n0", type: "Number", x: 0, y: 0, values: {} });
    state.edited();
    state.document.nodes.push({ id: "n1", type: "Number", x: 32, y: 0, values: {} });
    state.edited();
    state.document.nodes.push({ id: "n2", type: "Number", x: 64, y: 0, values: {} });
    state.edited();

    assert.equal(changeEvents, 0);
    assert.deepEqual(saveReasons, []);

    await new Promise(resolve => setTimeout(resolve, AutoSaveDelayMs + 50));

    assert.equal(changeEvents, 1);
    assert.deepEqual(saveReasons, ["auto"]);
    assert.equal(attrWrites, 0);
    assert.equal((readLiveDocumentValue(valueElement) as GraphDocument).nodes.length, 3);

    state.saveCompleted(true, undefined);

    // `flushAutoSave` commits a pending debounced edit immediately without waiting for the timer.
    state.document.nodes.push({ id: "n3", type: "Number", x: 96, y: 0, values: {} });
    state.edited();
    assert.equal(changeEvents, 1);

    state.flushAutoSave();
    assert.equal(changeEvents, 2);
    assert.deepEqual(saveReasons, ["auto", "auto"]);
    assert.equal(attrWrites, 0);
    assert.equal((readLiveDocumentValue(valueElement) as GraphDocument).nodes.length, 4);

    state.saveCompleted(true, undefined);
});

test("turning inert before autoSave timer fires preserves dirty edits and held value and flushes once active again", async () => {
    const initialJson = JSON.stringify({ nodes: [], edges: [], groups: [], parameters: [] });
    const { root, attributes } = canvasRoot();
    attributes.add("data-ui-graph-auto-save");
    let inert = false;
    let changeEvents = 0;
    let holds = 0;
    let releases = 0;
    const saveReasons: string[] = [];
    const listeners = new Map<string, ((event: Event) => void)[]>();

    const valueElement = {
        getAttribute: () => initialJson,
        setAttribute: () => undefined,
        addEventListener: (type: string, handler: (event: Event) => void) => {
            listeners.set(type, [...(listeners.get(type) ?? []), handler]);
        },
        dispatchEvent: (event: Event) => {
            if (!inert && event.type === "change")
                changeEvents++;

            if (!inert) {
                for (const handler of listeners.get(event.type) ?? [])
                    handler(event);
            }

            return true;
        }
    } as unknown as HTMLElement;

    valueElement.addEventListener("graph-save", event => {
        const detail = (event as CustomEvent<{ reason: string; handled: boolean }>).detail;
        detail.handled = true;
        saveReasons.push(detail.reason);
    });

    const values = {
        read: () => null,
        hold: () => { holds++; },
        release: () => { releases++; },
        whenSettled: () => Promise.resolve(),
        isRefused: () => false
    } as unknown as ValueReading;

    const state = new CanvasDocumentState(
        root,
        valueElement,
        new CanvasSettings(root, ReadOnlyClass),
        readDocument,
        { clearSelectionSets: () => undefined, redraw: () => undefined, redrawEdges: () => undefined },
        values,
        () => inert
    );

    state.document.nodes.push({ id: "unsaved-1", type: "Number", x: 16, y: 16, values: {} });
    state.edited();
    assert.equal(root.classList.contains("ui-graph--dirty"), true);
    assert.equal(holds > 0, true);
    assert.equal(releases, 0);

    // Canvas enters Loading/Disabled before the 400 ms autoSave timer expires.
    inert = true;
    state.inertChanged();
    await new Promise(resolve => setTimeout(resolve, AutoSaveDelayMs + 50));
    state.flushAutoSave();

    // Edits and dirty hold MUST remain intact without releasing or marking clean.
    assert.equal(changeEvents, 0);
    assert.deepEqual(saveReasons, []);
    assert.equal(releases, 0);
    assert.equal(root.classList.contains("ui-graph--dirty"), true);
    assert.equal(state.document.nodes.length, 1);

    // Lifting Loading/Disabled flushes the deferred autoSave immediately.
    inert = false;
    state.inertChanged();
    assert.equal(changeEvents, 1);
    assert.deepEqual(saveReasons, ["auto"]);
});

test("NodesImageUpload cleans up progress attribute and suppresses upload event if canvas turns inert mid-upload", async () => {
    const { NodesImageUpload } = await import("../src/nodes/nodes-upload.ts");
    const { UploadAttribute } = await import("../src/nodes/node-view.ts");
    let inert = false;
    let resolveUpload!: (result: { selectionId: string }) => void;
    let announced = 0;
    const editorAttrs = new Map<string, string>();
    const editor = {
        firstElementChild: null,
        setAttribute: (name: string, val: string) => editorAttrs.set(name, val),
        removeAttribute: (name: string) => editorAttrs.delete(name),
        hasAttribute: (name: string) => editorAttrs.has(name)
    } as unknown as HTMLElement;
    const nodeEl = {
        querySelector: () => editor
    } as unknown as HTMLElement;
    const { root } = canvasRoot();
    Object.assign(root, {
        isConnected: true,
        dispatchEvent: () => {
            announced++;
            return true;
        }
    });

    let fileInputChange!: () => void;
    const originalDocument = globalThis.document;
    const originalCss = globalThis.CSS;
    Object.assign(globalThis, {
        CSS: originalCss ?? { escape: (v: string) => v },
        document: {
            createElement: () => ({
                type: "",
                name: "",
                accept: "",
                files: [{ name: "photo.png", size: 128, type: "image/png" }],
                addEventListener: (_type: string, cb: () => void) => { fileInputChange = cb; },
                click: () => fileInputChange()
            })
        }
    });

    try {
        const uploader = new NodesImageUpload({
            root,
            settings: new CanvasSettings(root, ReadOnlyClass),
            nodeElements: new Map([["n1", nodeEl]]),
            context: {
                states: { isInert: () => inert },
                numbers: { format: (n: number) => String(n), readCulture: () => ({}) },
                strings: { text: (k: string) => k, format: (k: string) => k },
                uploads: {
                    accepts: () => true,
                    takeWithinSizeLimit: (_el: unknown, files: readonly unknown[]) => files,
                    uploadAsync: (_files: unknown, onProgress: (p: number) => void) => new Promise<{ selectionId: string }>(resolve => {
                        onProgress(50);
                        resolveUpload = resolve;
                    })
                }
            }
        } as never);

        uploader.pickImage("n1", "Picture");
        assert.equal(editorAttrs.has(UploadAttribute), true);

        // Turn canvas inert while upload is in flight, then resolve upload.
        inert = true;
        resolveUpload({ selectionId: "sel-99" });
        await Promise.resolve();
        await Promise.resolve();

        assert.equal(announced, 0);
        assert.equal(editorAttrs.has(UploadAttribute), false);
    }
    finally {
        Object.assign(globalThis, { document: originalDocument, CSS: originalCss });
    }
});
