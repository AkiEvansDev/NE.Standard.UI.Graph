// Shows the strongest of a field's messages — client rules, a value past its bounds, a bound message, the runtime's refusal, a
// package's mark — in the page's language: each kept as it came and written with its mark, so a language switch writes it again.

// `node --test` loads this module as it is: `.ts` on the value imports.
import { CollapsedAttribute, ComponentSelector, cssAttributeValue, FocusHolderAttribute, FormIdAttribute, HiddenClass, InvalidClass as ErrorClass, PopupRoleSelector, TemporalEndAttribute, ValidationMessageAttribute as MessageAttribute, ValueKindAttribute } from "../addressing/dom-attributes.ts";
import type { ComponentResolveResult, DomRegistry } from "../addressing/dom-registry.ts";
import { findOwningComponentAddress, readComponentId } from "../addressing/dom-registry.ts";
import { collectEnclosingItemHosts, collectEnclosingParameters, matchesDynamicParameters, readParameterCount, sharesItemHosts } from "../addressing/dynamic-parameters.ts";
import type { ValueReaderRegistry } from "../extensions/value-readers.ts";
import { resolveValueHolder } from "../extensions/value-readers.ts";
import { getIdValue, getPropertyKeyName, getValidationTrigger, rowKeysText } from "../metadata/metadata-index.ts";
import type { MetadataIndex, ServerValidationUIUpdate, WebRenderPropertyReferenceMetadata, WebRenderValidationMetadata } from "../metadata/metadata-index.ts";
import { prefersReducedMotion } from "../rendering/motion.ts";
import { clientStrings, readTextWords } from "../rendering/client-strings.ts";
import { listen, trackObserver } from "../runtime/cleanup-scope.ts";
import { isPhrase } from "../rendering/words.ts";
import type { PropertyPatchTarget, PropertyValueChange } from "../state/property-state-store.ts";
import { observeComponents } from "./dom-mutations.ts";
import { isInSight } from "./element-visibility.ts";
import { isInert, isReadOnly } from "./interactive-state.ts";
import { applyPresentation, applyValidationState, boundRefusalOf, FieldControlSelector, isSameWords, markInvalid, MarkSeverity, messageWords, passesRule, readValidationMessage, RenderedSelector, renderedSeverity, SeverityRank, TooltipSeverity, toSeverityName } from "./validation-words.ts";
import type { FieldMarkSeverity, FieldMarkWords, ValidationDisplay } from "./validation-words.ts";

export type { FieldMarkSeverity, FieldMarkWords };

const ValidationPropertyName = "Validation";
/** The property a field's rules judge, and a rule against another field reads (`IInputComponent.Value`). */
const ValuePropertyName = "Value";
const EndValuePropertyName = "EndValue";
/** The properties a field's value stands in, and its bounds' (`IInputComponent.Value`, a period's end, `IBoundedInputComponent`). */
const ValuePropertyNames: ReadonlySet<string> = new Set([ValuePropertyName, EndValuePropertyName]);
const BoundPropertyNames: ReadonlySet<string> = new Set(["Min", "Max", "MinDistance"]);
const HiddenSubmitSelector = `.${HiddenClass}, [hidden], [${CollapsedAttribute}], dialog:not([open])`;
const CanvasHolderSelector = `[${FocusHolderAttribute}][tabindex]:not([tabindex='-1'])`;

/** A package's own field marked through this engine: what the plugin surface hands out as `validation`. */
export type FieldValidation = {
    mark(field: Element, severity: FieldMarkSeverity | null, words?: FieldMarkWords | null): void;
};

const ConflictMark: ValidationDisplay = { message: { key: "ui.value.conflict" }, severity: "Warning" };

/** A field's rules asked about a value before the field takes it: a tag typed into a multi-select, judged before it is a chip. */
export type EntryValidation = {
    entryRefusal(field: Element, current: unknown, next: unknown): FieldMarkWords | null;
};

/** What a component's rules say of a value: the strongest one it fails, by its severity and words. */
export type FieldVerdict = {
    readonly severity: FieldMarkSeverity;
    readonly words: FieldMarkWords;
};

/**
 * A package's editor drawn only while it edits (a grid's cell): a value judged by the editor's rules with nothing shown, for the
 * closed cell to wear, and the open editor asked whether it refuses what it holds.
 */
export type RuleJudging = {
    judge(componentId: number, value: unknown): FieldVerdict | null;
    refuses(field: Element): boolean;
};

/** A field judged by its rules against the value it shows between edits: a key-value row's, as the row opens and closes. */
export type ShownValueValidation = {
    judgeShown(field: Element, text: string | null): void;
};

export type ValidationEngineOptions = {
    readonly root?: ParentNode;
    readonly metadata: MetadataIndex;
    readonly dom: DomRegistry;
    readonly propertyPatchEngine: PropertyPatchTarget;
    readonly updateProcessor?: { addValidationHandler(handler: (update: ServerValidationUIUpdate) => void): void };
    readonly valueReaders: ValueReaderRegistry;
    /** A field's value as its binding sends it — a number field's invariant text, whatever its culture shows; the readers' otherwise. */
    readonly readValue?: (element: Element) => unknown;
    /** Told when a bound refusal clears (`commit` true when widened bounds brought the held value in range, false when a server value replaced it). */
    readonly onBoundsSettled?: (component: Element, commit: boolean, propertyName?: string) => void;
};

