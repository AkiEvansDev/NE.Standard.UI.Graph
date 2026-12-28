// With its extension: the node test runner loads this module as is, and the bundler takes either spelling.
import { StringsAttribute, TooltipAttribute, TooltipPlainAttribute, TooltipTitleAttribute, WordsAttribute, WordsTextTarget, writeAttribute } from "../addressing/dom-attributes.ts";
import { logDebug, logWarn } from "../metadata/logger.ts";
import { hasKeyPrefix, isAuthorText, isPhrase, resolveText, translateKey } from "./words.ts";
import type { AuthorText, Phrase, WordLookup } from "./words.ts";
import type { TemporalLanguage } from "./temporal-format.ts";
import { formatFileSize } from "./file-size.ts";
import { PageWrittenMarkSelector, readPageTemporal } from "./first-paint-words.ts";
import { formatTimestamp, isRelativeFormat } from "./timestamp-format.ts";
import { needRelativeTicks, stopRelativeTicks } from "./relative-clock.ts";
import type { TimestampFormat } from "./timestamp-format.ts";
import type { NumberCulturePack } from "./number-format.ts";

// The keys are UIStrings on the server, which also holds the English text; the page carries them resolved for its language.
export type ClientStringKey =
    | "ui.picker.today"
    | "ui.picker.now"
    | "ui.picker.clear"
    | "ui.picker.done"
    | "ui.picker.month.previous"
    | "ui.picker.month.next"
    | "ui.picker.year.previous"
    | "ui.picker.year.next"
    | "ui.picker.decade.previous"
    | "ui.picker.decade.next"
    | "ui.picker.hours"
    | "ui.picker.minutes"
    | "ui.picker.seconds"
    | "ui.picker.meridiem"
    | "ui.picker.start"
    | "ui.picker.end"
    | "ui.picker.letter.year"
    | "ui.picker.letter.month"
    | "ui.picker.letter.day"
    | "ui.picker.letter.hour"
    | "ui.picker.letter.minute"
    | "ui.picker.letter.second"
    | "ui.notification.open"
    | "ui.notification.copied"
    | "ui.action.copy"
    | "ui.file.uploading"
    | "ui.file.count"
    | "ui.file.failed"
    | "ui.file.oversized"
    | "ui.file.leftout"
    | "ui.file.notuploaded"
    | "ui.file.remove"
    | "ui.image.choose"
    | "ui.image.change"
    | "ui.image.remove"
    | "ui.crop.title"
    | "ui.crop.frame"
    | "ui.crop.zoom"
    | "ui.crop.apply"
    | "ui.crop.cancel"
    | "ui.image.unreadable"
    | "ui.lightbox.name"
    | "ui.lightbox.previous"
    | "ui.lightbox.next"
    | "ui.lightbox.counter"
    | "ui.action.close"
    | "ui.action.rename"
    | "ui.input.expand"
    | "ui.notification.close"
    | "ui.shelf.remove"
    | "ui.select.remove"
    | "ui.select.full"
    | "ui.move.done"
    | "ui.pane.move"
    | "ui.pane.grip"
    | "ui.pane.lifted"
    | "ui.pane.target"
    | "ui.pane.back"
    | "ui.tree.loading"
    | "ui.connection.lost"
    | "ui.connection.reload"
    | "ui.connection.reconnecting"
    | "ui.command.expired"
    | "ui.command.failed"
    | "ui.value.conflict"
    | "ui.leave.title"
    | "ui.leave.message"
    | "ui.leave.confirm"
    | "ui.leave.stay"
    | "ui.actionbar.name"
    | "ui.actionbar.more"
    | "ui.pager.page"
    | "ui.pager.range"
    | "ui.pager.rows"
    | "ui.pager.size"
    | "ui.language.current"
    | "ui.side.left"
    | "ui.side.right"
    | "ui.side.close"
    | "ui.sheet.back"
    | "ui.language.switch";

