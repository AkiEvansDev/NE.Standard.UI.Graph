// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ComponentIdAttribute, ComponentSelector, eventSuppressAttribute, FormIdAttribute, ItemsViewItemClass, SubmitFormIdAttribute } from "../addressing/dom-attributes.ts";
import { isInert, ValueSettleEventNames } from "../addressing/dom-registry.ts";
import { closestLogical } from "../addressing/dynamic-parameters.ts";
import type { DomRegistry, EffectRunner, FormValues, PressedForm } from "../addressing/dom-registry.ts";
import type { CommandDispatcher } from "../transport/command-dispatcher.ts";
import type { EventCatalog } from "../extensions/events.ts";
import type { MetadataIndex, UICommandRequest } from "../metadata/metadata-index.ts";
import type { CapturedDialogOpen } from "../interactions/dialog-engine.ts";
import { beginSurfaceCommandLoading } from "../interactions/surface-loading.ts";
import { isReadOnly } from "../interactions/interactive-state.ts";
import { isBehindEventBoundary } from "./event-boundary.ts";
import { CommandTurns } from "./command-turns.ts";
import type { CommandTurn } from "./command-turns.ts";
import type { EventCompletionContext, EventDispatchContext, EventRegistration, RegisteredEvent } from "./event-descriptor.ts";
import { EventRegistry } from "./event-registry.ts";
import { EventRequestFactory } from "./event-request-factory.ts";
import { markPending, PendingDelayMilliseconds, PendingEventName } from "./pending-mark.ts";
import { logDebug, logError } from "../metadata/logger.ts";
import { CommandExpired } from "../transport/attach-gate.ts";
import { listen, registerRuntimeCleanup } from "../runtime/cleanup-scope.ts";

type PipelineInteractions = {
    hasEvent(eventName: string): boolean;
    hasEventForComponent(eventName: string, componentId: number): boolean;
    takesRowEvent(eventName: string, componentId: number, dynamicParameters: readonly unknown[]): boolean;
    applyEvent(context: { readonly name: string; readonly componentId: number; readonly dynamicParameters: readonly unknown[]; readonly domEvent?: Event }): void;
};

type PipelineValidation = {
    runSubmitValidation(formId: string): boolean;
    runComponentSubmitValidation(componentId: number, component: Element): boolean;
    hasFormError(formId: string): boolean;
    hasComponentError(componentId: number, component: Element): boolean;
    focusFirstInvalid(formId: string): boolean;
    focusInvalidComponent(component: Element): boolean;
    focusField(component: Element): void;
    isRefused(component: Element): boolean;
};

type PipelineValueBinding = {
    whenSent(): Promise<void>;
    whenSettled(component: Element): Promise<void>;
    isSendDropped(component: Element): boolean;
    batch<T>(work: () => T): T;
    pressForm(formId: string): PressedForm | null;
    pressComponent(component: Element): PressedForm | null;
    queueFormSubmit(formId: string, pressedValues?: FormValues, readsNow?: (field: Element) => boolean, pressedLogicalValues?: PressedForm["logicalValues"]): {
        readonly components: readonly Element[];
        readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
    };
    queueComponentSubmit(component: Element, pressedValues?: FormValues): {
        readonly components: readonly Element[];
        readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
    };
    conflictedField(formId: string): Element | null;
    conflictedInComponent(component: Element): Element | null;
};