/** The runtime's refusal, and the property whose value it refused: that property given again, the refusal no longer speaks. */
type Refusal = ValidationDisplay & { readonly property: string };

/** The lines another component's property holds for the fields that name it, and that property. */
type MessageLines = {
    readonly target: WebRenderPropertyReferenceMetadata;
    readonly dynamicParameters: readonly unknown[];
    readonly lines: Map<Element, ValidationDisplay>;
};

export class ValidationEngine implements FieldValidation, EntryValidation, ShownValueValidation, RuleJudging {
    private readonly options: ValidationEngineOptions;
    private readonly root: ParentNode;
    private readonly failingRulesByElement = new WeakMap<Element, Set<WebRenderValidationMetadata>>();
    private readonly refusalByElement = new WeakMap<Element, Refusal>();
    /** Values the reader gave past a field's Min, Max or MinDistance, keyed by property (`Value`, `EndValue`), and the fields holding any. */
    private readonly boundRefusalByElement = new WeakMap<Element, Map<string, ValidationDisplay>>();
    private readonly boundRefused = new Set<Element>();
    private readonly boundMessageByElement = new WeakMap<Element, ValidationDisplay>();
    private readonly packageMarkByElement = new WeakMap<Element, ValidationDisplay>();
    private readonly conflictMarkByElement = new WeakMap<Element, ValidationDisplay>();
    /** The fields whose rendered message has been read once, which is when a message the server rendered is taken as the field's. */
    private readonly renderedRead = new WeakSet<Element>();
    private readonly touchedElements = new WeakSet<Element>();
    /** The copy of a field's mark standing in the cell the field shares, one per field. */
    private readonly markerMirrors = new WeakMap<HTMLElement, HTMLElement>();
    /** The lines a shared message target holds, one per field element — a templated field has one id across its rows. */
    private readonly messageLines = new Map<string, MessageLines>();
    /** Server refusals that arrived while their target component waited inside a closed dialog template. */
    private readonly pendingRefusals = new Map<string, ServerValidationUIUpdate>();

    public constructor(options: ValidationEngineOptions) {
        this.options = options;
        this.root = options.root ?? document;

        this.options.propertyPatchEngine.addValueChangeHandler(change => this.applyValueChange(change));
        this.options.updateProcessor?.addValidationHandler(update => this.applyServerRefusal(update));

        // Capture, because focus and blur do not bubble; "input" is listened to only here, since a Change rule evaluates as the user types.
        listen(this.root, "focus", domEvent => this.markTouched(domEvent), true);
        listen(this.root, "blur", domEvent => this.applyBlurTrigger(domEvent), true);
        listen(this.root, "input", domEvent => this.applyInputTrigger(domEvent), true);

        // Every field's, bound or not; the value engine asks the same before it sends, whichever listener runs first. The Change rules
        // hear it too: a step or a clear gives a value with no "input", and the writer hears no echo of it.
        listen(this.root, "change", domEvent => {
            if (!(domEvent.target instanceof Element))
                return;

            this.refusesBounds(domEvent.target);
            this.applyEventTrigger(domEvent, "Change");
        }, true);

        // A message that came rendered has never been through applyPresentation, so nothing has asked the stylesheet whether it is a mark.
        // A field reads its own message alone: a row put into a list is that row's fields, not every field the list already showed.
        this.applyRenderedMessages(this.root.querySelectorAll<HTMLElement>(RenderedSelector));
        observeComponents(this.root, RenderedSelector, { childList: true, addedOnly: true }, components => this.applyRenderedMessages(components));
        this.observeDisconnectedMessageSources();

        // The lines were written again by their marks; a mark's tooltip and the lines another property holds are this engine's.
        clientStrings.onChange(() => {
            this.applyRenderedMessages(this.root.querySelectorAll<HTMLElement>(RenderedSelector));
            this.rewriteMessageLines();
            this.rejudgeBounds();
        });

        // A message written before the page took its table (a key-value row judged as the page starts) stood in its key.
        clientStrings.onTable(() => this.rewriteShownMessages());
    }

    /** Writes every message this engine shows again, in the table's words; a message only the server rendered is the page's own. */
    private rewriteShownMessages(): void {
        for (const element of this.root.querySelectorAll<HTMLElement>(RenderedSelector)) {
            const componentId = readComponentId(element);

            if (this.resolveDisplay(componentId, element) !== undefined)
                this.applyCurrentState(componentId, element);
        }
    }

