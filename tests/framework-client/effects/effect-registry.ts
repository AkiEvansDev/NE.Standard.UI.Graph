// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { InputHeaderClass, SelectedKeyAttribute, TextClass, ThemeAttribute } from "../addressing/dom-attributes.ts";
import { readComponentId } from "../addressing/dom-registry.ts";
import type { DomRegistry, EffectContext } from "../addressing/dom-registry.ts";
import { resolveValueHolder, toDomString } from "../extensions/value-readers.ts";
import type { ValueReaderRegistry } from "../extensions/value-readers.ts";
import type { DialogEngine } from "../interactions/dialog-engine.ts";
import { normalizeSurfaceLoadingMode } from "../interactions/surface-loading.ts";
import { copySelection } from "../interactions/legacy-commands.ts";
import { picturesOnPage, showLightbox } from "../interactions/lightbox.ts";
import type { LightboxPicture } from "../interactions/lightbox.ts";
import { firstFocusable, FocusableSelector } from "../interactions/popup-focus.ts";
import { offeredAction, offeredActionId } from "../interactions/notification-engine.ts";
import type { NotificationAction, NotificationEngine } from "../interactions/notification-engine.ts";
import { dispatchOpenPicker } from "../interactions/picker-events.ts";
import { expandField } from "../interactions/field-expand-engine.ts";
import { isElsewhere, showSystemNotification } from "../interactions/system-notifications.ts";
import type { SystemNotificationServices } from "../interactions/system-notifications.ts";
import { holdAtEnd, isEndAnchored, releaseScrollHolds } from "../interactions/scroll-anchor-engine.ts";
import { itemsHostOf, revealItem } from "../addressing/item-reveal.ts";
import { viewportOf } from "../addressing/items-viewport.ts";
import { getAnnouncePoliteness, getClientEffectKind, getIdValue, getScrollAxis, getScrollPosition, getScrollToBehavior, getScrollToBlock, getThemeMode } from "../metadata/metadata-index.ts";
import type {
    AddressClientEffect,
    AnnounceClientEffect,
    ClientEffect,
    ClientEffectKindValue,
    CopyToClipboardClientEffect,
    DialogClientEffect,
    DownloadFileClientEffect,
    NavigateBackClientEffect,
    NotificationClientEffect,
    RenameItemClientEffect,
    RequestNotificationPermissionClientEffect,
    ScrollClientEffect,
    SystemNotificationClientEffect,
    ScrollToClientEffect,
    ScrollToItemClientEffect,
    SetThemeClientEffect,
    ShowImageClientEffect,
    TargetedClientEffect
} from "../metadata/metadata-index.ts";
import { prefersReducedMotion } from "../rendering/motion.ts";
import { isLocalRoute, isSafeLink } from "../rendering/url-safety.ts";
import { browserNotificationPermission, isOnScreen } from "../state/client-state.ts";
import { clientStrings } from "../rendering/client-strings.ts";
import { logError, logWarn } from "../metadata/logger.ts";
import { pageSessionKey } from "../state/session-key.ts";
import type { NotificationClick } from "../state/worker-messages.ts";
import { isAuthorText, isPhrase } from "../rendering/words.ts";
import { writeDevelopmentReport } from "./development-report.ts";
import { applyInsertText } from "./insert-text.ts";
import { buildNavigationUrl } from "./navigation-url.ts";
import { resolveScroller } from "./scroller.ts";
import { shownText } from "./shown-text.ts";

export type { EffectContext } from "../addressing/dom-registry.ts";