export type EventPipelineOptions = {
    readonly root?: ParentNode;
    readonly metadata: MetadataIndex;
    readonly dom: DomRegistry;
    readonly dispatcher: CommandDispatcher;

    /** How a command's answer reaches the page; the host's own entry point, not the update processor. Awaited when it names a staged value. */

    /** Run once the command's effects have been applied, for whatever has to look at the DOM they moved. */
    readonly afterEffects?: () => void;

    readonly interactionEngine: PipelineInteractions;
    readonly eventCatalog: EventCatalog;
    readonly effects: EffectRunner;
    readonly dialogs?: {
        captureOpened<T>(run: () => T): { readonly result: T; readonly opened: readonly CapturedDialogOpen[] };
        close(key: string): boolean;
        settleFreshFocus(key: string): void;
    };
    readonly events?: Iterable<EventRegistration>;

    readonly validationEngine?: PipelineValidation;

    readonly valueBinding?: PipelineValueBinding;

    /** Commits uncommitted unbuffered values (debounced pauses, dirty caret fields) ahead of a command that did not blur them. */
    readonly flushPendingValues?: () => void;

    /** The pickers' uploads on their way, which a submit of their form waits for (docs/FILES.md §7). */
    readonly uploads?: { whenUploadedAsync(formId: string): Promise<ReadonlySet<Element>> };

    /** Whether a command sent now waits for the connection to attach again; a press then is marked pending at once. */
    readonly isReattaching?: () => boolean;

    /** Says to the person a press that failed (`FailureNotice`); left out, the failure is only logged. */
    readonly failed?: (error: unknown) => void;
};

type EventOutcome = Pick<EventCompletionContext, "dispatched" | "success" | "error">;

/** An event the page turned away before it reached the server: nothing ran, and nothing landed. */
const Refused: EventOutcome = { dispatched: false, success: false };

/** The form (or self-submitting component without `FormId`) a submit sends: as it stood at the press, and the pickers whose uploads it waited for. */
type SubmittedForm = {
    readonly formId: string | null;
    readonly component: Element;
    readonly componentId: number;
    /** Left out where it waited for no upload: the fields are read as they stand. Closed once the submit's answer is applied. */
    readonly pressed?: PressedForm;
    readonly waited: ReadonlySet<Element>;
};

/** The end of a press that shows no pending mark. */
const NoMark = (): void => undefined;

/** A command that left the page and came to nothing — the connection dropped under it — as against a failure before it was sent. */
class DispatchFailure extends Error {
    public readonly reason: unknown;

    public constructor(reason: unknown) {
        super(String(reason));
        this.reason = reason;
    }
}

export class EventPipeline {
    private readonly options: EventPipelineOptions;
    private readonly root: ParentNode;
    private readonly registry: EventRegistry;
    private readonly requestFactory = new EventRequestFactory();
    private readonly turns = new CommandTurns();
    private readonly startedHandlers = new Map<string, Set<(context: EventDispatchContext) => void>>();
    private readonly completionHandlers = new Map<string, Set<(context: EventCompletionContext) => void>>();

    public constructor(options: EventPipelineOptions) {
        this.options = options;
        this.root = options.root ?? document;
        this.registry = new EventRegistry(options.eventCatalog);

        this.addEvent("click");

        for (const event of options.events ?? [])
            this.addEvent(event.name, event);
    }

    /**
     * Registers an event and attaches it where the view raises it. A registration saying how the event is heard — a package's, whose
     * module runs after the view's own events were attached bare — attaches it again, the bare listener left in place but unheard:
     * attaching the view's events later instead would put them after the engines started since, whose order on the root is load-bearing.
     * A package's (`fromPackage`) is refused for a name another package registered (`EventRegistry.claim`).
     */
    public addEvent<TEvent extends Event = Event>(name: string, registration: Omit<EventRegistration<TEvent>, "name"> = {}, fromPackage = false): void {
        if (fromPackage && !this.registry.claim(name))
            return;

        const registered = this.registry.add(name, registration);
        const hearsAnew = registration.attach !== undefined || registration.domEventName !== undefined || registration.options !== undefined;

        if (this.shouldAttach(registered) && (hearsAnew || !this.registry.isAttached(registered.name)))
            this.attachEvent(registered);
    }

    public addEventStartedHandler<TEvent extends Event = Event>(name: string, handler: (context: EventDispatchContext<TEvent>) => void): () => void {
        let bucket = this.startedHandlers.get(name);

        if (bucket === undefined) {
            bucket = new Set();
            this.startedHandlers.set(name, bucket);
        }

        const typed = handler as (context: EventDispatchContext) => void;
        bucket.add(typed);

        const stop = (): void => {
            bucket.delete(typed);
        };

        registerRuntimeCleanup(stop);
        return stop;
    }