/** A language's words as `/_ne/words/{language}.json` serves them. */
export type WordsTable = {
    readonly language: string;
    // Every source listed its words: a key the table lacks has no words anywhere.
    readonly complete: boolean;
    // What a plain string must start with to be a key; empty when any string is one.
    readonly prefixes: readonly string[];
    // Missing words are reported: a prefixed key the table lacks is asked about even from a complete table.
    readonly report?: boolean;
    readonly words: Readonly<Record<string, string>>;
    // The language's month and day names and date and time patterns, for a temporal field in the page's culture.
    readonly temporal?: TemporalLanguage;
    // The language's number pack, for a number in the page's culture.
    readonly number?: Partial<NumberCulturePack>;
};

/** How the page asks the server about keys its table lacks, for one language; answers the words it has, plural forms among them. */
export type WordsAsker = (language: string, keys: readonly string[]) => Promise<Readonly<Record<string, string>>>;

// The server's bound on one ask (WebUIHub.TranslateAsync).
const MaxAskedKeys = 256;
const MaxAskedKeyLength = 512;
// How long a failed ask waits before its keys are asked once more: a miss in between does not ask again.
const AskRetryDelayMs = 5000;

const StringsSelector = `script[type='application/json'][${StringsAttribute}]`;

/** The page's words: the boot subset, then the language's table, under the page's overrides; one per document, which shows one language. */
export class ClientWords implements WordLookup {
    private words = new Map<string, string>();
    private readonly overrides = new Map<string, string>();
    private readonly missing = new Set<string>();
    private readonly changeHandlers = new Set<() => void>();
    private readonly tableHandlers = new Set<() => void>();
    private readonly momentHandlers = new Set<() => void>();

    // A relative moment was written since the last tick; the ticks stop once one passes with none.
    private relativeWritten = false;

    private currentLanguage = "";
    private currentPrefixes: readonly string[] = [];
    private currentTemporal: TemporalLanguage | null = null;
    private currentNumber: Partial<NumberCulturePack> | null = null;
    private complete = true;
    private report = false;
    private tableLoaded = false;
    private loadedHref: string | null = null;
    private inFlightHref: string | null = null;
    private inFlightLoad: Promise<boolean> | null = null;
    private wordsRevision = 0;

    // A bare host or a test page carries no strings block, so a key missing there is a debug note, not a warning.
    private hasStringsBlock = false;

    private asker: WordsAsker | null = null;
    // Per language, every key already asked about — the ones the server had no words for included, so none is asked twice.
    private readonly asked = new Map<string, Set<string>>();
    private readonly pending = new Set<string>();
    // Per language, the keys a failed ask was already retried for: a second failure leaves them unworded rather than asking on.
    private readonly retried = new Map<string, Set<string>>();
    private flushQueued = false;

    // Bumped by every switch and every request, so a table that arrives after a later one began is dropped.
    private switches = 0;

    // What the switch under way asked for; null while none is.
    private requested: string | null = null;

    /** The language the table is in; empty until one is known. */
    public get language(): string {
        return this.currentLanguage;
    }

    /** The language the page is on its way to — the one a switch under way asked for — else the one it shows: what a request is weighed against. */
    public get requestedLanguage(): string {
        return this.requested ?? this.currentLanguage;
    }

    /** Notes the language a switch asked for as it begins, and null once the latest one ended; a table still on its way for an earlier one is dropped. */
    public setRequested(language: string | null): void {
        // A request back to the language shown fetches nothing, so the earlier switch's table would otherwise land over it.
        if (language !== null)
            this.switches++;

        this.requested = language;
    }

    /** The table's language's names and patterns for dates and times; null until a table carrying them arrives. */
    public get temporal(): TemporalLanguage | null {
        return this.currentTemporal;
    }

    /** The table's language's number pack; null until a table carrying one arrives. */
    public get number(): Partial<NumberCulturePack> | null {
        return this.currentNumber;
    }

    /** What a plain string must start with to be looked up; empty when any string is a key. */
    public get prefixes(): readonly string[] {
        return this.currentPrefixes;
    }

    /** Whether a language's table has arrived (`useTable`); false while the page holds only the boot words. */
    public get hasTable(): boolean {
        return this.tableLoaded;
    }