export type EffectRegistryOptions = {
    readonly dialogs?: DialogEngine;
    readonly notifications?: NotificationEngine;
    // Runs the command the server offered a notification's action for, answering whether it ran; left out, a notification shows no action.
    readonly runAction?: (id: string) => Promise<boolean>;
    // Reads the value a copy effect names a component for; left out where nothing on the page holds one.
    readonly valueReaders?: ValueReaderRegistry;
    // How the chosen theme reaches the session; left out where there is no connection to report it on.
    readonly reportTheme?: (mode: ThemeName) => void;
    // How a local address is left for; left out, at once — the page's leave guard asks first while its work is unsaved.
    readonly navigate?: (url: string) => void;
    // Where the page's state is written into its address; left out where the page keeps no history of its own.
    readonly address?: AddressWriter;
    // Tells the runtime the page's state may have changed — a notification permission just answered; left out where none is told.
    readonly clientStateChanged?: () => void;
    // The tab's id, which a system notification's click finds its page by.
    readonly windowId?: string;
    // Follows a click on a system notification the page showed itself, as the worker's click is followed; left out, the click only
    // brings the page forward.
    readonly followNotificationClick?: (click: NotificationClick) => void;
    // How the browser shows a system notification; left out, the page's own.
    readonly systemNotifications?: SystemNotificationServices;
};

/**
 * What an address effect writes through: the route stays, the query is rewritten in place or as a new entry; and the step back to the
 * entry behind, answering whether there was one of this site.
 */
export type AddressWriter = {
    replace(parameters: Record<string, unknown> | null): void;
    push(parameters: Record<string, unknown> | null): void;
    back(): boolean;
};

/** What the document declares, which has a third value the enum does not: no preference. */
export type ThemeName = "light" | "dark" | "auto";

export type EffectHandler = (context: EffectContext) => void;

/** Opens the rename field on the item with `key` of a host the renamer's engine owns; false where the host shows no such item. */
export type ItemRenamer = (host: HTMLElement, key: string) => boolean;

export type EffectRegistration = {
    readonly kind: ClientEffectKindValue;
    readonly handler: EffectHandler;
};

export class EffectRegistry {
    private readonly handlers = new Map<string, EffectHandler>();
    private readonly itemRenamers = new Map<string, ItemRenamer>();
    private readonly dialogs: DialogEngine | undefined;
    private readonly notifications: NotificationEngine | undefined;
    private readonly runAction: ((id: string) => Promise<boolean>) | undefined;
    private readonly valueReaders: ValueReaderRegistry | undefined;
    private readonly reportTheme: ((mode: ThemeName) => void) | undefined;
    private readonly navigate: ((url: string) => void) | undefined;
    private readonly address: AddressWriter | undefined;
    private readonly clientStateChanged: (() => void) | undefined;
    private readonly windowId: string;
    private readonly followNotificationClick: ((click: NotificationClick) => void) | undefined;
    private readonly systemNotifications: SystemNotificationServices | undefined;

    public constructor(options: EffectRegistryOptions = {}) {
        this.dialogs = options.dialogs;
        this.notifications = options.notifications;
        this.runAction = options.runAction;
        this.valueReaders = options.valueReaders;
        this.reportTheme = options.reportTheme;
        this.navigate = options.navigate;
        this.address = options.address;
        this.clientStateChanged = options.clientStateChanged;
        this.windowId = options.windowId ?? "";
        this.followNotificationClick = options.followNotificationClick;
        this.systemNotifications = options.systemNotifications;

        this.registerDefaults();
    }

    public register(kind: ClientEffectKindValue, handler: EffectHandler): void {
        this.handlers.set(getClientEffectKind(kind), handler);
    }

    /** Lets `RenameItem` reach the hosts whose root wears `hostClass`: each host family's engine renames its own items. */
    public registerItemRenamer(hostClass: string, renamer: ItemRenamer): void {
        this.itemRenamers.set(hostClass, renamer);
    }

    public applyAll(effects: readonly ClientEffect[] | null | undefined, dom: DomRegistry): void {
        if (effects === null || effects === undefined)
            return;

        for (const effect of effects)
            this.apply({ effect, dom });
    }

    public apply(context: EffectContext): void {
        const kind = getClientEffectKind(context.effect?.kind);
        const handler = kind.length === 0 ? undefined : this.handlers.get(kind);

        if (handler === undefined) {
            logWarn("client effect kind is not supported.", { kind: context.effect?.kind, effect: context.effect });
            return;
        }

        // One effect that throws is logged and passed over, so the effects after it in the same answer still run.
        try {
            handler(context);
        }
        catch (error) {
            logError(`the ${kind} effect failed.`, { effect: context.effect, error });
        }
    }