    public addEventCompletionHandler<TEvent extends Event = Event>(name: string, handler: (context: EventCompletionContext<TEvent>) => void): () => void {
        let bucket = this.completionHandlers.get(name);

        if (bucket === undefined) {
            bucket = new Set();
            this.completionHandlers.set(name, bucket);
        }

        const typed = handler as (context: EventCompletionContext) => void;
        bucket.add(typed);

        const stop = (): void => {
            bucket.delete(typed);
        };

        registerRuntimeCleanup(stop);
        return stop;
    }

    /**
     * Sends a command no element raised — a notification's action — in turn behind the commands and values before it, and applies
     * its answer's effects as an event's are; refused while the same one is pending. Answers whether the server took it — ran it,
     * failed or not: false for a refusal here or the server's (a busy command among them), which spent nothing.
     */
    public async dispatchCommandAsync(request: UICommandRequest): Promise<boolean> {
        if (this.options.dispatcher.isPending(request))
            return false;

        const turn = this.turns.take();
        const raisedAt = performance.now();

        try {
            await turn.ahead;
            this.options.flushPendingValues?.();
            await this.options.valueBinding?.whenSent();

            // Re-checked after the awaits, as an event's is: the same action pressed twice may have gone while this one waited.
            if (this.options.dispatcher.isPending(request))
                return false;

            const dispatched = this.options.dispatcher.dispatchAsync(request, raisedAt);

            turn.done();

            const result = await dispatched;

            this.options.effects.applyAll(result.command?.effects, this.options.dom);
            this.options.afterEffects?.();

            return result.refused !== true;
        }
        finally {
            turn.done();
        }
    }

    private shouldAttach(event: RegisteredEvent): boolean {
        return this.options.metadata.hasServerEvent(event.name) ||
            this.options.interactionEngine.hasEvent(event.name) ||
            this.options.interactionEngine.hasEvent(`before-${event.name}`) ||
            this.options.interactionEngine.hasEvent(`after-${event.name}`);
    }

    private attachEvent(registered: RegisteredEvent): void {
        const attachment = this.registry.attach(registered.name);

        const dispatch = (domEvent: Event): void => {
            if (!this.registry.isCurrent(registered.name, attachment))
                return;

            void this.handleDomEventAsync(registered.name, domEvent).catch(error => {
                // Expected, and said to the reader already (`SignalRTransport.onCommandExpired`): no error of the page's.
                if (error instanceof CommandExpired) {
                    logDebug("a press waited past its bound for the page to attach again and was dropped.", error);
                    return;
                }

                logError("event pipeline failed.", error);
                this.options.failed?.(error);
            });
        };

        const definition = this.options.eventCatalog.get(registered.name);
        const context = { root: this.root, dispatch, options: registered.options };

        if (definition !== undefined)
            definition.attach(context);
        else
            listen(this.root, registered.domEventName, dispatch, { capture: true, ...registered.options });
    }