    /**
     * Judges a field by every rule it has against the value it shows between edits — a key-value row's, as it loads, opens and closes —
     * since a stored value's problem is still there; what the rules, the bounds and the runtime said of a draft goes with the draft.
     * `text` stands in for a text field emptied for its next open, which starts from that text. The bound message and a package's mark stay.
     */
    public judgeShown(field: Element, text: string | null): void {
        const resolved = this.options.dom.resolveNearestComponent(field, () => true);

        if (resolved === null)
            return;

        const { componentId, element } = resolved;
        const said = this.forgetJudgement(element);
        const rules = this.options.metadata.getValidationsForComponent(componentId);
        const value = text ?? this.readRuleValue(element);

        // An empty value is judged too, as `judge` judges a grid's cell: it is what the row holds, and `Required` says it may not be.
        if (rules.length > 0) {
            this.touchedElements.add(element);
            this.evaluateAndApply(componentId, element, rules, value);
            return;
        }

        if (said)
            this.applyCurrentState(componentId, element);
    }

    /** Forgets what the rules, the bounds and the runtime said of a field; answers whether any of them had said anything. */
    private forgetJudgement(element: Element): boolean {
        const judged = this.failingRulesByElement.delete(element);
        const refused = this.refusalByElement.delete(element);
        const bounded = this.hasBoundRefusal(element);

        this.forgetBoundRefusal(element);

        return judged || refused || bounded;
    }

    private applyRenderedMessages(elements: Iterable<HTMLElement>): void {
        for (const element of elements) {
            markInvalid(element, renderedSeverity(element) === "Error");

            const message = element.querySelector<HTMLElement>(`:scope > [${MessageAttribute}]`);
            const text = message?.textContent ?? "";

            if (message === null || text.length === 0)
                continue;

            this.recordRenderedMessage(element, message);
            applyPresentation(this.markerMirrors, element, message, { message: text, severity: renderedSeverity(element) });
        }
    }

    /**
     * Takes a message the server rendered on a field it is seeing first as the controller's, which no patch brings: a rule's verdict
     * is weighed against it, else the first one judged (a key-value row's, as the page starts) wrote over it for good.
     */
    private recordRenderedMessage(element: HTMLElement, message: HTMLElement): void {
        if (this.renderedRead.has(element))
            return;

        this.renderedRead.add(element);

        // A message this engine wrote itself is the record it came from, not the controller's.
        if (this.resolveDisplay(readComponentId(element), element) !== undefined)
            return;

        const words = readTextWords(message);
        const severity = renderedSeverity(element);

        this.boundMessageByElement.set(element, words === null ? { message: message.textContent ?? "", severity, content: true } : { message: words, severity });
    }

    private markTouched(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const resolved = this.options.dom.resolveNearestComponent(domEvent.target, () => true);

        if (resolved !== null)
            this.touchedElements.add(resolved.element);
    }

    private applyValueChange(change: PropertyValueChange): void {
        if (change.propertyName === ValidationPropertyName) {
            this.applyBoundMessage(change);
            return;
        }

        this.applyGivenValue(change);
        this.applyChangeTrigger(change);

        // A field another's rule compares with, given a value — a settled one, as a commit is: that field is judged again.
        if (change.propertyName === ValuePropertyName) {
            for (const element of change.components)
                this.rejudgeAgainst(readComponentId(element), element, true);
        }
    }

    /**
     * A field given a value rather than typed one — the controller's, a restore's — shows it as it is: a refusal of that property and
     * a bound's spoke for a value that is gone. Bounds that moved judge the reader's value again.
     */
    private applyGivenValue(change: PropertyValueChange): void {
        const value = ValuePropertyNames.has(change.propertyName);
        const bounds = BoundPropertyNames.has(change.propertyName);

        for (const element of change.components) {
            const stale = this.refusalByElement.get(element)?.property === change.propertyName;
            const bounded = this.hasBoundRefusal(element);

            if (bounded && bounds) {
                this.rejudgeHeldBounds(readComponentId(element), element);
                continue;
            }

            if (!stale && !(bounded && value))
                continue;

            if (stale)
                this.refusalByElement.delete(element);

            if (value) {
                this.forgetPropertyBoundRefusal(element, change.propertyName);
                this.options.onBoundsSettled?.(element, false, change.propertyName);

                // A pushed start may bring a held end within MinDistance (or vice versa): re-judge whichever end still stands refused.
                if (this.hasBoundRefusal(element))
                    this.rejudgeHeldBounds(readComponentId(element), element);
            }

            this.applyCurrentState(readComponentId(element), element);
        }
    }

    /** A message the controller bound shows at once, on a field the user has not visited too. */
    private applyBoundMessage(change: PropertyValueChange): void {
        const componentId = getIdValue(change.reference.componentId);
        const display = readValidationMessage(change.value);

        for (const element of this.options.dom.findAllComponents(componentId, change.dynamicParameters)) {
            if (display === undefined)
                this.boundMessageByElement.delete(element);
            else
                this.boundMessageByElement.set(element, display);

            this.touchedElements.add(element);
            this.applyCurrentState(componentId, element);
        }
    }

    private applyChangeTrigger(change: PropertyValueChange): void {
        const componentId = getIdValue(change.reference.componentId);
        const own = this.options.metadata.getValidationsForComponent(componentId);

        // A pushed value of a component with no rule allocates nothing.
        if (own.length === 0)
            return;

        const rules = own.filter(rule => getValidationTrigger(rule.trigger) === "Change" && rule.target.propertyId === change.reference.propertyId);

        if (rules.length === 0)
            return;

        for (const element of this.options.dom.findAllComponents(componentId, change.dynamicParameters))
            this.evaluateAndApply(componentId, element, rules, change.value);
    }

