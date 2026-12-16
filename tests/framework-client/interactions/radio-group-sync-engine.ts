// `.ts` on the value imports: `node --test` loads this module as it is.
import { DisabledClass, LoadingClass, RadioBindValueIdAttribute, RadioGroupClass, RadioGroupInputClass, RadioGroupItemClass, RadioGroupNameAttribute, RadioValueAttribute, ValueBindingAttribute } from "../addressing/dom-attributes.ts";
import { trackObserver } from "../runtime/cleanup-scope.ts";
import { isItemDisabled } from "./interactive-state.ts";
import { ownDescendants } from "./own-descendants.ts";
import { isPressWaveRecord } from "./press-wave.ts";

export type RadioGroupSyncEngineOptions = {
    readonly root?: ParentNode;
};

export class RadioGroupSyncEngine {
    private readonly root: ParentNode;

    /** Tells the copies of one group apart — see `claimGroupName`. */
    private renamed = 0;

    // The one watch of every group's own options, and the groups it is on.
    private readonly optionWatch: MutationObserver | null;
    private readonly watched = new WeakSet<HTMLElement>();

    public constructor(options: RadioGroupSyncEngineOptions = {}) {
        this.root = options.root ?? document;

        // Inside each group alone, an option's Enabled moving (a class): the group re-reads its options. A watch of the whole page
        // would hear every class any element changes.
        this.optionWatch = this.root instanceof Node
            ? trackObserver(new MutationObserver(mutations => {
                const groups = new Set(mutations.map(mutation => mutation.target instanceof HTMLElement ? mutation.target.closest<HTMLElement>(`.${RadioGroupClass}`) : null));

                for (const group of groups)
                    this.sync(group);
            }))
            : null;

        this.claimGroupNames([...this.root.querySelectorAll<HTMLElement>(`.${RadioGroupClass}`)]);

        for (const group of this.root.querySelectorAll<HTMLElement>(`.${RadioGroupClass}`))
            this.sync(group);

        if (!(this.root instanceof Node))
            return;

        // Hand-rolled rather than observeComponents: an attribute and an added node call for different work, and only the record says which.
        const observer = trackObserver(new MutationObserver(mutations => {
            const added: HTMLElement[] = [];

            for (const mutation of mutations) {
                // A value pushed: the group it is on re-reads it.
                if (mutation.type === "attributes" && mutation.target instanceof HTMLElement) {
                    this.sync(mutation.target.closest<HTMLElement>(`.${RadioGroupClass}`));
                    continue;
                }

                if (isPressWaveRecord(mutation))
                    continue;

                for (const node of mutation.addedNodes) {
                    if (node instanceof HTMLElement)
                        added.push(node);
                }
            }

            // Groups first and all at once: claiming reads every group on the page, and a row's radio takes its group's name.
            this.claimGroupNames(added.flatMap(groupsIn));

            // A row the client built carries its radio already (`RadioRowDecorator`); the group gives it its name and binding.
            for (const group of new Set(added.map(node => node.closest<HTMLElement>(`.${RadioGroupClass}`))))
                this.sync(group);
        }));

        observer.observe(this.root, { attributes: true, attributeFilter: [RadioValueAttribute], childList: true, subtree: true });
    }

    /** Gives each rendered group a name of its own: a candidate sharing one renames itself and its radios; the last holder keeps it. */
    private claimGroupNames(candidates: readonly HTMLElement[]): void {
        if (candidates.length === 0)
            return;

        // Counted once, so a template's many copies cost one pass, not one each.
        const holders = new Map<string, number>();

        for (const group of this.root.querySelectorAll<HTMLElement>(`.${RadioGroupClass}`)) {
            const name = group.getAttribute(RadioGroupNameAttribute);

            if (name !== null)
                holders.set(name, (holders.get(name) ?? 0) + 1);
        }

        const shared = new Set<string>();

        for (const group of candidates) {
            const name = group.getAttribute(RadioGroupNameAttribute);
            const count = name === null ? 0 : holders.get(name) ?? 0;

            if (name === null || count < 2)
                continue;

            holders.set(name, count - 1);
            shared.add(name);

            const unique = `${name}-${++this.renamed}`;

            group.setAttribute(RadioGroupNameAttribute, unique);

            for (const radio of ownDescendants<HTMLInputElement>(group, `.${RadioGroupInputClass}`, `.${RadioGroupClass}`))
                radio.name = unique;

            this.sync(group);
        }

        if (shared.size === 0)
            return;

        // The browser unchecked the group left holding a shared name, so it re-reads its own value too.
        for (const group of this.root.querySelectorAll<HTMLElement>(`.${RadioGroupClass}`)) {
            if (shared.has(group.getAttribute(RadioGroupNameAttribute) ?? ""))
                this.sync(group);
        }
    }

    private sync(group: HTMLElement | null): void {
        if (group === null)
            return;

        this.watchOptions(group);

        // No value is a group with nothing chosen, not one to skip: its radios still follow their options' Enabled.
        const value = group.getAttribute(RadioValueAttribute);

        const name = group.getAttribute(RadioGroupNameAttribute);
        const bindValueId = group.getAttribute(RadioBindValueIdAttribute);
        const groupBlocked = group.classList.contains(DisabledClass) || group.classList.contains(LoadingClass);

        // A read-only group keeps its radios focusable and readable; the refusal engine turns their change away.
        for (const radio of ownDescendants<HTMLInputElement>(group, `.${RadioGroupInputClass}`, `.${RadioGroupClass}`)) {
            // A row the client built has no name or binding of its own until here: one name makes the radios one choice.
            if (name !== null && radio.name !== name)
                radio.name = name;

            if (bindValueId !== null && radio.getAttribute(ValueBindingAttribute) !== bindValueId)
                radio.setAttribute(ValueBindingAttribute, bindValueId);

            radio.checked = radio.value === value;

            // The native radio sits beside the item template, so the template's own disabled state never reaches it.
            const disabled = groupBlocked || isOptionDisabled(radio);

            if (radio.disabled !== disabled)
                radio.disabled = disabled;
        }
    }

    /** Watches a group's own options once, as the page-wide watch does not. */
    private watchOptions(group: HTMLElement): void {
        if (this.optionWatch === null || this.watched.has(group))
            return;

        this.watched.add(group);
        this.optionWatch.observe(group, { attributes: true, attributeFilter: ["class"], subtree: true });
    }
}

/** The node itself when it is a group, and the groups under it. */
function groupsIn(node: HTMLElement): HTMLElement[] {
    return node.classList.contains(RadioGroupClass) ? [node] : [...node.querySelectorAll<HTMLElement>(`.${RadioGroupClass}`)];
}

/** Whether the option this radio stands for is disabled. */
function isOptionDisabled(radio: HTMLInputElement): boolean {
    const wrapper = radio.closest<HTMLElement>(`.${RadioGroupItemClass}`);

    return wrapper !== null && isItemDisabled(wrapper);
}