    private async handleDomEventAsync(eventName: string, domEvent: Event): Promise<void> {
        if (!(domEvent.target instanceof Element))
            return;

        const registration = this.registry.get(eventName);

        if (registration === undefined)
            return;

        // An items view's row wrapper carries the row's inset and wash around its template root: a click on that inset is the template root's.
        const target = domEvent.type === "click" && domEvent.target.classList.contains(ItemsViewItemClass)
            ? firstChildComponent(domEvent.target) ?? domEvent.target
            : domEvent.target;
        const resolved = this.options.dom.resolveNearestComponent(
            target,
            (componentId, element) => this.shouldHandleComponent(eventName, componentId, element)
        );

        if (resolved === null)
            return;

        if (isInnerBoundaryCrossing(domEvent, resolved.element))
            return;

        if (isBehindEventBoundary(target, resolved.element))
            return;

        // The component the target stands in, not the target itself: an engine raises a component's own event on a part of it — a
        // tab's label, a grid's query element, a canvas's value element — and a component nested in it is another one's.
        if (this.options.eventCatalog.get(eventName)?.ownTarget === true && closestLogical(target, ComponentSelector) !== resolved.element)
            return;

        const serverEvent = this.options.metadata.getEvent(resolved.componentId, eventName);
        const resolvedContext: EventDispatchContext = {
            domEvent,
            metadata: serverEvent,
            component: resolved.element,
            componentId: resolved.componentId,
            dynamicParameters: resolved.dynamicParameters
        };
        // An engine that draws its own elements names the keys itself, in place of the `data-ui-key` chain above the target.
        const context: EventDispatchContext = registration.dynamicParameters === undefined
            ? resolvedContext
            : { ...resolvedContext, dynamicParameters: registration.dynamicParameters(resolvedContext) ?? resolvedContext.dynamicParameters };

        // Told whatever happens, a dropped connection included, or a package awaiting its sent value's answer would wait for ever.
        try {
            registration.started?.(context);
            this.notifyStarted(eventName, context);

            const outcome = await this.runAsync(eventName, registration, resolved.element, context);
            const completion: EventCompletionContext = { ...context, ...outcome };

            registration.completed?.(completion);
            this.notifyCompleted(eventName, completion);
        }
        catch (error) {
            const dispatched = error instanceof DispatchFailure;
            const reason = dispatched ? error.reason : error;
            const completion: EventCompletionContext = { ...context, dispatched, success: false, error: String(reason) };

            registration.completed?.(completion);
            this.notifyCompleted(eventName, completion);
            throw reason;
        }
    }

    private notifyStarted(eventName: string, context: EventDispatchContext): void {
        const handlers = this.startedHandlers.get(eventName);

        if (handlers === undefined)
            return;

        for (const handler of [...handlers])
            handler(context);
    }

    private notifyCompleted(eventName: string, context: EventCompletionContext): void {
        const handlers = this.completionHandlers.get(eventName);

        if (handlers === undefined)
            return;

        for (const handler of [...handlers])
            handler(context);
    }

    /** The command the event stands for, from the request to its answer; what it came to is what the registration is told. */
    private async runAsync(eventName: string, registration: RegisteredEvent, element: Element, context: EventDispatchContext): Promise<EventOutcome> {
        // A disabled or loading component raises nothing, whatever raised the event inside it — an engine's own click or a row wrapper's inset included.
        if (isInert(element) || (context.domEvent.target instanceof Element && isInert(context.domEvent.target)))
            return Refused;

        this.applyDomPolicy(registration, context);

        // A row's own effect — one menu entry's press — runs in place of the command the event carries for the other rows.
        const rowsOwn = this.options.interactionEngine.takesRowEvent(eventName, context.componentId, context.dynamicParameters);
        const request = rowsOwn ? null : this.requestFactory.create(registration, context);

        if (request === null) {
            this.options.interactionEngine.applyEvent({
                name: eventName,
                componentId: context.componentId,
                dynamicParameters: context.dynamicParameters,
                domEvent: context.domEvent
            });

            // Nothing to wait for: an event carrying no command has landed as soon as the page has run it.
            return { dispatched: false, success: true };
        }

        if (this.options.dispatcher.isPending(request)) {
            context.domEvent.preventDefault();
            return Refused;
        }

        const endMark = this.startPendingMark(eventName, element, context);
        const readOnlyTarget = isReadOnly(element);
        const submitFormId = element.getAttribute(SubmitFormIdAttribute) ?? (registration.submitsForm === true && !readOnlyTarget ? this.fieldFormId(context) : null);

        let form: SubmittedForm | null | undefined = null;

        try {
            form = submitFormId !== null
                ? await this.waitForUploadsAsync(submitFormId, element, context)
                : (registration.submitsForm === true || registration.submitsComponent === true) && !readOnlyTarget
                    ? { formId: null, component: element, componentId: context.componentId, pressed: this.options.valueBinding?.pressComponent(element) ?? undefined, waited: new Set<Element>() }
                    : null;

            if (form === undefined)
                return Refused;

            // Taken as raised: commands and values travel in order, and one raised after another must not reach the server first.
            const turn = this.turns.take();

            try {
                return await this.sendInTurnAsync(eventName, registration, element, context, request, form, turn);
            }
            finally {
                turn.done();
            }
        }
        finally {
            form?.pressed?.close();
            endMark();
        }
    }