    /**
     * Judges again the rules that compare with this field's value — "Password again" as "New password" changes: the judged field of
     * the same row, or of every row where this one stands in none. A keystroke judges a Change rule; a settled value (a commit, a
     * leave, a value given) a Blur rule too, as the judged field's own rules hear them; a submit's rules wait for the submit. A field
     * not yet visited keeps its verdict to itself, as its own rules' is.
     */
    private rejudgeAgainst(componentId: number, element: Element, settled: boolean): void {
        const rules = this.options.metadata.getValidationsAgainst(componentId);

        for (const rule of rules) {
            const trigger = getValidationTrigger(rule.trigger);

            if (trigger === "Submit" || (trigger === "Blur" && !settled))
                continue;

            const judgedId = getIdValue(rule.target.componentId);

            for (const judged of this.options.dom.findEveryComponent(judgedId)) {
                if (this.findValueSource(componentId, judged) === element)
                    this.evaluateAndApply(judgedId, judged, [rule], this.readRuleValue(judged));
            }
        }
    }

    /**
     * The field a rule of `judged` compares with: the one in the judged field's own row, else in a row around it, else in none — the
     * compiler lets a rule name one of those alone. A judged field with no element (a package's editor) reads the one in no row.
     */
    private findValueSource(sourceId: number, judged: Element | null): Element | null {
        const rows = judged === null ? [] : findOwningComponentAddress(judged)?.dynamicParameters ?? [];

        for (let depth = rows.length; depth >= 0; depth--) {
            const scope = rows.slice(0, depth);
            const source = this.options.dom.findComponent(sourceId, scope);

            if (source !== null && matchesDynamicParameters(source, scope))
                return source;
        }

        return null;
    }

    private applyServerRefusal(update: ServerValidationUIUpdate): void {
        const componentId = getIdValue(update.address?.component?.id);
        const dynamicParameters = update.address?.component?.dynamicParameters ?? [];
        const message = update.message ?? "";
        // The author's text or a key as a plain string, or a phrase (a FormatMessage given as one).
        const spoken = isPhrase(message) || (typeof message === "string" && message.length > 0);
        const key = `${componentId}:${rowKeysText(dynamicParameters)}:${getPropertyKeyName(update.address?.property)}`;
        const targets = this.options.dom.findAllComponents(componentId, dynamicParameters);

        if (targets.length === 0) {
            if (spoken)
                this.pendingRefusals.set(key, update);
            else
                this.pendingRefusals.delete(key);

            return;
        }

        this.pendingRefusals.delete(key);

        for (const element of targets) {
            if (!spoken) {
                this.refusalByElement.delete(element);
            } else {
                this.refusalByElement.set(element, { message, severity: toSeverityName(update.severity), content: update.content === true, property: getPropertyKeyName(update.address?.property) });
                this.touchedElements.add(element);
            }

            this.applyCurrentState(componentId, element);
        }
    }

    /** Replays server refusals that arrived while a dialog waited in its inert template, once its surface is mounted. */
    public replayRefusals(scope: ParentNode): void {
        if (this.pendingRefusals.size === 0)
            return;

        const mounted = new Set<number>();

        for (const element of scope.querySelectorAll(ComponentSelector)) {
            const componentId = readComponentId(element);

            if (componentId > 0)
                mounted.add(componentId);
        }

        if (mounted.size === 0)
            return;

        for (const [key, update] of [...this.pendingRefusals]) {
            if (!mounted.has(getIdValue(update.address?.component?.id)))
                continue;

            this.pendingRefusals.delete(key);
            this.applyServerRefusal(update);
        }
    }

    /** Whether the runtime refused this component's current value, or the page did for its bounds. */
    public isRefused(component: Element): boolean {
        return this.refusalByElement.has(component) || this.hasBoundRefusal(component);
    }

    /**
     * Judges the value the reader gave a field against its Min, Max and MinDistance: one past them is refused in words and stays the
     * reader's — never pulled back to the bound, never sent — so the controller keeps the last one it took; answers whether it is refused.
     */
    public refusesBounds(field: Element): boolean {
        if (field.getAttribute(ValueKindAttribute) === "text-title")
            return false;

        const resolved = this.options.dom.resolveNearestComponent(field, () => true);

        if (resolved === null)
            return false;

        const property = field === resolved.element ? undefined : ValidationEngine.boundPropertyOf(field);

        return this.judgeBounds(resolved.componentId, resolved.element, property);
    }

    private static boundPropertyOf(field: Element): string {
        return field.hasAttribute(TemporalEndAttribute) ? EndValuePropertyName : ValuePropertyName;
    }

    private hasBoundRefusal(element: Element): boolean {
        return (this.boundRefusalByElement.get(element)?.size ?? 0) > 0;
    }

    private firstBoundRefusal(element: Element): ValidationDisplay | undefined {
        const byProperty = this.boundRefusalByElement.get(element);

        return byProperty?.get(ValuePropertyName) ?? byProperty?.get(EndValuePropertyName);
    }

