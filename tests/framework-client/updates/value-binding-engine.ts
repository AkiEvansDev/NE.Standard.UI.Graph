// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ClearAttribute, ClearTargetAttribute, ComponentSelector, cssAttributeValue, DraftDroppedEventName, FormIdAttribute, SecretFieldAttribute, TemporalEndAttribute, ValueBindingAttribute, ValueKindAttribute } from "../addressing/dom-attributes.ts";
import { findOwningComponentId, isBufferedMode, isPopoverToggle, isWritableMode, resolveWritableBinding, ValueSyncEventNames } from "../addressing/dom-registry.ts";
import type { ComponentResolveResult, DomRegistry, FormValues, PressedForm } from "../addressing/dom-registry.ts";
import { collectEnclosingItemHosts, matchesDynamicParameterPrefix } from "../addressing/dynamic-parameters.ts";
import { clearElementValue } from "../extensions/value-readers.ts";
import type { ValueReaderRegistry } from "../extensions/value-readers.ts";
import { isDeferredSurfaceTemplate } from "../addressing/deferred-surface.ts";
import { isCaretField } from "../interactions/caret-fields.ts";
import { isInert, isReadOnly } from "../interactions/interactive-state.ts";
import { focusAsLastInput } from "../interactions/popup-focus.ts";
import { getIdValue, rowKeysText } from "../metadata/metadata-index.ts";
import type { MetadataIndex, WebRenderPropertyReferenceMetadata } from "../metadata/metadata-index.ts";
import { logError, logWarn } from "../metadata/logger.ts";
import { areValuesEqual } from "../state/value-equality.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { ValueConflict } from "../transport/value-change-dispatcher.ts";
import type { UnchangedSince, ValueChangeDispatcher } from "../transport/value-change-dispatcher.ts";

export { ValueSyncEventNames } from "../addressing/dom-registry.ts";
export type { FormValues, PressedForm } from "../addressing/dom-registry.ts";

export type ValueBindingEngineOptions = {
    readonly root?: ParentNode;
    readonly metadata: MetadataIndex;
    readonly dom: DomRegistry;
    readonly dispatcher: ValueChangeDispatcher;
    // The runtime's, not the update processor's: a value the server answered can move a windowed host, whose spacers are laid out after the change set.
    readonly valueReaders: ValueReaderRegistry;
    /** Records a value this client sent as the property's latest, so a push of an older value is still a change. */
    readonly recordSent: (reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[], value: unknown) => void;
    /** Whether the page refuses a field's value before it goes — one past its bounds stays the reader's, refused in words. */
    readonly refuses?: (element: Element) => boolean;
    /** The property's latest value the page holds (`PropertyStateStore`), undefined where it holds none. */
    readonly readRecorded?: (reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[]) => unknown;
    /** Marks a field whose value was not sent because another writer changed it during a drop (`ValueConflict`), or takes the mark off. */
    readonly markConflict?: (component: Element, conflicting: boolean) => void;
    /** Says to the person a value that failed to go, which the field still holds and the server lacks (`FailureNotice`). */
    readonly failed?: (error: unknown) => void;
    /** Writes a bound value back into a newly re-rendered row field (`PropertyPatchEngine.writeBoundValue`). */
    readonly writeValue?: (element: Element, bindingId: number, value: unknown) => boolean;
};

/** A field's value the server has not taken, by its binding and row, as a reload carries it over (`unsaved-stash.ts`). */
export type UnsavedValue = {
    readonly bindingId: string;
    readonly dynamicParameters: readonly unknown[];
    readonly value: unknown;
    // The server's value the edit started from, where the page held one: another after the reload was written meanwhile.
    readonly start?: unknown;
    // Held over another writer's value already (`ValueConflict`): put back held and marked, never sent unasked.
    readonly conflicted?: boolean;
};

export class ValueBindingEngine {
    private readonly options: ValueBindingEngineOptions;
    private readonly root: ParentNode;
    private readonly pendingSyncByComponent = new WeakMap<Element, Promise<void>>();

    // Elements, not values: an `OnSubmit` value is read at submit, so a later edit still travels; a package's held element too, until sent.
    private readonly bufferedElements = new Set<Element>();

    // Fields with a send not yet answered, by the number of their latest: a push meanwhile (an attach's snapshot too) is recorded but not
    // written over the edit. The latest's answer lets go, since a value it replaced while waiting settles only after that answer is applied.
    private readonly unanswered = new Map<Element, number>();
    private readonly reconciledRestored = new WeakSet<Element>();
    private sends = 0;

    // The text fields of a submit still waiting or unanswered, by their words at its press and the press: a push is laid under what the
    // reader typed since rather than over it (docs/VALUES.md §3).
    private readonly pressedText = new Map<Element, { readonly text: string; readonly press: object }>();

    // Fields typed in since their last send: a reload carries what they hold over though no `change` has sent it yet.
    private readonly typed = new Set<Element>();

    // Controls whose `change` was held back by a bound or rule refusal: sent or buffered once widened bounds clear the refusal.
    private readonly refusedElements = new Set<Element>();

    // Fields holding a value that waited out a drop and was not sent over another writer's, by their component, which wears the mark.
    private readonly conflicted = new Map<Element, Element>();

    // Components whose latest TwoWay value send was dropped (staged POST failure or reconnect conflict), so a pipelined `settlesValue` command stops.
    private readonly droppedSendComponents = new WeakSet<Element>();

    // Elements held explicitly by a package's own editor (`hold`/`release`), which decides when its field commits.
    private readonly packageHeld = new WeakSet<Element>();

    // Buffered elements that have already raised at least one `change` commit, so cancelling a subsequent typing draft keeps their earlier buffered commit.
    private readonly committedBuffered = new WeakSet<Element>();

    // An attach's snapshot is being applied: a field the reader is typing in holds its words against it (`holdTypedDuring`).
    private holdingTyped = false;

    // Reload-carried values whose fields still live inside an unmounted closed `<template data-ui-dialog-template>`.
    private waitingDialogUnsaved: { readonly unsaved: UnsavedValue; readonly write: (element: Element, bindingId: number, value: unknown) => boolean }[] = [];

    // Logical-address mirrors (`bindingId:rowKeys` / `componentId:rowKeys`) so buffered `OnSubmit` drafts and `ValueConflict` locks survive row DOM redraws (`CollectionChange` Replace/Refill/virtualization).
    private readonly heldDraftsByAddress = new Map<string, LogicalDraftEntry>();
    private readonly conflictsByAddress = new Map<string, LogicalConflictEntry>();
    private readonly droppedSendAddresses = new Set<string>();
    private virtualConflictSentinel: Element | null = null;

    public constructor(options: ValueBindingEngineOptions) {
        this.options = options;
        this.root = options.root ?? document;

        for (const eventName of ValueSyncEventNames) {
            listen(this.root, eventName, domEvent => {
                void this.handleValueEventAsync(domEvent).catch(error => this.fail(error));
            }, true);
        }

        // Held from the first keystroke, not the `change` that waits for blur: a push before then must not overwrite the edit.
        listen(this.root, "input", domEvent => this.holdEdited(domEvent), true);
        listen(this.root, DraftDroppedEventName, domEvent => this.releaseDropped(domEvent));
        listen(this.root, "click", domEvent => this.handleClear(domEvent), true);

        // The clear takes no focus on its press: it hides once the field is empty, and a focus on it would fall to the page's body.
        listen(this.root, "mousedown", domEvent => {
            if (domEvent.target instanceof Element && domEvent.target.closest(`[${ClearAttribute}]`) !== null)
                domEvent.preventDefault();
        }, true);
    }

