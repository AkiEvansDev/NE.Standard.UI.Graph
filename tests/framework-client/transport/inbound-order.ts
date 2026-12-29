// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import type { ItemsRuleWatcher } from "../items/items-rule-watcher.ts";
import { logError } from "../metadata/logger.ts";
import type { ServerChangeSet } from "../metadata/metadata-index.ts";
import { fetchStagedValuesAsync, hasStagedValues } from "./value-staging.ts";

/**
 * Where a change set the server sent is applied: at once, or in a promise that settles once it has been. `before` runs in the change
 * set's own turn, just ahead of it, not when the answer arrives: a change set still waiting (an attach's snapshot) lands first.
 */
export type ChangeSink = (changes: ServerChangeSet | undefined, before?: () => void) => void | Promise<void>;

/** Hands on what the server sends in the order its messages arrived, both kinds on the first microtask after their frame. */
export class InboundOrder {
    private apply: ChangeSink;

    public constructor(apply: ChangeSink) {
        this.apply = apply;
    }

    /** Redirects incoming answers' change sets to the runtime that took over this connection. */
    public rebind(apply: ChangeSink): void {
        this.apply = apply;
    }

    /** A pushed message's handler, called in its turn rather than inside the frame's loop; `sender` is what the message says sent it. */
    public pushed<T>(handler: (payload: T, sender?: unknown) => void): (payload: T, sender?: unknown) => void {
        // SignalR runs a push inside the frame's loop but settles an answer a turn later: a push behind an answer would land first.
        return (payload, sender) => queueMicrotask(() => handler(payload, sender));
    }

    /** An invoke's answer, its changes applied in its turn after `before`, then resolved with them taken off so none applies them again. */
    public answered<T>(invoked: Promise<T>, changesOf: (answer: T) => ServerChangeSet | undefined, without: (answer: T) => T, before?: () => void): Promise<T> {
        // The invoke's own promise: one awaited on its way here would take its turn late.
        return invoked.then(async answer => {
            await this.apply(changesOf(answer), before);

            return without(answer);
        });
    }
}

/**
 * Runs `next` once `apply` has applied a change set, and also when it threw before its promise existed: what waits on `next` (a
 * command's pending dispatch) never stays pending. Fails with what `apply` threw, once `next` has run.
 */
export async function afterAppliedAsync(apply: () => void | Promise<void>, next: () => void): Promise<void> {
    try {
        await apply();
    }
    finally {
        next();
    }
}

export function applyStagedOrImmediateChanges(
    changes: ServerChangeSet | undefined,
    before: (() => void) | undefined,
    from: string | null | undefined,
    currentInbound: Promise<void> | null,
    setInbound: (next: Promise<void> | null, expected?: Promise<void>) => void,
    instanceId: string | null,
    holdsRuntime: (from: string | null | undefined) => boolean,
    applyAnswered: (changes: ServerChangeSet | undefined | null) => void,
    ruleWatcher: Pick<ItemsRuleWatcher, "followAnswered">,
    attachAsync: () => Promise<void>,
    isDisposed: () => boolean = () => false
): void | Promise<void> {
    if (isDisposed())
        return;

    if (currentInbound === null && !hasStagedValues(changes)) {
        if (holdsRuntime(from)) {
            before?.();
            applyAnswered(changes);
        }
        else {
            applyAnswered(null);
        }

        return;
    }

    const applied = (currentInbound ?? Promise.resolve())
        .then(async () => {
            if (isDisposed())
                return;

            if (!holdsRuntime(from)) {
                applyAnswered(null);
                return;
            }

            const resolved = await fetchStagedValuesAsync(changes, instanceId);

            if (isDisposed())
                return;

            if (!holdsRuntime(from)) {
                applyAnswered(null);
                return;
            }

            before?.();
            applyAnswered(resolved);
        })
        .catch(error => {
            if (isDisposed())
                return;

            ruleWatcher.followAnswered(null);
            logError("a staged value could not be fetched; the page attaches again.", error);
            void attachAsync().catch(attachError => {
                if (!isDisposed())
                    logError("re-attaching after a lost staged value failed.", attachError);
            });
        });

    setInbound(applied);
    void applied.then(() => {
        setInbound(null, applied);
    });

    return applied;
}

export function holdInboundQueue(
    currentInbound: Promise<void> | null,
    setInbound: (next: Promise<void> | null, expected?: Promise<void>) => void
): { readonly previous: Promise<void>; readonly release: () => void } {
    const previous = currentInbound ?? Promise.resolve();
    let release: () => void = () => { };
    const held = new Promise<void>(resolve => {
        release = resolve;
    });
    const chained = previous.then(() => held);

    setInbound(chained);
    void chained.then(() => {
        setInbound(null, chained);
    });

    return { previous, release };
}