    private registerDefaults(): void {
        this.register("Navigate", context => {
            const url = buildNavigationUrl(context.effect);

            if (url === null) {
                logWarn("navigate effect carries no route.", context.effect);
                return;
            }

            // A route of this site, never an address elsewhere: a return address read off a query string reaches here as it is.
            if (!isLocalRoute(url)) {
                logWarn("navigate effect names no route of this site; not followed.", context.effect);
                return;
            }

            this.leaveFor(url);
        });

        // The browser's own Back, so the leave guard and a runtime switch take it as they take Back; the fallback where there is no
        // entry of this site behind, a NavigateEffect's address.
        this.register("NavigateBack", context => {
            if (this.address?.back() === true)
                return;

            const fallback = (context.effect as NavigateBackClientEffect).fallback;

            if (typeof fallback !== "string" || !isLocalRoute(fallback)) {
                logWarn("navigate back effect has nothing to go back to and names no route of this site; not followed.", context.effect);
                return;
            }

            this.leaveFor(fallback);
        });

        // No page load and no leave: the route stays, its query is the page's state (address-history.ts).
        this.register("ReplaceAddress", context => {
            this.writeAddress(context, (address, parameters) => address.replace(parameters));
        });

        this.register("PushAddress", context => {
            this.writeAddress(context, (address, parameters) => address.push(parameters));
        });

        // On the document element: the theme is the page's, not a component's.
        this.register("SetTheme", context => {
            const effect = context.effect as SetThemeClientEffect;
            const mode = getThemeMode(effect.mode);
            const theme: ThemeName = mode === "Unknown" ? "auto" : mode.toLowerCase() as ThemeName;

            if (document.documentElement.getAttribute(ThemeAttribute) !== theme)
                document.documentElement.setAttribute(ThemeAttribute, theme);

            // Reported whether or not the attribute moved: the session can still remember the other theme. Not where the server
            // pushed it for a session that holds it already: a report would write it again and reach the session's pages once more.
            if (effect.stored !== true)
                this.reportTheme?.(theme);
        });

        this.register("Focus", context => {
            const element = resolveTarget(context);

            if (element === null)
                return;

            // Focusing brings the element into view, which a list held at its end or on a row would undo.
            releaseScrollHolds(element);
            focusElement(element);
        });

        this.register("ScrollTo", context => {
            const element = resolveTarget(context);

            if (element === null)
                return;

            const effect = context.effect as ScrollToClientEffect;
            const behavior = getScrollToBehavior(effect.behavior);
            const block = getScrollToBlock(effect.block);

            releaseScrollHolds(element);
            element.scrollIntoView({
                behavior: scrollBehavior(behavior),
                block: block === "Unknown" ? "nearest" : (block.toLowerCase() as ScrollLogicalPosition)
            });
        });

        // A row by its item's key in the window the command's changes left, which are on the page before any effect runs.
        this.register("ScrollToItem", context => {
            const element = resolveTarget(context);

            if (element === null)
                return;

            const effect = context.effect as ScrollToItemClientEffect;
            const host = itemsHostOf(element);

            if (host === null || typeof effect.key !== "string" || effect.key.length === 0) {
                logWarn("scroll to item effect names no items host or no key.", context.effect);
                return;
            }

            const block = getScrollToBlock(effect.block);

            // The row is where the reader is sent: a list held at its end or on another row lets go of it.
            releaseScrollHolds(viewportOf(host));

            if (!revealItem(host, effect.key, block === "Unknown" ? "Start" : block, scrollBehavior(getScrollToBehavior(effect.behavior))))
                logWarn("scroll to item effect names a row the host has not drawn.", context.effect);
        });

        // One kind for every host that renames its items in place; the host's own engine finds the item and opens its field.
        this.register("RenameItem", context => {
            const element = resolveTarget(context);

            if (element === null)
                return;

            const effect = context.effect as RenameItemClientEffect;
            const key = typeof effect.key === "string" ? effect.key : "";
            const renamer = [...this.itemRenamers].find(([hostClass]) => element.classList.contains(hostClass))?.[1]
                ?? (key.length === 0 ? this.itemRenamers.get(TextClass) : undefined);

            if (renamer === undefined || (key.length === 0 && !element.classList.contains(TextClass) && element.querySelector(`.${InputHeaderClass}.${TextClass}`) === null)) {
                logWarn("rename item effect names no host that renames its items, or no key.", context.effect);
                return;
            }

            if (!renamer(element as HTMLElement, key))
                logWarn("rename item effect names an item the host does not show.", context.effect);
        });

        // Scrolls a container, where ScrollTo brings a component into view.
        this.register("Scroll", context => {
            const element = resolveTarget(context);

            if (element === null)
                return;

            const effect = context.effect as ScrollClientEffect;
            const vertical = getScrollAxis(effect.axis) !== "Horizontal";
            const scroller = resolveScroller(element, vertical);

            // Nothing in reach could ever scroll; a box that could, but shows all it holds, takes the scroll as a no-op.
            if (scroller === null) {
                logWarn("scroll effect target has no scrollable element.", context.effect);
                return;
            }

            const page = vertical ? scroller.clientHeight : scroller.clientWidth;
            const max = (vertical ? scroller.scrollHeight : scroller.scrollWidth) - page;
            const current = vertical ? scroller.scrollTop : scroller.scrollLeft;
            const position = getScrollPosition(effect.position);

            let next: number;

            switch (position) {
                case "Start": next = 0; break;
                case "End": next = max; break;
                case "Offset": next = effect.offset ?? 0; break;
                case "PageBack": next = current - page; break;
                case "PageForward": next = current + page; break;
                default:
                    logWarn("scroll effect carries an unsupported position.", context.effect);
                    return;
            }

            next = Math.max(0, Math.min(max, next));

            const behavior = scrollBehavior(getScrollToBehavior(effect.behavior));

            // A scroll asked for moves the list from a row a jump held in view, and from its end unless it asks for the end again.
            releaseScrollHolds(scroller);

            // An end-anchored list asked to its end stays there while the window it reads there arrives and lays out.
            if (vertical && position === "End" && isEndAnchored(scroller))
                holdAtEnd(scroller);

            scroller.scrollTo(vertical ? { top: next, behavior } : { left: next, behavior });
        });

        // Best effort: the clipboard API wants a secure context and a focused document, so a refusal falls back to the selection command.
        this.register("CopyToClipboard", context => {
            const effect = context.effect as CopyToClipboardClientEffect;
            const text = resolveClipboardText(context, this.valueReaders);
            const message = "message" in effect && (isPhrase(effect.message) || isAuthorText(effect.message)) ? effect.message : undefined;
            const tone = "tone" in effect ? effect.tone : undefined;

            if (text === null)
                return;

            void copyText(text)
                .then(() => {
                    if (message !== undefined)
                        this.notifications?.show({ message, tone });
                })
                .catch(error => logWarn("copy to clipboard failed.", error));
        });

        this.register("InsertText", context => {
            const element = resolveTarget(context);

            if (element !== null)
                applyInsertText(context.effect, element, context.row ?? [], context.source ?? null);
        });

        // Opened in this task: a browser shows a chooser only inside the reader's own gesture, which an interaction's effect still is.
        this.register("OpenPicker", context => {
            const element = resolveTarget(context);

            if (element !== null && !dispatchOpenPicker(element))
                logWarn("open picker effect names no file or image input.", context.effect);
        });

        this.register("ExpandField", context => {
            if (this.dialogs === undefined) {
                logWarn("expand field effect arrived but no dialog engine is wired up.", context.effect);
                return;
            }

            const element = resolveTarget(context);

            if (element !== null && !expandField(this.dialogs, element, context.dom.root ?? document))
                logWarn("expand field effect names no expandable input.", context.effect);
        });

        this.register("OpenDialog", context => {
            this.openDialog(context);
        });

        // Drawn by the page itself, no round trip: the pictures given, or the ones the target and, asked, its other drawn rows show.
        this.register("ShowImage", context => {
            const effect = context.effect as ShowImageClientEffect;

            if (this.dialogs === undefined) {
                logWarn("show image effect arrived but no dialog engine is wired up.", effect);
                return;
            }

            if (effect.target === undefined || effect.target === null) {
                showLightbox(this.dialogs, givenPictures(effect.images), effect.startIndex ?? 0);
                return;
            }

            const target = resolveTarget(context);
            const shown = target === null ? null : picturesOnPage(target, effect.rows === true, element => context.dom.findEveryComponent(readComponentId(element)));

            if (shown === null)
                logWarn("show image effect names a component that shows no picture.", effect);
            else
                showLightbox(this.dialogs, shown.pictures, shown.start);
        });

        this.register("CloseDialog", context => {
            const asViewer = (context.effect as DialogClientEffect).raisesClose === true;

            this.applyDialogEffect(context, "CloseDialog", (dialogs, key) => asViewer ? dialogs.dismiss(key) : dialogs.close(key));
        });

        // An anchor with `download`, not a fetch: the browser then owns saving the file and its progress.
        this.register("DownloadFile", context => {
            const effect = context.effect as DownloadFileClientEffect;

            if (effect.requestPath === undefined || effect.requestPath.length === 0) {
                logWarn("download effect carries no path.", context.effect);
                return;
            }

            // Any address an application serves a file from, another host's included, but never a script to run.
            if (!isSafeLink(effect.requestPath)) {
                logWarn("download effect refused: the path's scheme is not one a link may carry.", context.effect);
                return;
            }

            const requestPath = effect.requestPath;

            // Once a sign-in's key is traded: a file staged for this page is the session's as the server holds it, the new id after a sign-in.
            pageSessionKey.load(() => {
                const triggerBrowserDownload = (): void => {
                    const anchor = document.createElement("a");

                    anchor.href = requestPath;
                    anchor.download = effect.fileName ?? "";
                    anchor.style.display = "none";

                    document.body.appendChild(anchor);
                    anchor.click();
                    anchor.remove();
                };
                const desktopDownload = (globalThis as { __neDesktopDownloadFile?: (path: string, name: string) => Promise<boolean> }).__neDesktopDownloadFile;

                if (desktopDownload !== undefined) {
                    desktopDownload(requestPath, effect.fileName ?? "").then(handled => {
                        if (!handled)
                            triggerBrowserDownload();
                    }, () => triggerBrowserDownload());
                    return;
                }

                triggerBrowserDownload();
            });
        });

        this.register("ShowNotification", context => {
            const effect = context.effect as NotificationClientEffect;

            if (!isPhrase(effect.message) && !isAuthorText(effect.message)) {
                logWarn("show notification effect carries no message.", context.effect);
                return;
            }

            if (this.notifications === undefined) {
                logWarn("show notification effect arrived but no notification engine is wired up.", effect.message);
                return;
            }

            this.notifications.show({
                message: effect.message,
                tone: effect.tone,
                durationMs: typeof effect.durationMs === "number" ? effect.durationMs : undefined,
                action: this.runAction === undefined ? undefined : offeredAction(effect.action, this.runAction)
            });
        });

        this.register("RequestNotificationPermission", context => {
            const effect = context.effect as RequestNotificationPermissionClientEffect;
            const deniedMessage = "deniedMessage" in effect && (isPhrase(effect.deniedMessage) || isAuthorText(effect.deniedMessage)) ? effect.deniedMessage : undefined;
            const deniedTone = "deniedTone" in effect ? effect.deniedTone : undefined;

            // A browser without notifications has nothing to ask: the page already reports them unsupported.
            if (browserNotificationPermission() === undefined)
                return;

            // Asked here, in the press the effect runs in: a browser shows no prompt raised outside the reader's own gesture.
            Notification.requestPermission()
                .then(permission => {
                    this.clientStateChanged?.();

                    if (permission === "denied" && deniedMessage !== undefined)
                        this.notifications?.show({ message: deniedMessage, tone: deniedTone ?? "Warning" });
                })
                .catch((error: unknown) => logWarn("asking for the notification permission failed.", error));
        });

        this.register("ShowSystemNotification", context => this.showSystemNotification(context.effect));

        this.register("Announce", context => {
            const effect = context.effect as AnnounceClientEffect;

            if (!isPhrase(effect.message) && !isAuthorText(effect.message)) {
                logWarn("announce effect carries no message.", context.effect);
                return;
            }

            if (this.notifications === undefined) {
                logWarn("announce effect arrived but no notification engine is wired up.", effect.message);
                return;
            }

            this.notifications.announce(effect.message, getAnnouncePoliteness(effect.politeness) === "Assertive" ? "assertive" : "polite");
        });

        // Development only: what the server dropped or refused for the author's mistake.
        this.register("DevelopmentReport", context => writeDevelopmentReport(context.effect));
    }