    /** A value that failed to go: logged, and said to the person, whose field holds a value the server lacks. */
    private fail(error: unknown): void {
        logError("value binding engine failed.", error);
        this.options.failed?.(error);
    }

    private holdEdited(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const target = this.resolveBindingElement(domEvent.target);

        // Any field with a writable value, not only `data-ui-bind-value`: a text input writes through its `data-ui-bind-<id>`.
        if (!this.typed.has(target) && resolveWritableBinding(target, this.options.metadata) !== null) {
            // A row taken off the page takes its field out of the set too, or a long list typed in would keep every row alive.
            for (const element of this.typed) {
                if (!element.isConnected)
                    this.typed.delete(element);
            }

            this.typed.add(target);
        }

        if ( resolveWritableBinding(target, this.options.metadata)?.buffered === true) {
            if (!this.bufferedElements.has(target))
                this.bufferValue(target);

            this.recordLogicalDraft(target, false);
        }
    }

    /** A draft let go of is held no longer: the fields inside it take the server's values again. */
    private releaseDropped(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        for (const element of [...this.bufferedElements]) {
            if (domEvent.target.contains(element) || !element.isConnected) {
                if (domEvent.target.contains(element))
                    this.deleteLogicalDraft(element);

                this.bufferedElements.delete(element);
                this.packageHeld.delete(element);
                this.committedBuffered.delete(element);
                this.refusedElements.delete(element);
                this.endConflict(element, domEvent.target.contains(element));
            }
        }

        for (const element of [...this.refusedElements]) {
            if (domEvent.target.contains(element) || !element.isConnected)
                this.refusedElements.delete(element);
        }

        for (const element of [...this.typed]) {
            if (domEvent.target.contains(element) || !element.isConnected)
                this.typed.delete(element);
        }
    }

    /** Lets go of an uncommitted typing draft on `target` (such as `CancelOnEscape`), preserving any earlier `OnSubmit` commit. */
    public cancelEdit(target: Element): void {
        const element = this.resolveBindingElement(target);

        this.typed.delete(element);
        this.refusedElements.delete(element);

        if (!this.committedBuffered.has(element) && !this.packageHeld.has(element) && !this.conflicted.has(element)) {
            this.bufferedElements.delete(element);
            this.deleteLogicalDraft(element);
        }
        else if (this.committedBuffered.has(element)) {
            this.restoreCommittedLogicalDraft(element);
        }
    }

    /** Lets go of every edit a form holds, and answers the fields that held one, for the caller to put the server's values back into. */
    public releaseForm(formId: string): Element[] {
        this.rehydrateHeldFields();
        const released: Element[] = [];

        for (const [key, entry] of [...this.heldDraftsByAddress]) {
            if (entry.formId === formId)
                this.heldDraftsByAddress.delete(key);
        }

        for (const [key, entry] of [...this.conflictsByAddress]) {
            if (entry.formId === formId) {
                this.conflictsByAddress.delete(key);
                this.droppedSendAddresses.delete(componentAddressKey(entry.componentId, entry.dynamicParameters));
            }
        }

        for (const element of [...this.bufferedElements]) {
            // A field its row took off the page is let go of here too, rather than held for a submit that can never reach it.
            if (!element.isConnected) {
                this.bufferedElements.delete(element);
                this.packageHeld.delete(element);
                this.committedBuffered.delete(element);
                this.refusedElements.delete(element);
                this.endConflict(element, false);
                continue;
            }

            if (this.formIdOf(element) !== formId)
                continue;

            this.bufferedElements.delete(element);
            this.packageHeld.delete(element);
            this.committedBuffered.delete(element);
            this.refusedElements.delete(element);
            this.endConflict(element, true);
            released.push(element);
        }

        for (const element of [...this.refusedElements]) {
            if (!element.isConnected) {
                this.refusedElements.delete(element);
                continue;
            }

            if (this.formIdOf(element) !== formId)
                continue;

            this.refusedElements.delete(element);

            if (!released.includes(element))
                released.push(element);
        }

        return released;
    }

    /** Lets go of every edit, draft and conflict held across the page, and answers the connected fields to restore. */
    public releaseAll(): Element[] {
        const released = new Set<Element>();

        for (const element of [...this.bufferedElements]) {
            this.bufferedElements.delete(element);
            this.packageHeld.delete(element);
            this.committedBuffered.delete(element);
            this.refusedElements.delete(element);
            this.endConflict(element);

            if (element.isConnected)
                released.add(element);
        }

        for (const element of [...this.refusedElements]) {
            this.refusedElements.delete(element);

            if (element.isConnected)
                released.add(element);
        }

        for (const element of [...this.conflicted.keys()]) {
            this.endConflict(element);

            if (element.isConnected)
                released.add(element);
        }

        for (const element of [...this.typed]) {
            this.typed.delete(element);

            if (element.isConnected)
                released.add(element);
        }

        this.waitingDialogUnsaved.length = 0;
        this.heldDraftsByAddress.clear();
        this.conflictsByAddress.clear();
        this.droppedSendAddresses.clear();

        return [...released];
    }

    /** Holds an element's value as the reader's until it is sent, whatever its binding mode: a package's editor with unsaved work. */
    public hold(element: Element): void {
        this.pruneDetached();
        this.bufferedElements.add(element);
        this.packageHeld.add(element);
    }

    /** Lets a held element go; true when it was held, for the caller to put the server's value back into it. */
    public release(element: Element): boolean {
        this.refusedElements.delete(element);
        this.deleteLogicalDraft(element);
        this.endConflict(element);
        this.packageHeld.delete(element);
        this.committedBuffered.delete(element);

        return this.bufferedElements.delete(element);
    }

    /** Whether a package's own editor currently holds `element` via `hold`. */
    public isPackageHeld(element: Element): boolean {
        return this.packageHeld.has(element);
    }

    /** Commits or forgets edits on `component` that were held back by a bound refusal when bounds widen (`commit`) or a server value replaces them. */
    public settleRefusedBounds(component: Element, commit: boolean, propertyName?: string): void {
        for (const field of [...this.refusedElements]) {
            if (!field.isConnected) {
                this.refusedElements.delete(field);
                continue;
            }

            if (!component.contains(field) || this.options.dom.resolveNearestComponent(field, () => true)?.element !== component)
                continue;

            if (propertyName !== undefined && this.fieldPropertyName(field) !== propertyName)
                continue;

            if (!commit) {
                this.refusedElements.delete(field);
                continue;
            }

            if (isReadOnly(field) || isInert(field) || this.options.refuses?.(field) === true)
                continue;

            this.refusedElements.delete(field);
            this.commitTyped(field);
        }
    }

    private fieldPropertyName(field: Element): string {
        const propertyId = resolveWritableBinding(field, this.options.metadata)?.binding?.propertyId;
        const defined = propertyId === undefined ? undefined : this.options.metadata.getPropertyDefinition(propertyId)?.propertyName;

        if (defined !== undefined)
            return defined;

        return field.hasAttribute(TemporalEndAttribute) ? "EndValue" : "Value";
    }