    private judgeBounds(componentId: number, element: Element, property?: string): boolean {
        const properties = property !== undefined
            ? [property]
            : element.querySelector(`[${TemporalEndAttribute}]`) !== null
                ? [ValuePropertyName, EndValuePropertyName]
                : [ValuePropertyName];

        let changed = false;
        let anyRefused = false;

        for (const prop of properties) {
            // A field the reader cannot change shows its value as it is: the bounds say what may be given, and nothing can be.
            const words = isReadOnly(element) || isInert(element) ? null : boundRefusalOf(element, field => this.readValue(field), prop === EndValuePropertyName);

            if (words !== null)
                anyRefused = true;

            if (this.setPropertyBoundRefusal(element, prop, words))
                changed = true;
        }

        // Editing one end of a period into a valid spot may satisfy MinDistance for the other end held back earlier.
        if (property !== undefined && !anyRefused && this.hasBoundRefusal(element))
            this.rejudgeHeldBounds(componentId, element);

        if (changed)
            this.applyCurrentState(componentId, element);

        return anyRefused;
    }

    private setPropertyBoundRefusal(element: Element, property: string, words: ReturnType<typeof boundRefusalOf>): boolean {
        const byProperty = this.boundRefusalByElement.get(element);
        const standing = byProperty?.get(property)?.message;

        if (isSameWords(standing, words))
            return false;

        if (words === null) {
            this.forgetPropertyBoundRefusal(element, property);
            return true;
        }

        let map = byProperty;

        if (map === undefined) {
            map = new Map<string, ValidationDisplay>();
            this.boundRefusalByElement.set(element, map);
        }

        map.set(property, { message: words, severity: "Error" });
        this.boundRefused.add(element);
        this.touchedElements.add(element);

        // The runtime's refusal of that property was of a value the reader has since replaced.
        if (this.refusalByElement.get(element)?.property === property)
            this.refusalByElement.delete(element);

        return true;
    }

    private rejudgeHeldBounds(componentId: number, element: Element, settle = true): void {
        const byProperty = this.boundRefusalByElement.get(element);

        if (byProperty === undefined || byProperty.size === 0)
            return;

        let changed = false;

        for (const prop of [...byProperty.keys()]) {
            const words = isReadOnly(element) || isInert(element) ? null : boundRefusalOf(element, field => this.readValue(field), prop === EndValuePropertyName);

            if (!this.setPropertyBoundRefusal(element, prop, words))
                continue;

            changed = true;

            if (words === null && settle)
                this.options.onBoundsSettled?.(element, true, prop);
        }

        if (changed)
            this.applyCurrentState(componentId, element);
    }

    private readValue(field: Element): unknown {
        return this.options.readValue?.(field) ?? this.options.valueReaders.readBound(field);
    }

    /**
     * The value a component's rules judge: its value holder's, read as the binding sends it — a number field's invariant text, a
     * temporal field's canonical moment, a range's or a period's start — never the text a control shows or the part an event left.
     */
    private readRuleValue(component: Element): unknown {
        const holder = resolveValueHolder(component);

        return holder === null ? null : this.readValue(holder);
    }

    private forgetPropertyBoundRefusal(element: Element, property: string): void {
        const byProperty = this.boundRefusalByElement.get(element);

        if (byProperty === undefined || !byProperty.delete(property))
            return;

        if (byProperty.size === 0)
            this.forgetBoundRefusal(element);
    }

    private forgetBoundRefusal(element: Element): void {
        this.boundRefusalByElement.delete(element);
        this.boundRefused.delete(element);
    }

    /** The bound is written as the field shows a value, which a language switch may change; a field taken off the page is let go. */
    private rejudgeBounds(): void {
        for (const element of [...this.boundRefused]) {
            if (element.isConnected)
                this.rejudgeHeldBounds(readComponentId(element), element, false);
            else
                this.forgetBoundRefusal(element);
        }
    }

    /** Puts a package's mark on a field's root, weighed as a bound message is; null takes it off. */
    public mark(field: Element, severity: FieldMarkSeverity | null, words?: FieldMarkWords | null): void {
        if (severity === null)
            this.packageMarkByElement.delete(field);
        else
            this.packageMarkByElement.set(field, { message: words ?? null, severity: MarkSeverity[severity] });

        // A field a package drew in the framework's classes is no component (id 0): it has no rules and no message target.
        this.applyCurrentState(readComponentId(field), field);
    }

    /**
     * Marks a field whose value was held back over another writer's (`ValueConflict`), or takes the mark off: a slot of its own, so a
     * package's or a picker's mark on the same field neither clears it nor is cleared by it.
     */
    public markConflict(field: Element, conflicting: boolean): void {
        if (conflicting)
            this.conflictMarkByElement.set(field, ConflictMark);
        else if (!this.conflictMarkByElement.delete(field))
            return;

        this.applyCurrentState(readComponentId(field), field);
    }

