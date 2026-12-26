// Explicit runtime lifecycle scope for event listeners, DOM observers, and teardown callbacks,
// so `WebUIRuntime.dispose()` tears them down in reverse registration order without mutating global prototypes.

export type CleanupEventTarget = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
    removeEventListener?(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
};

let activeScope: CleanupScope | null = null;

function swapActiveScope(next: CleanupScope | null): CleanupScope | null {
    const previous = activeScope;

    activeScope = next;
    return previous;
}

/** Registers a teardown callback with the currently active `CleanupScope`, if any. */
export function registerRuntimeCleanup(dispose: () => void): void {
    activeScope?.add(dispose);
}

/** Runs `action` outside any active `CleanupScope`, for module-level lazy singletons that manage their own lifetime. */
export function withoutRuntimeCleanup<T>(action: () => T): T {
    const previous = swapActiveScope(null);

    try {
        return action();
    }
    finally {
        swapActiveScope(previous);
    }
}

/** Attaches a DOM/event listener and registers its removal with the active `CleanupScope`, returning an explicit remover. */
export function listen<TEvent = Event>(
    target: CleanupEventTarget | null | undefined,
    type: string,
    listener: ((event: TEvent) => void) | EventListenerObject,
    options?: boolean | AddEventListenerOptions
): () => void {
    if (target === null || target === undefined || typeof target.addEventListener !== "function")
        return () => undefined;

    const raw = listener as EventListenerOrEventListenerObject;
    const scope = activeScope;

    target.addEventListener(type, raw, options);

    let removed = false;
    const stop = (): void => {
        if (removed)
            return;

        removed = true;
        scope?.remove(stop);
        target.removeEventListener?.(type, raw, options);
    };

    scope?.add(stop);
    return stop;
}

/** Registers an observer (`MutationObserver` / `ResizeObserver`) once with the active `CleanupScope` so `dispose()` disconnects it. */
export function trackObserver<TObserver extends { disconnect(): void } | null | undefined>(observer: TObserver): TObserver {
    if (observer !== null && observer !== undefined && activeScope !== null)
        activeScope.observe(observer);

    return observer;
}

export class CleanupScope {
    private readonly cleanups = new Set<() => void>();
    private readonly observed = new WeakSet<object>();

    public add(dispose: () => void): void {
        this.cleanups.add(dispose);
    }

    public remove(dispose: () => void): void {
        this.cleanups.delete(dispose);
    }

    public observe(observer: { disconnect(): void }): void {
        if (this.observed.has(observer))
            return;

        this.observed.add(observer);
        this.cleanups.add(() => observer.disconnect());
    }

    public enter(): () => void {
        const previous = swapActiveScope(this);
        let left = false;

        return () => {
            if (left)
                return;

            left = true;
            swapActiveScope(previous);
        };
    }

    public run<T>(action: () => T): T {
        const leave = this.enter();

        try {
            return action();
        }
        finally {
            leave();
        }
    }

    public dispose(): void {
        const pending = [...this.cleanups].reverse();
        this.cleanups.clear();

        for (const cleanup of pending) {
            try {
                cleanup();
            }
            catch {
                // Best-effort teardown on a detached or partially mocked host.
            }
        }
    }
}