    /**
     * The press's pending mark, from the press to the answer (`pending-mark.ts`): at once while the connection is coming back, which
     * holds the command whatever the server's speed. A press alone: a value's, a drop's or a move's change already stands on the page.
     */
    private startPendingMark(eventName: string, element: Element, context: EventDispatchContext): () => void {
        if (eventName !== PendingEventName || context.metadata?.showsPending === false)
            return NoMark;

        return markPending(element, this.options.isReattaching?.() === true ? 0 : PendingDelayMilliseconds);
    }

    /**
     * Waits for the uploads the form's pickers have on their way, ahead of the turn, not in it: an upload may take minutes, and the
     * commands raised meanwhile must not wait for its pickers. Undefined where the press left the page or turned inert meanwhile.
     */
    private async waitForUploadsAsync(formId: string, element: Element, context: EventDispatchContext): Promise<SubmittedForm | undefined> {
        // Read at the press: the reader typing the next message while a picture uploads must not change the one sent, nor lose it to
        // the controller's answer clearing the field.
        const pressed = this.options.valueBinding?.pressForm(formId) ?? undefined;
        const waited = await this.options.uploads?.whenUploadedAsync(formId) ?? new Set<Element>();

        if (waited.size === 0)
            return { formId, component: element, componentId: context.componentId, pressed, waited };

        const target = context.domEvent.target;

        if (!element.isConnected || (target instanceof Element && (!target.isConnected || isInert(target)))) {
            pressed?.close();
            return undefined;
        }

        return { formId, component: element, componentId: context.componentId, pressed, waited };
    }