    /** Copies the live value or shown text of `element` (`ICopyableInputComponent`), showing the localized "Copied." toast when `showNotification` is true. */
    public copyElement(element: Element, showNotification = true): void {
        const text = readElementClipboardText(element, this.valueReaders, element);

        if (text === null)
            return;

        void copyText(text)
            .then(() => {
                if (showNotification)
                    this.notifications?.show({ message: { key: "ui.notification.copied" }, tone: "Info" });
            })
            .catch(error => logWarn("copy to clipboard failed.", error));
    }

    /** Leaves for a local address through the leave guard where one is wired, else at once. */
    private leaveFor(url: string): void {
        // A full page load, not a client-side route swap: the runtime store assumes one route per connection id.
        if (this.navigate !== undefined)
            this.navigate(url);
        else
            window.location.assign(url);
    }

    private writeAddress(context: EffectContext, write: (address: AddressWriter, parameters: Record<string, unknown> | null) => void): void {
        const parameters = (context.effect as AddressClientEffect).parameters;

        if (this.address === undefined) {
            logWarn(`${context.effect.kind} effect arrived but no address history is wired up.`, context.effect);
            return;
        }

        write(this.address, typeof parameters === "object" ? parameters : null);
    }

    private applyDialogEffect(context: EffectContext, kind: string, apply: (dialogs: DialogEngine, key: string) => boolean): void {
        const key = (context.effect as DialogClientEffect).dialogKey;

        if (key === undefined || key.length === 0) {
            logWarn(`${kind} effect carries no dialog key.`, context.effect);
            return;
        }

        if (this.dialogs === undefined) {
            logWarn(`${kind} effect arrived but no dialog engine is wired up.`, key);
            return;
        }

        apply(this.dialogs, key);
    }