    /**
     * Why a field would refuse what it is about to take: the words of its first error rule the next value fails where the current
     * one passes — so a chip already standing that a rule refuses is not blamed on the tag being typed — or null.
     */
    public entryRefusal(field: Element, current: unknown, next: unknown): FieldMarkWords | null {
        for (const rule of this.options.metadata.getValidationsForComponent(readComponentId(field))) {
            if (toSeverityName(rule.severity) !== "Error")
                continue;

            const comparand = this.comparand(rule, field);

            if (passesRule(current, rule, comparand) && !passesRule(next, rule, comparand))
                return rule.message;
        }

        return null;
    }

    /**
     * What a rule compares with: its own value, or the value another field holds (`findValueSource`), read as its binding sends it;
     * null where the page shows no such field.
     */
    private comparand(rule: WebRenderValidationMetadata, element: Element | null): unknown {
        const sourceId = getIdValue(rule.valueSource?.componentId);

        if (sourceId <= 0)
            return rule.value;

        const source = this.findValueSource(sourceId, element);

        return source === null ? null : this.readRuleValue(source);
    }

    /**
     * The strongest of a component's rules — every trigger's — the value fails, or null; a stored value's problem is judged whole. A
     * rule against another field reads the one standing in no row: a package's editor has no row of the page's.
     */
    public judge(componentId: number, value: unknown): FieldVerdict | null {
        let strongest: WebRenderValidationMetadata | null = null;

        for (const rule of this.options.metadata.getValidationsForComponent(componentId)) {
            if (!passesRule(value, rule, this.comparand(rule, null)) && (strongest === null || SeverityRank[toSeverityName(rule.severity)] < SeverityRank[toSeverityName(strongest.severity)]))
                strongest = rule;
        }

        return strongest === null ? null : { severity: TooltipSeverity[toSeverityName(strongest.severity)], words: strongest.message };
    }

    /**
     * Judges a field as a submit would — its bounds and every rule against the value it holds — and shows the verdict; answers whether
     * an error stands, so the value is not to be taken. A warning or a note only speaks.
     */
    public refuses(field: Element): boolean {
        if (field.getAttribute(ValueKindAttribute) === "text-title")
            return false;

        const resolved = this.options.dom.resolveNearestComponent(field, () => true);

        if (resolved === null)
            return false;

        const { componentId, element } = resolved;
        const rules = this.options.metadata.getValidationsForComponent(componentId);

        this.touchedElements.add(element);
        this.judgeBounds(componentId, element, field === element ? undefined : ValidationEngine.boundPropertyOf(field));

        if (rules.length > 0)
            this.evaluateAndApply(componentId, element, rules, this.readRuleValue(element));

        return this.hasError(componentId, element);
    }

    /** Shows the strongest message the element has: the runtime's refusal, the controller's, a package's, or a failing rule's. */
    private applyCurrentState(componentId: number, element: Element): void {
        const display = this.resolveDisplay(componentId, element);

        applyValidationState(this.markerMirrors, element, display);
        this.writeMessageElsewhere(componentId, element, display);
    }

    /** Writes a field's words as its line of the other component property it names, showing nothing of its own. */
    private writeMessageElsewhere(componentId: number, element: Element, display: ValidationDisplay | undefined): void {
        const target = this.options.metadata.getValidationTarget(componentId);

        if (target === undefined)
            return;

        const targetId = getIdValue(target.message.componentId);
        const targetParameters = this.resolveTargetParameters(targetId, element);
        const key = `${targetId}:${target.message.propertyId}:${rowKeysText(targetParameters)}`;
        let held = this.messageLines.get(key);

        if (display !== undefined) {
            if (held === undefined) {
                held = { target: target.message, dynamicParameters: targetParameters, lines: new Map<Element, ValidationDisplay>() };
                this.messageLines.set(key, held);
            }

            held.lines.set(element, display);
        }
        else {
            if (held === undefined || !held.lines.delete(element))
                return;
        }

        this.writeLines(key, held);
    }

    private resolveTargetParameters(targetId: number, source: Element): readonly unknown[] {
        const sourceParameters = collectEnclosingParameters(source);

        if (sourceParameters.length === 0 || targetId <= 0)
            return [];

        const sourceHosts = collectEnclosingItemHosts(source);
        const maxDepth = Math.min(sourceParameters.length, sourceHosts.length);

        if (typeof this.options.dom.findComponent === "function") {
            for (let depth = maxDepth; depth >= 0; depth--) {
                const scope = sourceParameters.slice(0, depth);
                const found = this.options.dom.findComponent(targetId, scope);

                if (found !== null && matchesDynamicParameters(found, scope) && sharesItemHosts(found, sourceHosts, depth))
                    return scope;
            }
        }

        const sample = this.options.dom.findAllComponents(targetId, [])[0] ?? null;

        if (sample === null)
            return [];

        const expected = readParameterCount(sample);
        return expected > 0 && sharesItemHosts(sample, sourceHosts, Math.min(expected, maxDepth))
            ? sourceParameters.slice(0, Math.min(expected, maxDepth))
            : [];
    }