    /** Incremented whenever the loaded words change (boot, table, overrides, or server-answered missing keys). */
    public get revision(): number {
        return this.wordsRevision;
    }

    /** Reads the words the shell wrote; a page without them (a test, a bare host) reads keys back. */
    public load(documentRoot: ParentNode = document): void {
        // The head's names and patterns, the table's own: a day or a time is written in the reader's zone from the start, as the boot
        // script wrote it, rather than once the table lands.
        if (!this.tableLoaded)
            this.currentTemporal = readPageTemporal(documentRoot) ?? this.currentTemporal;

        const script = documentRoot.querySelector<HTMLScriptElement>(StringsSelector);
        const text = script?.textContent?.trim() ?? "";

        if (text.length === 0)
            return;

        this.hasStringsBlock = true;

        // Once a versioned full table is already loaded (for example across soft navigation in the same language), its superset stands.
        if (this.tableLoaded && this.loadedHref !== null)
            return;

        try {
            for (const [key, value] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
                if (typeof value === "string")
                    this.words.set(key, value);
            }

            this.wordsRevision++;
        }
        catch (error) {
            logWarn("client strings could not be read.", error);
        }
    }

    /** A page-level override: these words win over the table, in every language the page switches to. */
    public register(words: Readonly<Record<string, string>>): void {
        for (const [key, value] of Object.entries(words)) {
            if (typeof value === "string")
                this.overrides.set(key, value);
        }

        this.wordsRevision++;
    }

    /** Takes a language's whole table in place of the one before it: the boot subset, or the language the page left. */
    public useTable(table: WordsTable): void {
        const words = new Map<string, string>();

        for (const [key, value] of Object.entries(table.words ?? {})) {
            if (typeof value === "string")
                words.set(key, value);
        }

        this.words = words;
        this.currentLanguage = table.language;
        this.currentPrefixes = Array.isArray(table.prefixes) ? table.prefixes.filter(prefix => typeof prefix === "string") : [];
        this.currentTemporal = typeof table.temporal === "object" && table.temporal !== null ? table.temporal : null;
        this.currentNumber = typeof table.number === "object" && table.number !== null ? table.number : null;
        this.complete = table.complete !== false;
        this.report = table.report === true;
        this.tableLoaded = true;
        this.loadedHref = null;
        this.wordsRevision++;
        this.missing.clear();
        this.pending.clear();
        this.notify(this.tableHandlers, "a words table handler failed.");
    }

    /** Names the language the boot words are in, before any table arrives. */
    public setLanguage(language: string): void {
        if (!this.tableLoaded)
            this.currentLanguage = language;
    }

    /** How keys the table lacks are asked about; without it a missing key shows itself. */
    public setAsker(asker: WordsAsker | null): void {
        this.asker = asker;
    }

    /** Clears the asker only if it is still `expected`, so disposing one runtime leaves another's intact. */
    public clearAsker(expected: WordsAsker): void {
        if (this.asker === expected)
            this.asker = null;
    }

    /** Whether the current table already holds the immutable versioned words asset at `href`. */
    public holdsTable(href: string): boolean {
        return this.tableLoaded && this.loadedHref === href && isVersionedWordsHref(href);
    }