    /**
     * Whether an element holds a value the server has not taken yet (unsent or unanswered); a push is not written into it. While an
     * attach's snapshot is applied, a field the reader is typing in holds its uncommitted words too.
     */
    public isHeld(element: Element): boolean {
        return this.bufferedElements.has(element) || this.unanswered.has(element) || (this.holdingTyped && this.isBeingTyped(element));
    }

    private isBeingTyped(element: Element): boolean {
        return this.typed.has(element) && element.isConnected && document.activeElement === element;
    }

    /**
     * Applies an attach's snapshot with the field the reader is typing in held: the snapshot is the server's whole page again, and its
     * value of that field is what the reader is typing over, not news. A push outside a snapshot still lands, a later write winning.
     */
    public holdTypedDuring(apply: () => void): void {
        this.holdingTyped = true;

        try {
            apply();
        }
        finally {
            this.holdingTyped = false;
        }
    }

    /**
     * Whether a push of its bound value is kept out of the field: one it holds (`isHeld`), or a text field of a pressed submit the reader
     * typed on since the press — the push laid under the words added at the end, or left out where the press's words were edited; either
     * way the result is the reader's edit, sent as a TwoWay one is, held as an OnSubmit one is.
     */
    public holdsPush(element: Element, value: unknown): boolean {
        const pressed = this.pressedText.get(element);

        if (pressed === undefined || !isCaretField(element))
            return this.isHeld(element);

        const typed = this.options.valueReaders.readBound(element);

        if (typed === pressed.text || typeof typed !== "string") {
            const held = this.isHeld(element);

            if (!held && (typeof value === "string" || value === null || value === undefined))
                this.pressedText.set(element, { text: value ?? "", press: pressed.press });

            return held;
        }

        if (typed.startsWith(pressed.text) && (typeof value === "string" || value === null || value === undefined)) {
            const pushed = value ?? "";

            writeKeepingCaretFromEnd(element, pushed + typed.slice(pressed.text.length));
            this.pressedText.set(element, { text: pushed, press: pressed.press });
            // As the reader's typing: a counter or a growing text area follows the words.
            element.dispatchEvent(new Event("input", { bubbles: true }));
        }

        this.commitTyped(element);

        return true;
    }

    /** Refreshes a pressed submit's baseline words after a server push writes into an unedited caret field. */
    public notePushed(element: Element): void {
        const pressed = this.pressedText.get(element);

        if (pressed === undefined || !isCaretField(element))
            return;

        const current = this.options.valueReaders.readBound(element);

        if (typeof current === "string")
            this.pressedText.set(element, { text: current, press: pressed.press });
    }

    /** Sends the reader's words as a change sends them, past the commit gate, which may hold them as committed already. */
    private commitTyped(element: Element): void {
        const target = this.resolveBindingElement(element);
        const writable = resolveWritableBinding(target, this.options.metadata);

        if (writable === null)
            return;

        if (writable.buffered) {
            this.endConflict(target);
            if (this.bufferValue(target)) {
                this.committedBuffered.add(target);
                this.recordLogicalDraft(target, true);
            }
            return;
        }

        void this.syncValueAsync(target, writable.bindingId).catch(error => this.fail(error));
    }