    private openDialog(context: EffectContext): void {
        const effect = context.effect as DialogClientEffect;
        const rawMode = "loadingMode" in effect ? effect.loadingMode : undefined;
        const mode = rawMode === undefined ? undefined : normalizeSurfaceLoadingMode(rawMode);
        const key = this.resolveOpenDialogKey(context, effect);

        if (key === null || key.length === 0) {
            logWarn("OpenDialog effect carries no resolvable dialog key.", effect);
            return;
        }

        if (this.dialogs === undefined) {
            logWarn("OpenDialog effect arrived but no dialog engine is wired up.", key);
            return;
        }

        this.dialogs.open(key, mode);
    }

    private resolveOpenDialogKey(context: EffectContext, effect: DialogClientEffect): string | null {
        const direct = "dialogKey" in effect ? effect.dialogKey : undefined;

        if (typeof direct === "string" && direct.length > 0)
            return direct;

        const source = "source" in effect ? effect.source : undefined;

        if (source === undefined || source.id === undefined)
            return null;

        const element = context.dom.findComponent(getIdValue(source.id), source.dynamicParameters ?? []);

        if (element === null) {
            logWarn("OpenDialog source component was not found in the DOM.", effect);
            return null;
        }

        const rawValue = resolveDialogSourceValue(element, this.valueReaders);

        if (rawValue === null || rawValue.length === 0)
            return null;

        const dialogKeys = "dialogKeys" in effect ? effect.dialogKeys : undefined;

        if (dialogKeys === undefined)
            return rawValue;

        return Object.hasOwn(dialogKeys, rawValue) ? dialogKeys[rawValue] : null;
    }