    /** Fetches a language's table and takes it; answers whether it did. Unversioned, it revalidates by ETag: a held table costs a 304. */
    public async loadTableAsync(href: string, fetchTable: typeof fetch = fetch): Promise<boolean> {
        const versioned = fetchTable === fetch && isVersionedWordsHref(href);

        if (versioned && this.loadedHref === href && this.tableLoaded)
            return true;

        if (versioned && this.inFlightHref === href && this.inFlightLoad !== null)
            return await this.inFlightLoad;

        const switchNumber = this.switches;
        const loadTask = (async (): Promise<boolean> => {
            try {
                const requestInit: RequestInit = fetchTable === fetch
                    ? { mode: "cors", credentials: "include" }
                    : { credentials: "same-origin" };
                const response = await fetchTable(href, requestInit);

                if (!response.ok)
                    throw new Error(`the words answered ${response.status}.`);

                const table = await response.json() as WordsTable;

                if (typeof table?.language !== "string" || typeof table.words !== "object" || table.words === null)
                    throw new Error("the words are not a table.");

                if (switchNumber !== this.switches)
                    return false;

                this.useTable(table);

                if (versioned)
                    this.loadedHref = href;

                return true;
            }
            catch (error) {
                logWarn("the page's words could not be fetched; the page keeps the words it has.", { href, error });
                return false;
            }
        })();

        if (!versioned)
            return await loadTask;

        this.inFlightHref = href;
        this.inFlightLoad = loadTask;

        try {
            return await loadTask;
        }
        finally {
            if (this.inFlightLoad === loadTask) {
                this.inFlightHref = null;
                this.inFlightLoad = null;
            }
        }
    }

    /** Switches to another language's table — the versioned address when the server named one — and answers whether it did. */
    public async switchToAsync(language: string, href?: string | null, fetchTable: typeof fetch = fetch): Promise<boolean> {
        this.switches++;

        return await this.loadTableAsync(href ?? `/_ne/words/${encodeURIComponent(language)}.json`, fetchTable);
    }

    /** Hears every change of the table — a switch, words that arrived for keys it lacked — after the page's words are written again. */
    public onChange(handler: () => void): () => void {
        this.changeHandlers.add(handler);

        return () => this.changeHandlers.delete(handler);
    }

    /** Hears every table the page takes — the one it boots with, which no change announces, and each switch's — as it is taken. */
    public onTable(handler: () => void): () => void {
        this.tableHandlers.add(handler);

        return () => this.tableHandlers.delete(handler);
    }

    /**
     * Hears, on the page's relative clock while words hold a relative moment, that they are due to be written again — as a relative
     * timestamp is. The ticks go on while each tick's writing writes a relative moment again, and stop once one writes none.
     */
    public onMomentTick(handler: () => void): () => void {
        this.momentHandlers.add(handler);

        return () => {
            this.momentHandlers.delete(handler);

            if (this.momentHandlers.size === 0)
                stopRelativeTicks(this.tickMoments);
        };
    }

    /** Tells every listener the table changed; one that throws is logged and passed over. */
    public notifyChanged(): void {
        this.notify(this.changeHandlers, "a words change handler failed.");
    }

    private notify(handlers: ReadonlySet<() => void>, failure: string): void {
        for (const handler of handlers) {
            try {
                handler();
            }
            catch (error) {
                logWarn(failure, error);
            }
        }
    }

    /** The words of a key, or undefined where neither an override nor the table has them; unless `probe`, a missing key may be asked about. */
    public lookup(key: string, probe = false): string | undefined {
        const override = this.overrides.get(key);

        if (override !== undefined)
            return override;

        const word = this.words.get(key);

        if (word === undefined && !probe)
            this.askLater(key);

        return word;
    }

    public text(key: ClientStringKey | (string & {})): string {
        const word = this.lookup(key);

        if (word !== undefined)
            return word;

        if (!this.missing.has(key)) {
            this.missing.add(key);

            const log = this.hasStringsBlock ? logWarn : logDebug;

            log("client string has no text; the key is shown instead.", { key });
        }

        return key;
    }

    /**
     * The word with each `{name}` slot filled by the argument of that name; a numeric `count` picks its plural form. With `markup`, for
     * words read as inline markup, its string arguments are escaped (`translate`).
     */
    public format(key: ClientStringKey | (string & {}), values: Readonly<Record<string, unknown>>, markup = false): string {
        // Through `text` where the table lacks the key, so that is said once, as for a word written without arguments.
        if (this.lookup(key) === undefined)
            this.text(key);

        return translateKey(this, key, values, markup);
    }

    /**
     * A key's words filled from its arguments, as a phrase is: always looked up, plural by `count`, nested phrases first; with `markup`,
     * its string arguments escaped for words read as inline markup.
     */
    public translate(key: string, args?: Readonly<Record<string, unknown>> | null, markup = false): string {
        return translateKey(this, key, args, markup);
    }