    // A clear affordance is a click on a separate element, not a "change" on the field.
    private handleClear(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const trigger = domEvent.target.closest(`[${ClearAttribute}]`);

        if (trigger === null || isInert(trigger))
            return;

        const componentRoot = trigger.closest(ComponentSelector);

        // An unbound field still clears its own control: its change is what a rule or interaction reading the field listens for.
        const target = componentRoot?.querySelector(`[${ClearTargetAttribute}]`)
            ?? componentRoot?.querySelector(`[${ValueBindingAttribute}]`)
            ?? componentRoot?.querySelector("input, textarea, select");

        if (target === null || target === undefined || isInert(target) || isReadOnly(target) || isUneditable(target))
            return;

        clearElementValue(target);
        // An edit as the reader's own: its "input" runs the Change rules even where the change is the value last committed, which
        // the commit gate keeps from every listener.
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));

        // The caret stays in the field, or arrives there from a clear pressed while it was elsewhere, so typing goes on at once.
        if (isCaretField(target) && document.activeElement !== target)
            focusAsLastInput(target);
    }

    private async handleValueEventAsync(domEvent: Event): Promise<void> {
        if (!(domEvent.target instanceof Element) || isPopoverToggle(domEvent))
            return;

        // Whatever raised it, an engine's clamp included: a field the reader may not change sends nothing. A `toggle` still goes, as
        // a flyout closing because it turned disabled says so.
        if (domEvent.type === "change" && (isReadOnly(domEvent.target) || isInert(domEvent.target)))
            return;

        const target = this.resolveBindingElement(domEvent.target);
        const writable = resolveWritableBinding(target, this.options.metadata);

        if (writable === null)
            return;

        // Not sent, and an OnSubmit field's error stops its form's submit: the controller keeps the last value it took.
        if (domEvent.type === "change" && this.options.refuses?.(target) === true) {
            this.pruneDetached();
            this.refusedElements.add(target);
            return;
        }

        this.refusedElements.delete(target);

        if (writable.buffered) {
            // The reader's next edit: held for the next submit as any edit is, the conflict over.
            this.endConflict(target);
            if (this.bufferValue(target)) {
                this.committedBuffered.add(target);
                this.recordLogicalDraft(target, true);
            }
            return;
        }

        // A value sent is held no longer: a package held it only while it was unsent.
        this.bufferedElements.delete(target);
        this.deleteLogicalDraft(target);
        this.packageHeld.delete(target);
        this.committedBuffered.delete(target);
        await this.syncValueAsync(target, writable.bindingId);
    }

    /** Holds an `OnSubmit` value back until its form or its own self-submitting save event submits it. */
    private bufferValue(element: Element): boolean {
        if (!this.bufferedElements.has(element))
            this.pruneDetached();

        this.bufferedElements.add(element);
        return true;
    }

    private ownsElement(component: Element, element: Element): boolean {
        return (this.options.dom.resolveNearestComponent(element, () => true)?.element ?? element.closest(ComponentSelector)) === component;
    }

    private formIdOf(element: Element): string | null {
        return element.getAttribute(FormIdAttribute)
            ?? this.options.dom.resolveNearestComponent(element, () => true)?.element.getAttribute(FormIdAttribute)
            ?? element.closest(ComponentSelector)?.getAttribute(FormIdAttribute)
            ?? null;
    }

    private resolveBindingElement(target: Element): Element {
        if (target instanceof HTMLInputElement && target.type === "radio") {
            const group = this.options.dom.resolveNearestComponent(target, () => true)?.element ?? target.closest(ComponentSelector);

            if (group?.getAttribute(ValueKindAttribute) === "checked-radio")
                return group;
        }

        return target;
    }

    /** Lets go of held fields their rows took off the page: a set of elements would otherwise keep every removed row alive. */
    private pruneDetached(): void {
        for (const element of this.bufferedElements) {
            if (!element.isConnected) {
                this.bufferedElements.delete(element);
                this.packageHeld.delete(element);
                this.committedBuffered.delete(element);
            }
        }

        for (const [element, marked] of [...this.conflicted.entries()]) {
            if (!element.isConnected) {
                this.conflicted.delete(element);
                this.options.markConflict?.(marked, false);
            }
        }

        for (const element of this.refusedElements) {
            if (!element.isConnected)
                this.refusedElements.delete(element);
        }
    }

    /**
     * A form as it stands at a submit's press: its buffered values, which a submit that waits for its pickers' uploads sends, and its
     * text fields' words, which a push until `close` is laid under rather than over (`holdsPush`).
     */
    public pressForm(formId: string): PressedForm {
        this.rehydrateHeldFields();
        const values = new Map<Element, unknown>();
        const logicalValues = new Map<string, unknown>();
        const press = {};
        const fields: Element[] = [];

        for (const element of this.bufferedElements) {
            if (element.isConnected && this.formIdOf(element) === formId && !this.conflicted.has(element))
                values.set(element, this.options.valueReaders.readBound(element));
        }

        for (const [key, entry] of this.heldDraftsByAddress) {
            if (entry.formId === formId && !this.hasConnectedBufferedKey(key) && !this.conflictsByAddress.has(key))
                logicalValues.set(key, entry.value);
        }

        for (const scope of this.root.querySelectorAll(`[${FormIdAttribute}="${cssAttributeValue(formId)}"]`)) {
            const candidates = isCaretField(scope) ? [scope] : [...scope.querySelectorAll("input, textarea")];

            for (const field of candidates) {
                if (!isCaretField(field) || this.pressedText.get(field)?.press === press || this.formIdOf(field) !== formId)
                    continue;

                const text = field.hasAttribute(ValueBindingAttribute) || resolveWritableBinding(field, this.options.metadata) !== null
                    ? this.options.valueReaders.readBound(field)
                    : null;

                if (typeof text === "string") {
                    this.pressedText.set(field, { text, press });
                    fields.push(field);
                }
            }
        }

        return {
            values,
            logicalValues,
            close: () => {
                // A later press of the same form keeps its own words.
                for (const field of fields) {
                    if (this.pressedText.get(field)?.press === press)
                        this.pressedText.delete(field);
                }
            }
        };
    }

    /** A self-submitting component without `FormId` as it stands at its save's press. */
    public pressComponent(component: Element): PressedForm {
        this.rehydrateHeldFields();
        const values = new Map<Element, unknown>();
        const press = {};
        const fields: Element[] = [];

        for (const element of this.bufferedElements) {
            if (element.isConnected && this.formIdOf(element) === null && this.ownsElement(component, element) && !this.conflicted.has(element))
                values.set(element, this.options.valueReaders.readBound(element));
        }

        const candidates = isCaretField(component) ? [component] : [...component.querySelectorAll("input, textarea")];

        for (const field of candidates) {
            if (!isCaretField(field) || this.pressedText.get(field)?.press === press || this.formIdOf(field) !== null || !this.ownsElement(component, field))
                continue;

            const text = field.hasAttribute(ValueBindingAttribute) || resolveWritableBinding(field, this.options.metadata) !== null
                ? this.options.valueReaders.readBound(field)
                : null;

            if (typeof text === "string") {
                this.pressedText.set(field, { text, press });
                fields.push(field);
            }
        }

        return {
            values,
            close: () => {
                for (const field of fields) {
                    if (this.pressedText.get(field)?.press === press)
                        this.pressedText.delete(field);
                }
            }
        };
    }

    /** Groups synchronous value commits (debounced flushes and buffered form fields) into one `ProcessChangeSet` message. */
    public batch<T>(work: () => T): T {
        return typeof this.options.dispatcher.batch === "function" ? this.options.dispatcher.batch(work) : work();
    }

    /**
     * Queues every buffered value of `formId` in one change-set batch without awaiting the hub's answer, returning the in-flight
     * component elements and addresses of `formId` so `EventPipeline` can pipeline the submit command in the same round trip.
     */
    public queueFormSubmit(formId: string, pressed?: FormValues, readsNow?: (element: Element) => boolean, pressedLogical?: ReadonlyMap<string, unknown>): {
        readonly components: readonly Element[];
        readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
    } {
        return this.queueScopedSubmit(element => this.formIdOf(element) === formId, pressed, readsNow, formId, pressedLogical);
    }

    /** Queues every buffered value of a self-submitting `component` without `FormId` ahead of its save command. */
    public queueComponentSubmit(component: Element, pressed?: FormValues): {
        readonly components: readonly Element[];
        readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
    } {
        return this.queueScopedSubmit(element => this.formIdOf(element) === null && this.ownsElement(component, element), pressed);
    }

    private queueScopedSubmit(
        matches: (element: Element) => boolean,
        pressed?: FormValues,
        readsNow?: (element: Element) => boolean,
        formId?: string,
        pressedLogical?: ReadonlyMap<string, unknown>
    ): {
        readonly components: readonly Element[];
        readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
    } {
        const flushed = this.flushBufferedValues(matches, pressed, readsNow, formId, pressedLogical);

        for (const sync of flushed.pending)
            sync.catch(error => this.fail(error));

        for (const element of this.unanswered.keys()) {
            if (!element.isConnected || !matches(element))
                continue;

            const resolved = this.options.dom.resolveNearestComponent(element, () => true);

            if (resolved !== null && !flushed.seenComponents.has(resolved.element)) {
                flushed.seenComponents.add(resolved.element);
                flushed.components.push(resolved.element);
                flushed.addresses.push(resolved.dynamicParameters.length > 0
                    ? { id: resolved.componentId, dynamicParameters: resolved.dynamicParameters }
                    : { id: resolved.componentId });
            }
        }

        return { components: flushed.components, addresses: flushed.addresses };
    }

    private flushBufferedValues(
        matches: (element: Element) => boolean,
        pressed?: FormValues,
        readsNow?: (element: Element) => boolean,
        formId?: string,
        pressedLogical?: ReadonlyMap<string, unknown>
    ): {
        readonly pending: readonly Promise<void>[];
        readonly components: Element[];
        readonly addresses: { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
        readonly seenComponents: Set<Element>;
    } {
        this.rehydrateHeldFields();

        return this.batch(() => {
            const pending: Promise<void>[] = [];
            const components: Element[] = [];
            const addresses: { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[] = [];
            const seenComponents = new Set<Element>();
            const seenAddresses = new Set<string>();

            for (const element of [...this.bufferedElements]) {
                // Held over another writer's value, it goes only with the reader's next edit of it; the submit is refused (`conflictedField`).
                if (!matches(element) || this.conflicted.has(element))
                    continue;

                const current = pressed === undefined || readsNow?.(element) === true;

                // First edited while the submit waited: the next submit's.
                if (pressed !== undefined && !current && !pressed.has(element))
                    continue;

                const value = pressed === undefined || current ? this.options.valueReaders.readBound(element) : pressed.get(element);

                // An edit made while the submit waited stays the reader's, held for the next submit: the press's value goes.
                if (current || !element.isConnected || areValuesEqual(value, this.options.valueReaders.readBound(element))) {
                    this.deleteLogicalDraft(element);
                    this.bufferedElements.delete(element);
                    this.packageHeld.delete(element);
                    this.committedBuffered.delete(element);
                }

                if (!element.isConnected)
                    continue;

                const writable = resolveWritableBinding(element, this.options.metadata);

                if (writable === null)
                    continue;

                const resolved = this.options.dom.resolveNearestComponent(element, () => true);

                if (resolved !== null && !seenComponents.has(resolved.element)) {
                    seenComponents.add(resolved.element);
                    seenAddresses.add(componentAddressKey(resolved.componentId, resolved.dynamicParameters));
                    components.push(resolved.element);
                    addresses.push(resolved.dynamicParameters.length > 0
                        ? { id: resolved.componentId, dynamicParameters: resolved.dynamicParameters }
                        : { id: resolved.componentId });
                }

                pending.push(this.syncValueAsync(element, writable.bindingId, value));
            }

            if (formId !== undefined) {
                for (const [key, entry] of [...this.heldDraftsByAddress]) {
                    if (entry.formId !== formId || this.hasConnectedBufferedKey(key) || this.conflictsByAddress.has(key))
                        continue;

                    if (pressedLogical !== undefined && !pressedLogical.has(key))
                        continue;

                    const value = pressedLogical !== undefined ? pressedLogical.get(key) : entry.value;

                    if (pressedLogical === undefined || areValuesEqual(value, entry.value))
                        this.heldDraftsByAddress.delete(key);

                    const addrKey = componentAddressKey(entry.componentId, entry.dynamicParameters);

                    if (!seenAddresses.has(addrKey)) {
                        seenAddresses.add(addrKey);
                        addresses.push(entry.dynamicParameters.length > 0
                            ? { id: entry.componentId, dynamicParameters: entry.dynamicParameters }
                            : { id: entry.componentId });
                    }

                    pending.push(this.syncLogicalDraftAsync(key, entry, value));
                }
            }

            return { pending, components, addresses, seenComponents };
        });
    }

    private async syncLogicalDraftAsync(key: string, entry: LogicalDraftEntry, value: unknown): Promise<void> {
        const binding = this.options.metadata.getBindingById(Number(entry.bindingId));
        const propertyName = binding === undefined
            ? undefined
            : this.options.metadata.getPropertyDefinition(binding.propertyId)?.propertyName;

        if (binding === undefined || propertyName === undefined) {
            logWarn("value binding engine: binding metadata not found.", { bindingIdText: entry.bindingId });
            return;
        }

        const addrKey = componentAddressKey(entry.componentId, entry.dynamicParameters);
        this.droppedSendAddresses.delete(addrKey);

        try {
            await this.options.dispatcher.dispatchAsync({
                componentId: entry.componentId,
                propertyName,
                dynamicParameters: entry.dynamicParameters,
                value
            }, () => {
                this.options.recordSent(binding, entry.dynamicParameters, value);
            }, this.unchangedSince(binding, entry.dynamicParameters));
        }
        catch (error) {
            this.droppedSendAddresses.add(addrKey);

            if (!(error instanceof ValueConflict))
                throw error;

            this.conflictsByAddress.set(key, {
                bindingId: entry.bindingId,
                componentId: entry.componentId,
                dynamicParameters: entry.dynamicParameters,
                hostComponentIds: entry.hostComponentIds,
                formId: entry.formId,
                value
            });
            this.rehydrateHeldFields();
        }
    }

    private async syncValueAsync(element: Element, bindingIdText: string, value: unknown = this.options.valueReaders.readBound(element)): Promise<void> {
        const binding = this.options.metadata.getBindingById(Number(bindingIdText));
        const propertyName = binding === undefined
            ? undefined
            : this.options.metadata.getPropertyDefinition(binding.propertyId)?.propertyName;

        if (binding === undefined || propertyName === undefined) {
            logWarn("value binding engine: binding metadata not found.", { bindingIdText });
            return;
        }

        const resolved = this.options.dom.resolveNearestComponent(element, () => true);

        if (resolved === null)
            return;

        this.typed.delete(element);

        // Sent now by the reader's next edit, over another writer's value deliberately: the conflict is said no longer.
        this.endConflict(element);
        this.droppedSendComponents.delete(resolved.element);
        this.droppedSendAddresses.delete(componentAddressKey(resolved.componentId, resolved.dynamicParameters));

        // Published before it is awaited, so a command raised by the same edit can wait on it.
        const sync = this.dispatchAndApplyAsync(element, propertyName, resolved, binding, value);

        this.pendingSyncByComponent.set(resolved.element, sync);

        try {
            await sync;
        } finally {
            // Only our own entry: a later edit may already have replaced it with a newer sync.
            if (this.pendingSyncByComponent.get(resolved.element) === sync)
                this.pendingSyncByComponent.delete(resolved.element);
        }
    }

    private async dispatchAndApplyAsync(element: Element, propertyName: string, resolved: ComponentResolveResult, binding: WebRenderPropertyReferenceMetadata, value: unknown): Promise<void> {
        const send = this.holdUnanswered(element);
        const answer = (): void => this.releaseUnanswered(element, send);

        try {
            // Let go and recorded just before the answer is applied: a value the server's answer carries is newer than the one sent.
            await this.options.dispatcher.dispatchAsync({
                componentId: resolved.componentId,
                propertyName,
                dynamicParameters: resolved.dynamicParameters,
                value
            }, () => {
                answer();
                this.options.recordSent(binding, resolved.dynamicParameters, value);
            }, this.unchangedSince(binding, resolved.dynamicParameters));
        }
        catch (error) {
            this.droppedSendComponents.add(resolved.element);
            this.droppedSendAddresses.add(componentAddressKey(resolved.componentId, resolved.dynamicParameters));

            if (!(error instanceof ValueConflict))
                throw error;

            this.holdConflicted(element, resolved.element);
        }
        finally {
            answer();
        }
    }

    /**
     * The reader's words stay in the field, held from the server's value, and the field says why. Only the reader's next edit of the
     * field sends them; a submit of its form leaves them out and is refused (`conflictedField`).
     */
    private holdConflicted(element: Element, component: Element): void {
        this.bufferedElements.add(element);
        this.conflicted.set(element, component);
        this.droppedSendComponents.add(component);
        this.options.markConflict?.(component, true);

        const identity = this.resolveLogicalIdentity(element);

        if (identity !== null) {
            this.droppedSendAddresses.add(componentAddressKey(identity.componentId, identity.dynamicParameters));
            this.conflictsByAddress.set(bindingAddressKey(identity.bindingId, identity.dynamicParameters), {
                bindingId: identity.bindingId,
                componentId: identity.componentId,
                dynamicParameters: identity.dynamicParameters,
                hostComponentIds: identity.hostComponentIds,
                formId: identity.formId,
                value: this.options.valueReaders.readBound(element)
            });
        }
    }

    /** Takes a field out of its conflict, and its mark off: the reader edited it, or its edit was let go of. */
    private endConflict(element: Element, clearLogical = true): void {
        const marked = this.conflicted.get(element);

        if (clearLogical) {
            const identity = this.resolveLogicalIdentity(element);

            if (identity !== null) {
                this.conflictsByAddress.delete(bindingAddressKey(identity.bindingId, identity.dynamicParameters));
                this.droppedSendAddresses.delete(componentAddressKey(identity.componentId, identity.dynamicParameters));
            }
        }

        if (marked === undefined)
            return;

        this.conflicted.delete(element);

        if (clearLogical)
            this.droppedSendComponents.delete(marked);

        this.options.markConflict?.(marked, false);
    }

    /** The component of a field of the form held over another writer's value, which refuses the form's submit; null where none is. */
    public conflictedField(formId: string): Element | null {
        this.rehydrateHeldFields();

        for (const [element, component] of this.conflicted) {
            if (element.isConnected && this.formIdOf(element) === formId)
                return component;
        }

        for (const entry of this.conflictsByAddress.values()) {
            if (entry.formId === formId) {
                const live = typeof this.options.dom.findComponent === "function"
                    ? this.options.dom.findComponent(entry.componentId, entry.dynamicParameters)
                    : null;

                return live ?? this.ensureVirtualConflictSentinel();
            }
        }

        return null;
    }

    /** The self-submitting component without `FormId` held over another writer's value, which refuses its save; null where none is. */
    public conflictedInComponent(component: Element): Element | null {
        this.rehydrateHeldFields();

        for (const [element, marked] of this.conflicted) {
            if (element.isConnected && this.formIdOf(element) === null && this.ownsElement(component, element))
                return marked;
        }

        const resolved = this.options.dom.resolveNearestComponent(component, () => true);

        if (resolved !== null) {
            for (const entry of this.conflictsByAddress.values()) {
                if (entry.formId === null && entry.componentId === resolved.componentId && areValuesEqual(entry.dynamicParameters, resolved.dynamicParameters))
                    return component;
            }
        }

        return null;
    }

    /**
     * What the edit started from — the server's value the page held when it was sent — weighed again after a drop: unchanged where the
     * server still holds it, or holds one of the reader's own values (a dropped send reached it after all); none where the page held no
     * value.
     */
    private unchangedSince(reference: WebRenderPropertyReferenceMetadata, dynamicParameters: readonly unknown[]): UnchangedSince | undefined {
        const read = this.options.readRecorded;
        const start = read?.(reference, dynamicParameters);

        if (read === undefined || start === undefined)
            return undefined;

        return own => {
            const now = read(reference, dynamicParameters);

            return now === undefined || areValuesEqual(now, start) || own.some(value => areValuesEqual(now, value));
        };
    }

    private holdUnanswered(element: Element): number {
        const send = ++this.sends;

        this.unanswered.set(element, send);

        return send;
    }

    /** Lets the field go once its latest send is answered; an earlier one's answer leaves it held for the value still on its way. */
    private releaseUnanswered(element: Element, send: number): void {
        if (this.unanswered.get(element) === send)
            this.unanswered.delete(element);
    }

    /** Sends a value an interaction wrote, when its property binds back, so state the page changed itself is the server's too. */
    public async syncPropertyAsync(componentId: number, propertyId: string, dynamicParameters: readonly unknown[], value: unknown): Promise<void> {
        const binding = this.options.metadata.getBindingByComponentAndPropertyId(componentId, propertyId);

        if (binding === undefined || !isWritableMode(binding.mode) || isBufferedMode(binding.mode))
            return;

        const propertyName = this.options.metadata.getPropertyDefinition(propertyId)?.propertyName;

        if (propertyName === undefined)
            return;

        await this.options.dispatcher.dispatchAsync({ componentId, propertyName, dynamicParameters, value }, () => this.options.recordSent({ componentId, propertyId }, dynamicParameters, value));
    }

    /** Resolves once this component's in-flight value sync has been applied; a no-op if there is none. */
    public async whenSettled(component: Element): Promise<void> {
        await this.pendingSyncByComponent.get(component);
    }

    /** Resolves once every value sent so far, any component's, has been handed to the hub — a large one after its staging. */
    public whenSent(): Promise<void> {
        return this.options.dispatcher.whenSent();
    }

    /** Whether `component`'s latest value commit failed to reach the hub (staging failure or reconnect conflict). */
    public isSendDropped(component: Element): boolean {
        if (this.droppedSendComponents.has(component))
            return true;

        if (this.droppedSendAddresses.size === 0)
            return false;

        const resolved = this.options.dom.resolveNearestComponent(component, () => true);

        return resolved !== null && this.droppedSendAddresses.has(componentAddressKey(resolved.componentId, resolved.dynamicParameters));
    }

    /** Forgets logical `OnSubmit` drafts and `ValueConflict` records belonging to row keys removed from a collection host. */
    public forgetRows(hostParameters: readonly unknown[], removedKeys: readonly string[] | null, hostComponentId = 0): void {
        const depth = hostParameters.length;
        const matchesRemoved = (parameters: readonly unknown[]): boolean =>
            parameters.length > depth
            && matchesDynamicParameterPrefix(parameters, hostParameters)
            && (removedKeys === null || removedKeys.includes(String(parameters[depth])));
        const belongsToHost = (entry: { readonly bindingId: string; readonly hostComponentIds: readonly number[] }): boolean => {
            if (hostComponentId <= 0)
                return true;

            const ownerAtDepth = entry.hostComponentIds[depth]
                || getIdValue(this.options.metadata.getBindingById(Number(entry.bindingId))?.dynamicParameterComponentIds?.[depth]);

            return ownerAtDepth <= 0 || ownerAtDepth === hostComponentId;
        };

        for (const [key, entry] of [...this.heldDraftsByAddress]) {
            if (belongsToHost(entry) && matchesRemoved(entry.dynamicParameters) && this.findField({ bindingId: entry.bindingId, dynamicParameters: entry.dynamicParameters, value: entry.value }) === null)
                this.heldDraftsByAddress.delete(key);
        }

        for (const [key, entry] of [...this.conflictsByAddress]) {
            if (belongsToHost(entry) && matchesRemoved(entry.dynamicParameters) && this.findField({ bindingId: entry.bindingId, dynamicParameters: entry.dynamicParameters, value: entry.value }) === null) {
                this.conflictsByAddress.delete(key);
                this.droppedSendAddresses.delete(componentAddressKey(entry.componentId, entry.dynamicParameters));
            }
        }

        this.pruneDetached();
    }

    /** Re-applies buffered `OnSubmit` drafts and `ValueConflict` locks onto newly rendered row DOM nodes matching their logical address. */
    public rehydrateHeldFields(scope: ParentNode = this.root): void {
        if (this.heldDraftsByAddress.size === 0 && this.conflictsByAddress.size === 0)
            return;

        this.pruneDetached();

        for (const [key, entry] of this.heldDraftsByAddress) {
            if (this.hasConnectedBufferedKey(key))
                continue;

            const found = this.findField({ bindingId: entry.bindingId, dynamicParameters: entry.dynamicParameters, value: entry.value }, scope);

            if (found === null)
                continue;

            this.writeFieldValue(found.element, Number(entry.bindingId), entry.value);
            this.bufferedElements.add(found.element);

            if (entry.committed)
                this.committedBuffered.add(found.element);
        }

        for (const [key, entry] of this.conflictsByAddress) {
            if (this.hasConnectedConflictedKey(key))
                continue;

            const found = this.findField({ bindingId: entry.bindingId, dynamicParameters: entry.dynamicParameters, value: entry.value }, scope);

            if (found === null)
                continue;

            this.writeFieldValue(found.element, Number(entry.bindingId), entry.value);
            this.bufferedElements.add(found.element);
            this.conflicted.set(found.element, found.component);
            this.droppedSendComponents.add(found.component);
            this.options.markConflict?.(found.component, true);
        }
    }

    private resolveLogicalIdentity(element: Element): {
        readonly bindingId: string;
        readonly componentId: number;
        readonly dynamicParameters: readonly unknown[];
        readonly hostComponentIds: readonly number[];
        readonly formId: string | null;
        readonly sensitive: boolean;
    } | null {
        const writable = resolveWritableBinding(element, this.options.metadata);
        const resolved = writable === null ? null : this.options.dom.resolveNearestComponent(element, () => true);

        if (writable === null || resolved === null)
            return null;

        return {
            bindingId: writable.bindingId,
            componentId: resolved.componentId,
            dynamicParameters: resolved.dynamicParameters,
            hostComponentIds: collectEnclosingItemHosts(element).map(host => findOwningComponentId(host) ?? 0),
            formId: this.formIdOf(element),
            sensitive: isSensitive(element)
        };
    }

    private recordLogicalDraft(element: Element, committed: boolean): void {
        const identity = this.resolveLogicalIdentity(element);

        if (identity === null)
            return;

        const key = bindingAddressKey(identity.bindingId, identity.dynamicParameters);
        const previous = this.heldDraftsByAddress.get(key);
        const value = this.options.valueReaders.readBound(element);

        this.heldDraftsByAddress.set(key, {
            bindingId: identity.bindingId,
            componentId: identity.componentId,
            dynamicParameters: identity.dynamicParameters,
            hostComponentIds: identity.hostComponentIds,
            formId: identity.formId,
            value,
            committed: committed || previous?.committed === true,
            committedValue: committed ? value : previous?.committedValue,
            sensitive: identity.sensitive || previous?.sensitive === true
        });
    }

    private deleteLogicalDraft(element: Element): void {
        const identity = this.resolveLogicalIdentity(element);

        if (identity !== null)
            this.heldDraftsByAddress.delete(bindingAddressKey(identity.bindingId, identity.dynamicParameters));
    }

    private restoreCommittedLogicalDraft(element: Element): void {
        const identity = this.resolveLogicalIdentity(element);

        if (identity === null)
            return;

        const key = bindingAddressKey(identity.bindingId, identity.dynamicParameters);
        const previous = this.heldDraftsByAddress.get(key);

        if (previous !== undefined && previous.committed) {
            this.heldDraftsByAddress.set(key, {
                ...previous,
                value: previous.committedValue
            });
        }
    }

    private hasConnectedBufferedKey(key: string): boolean {
        for (const element of this.bufferedElements) {
            if (!element.isConnected)
                continue;

            const identity = this.resolveLogicalIdentity(element);

            if (identity !== null && bindingAddressKey(identity.bindingId, identity.dynamicParameters) === key)
                return true;
        }

        return false;
    }

    private hasConnectedConflictedKey(key: string): boolean {
        for (const element of this.conflicted.keys()) {
            if (!element.isConnected)
                continue;

            const identity = this.resolveLogicalIdentity(element);

            if (identity !== null && bindingAddressKey(identity.bindingId, identity.dynamicParameters) === key)
                return true;
        }

        return false;
    }

    private writeFieldValue(element: Element, bindingId: number, value: unknown): void {
        if (this.options.writeValue !== undefined && this.options.writeValue(element, bindingId, value))
            return;

        if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
            element.checked = Boolean(value);
            return;
        }

        if ("value" in element)
            (element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value = value === null || value === undefined ? "" : String(value);
    }

    private ensureVirtualConflictSentinel(): Element {
        this.virtualConflictSentinel ??= document.createElement("span");
        return this.virtualConflictSentinel;
    }

    /**
     * Every value a field holds that the server has not taken — unsent, unanswered, held over another writer's, or typed in and not
     * committed yet — for a reload to carry over. A password and a value that is not plain JSON (a picker's uploads) are left out.
     */
    public unsavedValues(): UnsavedValue[] {
        this.rehydrateHeldFields();
        const values: UnsavedValue[] = [];
        const fields = new Set<Element>([...this.bufferedElements, ...this.unanswered.keys(), ...this.typed]);

        for (const element of fields) {
            if (!element.isConnected || isSensitive(element))
                continue;

            const writable = resolveWritableBinding(element, this.options.metadata);
            const resolved = this.options.dom.resolveNearestComponent(element, () => true);

            if (writable === null || writable.binding === undefined || resolved === null)
                continue;

            const value = this.options.valueReaders.readBound(element);

            if (!isPlainValue(value))
                continue;

            const start = this.options.readRecorded?.(writable.binding, resolved.dynamicParameters);

            // Typed and left as the server has it, or written over by a push since: nothing of the reader's to carry over.
            if (!this.isHeld(element) && areValuesEqual(value, start))
                continue;

            values.push({
                bindingId: writable.bindingId,
                dynamicParameters: resolved.dynamicParameters,
                value,
                ...(start !== undefined && isPlainValue(start) ? { start } : {}),
                ...(this.conflicted.has(element) ? { conflicted: true } : {})
            });
        }

        for (const [key, entry] of this.heldDraftsByAddress) {
            if (entry.sensitive || this.hasConnectedBufferedKey(key) || this.conflictsByAddress.has(key) || !isPlainValue(entry.value))
                continue;

            const binding = this.options.metadata.getBindingById(Number(entry.bindingId));
            const start = binding === undefined ? undefined : this.options.readRecorded?.(binding, entry.dynamicParameters);

            values.push({
                bindingId: entry.bindingId,
                dynamicParameters: entry.dynamicParameters,
                value: entry.value,
                ...(start !== undefined && isPlainValue(start) ? { start } : {})
            });
        }

        for (const [key, entry] of this.conflictsByAddress) {
            if (this.hasConnectedConflictedKey(key) || !isPlainValue(entry.value))
                continue;

            const binding = this.options.metadata.getBindingById(Number(entry.bindingId));
            const start = binding === undefined ? undefined : this.options.readRecorded?.(binding, entry.dynamicParameters);

            values.push({
                bindingId: entry.bindingId,
                dynamicParameters: entry.dynamicParameters,
                value: entry.value,
                ...(start !== undefined && isPlainValue(start) ? { start } : {}),
                conflicted: true
            });
        }

        for (const waiting of this.waitingDialogUnsaved)
            values.push(waiting.unsaved);

        return values;
    }

    /**
     * Puts carried-over values back into their fields and has each go as the reader's edit: written, then `input` and `change` raised,
     * so a TwoWay field sends it, an OnSubmit field holds it and the field's rules judge it. One whose field another writer changed
     * since the edit started, or that was held over another's already, is written but held and marked, as a value that waited out a
     * drop is (`ValueConflict`). A field inside a still-unmounted dialog template waits until that dialog mounts; answers how many
     * were put back immediately.
     */
    public restoreUnsaved(values: readonly UnsavedValue[], write: (element: Element, bindingId: number, value: unknown) => boolean): number {
        let restored = 0;
        const hasClosedTemplates = this.hasUnmountedDialogs();

        for (const unsaved of values) {
            const binding = this.options.metadata.getBindingById(Number(unsaved.bindingId));

            if (binding === undefined)
                continue;

            const field = this.findField(unsaved);

            if (field === null) {
                if (hasClosedTemplates)
                    this.waitingDialogUnsaved.push({ unsaved, write });

                continue;
            }

            if (this.applyRestoredField(field, binding, unsaved, write))
                restored++;
        }

        return restored;
    }

    /** Applies carried-over reload values whose fields lived inside an inert dialog template until `scope` mounted. */
    public restoreMountedUnsaved(scope: ParentNode): number {
        if (this.waitingDialogUnsaved.length === 0)
            return 0;

        let restored = 0;
        const remaining: { readonly unsaved: UnsavedValue; readonly write: (element: Element, bindingId: number, value: unknown) => boolean }[] = [];
        const hasClosedTemplates = this.hasUnmountedDialogs();

        for (const entry of this.waitingDialogUnsaved) {
            const binding = this.options.metadata.getBindingById(Number(entry.unsaved.bindingId));

            if (binding === undefined)
                continue;

            const field = this.findField(entry.unsaved, scope);

            if (field === null) {
                if (hasClosedTemplates)
                    remaining.push(entry);

                continue;
            }

            if (this.applyRestoredField(field, binding, entry.unsaved, entry.write))
                restored++;
        }

        this.waitingDialogUnsaved = remaining;

        return restored;
    }

    /**
     * Reconciles writable native form controls whose DOM values the browser natively restored across a reload (including across a new
     * view fingerprint where `UnsavedStash` carries nothing) while SSR and delta attach left the server holding the rendered default.
     */
    public reconcileBrowserRestored(): number {
        let reconciled = 0;

        for (const raw of this.root.querySelectorAll("input, textarea, select")) {
            const element = this.resolveBindingElement(raw);

            if (this.reconciledRestored.has(element)
                || this.typed.has(element)
                || this.isHeld(element)
                || isReadOnly(element)
                || isInert(element)
                || isSensitive(element)
                || !hasBrowserRestoredDomValue(raw)) {
                continue;
            }

            const writable = resolveWritableBinding(element, this.options.metadata);
            const resolved = writable?.binding === undefined ? null : this.options.dom.resolveNearestComponent(element, () => true);

            if (writable === null || writable.binding === undefined || resolved === null)
                continue;

            if (this.options.readRecorded?.(writable.binding, resolved.dynamicParameters) !== undefined)
                continue;

            this.reconciledRestored.add(element);
            element.dispatchEvent(new Event("input", { bubbles: true }));
            element.dispatchEvent(new Event("change", { bubbles: true }));
            reconciled++;
        }

        return reconciled;
    }

    private hasUnmountedDialogs(scope: ParentNode = this.root): boolean {
        for (const template of scope.querySelectorAll("template")) {
            if (isDeferredSurfaceTemplate(template))
                return true;

            if (template.content !== undefined && "querySelectorAll" in template.content && this.hasUnmountedDialogs(template.content))
                return true;
        }

        return false;
    }

    /** The field whose writable value goes through the binding, in the row the keys name; a control or a `data-ui-bind-value` element. */
    private findField(unsaved: UnsavedValue, scope: ParentNode = this.root): { readonly element: Element; readonly component: Element } | null {
        for (const raw of scope.querySelectorAll(`input, textarea, select, [${ValueBindingAttribute}]`)) {
            const element = this.resolveBindingElement(raw);

            if (resolveWritableBinding(element, this.options.metadata)?.bindingId !== unsaved.bindingId)
                continue;

            const resolved = this.options.dom.resolveNearestComponent(element, () => true);

            if (resolved !== null && areValuesEqual(resolved.dynamicParameters, unsaved.dynamicParameters))
                return { element, component: resolved.element };
        }

        return null;
    }

    private applyRestoredField(field: { readonly element: Element; readonly component: Element }, binding: WebRenderPropertyReferenceMetadata, unsaved: UnsavedValue, write: (element: Element, bindingId: number, value: unknown) => boolean): boolean {
        if (isReadOnly(field.element) || isInert(field.element) || isSensitive(field.element))
            return false;

        const current = this.options.valueReaders.readBound(field.element);
        const recorded = this.options.readRecorded?.(binding, unsaved.dynamicParameters);
        const alreadyInDom = areValuesEqual(current, unsaved.value);

        if (alreadyInDom && (this.reconciledRestored.has(field.element) || (recorded !== undefined ? areValuesEqual(recorded, unsaved.value) : !hasBrowserRestoredDomValue(field.element))))
            return false;

        if (!alreadyInDom && !write(field.element, Number(unsaved.bindingId), unsaved.value))
            return false;

        this.reconciledRestored.add(field.element);

        if (unsaved.conflicted === true || this.changedSince(unsaved, binding)) {
            this.holdConflicted(field.element, field.component);
            return true;
        }

        field.element.dispatchEvent(new Event("input", { bubbles: true }));
        field.element.dispatchEvent(new Event("change", { bubbles: true }));

        return true;
    }

    /** Whether the server now holds neither what the carried-over edit started from nor the edit itself; false where either is unknown. */
    private changedSince(unsaved: UnsavedValue, binding: WebRenderPropertyReferenceMetadata): boolean {
        const now = this.options.readRecorded?.(binding, unsaved.dynamicParameters);

        return "start" in unsaved && now !== undefined && !areValuesEqual(now, unsaved.start) && !areValuesEqual(now, unsaved.value);
    }
}

// A password, a one-time code or a card's field never goes into the tab's storage, which outlives the page. Matched per token:
// `autocomplete` is a list ("section-pay billing cc-number").
const SensitiveAutocompleteToken = /password$|^one-time-code$|^cc-/;

function isSensitive(element: Element): boolean {
    // What the field is, not its type now: a password shown in the clear has type "text" and keeps the renderer's mark.
    if (element.hasAttribute(SecretFieldAttribute) || (element as HTMLInputElement).type === "password")
        return true;

    return (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => SensitiveAutocompleteToken.test(token));
}

/** Whether a value is what a reload can carry in the tab's storage and put back: a string, number, flag or null, or a list of them. */
function isPlainValue(value: unknown): boolean {
    const plain = (item: unknown): boolean => item === null || typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item));

    return plain(value) || (Array.isArray(value) && value.every(plain));
}