    /** Sends the command behind what it waits for — its form's values, its own value's send, the commands and values before it. */
    private async sendInTurnAsync(eventName: string, registration: RegisteredEvent, element: Element, context: EventDispatchContext, request: UICommandRequest, form: SubmittedForm | null, turn: CommandTurn): Promise<EventOutcome> {
        // The press's moment, past its uploads: one held behind the values before it across a drop is as stale as one behind the gate.
        const raisedAt = performance.now();
        const settlesValue = isValueSettlingEvent(registration);

        if (form !== null) {
            if (form.formId !== null) {
                if (this.options.validationEngine?.runSubmitValidation(form.formId) === false) {
                    context.domEvent.preventDefault();
                    this.options.validationEngine.focusFirstInvalid(form.formId);
                    return Refused;
                }
            }
            else if (this.options.validationEngine?.runComponentSubmitValidation(form.componentId, form.component) === false) {
                context.domEvent.preventDefault();
                this.options.validationEngine.focusField(form.component);
                return Refused;
            }

            if (this.refusesConflicted(form, context))
                return Refused;
        }

        if (settlesValue && this.isRefusedValueTarget(element))
            return Refused;

        // Behind every command raised before it, then every value given before it, a large one still being staged included.
        await turn.ahead;

        const flushUnbuffered = context.domEvent.type !== "input" && context.domEvent.type !== "change";
        let queuedForm: {
            readonly components: readonly Element[];
            readonly addresses: readonly { readonly id: number; readonly dynamicParameters?: readonly unknown[] }[];
        } | null = null;

        if (form !== null && this.options.valueBinding !== undefined) {
            const binding = this.options.valueBinding;
            queuedForm = binding.batch(() => {
                if (flushUnbuffered)
                    this.options.flushPendingValues?.();

                return form.formId !== null
                    ? binding.queueFormSubmit(form.formId, form.pressed?.values, field => isInsideAny(form.waited, field), form.pressed?.logicalValues)
                    : binding.queueComponentSubmit(form.component, form.pressed?.values);
            });
        }
        else if (flushUnbuffered) {
            this.options.flushPendingValues?.();
        }

        await this.options.valueBinding?.whenSent();

        if (settlesValue && this.isRefusedValueTarget(element))
            return Refused;

        // A value of the form weighed after a drop may have met another writer's on its way: the command would run without it.
        if (form !== null && this.refusesConflicted(form, context))
            return Refused;

        if (queuedForm !== null && queuedForm.components.some(component => this.isRefusedValueTarget(component)))
            return Refused;

        // A submitted value the server's gate or coercion refused stops the submit command before it runs against rejected input.
        if (form !== null) {
            if (form.formId !== null && this.options.validationEngine?.hasFormError(form.formId) === true) {
                context.domEvent.preventDefault();
                this.options.validationEngine.focusFirstInvalid(form.formId);
                return Refused;
            }

            if (form.formId === null && this.options.validationEngine?.hasComponentError(form.componentId, form.component) === true) {
                context.domEvent.preventDefault();
                this.options.validationEngine.focusField(form.component);
                return Refused;
            }
        }

        const settledComponents = queuedForm !== null && queuedForm.addresses.length > 0 ? queuedForm.addresses : undefined;
        const commandRequest = settlesValue || settledComponents !== undefined
            ? {
                ...request,
                ...(settlesValue ? { settlesValue: true } : {}),
                ...(settledComponents !== undefined ? { settledComponents } : {})
            }
            : request;

        // Re-checked after the awaits: the identical request may have been dispatched while this one waited.
        if (this.options.dispatcher.isPending(commandRequest))
            return Refused;

        const applyBefore = (): void => {
            this.options.interactionEngine.applyEvent({
                name: `before-${eventName}`,
                componentId: context.componentId,
                dynamicParameters: context.dynamicParameters,
                domEvent: context.domEvent
            });
        };
        const openedDialogs = this.options.dialogs !== undefined
            ? this.options.dialogs.captureOpened(applyBefore).opened
            : (applyBefore(), []);
        const loadingDelay = this.options.isReattaching?.() === true ? 0 : PendingDelayMilliseconds;
        const openedLoaders = openedDialogs.map(entry => ({
            entry,
            end: beginSurfaceCommandLoading(entry.surface, entry.mode, loadingDelay)
        }));
        const settleOpenedLoaders = (succeeded: boolean): void => {
            for (const { entry, end } of openedLoaders) {
                end();

                if (!succeeded && entry.mode === "fresh" && entry.newlyOpened)
                    this.options.dialogs?.close(entry.key);
                else if (succeeded && entry.mode === "fresh")
                    this.options.dialogs?.settleFreshFocus(entry.key);
            }
        };

        const dispatched = this.options.dispatcher.dispatchAsync(commandRequest, raisedAt);

        turn.done();

        const result = await dispatched.catch(error => {
            settleOpenedLoaders(false);
            // Still ended: a spinner the press began must not outlive a command the lost connection took with it.
            this.applyAfterEvent(eventName, context);

            throw new DispatchFailure(error);
        });

        if ((settlesValue || settledComponents !== undefined) && result.refused === true) {
            settleOpenedLoaders(false);
            this.applyAfterEvent(eventName, context);

            if (form !== null)
                this.focusSubmitInvalid(form);

            return Refused;
        }

        // After the change set, which the transport applied before the result came back: an effect that focuses or scrolls needs the DOM those changes produced.
        this.options.effects.applyAll(result.command?.effects, this.options.dom);
        this.options.afterEffects?.();
        settleOpenedLoaders(result.command?.success !== false);

        this.applyAfterEvent(eventName, context);

        // A submit the server answered with a field's error (its refusal, the controller's message) takes the reader to that field.
        if (form !== null)
            this.focusSubmitInvalid(form);

        return { dispatched: true, success: result.command?.success !== false, error: result.command?.error ?? null };
    }

    private focusSubmitInvalid(form: SubmittedForm): void {
        if (form.formId !== null)
            this.options.validationEngine?.focusFirstInvalid(form.formId);
        else
            this.options.validationEngine?.focusInvalidComponent(form.component);
    }

    /**
     * Refuses a submit whose form holds a field kept over another writer's value (`ValueBindingEngine.conflictedField`), as a failed
     * validation is, and takes the reader to it: the value goes only with their next edit, and the command would run without it.
     */
    private refusesConflicted(form: SubmittedForm, context: EventDispatchContext): boolean {
        const conflicted = form.formId !== null
            ? this.options.valueBinding?.conflictedField(form.formId) ?? null
            : this.options.valueBinding?.conflictedInComponent(form.component) ?? null;

        if (conflicted === null)
            return false;

        context.domEvent.preventDefault();
        this.options.validationEngine?.focusField(conflicted);

        return true;
    }