    /**
     * A moment in the reader's zone, as a timestamp writes one: a day or a time in the table's patterns — the wire's canonical ones with
     * no table — and a relative one, or a relative day, by `Intl` in the table's language, which starts the ticks that keep it current.
     */
    public readonly writeMoment = (instant: number, format: TimestampFormat): string => {
        if (isRelativeFormat(format))
            this.noteRelative();

        return formatTimestamp(instant, format, { temporal: this.currentTemporal, language: this.currentLanguage }, Date.now());
    };

    private noteRelative(): void {
        this.relativeWritten = true;

        if (this.momentHandlers.size > 0)
            needRelativeTicks(this.tickMoments);
    }

    /** Hands the tick on where a relative moment was written since the last one; answers whether one was. */
    private readonly tickMoments = (): boolean => {
        if (!this.relativeWritten)
            return false;

        this.relativeWritten = false;
        this.notify(this.momentHandlers, "a moment tick handler failed.");
        return true;
    };

    /** A file's size in the table's language, as a file tile writes one. */
    public readonly writeFileSize = (bytes: number): string => formatFileSize(bytes, this.currentLanguage);

    /** Words the server wrote, in the table's language: a phrase translated, an author's text looked up as a plain value; a package's `strings.resolve`. */
    public resolve(value: string | AuthorText | Phrase): string;
    /** What a value shows on a property: a phrase translated, a plain string looked up where `translatable`, else itself. */
    public resolve(value: unknown, translatable: boolean): unknown;
    public resolve(value: unknown, translatable = true): unknown {
        return resolveText(value, translatable, this);
    }

    /** An author's text as the page shows it: looked up as a plain value is — under prefixes only a prefixed one — else itself. */
    public resolveText(text: string): string {
        return resolveText(text, true, this) as string;
    }

    /** Writes a word on an attribute or the text, marked with its key so a language switch rewrites it; `WebWords.Write`'s twin. */
    public write(element: Element, attribute: string | null, key: string, args?: Readonly<Record<string, unknown>> | null): void {
        writeWords(element, attribute, this.translate(key, args, readsMarkup(element, attribute)));
        this.mark(element, attribute, args === null || args === undefined || Object.keys(args).length === 0 ? [key] : [key, args]);
    }

    /** Writes an author's text looked up as a plain value, marked as itself for a language switch; `WebWords.WriteText`'s twin. */
    public writeText(element: Element, attribute: string | null, text: string): void {
        writeWords(element, attribute, resolveText(text, true, this) as string);
        this.mark(element, attribute, text);
    }

    /** Writes and marks a value's words, a string as an author's text; a value with no words clears the place and its mark. */
    public writeValue(element: Element, attribute: string | null, value: unknown): void {
        if (isPhrase(value)) {
            this.write(element, attribute, value.key, value.args);
            return;
        }

        const text = isAuthorText(value) ? value.text : typeof value === "string" ? value : "";

        if (text.trim().length > 0) {
            this.writeText(element, attribute, text);
            return;
        }

        writeWords(element, attribute, "");
        this.mark(element, attribute, null);
    }

    private mark(element: Element, attribute: string | null, mark: unknown): void {
        markWords(element, attribute, mark);
    }

    /**
     * Writes every marked word under `root` again in the table's language — inside the templates rows are built from too; with `only`,
     * only the marks it holds to, among those that may hold a value the page writes itself (`holdsMoment`, `holdsPageWritten`).
     */
    public rewriteMarks(root: ParentNode, only?: (mark: unknown) => boolean): void {
        forEachSubtree(root, subtree => {
            for (const element of subtree.querySelectorAll(only === undefined ? `[${WordsAttribute}]` : PageWrittenMarkSelector)) {
                for (const [target, mark] of Object.entries(readMarks(element))) {
                    if (only !== undefined && !only(mark))
                        continue;

                    const attribute = target === WordsTextTarget ? null : target;
                    const words = this.wordsOfMark(mark, readsMarkup(element, attribute));

                    if (words !== null) {
                        writeWords(element, attribute, words);

                        if (attribute === TooltipAttribute || attribute === TooltipTitleAttribute)
                            notifyTooltipWordsRewritten(element);
                    }
                }
            }
        });
    }

