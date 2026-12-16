import type { ServerChangeSet } from "../metadata/metadata-index";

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