/** Writes a field's words, a caret the reader holds in it kept as far from the end as it was. */
function writeKeepingCaretFromEnd(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
    const fromEnd = document.activeElement === field && typeof field.selectionEnd === "number" ? field.value.length - field.selectionEnd : null;

    field.value = text;

    if (fromEnd !== null) {
        const caret = Math.max(0, text.length - fromEnd);

        field.setSelectionRange(caret, caret);
    }
}

function hasBrowserRestoredDomValue(element: Element): boolean {
    if (element instanceof HTMLTextAreaElement || isCaretField(element)) {
        const defaultValue = (element as Partial<HTMLInputElement | HTMLTextAreaElement>).defaultValue;

        return typeof defaultValue === "string" && element.value !== defaultValue;
    }

    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
        const defaultChecked = (element as Partial<HTMLInputElement>).defaultChecked;

        return typeof defaultChecked === "boolean" && element.checked !== defaultChecked;
    }

    if (element instanceof HTMLSelectElement) {
        const options = (element as Partial<HTMLSelectElement>).options;

        return options !== undefined && Array.from(options).some(option => typeof option.defaultSelected === "boolean" && option.selected !== option.defaultSelected);
    }

    return false;
}

/** A field the reader may not change: its clear affordance must not change it either. */
function isUneditable(element: Element): boolean {
    return element.matches(":disabled") || ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.readOnly);
}

type LogicalDraftEntry = {
    readonly bindingId: string;
    readonly componentId: number;
    readonly dynamicParameters: readonly unknown[];
    readonly hostComponentIds: readonly number[];
    readonly formId: string | null;
    readonly value: unknown;
    readonly committed: boolean;
    readonly committedValue: unknown;
    readonly sensitive: boolean;
};

type LogicalConflictEntry = {
    readonly bindingId: string;
    readonly componentId: number;
    readonly dynamicParameters: readonly unknown[];
    readonly hostComponentIds: readonly number[];
    readonly formId: string | null;
    readonly value: unknown;
};

function bindingAddressKey(bindingId: string, dynamicParameters: readonly unknown[]): string {
    return `${bindingId}:${rowKeysText(dynamicParameters)}`;
}

function componentAddressKey(componentId: number, dynamicParameters: readonly unknown[]): string {
    return `${componentId}:${rowKeysText(dynamicParameters)}`;
}