    /** A mark's words: `[key]` or `[key, arguments]` a key's, a bare string an author's text looked up as a plain value is. */
    private wordsOfMark(mark: unknown, markup: boolean): string | null {
        if (typeof mark === "string")
            return resolveText(mark, true, this) as string;

        if (!Array.isArray(mark))
            return null;

        const [key, args] = mark as readonly unknown[];

        if (typeof key !== "string")
            return null;

        return this.translate(key, args !== null && typeof args === "object" ? args as Record<string, unknown> : null, markup);
    }

    /** Queues a missing key for the server once per language, where the table may lack it or a prefixed key's absence is reported. */
    private askLater(key: string): void {
        if (this.asker === null || !this.tableLoaded || key.length > MaxAskedKeyLength || key.trim().length === 0)
            return;

        if (this.complete && !(this.report && this.currentPrefixes.length > 0 && hasKeyPrefix(this.currentPrefixes, key)))
            return;

        if (this.askedIn(this.currentLanguage).has(key))
            return;

        this.pending.add(key);

        if (this.flushQueued)
            return;

        // Once the task that missed them is over: a change set or a switch misses its keys together, and they go in one ask.
        this.flushQueued = true;
        setTimeout(() => void this.flushAsync(), 0);
    }

    private askedIn(language: string): Set<string> {
        let asked = this.asked.get(language);

        if (asked === undefined) {
            asked = new Set<string>();
            this.asked.set(language, asked);
        }

        return asked;
    }

    private async flushAsync(): Promise<void> {
        this.flushQueued = false;

        const asker = this.asker;
        const language = this.currentLanguage;
        const keys = [...this.pending];
        const asked = this.askedIn(language);

        this.pending.clear();

        if (asker === null || keys.length === 0)
            return;

        for (const key of keys)
            asked.add(key);

        let added = false;

        for (let start = 0; start < keys.length; start += MaxAskedKeys) {
            const chunk = keys.slice(start, start + MaxAskedKeys);

            try {
                const answer = await asker(language, chunk);

                // The page moved on meanwhile: these words are another language's.
                if (language !== this.currentLanguage)
                    return;

                for (const [key, value] of Object.entries(answer ?? {})) {
                    if (typeof value === "string" && this.words.get(key) !== value) {
                        this.words.set(key, value);
                        added = true;
                    }
                }
            }
            catch (error) {
                logDebug("asking the server for missing words failed; the keys show themselves until asked once more.", { language, error });
                this.askAgainLater(language, chunk);
            }
        }

        if (added) {
            this.wordsRevision++;
            this.notifyChanged();
        }
    }

    /**
     * Asks a failed ask's keys once more after a while, rather than at every miss — a page of keys asking on every redraw while the
     * server cannot answer — or never, a passing failure leaving them unworded for the page's life.
     */
    private askAgainLater(language: string, keys: readonly string[]): void {
        let retried = this.retried.get(language);

        if (retried === undefined) {
            retried = new Set<string>();
            this.retried.set(language, retried);
        }

        const again = keys.filter(key => !retried.has(key));

        if (again.length === 0)
            return;

        for (const key of again)
            retried.add(key);

        setTimeout(() => {
            if (language !== this.currentLanguage)
                return;

            const asked = this.askedIn(language);

            for (const key of again) {
                asked.delete(key);
                this.askLater(key);
            }
        }, AskRetryDelayMs);
    }
}

/** Whether a words mark under `root` — or inside a template under it — may hold a value the page writes itself: a moment, a file size. */
export function marksPageWritten(root: ParentNode): boolean {
    let marked = false;

    forEachSubtree(root, subtree => {
        marked ||= subtree.querySelector(PageWrittenMarkSelector) !== null;
    });

    return marked;
}