    /**
     * Shows the system's notification where the page is off screen (or always, where it asks) and the browser lets it; anywhere
     * else, its fallback toast, which the engine holds until the page is on screen as it holds every toast.
     */
    private showSystemNotification(effect: SystemNotificationClientEffect): void {
        const title = effect.title;

        if (!isPhrase(title) && !isAuthorText(title)) {
            logWarn("system notification effect carries no title.", effect);
            return;
        }

        const body = isPhrase(effect.body) || isAuthorText(effect.body) ? effect.body : undefined;
        // Only a path of this site: a notification is no way to open another.
        const bringTo = typeof effect.address === "string" && isLocalRoute(effect.address) ? effect.address : undefined;
        const toast = (): void => {
            if (effect.fallback === "None" || this.notifications === undefined)
                return;

            const action = this.fallbackAction(effect, bringTo);

            this.notifications.show(body === undefined ? { message: title, action } : { title, message: body, action });
        };

        if (effect.when !== "Always" && isOnScreen(document.visibilityState)) {
            toast();
            return;
        }

        const action = offeredActionId(effect.action);

        void showSystemNotification({
            title: wordsOf(title),
            body: body === undefined ? undefined : wordsOf(body),
            tag: effect.tag ?? "",
            icon: typeof effect.icon === "string" && isLocalRoute(effect.icon) ? effect.icon : applicationIcon(),
            silent: effect.silent === true,
            requireInteraction: effect.requireInteraction === true,
            address: bringTo ?? ownAddress(),
            windowId: this.windowId,
            bringTo,
            action
        }, () => this.followNotificationClick?.({ bringTo, action }), this.systemNotifications).then(shown => {
            if (!shown)
                toast();
        });
    }

