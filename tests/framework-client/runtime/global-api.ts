// `.ts` on the value imports, the rest as types: `node --test` loads this module as it is.
import type { EffectRegistration } from "../effects/effect-registry";
import type { EventRegistration } from "../events/event-descriptor";
import type { ValueConverterRegistration } from "../extensions/converters";
import type { ValueReaderRegistration } from "../extensions/value-readers";
import type { CollectionSinkRegistration } from "../updates/collection-sinks";
import { getLogLevel, logError, setLogLevel } from "../metadata/logger.ts";
import type { LogLevel } from "../metadata/logger.ts";
import type { DomOperationRegistration } from "../updates/dom-operation-registry";
import type { PluginEngine, WebUIRuntime } from "./web-ui-runtime";

export type WebUIPluginEventRegistration<TEvent extends Event = Event> =
    Omit<EventRegistration<TEvent>, "name">;

type WebUIPluginConverter = ValueConverterRegistration | ((value: unknown) => unknown);

/** A registration a package made before the runtime existed, applied once it does. */
type PendingRegistration = {
    readonly apply: (runtime: WebUIRuntime) => void;
    /** An engine's goes after every other kind: it may write the words a package registered as it starts. */
    readonly engine: boolean;
};

/** The plugin contract's version (`ContractVersion` in plugin/ne-standard-ui.d.ts); plugin-api-check.ts holds the two equal. */
const PluginContractVersion = 4;

export type NEStandardUIGlobalApi = {
    readonly contractVersion: typeof PluginContractVersion;
    runtime?: WebUIRuntime;
    registerEvent<TEvent extends Event = Event>(name: string, registration?: WebUIPluginEventRegistration<TEvent>): void;
    registerConverter(name: string, converter: WebUIPluginConverter): void;
    registerDomOperation(registration: DomOperationRegistration): void;
    registerEffect(registration: EffectRegistration): void;
    registerValueReader(registration: ValueReaderRegistration): void;
    registerCollectionSink(registration: CollectionSinkRegistration): void;
    registerStrings(words: Readonly<Record<string, string>>): void;
    registerEngine(start: PluginEngine): void;
    setLogLevel(level: LogLevel): void;
    getLogLevel(): LogLevel;
    __pending?: PendingRegistration[];
    __registered?: PendingRegistration[];
};

const appliedRuntimes = new WeakSet<WebUIRuntime>();

declare global {
    // oxlint-disable-next-line typescript/consistent-type-definitions -- only an interface merges into lib.dom's Window
    interface Window {
        __neStandardUIRuntime?: WebUIRuntime;
        NEStandardUI?: Partial<NEStandardUIGlobalApi>;
    }
}

export function installGlobalApi(): NEStandardUIGlobalApi {
    return ensureGlobalApi();
}

export function exposeGlobalApi(runtime: WebUIRuntime, key = "__neStandardUIRuntime"): void {
    (window as unknown as Record<string, unknown>)[key] = runtime;

    const api = ensureGlobalApi();
    api.runtime = runtime;
    applyPendingRegistrations(runtime, api);
}

export function unexposeGlobalApi(runtime: WebUIRuntime, key = "__neStandardUIRuntime"): void {
    const holder = window as unknown as Record<string, unknown>;

    if (holder[key] === runtime)
        delete holder[key];

    if (window.NEStandardUI?.runtime === runtime)
        delete window.NEStandardUI.runtime;
}

function ensureGlobalApi(): NEStandardUIGlobalApi {
    const existing = window.NEStandardUI ?? {};
    const pending = existing.__pending ?? [];
    const registered = existing.__registered ?? [];

    // Kept for every runtime mounted in this tab (soft navigation mounts a fresh runtime per route) and applied at once where one exists.
    const register = (apply: (runtime: WebUIRuntime) => void, engine = false): void => {
        const entry: PendingRegistration = { apply, engine };
        const runtime = window.NEStandardUI?.runtime;

        registered.push(entry);

        if (runtime !== undefined)
            applyRegistration(entry, runtime);
    };

    const api: NEStandardUIGlobalApi = {
        ...existing,
        contractVersion: PluginContractVersion,
        __pending: pending,
        __registered: registered,
        registerEvent<TEvent extends Event = Event>(name: string, registration: WebUIPluginEventRegistration<TEvent> = {}): void {
            register(runtime => runtime.addEvent(name, registration));
        },
        registerConverter(name: string, converter: WebUIPluginConverter): void {
            const registration = createConverterRegistration(name, converter);

            register(runtime => runtime.addConverter(registration));
        },
        registerDomOperation(registration: DomOperationRegistration): void {
            register(runtime => runtime.addDomOperation(registration));
        },
        registerEffect(registration: EffectRegistration): void {
            register(runtime => runtime.addEffect(registration));
        },
        registerValueReader(registration: ValueReaderRegistration): void {
            register(runtime => runtime.addValueReader(registration));
        },
        registerCollectionSink(registration: CollectionSinkRegistration): void {
            register(runtime => runtime.addCollectionSink(registration));
        },
        registerStrings(words: Readonly<Record<string, string>>): void {
            register(runtime => runtime.addStrings(words));
        },
        registerEngine(start: PluginEngine): void {
            register(runtime => runtime.addEngine(start), true);
        },
        // The console switch: the client says nothing below a warning until someone here asks it to.
        setLogLevel(level: LogLevel): void {
            setLogLevel(level);
        },
        getLogLevel(): LogLevel {
            return getLogLevel();
        }
    };

    window.NEStandardUI = api;

    return api;
}

function applyPendingRegistrations(runtime: WebUIRuntime, api: NEStandardUIGlobalApi): void {
    const registered = api.__registered ?? [];
    const pending = api.__pending ?? [];

    if (pending.length > 0) {
        api.__pending = [];
        registered.push(...pending);
        api.__registered = registered;
    }

    if (appliedRuntimes.has(runtime))
        return;

    appliedRuntimes.add(runtime);

    for (const registration of registered) {
        if (!registration.engine)
            applyRegistration(registration, runtime);
    }

    // Last, after the words: an engine may write them as it starts.
    for (const registration of registered) {
        if (registration.engine)
            applyRegistration(registration, runtime);
    }
}

/** One package's registration that throws (a converter with no name) is logged and passed over: the others, already taken off the queue, still apply. */
function applyRegistration(registration: PendingRegistration, runtime: WebUIRuntime): void {
    try {
        registration.apply(runtime);
    }
    catch (error) {
        logError("a package registration failed.", error);
    }
}

function createConverterRegistration(name: string, converter: WebUIPluginConverter): ValueConverterRegistration {
    if (typeof converter === "function") {
        return {
            name,
            convert: context => converter(context.value)
        };
    }

    return {
        ...converter,
        name
    };
}