    /** Writes a property's lines in the page's language; a field taken out of the page without putting itself right first leaves none. */
    private writeLines(key: string, held: MessageLines): void {
        for (const field of [...held.lines.keys()]) {
            if (!field.isConnected)
                held.lines.delete(field);
        }

        if (held.lines.size === 0)
            this.messageLines.delete(key);

        // The lines are the page's words already: the target shows them as written rather than looking them up a second time.
        this.options.propertyPatchEngine.applyPropertyValue({ ...held.target, content: true }, held.dynamicParameters, [...held.lines.values()].map(messageWords).join("\n"), true);
    }

    private rewriteMessageLines(): void {
        for (const [key, held] of [...this.messageLines.entries()])
            this.writeLines(key, held);
    }

    private observeDisconnectedMessageSources(): void {
        if (typeof MutationObserver !== "function")
            return;

        trackObserver(new MutationObserver(records => {
            if (this.messageLines.size === 0 || !records.some(record => record.removedNodes.length > 0))
                return;

            for (const [key, held] of [...this.messageLines.entries()]) {
                for (const field of held.lines.keys()) {
                    if (!field.isConnected) {
                        this.writeLines(key, held);
                        break;
                    }
                }
            }
        })).observe(this.root, { childList: true, subtree: true });
    }

    private resolveDisplay(componentId: number, element: Element): ValidationDisplay | undefined {
        const candidates: ValidationDisplay[] = [];
        const outOfBounds = this.firstBoundRefusal(element);
        const refusal = this.refusalByElement.get(element);
        const bound = this.boundMessageByElement.get(element);
        const packageMark = this.packageMarkByElement.get(element);

        if (outOfBounds !== undefined)
            candidates.push(outOfBounds);

        if (refusal !== undefined)
            candidates.push(refusal);

        if (bound !== undefined)
            candidates.push(bound);

        if (packageMark !== undefined)
            candidates.push(packageMark);

        const conflict = this.conflictMarkByElement.get(element);

        if (conflict !== undefined)
            candidates.push(conflict);

        const failing = this.failingRulesByElement.get(element);

        if (failing !== undefined) {
            for (const rule of this.options.metadata.getValidationsForComponent(componentId)) {
                if (failing.has(rule))
                    candidates.push({ message: rule.message, severity: toSeverityName(rule.severity) });
            }
        }

        let strongest: ValidationDisplay | undefined;

        for (const candidate of candidates) {
            if (strongest === undefined || SeverityRank[candidate.severity] < SeverityRank[strongest.severity])
                strongest = candidate;
        }

        return strongest;
    }

    private applyInputTrigger(domEvent: Event): void {
        this.applyEventTrigger(domEvent, "Change");
    }

    private applyBlurTrigger(domEvent: Event): void {
        this.applyEventTrigger(domEvent, "Blur");
    }

    private applyEventTrigger(domEvent: Event, trigger: "Change" | "Blur"): void {
        if (!(domEvent.target instanceof Element))
            return;

        const resolved = this.options.dom.resolveNearestComponent(domEvent.target, () => true);

        if (resolved === null)
            return;

        // A keystroke is no settled value: a Blur rule against this field waits for its commit or its leave.
        this.rejudgeAgainst(resolved.componentId, resolved.element, domEvent.type !== "input");

        const own = this.options.metadata.getValidationsForComponent(resolved.componentId);

        // Most fields have no rule: a keystroke in one allocates nothing.
        if (own.length === 0)
            return;

        const rules = own.filter(rule => getValidationTrigger(rule.trigger) === trigger);

        if (rules.length === 0)
            return;

        // The component's value, whichever of its controls the event came from: a select's trigger holds none, a free-text entry a
        // draft, a number field its culture's text, a range's end part the end.
        this.evaluateAndApply(resolved.componentId, resolved.element, rules, this.readRuleValue(resolved.element));
    }

    /** Evaluates every rule in a form up front, so submit reports all failures rather than the first; only an error stops it. */
    public runSubmitValidation(formId: string): boolean {
        let allValid = true;
        // Once per component: a range's or a period's two parts both carry the form, and the second judged would clear the first.
        const judged = new Set<Element>();

        for (const { component: resolved } of this.formFields(formId)) {
            if (judged.has(resolved.element) || this.isSkippedOnSubmit(resolved.element))
                continue;

            judged.add(resolved.element);

            if (!this.judgeComponentOnSubmit(resolved.componentId, resolved.element))
                allValid = false;
        }

        return allValid;
    }

    /** Evaluates submit rules on a self-submitting component without `FormId`; answers whether it is free of errors. */
    public runComponentSubmitValidation(componentId: number, component: Element): boolean {
        return this.isSkippedOnSubmit(component) || this.judgeComponentOnSubmit(componentId, component);
    }

    private judgeComponentOnSubmit(componentId: number, element: Element): boolean {
        const rules = this.options.metadata.getValidationsForComponent(componentId)
            .filter(rule => getValidationTrigger(rule.trigger) === "Submit");

        if (rules.length > 0) {
            this.touchedElements.add(element);
            this.evaluateAndApply(componentId, element, rules, this.readRuleValue(element));
        }

        if (this.hasError(componentId, element)) {
            // A rule that failed on a pushed value before the reader came by was never shown: the refusal says here why.
            if (!this.touchedElements.has(element)) {
                this.touchedElements.add(element);
                this.applyCurrentState(componentId, element);
            }

            return false;
        }

        return true;
    }