    /**
     * The fallback toast's button, going where a click on the system's notification goes (`followClick`): to its address, through the
     * page's own leave, where the page stands elsewhere, else the command it offered.
     */
    private fallbackAction(effect: SystemNotificationClientEffect, bringTo: string | undefined): NotificationAction | undefined {
        const navigate = this.navigate;

        if (bringTo !== undefined && navigate !== undefined && isElsewhere(bringTo)) {
            const title = isPhrase(effect.addressTitle) || isAuthorText(effect.addressTitle) ? effect.addressTitle : { key: "ui.notification.open" };

            return { title, run: () => navigate(bringTo) };
        }

        return this.runAction === undefined ? undefined : offeredAction(effect.action, this.runAction);
    }
}

/** A phrase or the author's text as the page shows it now, for a place no language switch rewrites. */
function wordsOf(value: unknown): string {
    if (isPhrase(value))
        return clientStrings.translate(value.key, value.args);

    return isAuthorText(value) ? clientStrings.resolveText(value.text) : "";
}

/** The pictures a show image effect names itself, each with its words; one without an address is left out. */
function givenPictures(images: ShowImageClientEffect["images"]): LightboxPicture[] {
    const pictures: LightboxPicture[] = [];

    for (const image of images ?? []) {
        if (typeof image?.source !== "string")
            continue;

        pictures.push({
            source: image.source,
            caption: isPhrase(image.caption) || isAuthorText(image.caption) ? image.caption : undefined,
            altText: isPhrase(image.altText) || isAuthorText(image.altText) ? image.altText : undefined
        });
    }

    return pictures;
}