/** Takes a word's mark off a place a property's value now holds, so a switch never writes the chrome's word back over it. */
export function forgetWords(element: Element, attribute: string | null): void {
    if (element.hasAttribute(WordsAttribute))
        markWords(element, attribute, null);
}

/** Joins a word's mark to the element's others, or takes it off where `mark` is null. */
function markWords(element: Element, attribute: string | null, mark: unknown): void {
    const marks = readMarks(element);
    const place = attribute ?? WordsTextTarget;

    if (mark === null) {
        if (!(place in marks))
            return;

        delete marks[place];
    }
    else {
        marks[place] = mark;
    }

    // A word written again as it stood — a caret's line that did not move — is not a mutation to every observer.
    const text = JSON.stringify(marks);

    writeAttribute(element, WordsAttribute, Object.keys(marks).length === 0 ? null : text);
}

/** The words an element's text was written in, as a value writes them again: a key's as a phrase, an author's text as itself; else null. */
export function readTextWords(element: Element): unknown {
    return readWords(element, null);
}

/** The words an attribute — the text where `attribute` is null — was written in, as `readTextWords` reads the text's. */
export function readWords(element: Element, attribute: string | null): unknown {
    const mark = readMarks(element)[attribute ?? WordsTextTarget];

    if (typeof mark === "string")
        return mark;

    if (!Array.isArray(mark) || typeof mark[0] !== "string")
        return null;

    const args: unknown = mark[1];

    return { key: mark[0], args: args !== null && typeof args === "object" ? args : null };
}

/** An element's marks, or none where it has none or they cannot be read. */
function readMarks(element: Element): Record<string, unknown> {
    const text = element.getAttribute(WordsAttribute);

    if (text === null || text.length === 0)
        return {};

    try {
        const parsed = JSON.parse(text) as unknown;

        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    }
    catch {
        return {};
    }
}

/** Whether words written on `attribute` are read as inline markup: the tooltip's are, unless it is shown as written; any other place's are text. */
function readsMarkup(element: Element, attribute: string | null): boolean {
    return attribute === TooltipAttribute && !element.hasAttribute(TooltipPlainAttribute);
}

/** Writes words where they go, only where they differ: a write of the same words is still a mutation to every observer. */
function writeWords(element: Element, attribute: string | null, words: string): void {
    if (attribute === null) {
        if (element.textContent !== words)
            element.textContent = words;

        return;
    }

    if (element.getAttribute(attribute) !== words)
        element.setAttribute(attribute, words);
}

/** Visits `root` and the content of every template under it, nested templates included: a row built later clones those. */
export function forEachSubtree(root: ParentNode, visit: (subtree: ParentNode) => void): void {
    visit(root);

    for (const template of root.querySelectorAll("template"))
        forEachSubtree(template.content, visit);
}

export const clientStrings = new ClientWords();

/**
 * A property's value in words: a phrase always, a plain string only where the property is translatable (an item marked content says
 * it is not) — and an author's text standing as the whole value is that plain string (`UIPhrase.AsValue`), content or not alike. The
 * words as text: where they are read as inline markup, a phrase's differ (`markupWords`).
 */
export function shownValue(value: unknown, isTranslatable: () => boolean): unknown {
    const plain = isAuthorText(value) ? value.text : value;

    // `isTranslatable` is asked last: it is a lookup of its own.
    return clientStrings.resolve(plain, typeof plain === "string" && plain.length > 0 && isTranslatable());
}

function isVersionedWordsHref(href: string): boolean {
    return href.includes("?v=") || href.includes("&v=");
}

const tooltipWordsListeners = new Set<(element: Element) => void>();

/** Subscribes to live language-switch rewrites of `data-ui-tooltip` or `data-ui-tooltip-title`. */
export function onTooltipWordsRewritten(listener: (element: Element) => void): () => void {
    tooltipWordsListeners.add(listener);
    return () => tooltipWordsListeners.delete(listener);
}

function notifyTooltipWordsRewritten(element: Element): void {
    for (const listener of tooltipWordsListeners)
        listener(element);
}
