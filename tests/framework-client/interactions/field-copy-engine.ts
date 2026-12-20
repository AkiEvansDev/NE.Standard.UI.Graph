// Client-side click handler for built-in copy buttons (`ICopyableInputComponent.SetCopyable`, `data-ui-field-copy`), working
// inline and when a `TextAreaComponent` or `CodeInputComponent` is promoted into the full-height modal editor dialog.

// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ComponentIdAttribute, FieldCopyAttribute, FieldCopySilentAttribute } from "../addressing/dom-attributes.ts";
import type { EffectRegistry } from "../effects/effect-registry.ts";
import { listen } from "../runtime/cleanup-scope.ts";
import { expandedFieldForDialogHeader } from "./field-expand-engine.ts";
import { isInert } from "./interactive-state.ts";

export type FieldCopyEngineOptions = {
    readonly root?: ParentNode;
    readonly effects?: Pick<EffectRegistry, "copyElement">;
};

export class FieldCopyEngine {
    private readonly root: ParentNode;
    private readonly effects: Pick<EffectRegistry, "copyElement"> | undefined;

    public constructor(options: FieldCopyEngineOptions = {}) {
        this.root = options.root ?? document;
        this.effects = options.effects;

        listen(this.root, "click", domEvent => this.handleClick(domEvent));
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const trigger = domEvent.target.closest<HTMLElement>(`[${FieldCopyAttribute}]`);

        if (trigger === null || isInert(trigger))
            return;

        const fieldRoot = expandedFieldForDialogHeader(trigger) ?? trigger.closest<HTMLElement>(`[${ComponentIdAttribute}]`);

        if (fieldRoot === null || isInert(fieldRoot))
            return;

        domEvent.preventDefault();
        this.effects?.copyElement(fieldRoot, !trigger.hasAttribute(FieldCopySilentAttribute));
    }
}