/** The page's own icon, which a system notification shows where it names none; none for the shell's empty one, a `data:` stand-in. */
function applicationIcon(): string | undefined {
    const icon = document.querySelector<HTMLLinkElement>("link[rel~='icon']")?.href;

    return icon === undefined || icon.startsWith("data:") ? undefined : icon;
}

/** Where the page stands: what a system notification's click brings back where the page is gone. */
function ownAddress(): string {
    return window.location.pathname + window.location.search + window.location.hash;
}

function resolveTarget(context: EffectContext): Element | null {
    const target = (context.effect as TargetedClientEffect).target;

    if (target === undefined || target.id === undefined) {
        // An empty target is a serialization failure, not a missing element.
        logWarn("targeted client effect carries no resolved component address.", context.effect);
        return null;
    }

    const element = context.dom.findComponent(getIdValue(target.id), target.dynamicParameters ?? []);

    if (element === null)
        logWarn("client effect target was not found in the DOM.", context.effect);

    return element;
}

/** Smooth only where the reader has not asked for less motion: a scroll a script asks for is smooth whatever the setting says. */
function scrollBehavior(behavior: string): ScrollBehavior {
    return behavior === "Smooth" && !prefersReducedMotion() ? "smooth" : "auto";
}

function focusElement(element: Element): void {
    if (element instanceof HTMLElement && (element.tabIndex >= 0 || element.matches(FocusableSelector))) {
        element.focus();
        return;
    }

    // A component root is usually a plain div; focus the first thing inside it the keyboard can stand on.
    const focusable = firstFocusable(element);

    if (focusable !== null) {
        focusable.focus();
        return;
    }

    logWarn("focus effect target has nothing focusable.", element);
}

function resolveClipboardText(context: EffectContext, valueReaders: ValueReaderRegistry | undefined): string | null {
    const effect = context.effect as CopyToClipboardClientEffect;

    if (typeof effect.text === "string")
        return effect.text;

    const element = resolveTarget(context);

    if (element === null)
        return null;

    return readElementClipboardText(element, valueReaders, context.effect);
}

function readElementClipboardText(element: Element, valueReaders: ValueReaderRegistry | undefined, subject: unknown): string | null {
    // A component that holds no value — a text, a message's paragraph in a row — gives the words it shows, as a selection would.
    if (resolveValueHolder(element) === null) {
        const shown = shownText(element);

        if (shown.length === 0)
            logWarn("copy to clipboard effect target holds no value and shows no words.", subject);

        return shown.length === 0 ? null : shown;
    }

    if (valueReaders === undefined) {
        logWarn("copy to clipboard effect names a component but no value reader is wired up.", subject);
        return null;
    }

    return toDomString(valueReaders.readHeld(element));
}

function resolveDialogSourceValue(element: Element, valueReaders: ValueReaderRegistry | undefined): string | null {
    const selectedKey = element.getAttribute(SelectedKeyAttribute);

    if (selectedKey !== null && selectedKey.length > 0)
        return selectedKey;

    if (resolveValueHolder(element) !== null && valueReaders !== undefined)
        return toDomString(valueReaders.readHeld(element));

    const shown = shownText(element);

    return shown.length === 0 ? null : shown;
}

async function copyText(text: string): Promise<void> {
    if (navigator.clipboard !== undefined) {
        try {
            await navigator.clipboard.writeText(text);
            return;
        }
        catch {
            // Refused: the selection command below still works while the gesture that raised the effect is recent.
        }
    }

    if (!copyBySelection(text))
        throw new Error("neither the clipboard API nor the selection command took the text.");
}

function copyBySelection(text: string): boolean {
    const holder = document.createElement("textarea");

    holder.name = "clipboard";
    holder.value = text;
    holder.setAttribute("readonly", "");
    holder.style.position = "fixed";
    holder.style.opacity = "0";

    document.body.appendChild(holder);
    holder.select();

    try {
        return copySelection();
    }
    finally {
        holder.remove();
    }
}