    // An .OnChange or `settlesValue` command stops locally when the page already refused its value or dropped its send; otherwise it
    // pipelines behind `whenSent()` with `settlesValue: true` so the server skips it in the same round trip if the write is refused there.
    private isRefusedValueTarget(component: Element): boolean {
        return this.options.validationEngine?.isRefused(component) === true ||
            this.options.valueBinding?.isSendDropped(component) === true;
    }

    private applyAfterEvent(eventName: string, context: EventDispatchContext): void {
        this.options.interactionEngine.applyEvent({
            name: `after-${eventName}`,
            componentId: context.componentId,
            dynamicParameters: context.dynamicParameters,
            domEvent: context.domEvent
        });
    }

    private shouldHandleComponent(eventName: string, componentId: number, element: Element): boolean {
        // Not a handler rather than a handler that does nothing, so the walk carries on outwards.
        if (element.hasAttribute(eventSuppressAttribute(eventName)))
            return false;

        return this.options.metadata.hasServerEventForComponent(eventName, componentId) ||
            this.options.interactionEngine.hasEventForComponent(eventName, componentId) ||
            this.options.interactionEngine.hasEventForComponent(`before-${eventName}`, componentId) ||
            this.options.interactionEngine.hasEventForComponent(`after-${eventName}`, componentId);
    }

    private applyDomPolicy(registration: RegisteredEvent, context: EventDispatchContext): void {
        if (shouldApplyPolicy(registration.preventDefault, context))
            context.domEvent.preventDefault();

        if (shouldApplyPolicy(registration.stopPropagation, context))
            context.domEvent.stopPropagation();
    }

    private ownsField(component: Element, candidate: Element): boolean {
        return (this.options.dom.resolveNearestComponent(candidate, () => true)?.element ?? closestLogical(candidate, ComponentSelector)) === component;
    }

    /** The form of the field an event came from: owned by `context.component` itself, never an outer wrapper's or a nested child component's. */
    private fieldFormId(context: EventDispatchContext): string | null {
        const component = context.component;
        const own = component.getAttribute(FormIdAttribute);

        if (own !== null)
            return own;

        for (let cursor = context.domEvent.target instanceof Element ? context.domEvent.target : null;
            cursor !== null && component.contains(cursor);
            cursor = cursor.parentElement) {
            if (cursor.hasAttribute(FormIdAttribute) && this.ownsField(component, cursor))
                return cursor.getAttribute(FormIdAttribute);
        }

        for (const candidate of component.querySelectorAll(`[${FormIdAttribute}]`)) {
            if (this.ownsField(component, candidate))
                return candidate.getAttribute(FormIdAttribute);
        }

        return null;
    }
}

function isValueSettlingEvent(registration: RegisteredEvent): boolean {
    return ValueSettleEventNames.includes(registration.name) || registration.settlesValue === true;
}

function shouldApplyPolicy(
    policy: boolean | ((context: EventDispatchContext) => boolean) | undefined,
    context: EventDispatchContext
): boolean {
    if (policy === undefined)
        return false;

    return typeof policy === "function" ? policy(context) : policy;
}

function firstChildComponent(row: Element): Element | null {
    for (const child of row.children) {
        if (child.hasAttribute(ComponentIdAttribute))
            return child;
    }

    return null;
}

/** Whether a captured mouseenter/mouseleave is a move between descendants rather than a crossing of the component's own edge. */
function isInnerBoundaryCrossing(domEvent: Event, component: Element): boolean {
    if (domEvent.type !== "mouseenter" && domEvent.type !== "mouseleave")
        return false;

    const related = (domEvent as MouseEvent).relatedTarget;

    return related instanceof Node && component.contains(related);
}

function isInsideAny(roots: ReadonlySet<Element>, element: Element): boolean {
    for (const root of roots) {
        if (root.contains(element))
            return true;
    }

    return false;
}