    /** A form's fields, each with the component it stands in. */
    private *formFields(formId: string): Generator<{ readonly field: Element; readonly component: ComponentResolveResult }> {
        for (const field of this.root.querySelectorAll(`[${FormIdAttribute}="${cssAttributeValue(formId)}"]`)) {
            const component = this.options.dom.resolveNearestComponent(field, () => true);

            if (component !== null)
                yield { field, component };
        }
    }

    /**
     * Forgets what was said of a discarded form's fields — the rules', the bounds' and the runtime's words, and that they were visited —
     * so the form stands as untouched; the controller's bound message and a package's mark are their authors' to take off.
     */
    public discardForm(formId: string): void {
        for (const { component: { componentId, element } } of this.formFields(formId)) {
            this.forgetJudgement(element);
            this.touchedElements.delete(element);
            this.applyCurrentState(componentId, element);
        }
    }

    /** Forgets every rule, bound, refusal and conflict judgement across the page when switching to another runtime. */
    public discardAll(): void {
        this.pendingRefusals.clear();

        for (const [key, held] of [...this.messageLines]) {
            held.lines.clear();
            this.messageLines.delete(key);
            this.writeLines(key, held);
        }

        const components = this.root instanceof Element && this.root.matches(ComponentSelector)
            ? [this.root, ...this.root.querySelectorAll(ComponentSelector)]
            : this.root.querySelectorAll(ComponentSelector);

        for (const element of components) {
            const said = this.forgetJudgement(element);
            const conflicted = this.conflictMarkByElement.delete(element);

            this.touchedElements.delete(element);

            if (said || conflicted)
                this.applyCurrentState(readComponentId(element), element);
        }
    }

    /** Whether any active, visible field of the form currently holds an error — from client rules, bounds, or a server refusal. */
    public hasFormError(formId: string): boolean {
        for (const { component: resolved } of this.formFields(formId)) {
            if (!this.isSkippedOnSubmit(resolved.element) && this.hasError(resolved.componentId, resolved.element))
                return true;
        }

        return false;
    }

    /** Whether an active, visible self-submitting component without `FormId` currently holds an error. */
    public hasComponentError(componentId: number, component: Element): boolean {
        return !this.isSkippedOnSubmit(component) && this.hasError(componentId, component);
    }

    /**
     * Takes the reader to the first field of a form still showing an error after a submit failed — refused by its own rules or by the
     * server's answer — focused and brought into view; answers whether there was one. Never on a message alone: only a submit asks.
     */
    public focusFirstInvalid(formId: string): boolean {
        for (const { component: resolved } of this.formFields(formId)) {
            if (!this.isSkippedOnSubmit(resolved.element) && resolved.element.classList.contains(ErrorClass) && this.focusField(resolved.element))
                return true;
        }

        return false;
    }

    /** Takes the reader to a self-submitting component without `FormId` when it still shows an error after a submit failed. */
    public focusInvalidComponent(component: Element): boolean {
        return !this.isSkippedOnSubmit(component) && component.classList.contains(ErrorClass) && this.focusField(component);
    }

    private isSkippedOnSubmit(element: Element): boolean {
        return isInert(element) || !isInSight(element) || element.closest(HiddenSubmitSelector) !== null;
    }

    /** Takes the reader to a field's own control the reader types into — not a hidden value input or a popup's — focused and brought into view. */
    public focusField(component: Element): boolean {
        const canFocus = (candidate: HTMLElement): boolean =>
            candidate.closest(PopupRoleSelector) === null &&
            candidate.closest(HiddenSubmitSelector) === null &&
            !isInert(candidate);
        const control = [...component.querySelectorAll<HTMLElement>(CanvasHolderSelector)].find(canFocus)
            ?? [...component.querySelectorAll<HTMLElement>(FieldControlSelector)].find(canFocus)
            ?? null;

        if (control === null)
            return false;

        control.focus({ preventScroll: true });
        control.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });

        return true;
    }

    // A controller's or a package's message gates no submit: its author judged the value and will judge it again.
    private hasError(componentId: number, element: Element): boolean {
        if (this.hasBoundRefusal(element) || this.refusalByElement.get(element)?.severity === "Error")
            return true;

        const failing = this.failingRulesByElement.get(element);

        if (failing === undefined)
            return false;

        for (const rule of this.options.metadata.getValidationsForComponent(componentId)) {
            if (failing.has(rule) && toSeverityName(rule.severity) === "Error")
                return true;
        }

        return false;
    }

    private evaluateAndApply(componentId: number, element: Element, rules: readonly WebRenderValidationMetadata[], value: unknown): void {
        let failing = this.failingRulesByElement.get(element);

        if (failing === undefined) {
            failing = new Set();
            this.failingRulesByElement.set(element, failing);
        }

        for (const rule of rules) {
            if (passesRule(value, rule, this.comparand(rule, element)))
                failing.delete(rule);
            else
                failing.add(rule);
        }

        if (!this.touchedElements.has(element))
            return;

        this.applyCurrentState(componentId, element);
    }
}
