// Holds the runtime's real types to Client/plugin/ne-standard-ui.d.ts both ways: what it hands a package fits the contract, and
// what the contract lets in it takes. Compiled by `tsc --noEmit`; nothing imports it, so it bundles to nothing.

import type * as Contract from "ne-standard-ui";
import type { DomRegistry } from "../addressing/dom-registry";
import type { DialogEngine } from "../interactions/dialog-engine";
import type { observeSize } from "../interactions/element-size";
import type { pluginMotion } from "../rendering/motion";
import type { numberFormatting } from "../rendering/number-format";
import type { temporalFormatting } from "../rendering/temporal-format";
import type { ClientStore } from "../state/client-store";
import type { CollectionChange, CollectionSinkRegistration } from "../updates/collection-sinks";
import type { EffectContext, EffectRegistration } from "../effects/effect-registry";
import type { EventCompletionContext, EventDispatchContext } from "../events/event-descriptor";
import type { EventAttachContext } from "../extensions/events";
import type { ValueConverterContext } from "../extensions/converters";
import type { ValueReaderRegistration, ValueReading } from "../extensions/value-readers";
import type { observeComponents } from "../interactions/dom-mutations";
import type { FileUploads } from "../interactions/file-upload";
import type { ItemSelection } from "../interactions/row-selection";
import type { TableColumns } from "../interactions/table-columns-engine";
import type { TooltipShowOptions, TooltipWordsProvider, Tooltips } from "../interactions/tooltip-engine";
import type { componentStates } from "../interactions/interactive-state";
import type { FieldMarkSeverity, FieldMarkWords, FieldValidation, FieldVerdict, RuleJudging } from "../interactions/validation-engine";
import type { wheel } from "../interactions/wheel-notches";
import type { seriesColors } from "../rendering/series-colors";
import type { pluginShortcutWords } from "../interactions/caret-fields";
import type { pluginDomNames } from "../addressing/dom-attributes";
import type { InlineRenameOptions, InlineRenames } from "../interactions/inline-rename";
import type { pluginFocus } from "../interactions/popup-focus";
import type { ChoiceListOptions, PopupOptions, Popups } from "../interactions/popup-service";
import type { pluginTypeAhead } from "../interactions/popup-list";
import type { PlainKeyAllowance } from "../interactions/keyboard-shortcut";
import type { rovingFocus } from "../interactions/roving-focus";
import type { ItemRows } from "../items/item-rows";
import type { ItemWindows } from "../items/items-window-engine";
import type { DomOperationContext, DomOperationRegistration } from "../updates/dom-operation-registry";
import type { PropertyValueChange } from "../updates/property-patch-engine";
import type { ClientWords } from "../rendering/client-strings";
import type { CleanupEventTarget } from "./cleanup-scope";
import type { EngineDisposable } from "./engine-start";
import type { NEStandardUIGlobalApi, WebUIPluginConverterRegistration, WebUIPluginEventRegistration } from "./global-api";
import type {
    Badges, Icons, PluginCollectionSinks, PluginDomOperations, PluginEffects, PluginEngineContext, PluginEngineOptions, PluginEvents,
    PropertyWriting, Urls
} from "./web-ui-runtime";

type Assignable<TFrom extends TTo, TTo> = TFrom extends TTo ? true : never;

/** What the runtime hands a package: each real shape is assignable to the declared one. */
export type HandedOut = [
    Assignable<NEStandardUIGlobalApi, Contract.GlobalApi>,
    Assignable<PluginEngineContext, Contract.PluginEngineContext>,
    Assignable<DomRegistry, Contract.DomRegistry>,
    Assignable<PluginDomOperations, Contract.PluginDomOperations>,
    Assignable<PluginCollectionSinks, Contract.PluginCollectionSinks>,
    Assignable<PluginEffects, Contract.PluginEffects>,
    Assignable<PluginEvents, Contract.PluginEvents>,
    Assignable<PropertyValueChange, Contract.PropertyValueChange>,
    Assignable<ClientWords, Contract.ClientStrings>,
    Assignable<typeof observeComponents, Contract.ObserveComponents>,
    Assignable<typeof observeSize, Contract.ObserveSize>,
    Assignable<DialogEngine, Contract.Dialogs>,
    Assignable<ClientStore, Contract.ClientStore>,
    Assignable<typeof numberFormatting, Contract.NumberFormatting>,
    Assignable<typeof temporalFormatting, Contract.TemporalFormatting>,
    Assignable<Icons, Contract.Icons>,
    Assignable<Badges, Contract.Badges>,
    Assignable<Urls, Contract.Urls>,
    Assignable<ValueReading, Contract.ValueReading>,
    Assignable<PropertyWriting, Contract.PropertyWriting>,
    Assignable<ItemWindows, Contract.ItemWindows>,
    Assignable<Tooltips, Contract.Tooltips>,
    Assignable<InlineRenames, Contract.InlineRenames>,
    Assignable<Popups, Contract.Popups>,
    Assignable<typeof rovingFocus, Contract.RovingFocus>,
    Assignable<typeof pluginTypeAhead, Contract.TypeAhead>,
    Assignable<typeof pluginFocus, Contract.Focus>,
    Assignable<typeof componentStates, Contract.ComponentStates>,
    Assignable<typeof pluginMotion, Contract.Motion>,
    Assignable<FieldValidation & RuleJudging, Contract.FieldValidation>,
    Assignable<FieldVerdict, Contract.ValidationVerdict>,
    Assignable<typeof wheel, Contract.WheelReading>,
    Assignable<typeof seriesColors, Contract.SeriesColors>,
    Assignable<typeof pluginShortcutWords, Contract.ShortcutWords>,
    Assignable<typeof pluginDomNames, Contract.DomNames>,
    Assignable<FileUploads, Contract.FileUploads>,
    Assignable<TableColumns, Contract.TableColumns>,
    Assignable<ItemRows, Contract.ItemRows>,
    Assignable<ItemSelection, Contract.ItemSelection>,
    Assignable<CollectionChange, Contract.CollectionChange>,
    Assignable<DomOperationContext, Contract.DomOperationContext>,
    Assignable<EffectContext, Contract.EffectContext>,
    Assignable<EventDispatchContext, Contract.EventDispatchContext>,
    Assignable<EventCompletionContext, Contract.EventCompletionContext>,
    Assignable<EventAttachContext, Contract.EventAttachContext>,
    Assignable<ValueConverterContext, Contract.ValueConverterContext>
];

/** What a package hands in: each declared registration is assignable to the one the runtime takes. */
export type HandedIn = [
    Assignable<Contract.DomOperationRegistration, DomOperationRegistration>,
    Assignable<Contract.EffectRegistration, EffectRegistration>,
    Assignable<Contract.ValueReaderRegistration, ValueReaderRegistration>,
    Assignable<Contract.CollectionSinkRegistration, CollectionSinkRegistration>,
    Assignable<Contract.ValueConverterRegistration, WebUIPluginConverterRegistration>,
    Assignable<Contract.InlineRenameOptions, InlineRenameOptions>,
    Assignable<Contract.PopupOptions, PopupOptions>,
    Assignable<Contract.ChoiceListOptions, ChoiceListOptions>,
    Assignable<Contract.PlainKeyAllowance, PlainKeyAllowance>,
    Assignable<Contract.TooltipShowOptions, TooltipShowOptions>,
    Assignable<Contract.TooltipWordsProvider, TooltipWordsProvider>,
    Assignable<Contract.ValidationSeverity, FieldMarkSeverity>,
    Assignable<Contract.ValidationWords, FieldMarkWords>,
    Assignable<Contract.EventRegistration, WebUIPluginEventRegistration>,
    Assignable<Contract.ListenTarget, CleanupEventTarget>,
    Assignable<Contract.EngineDisposable, EngineDisposable>,
    Assignable<Contract.PluginEngine, Parameters<NEStandardUIGlobalApi["registerEngine"]>[0]>,
    Assignable<Contract.PluginEngineOptions, PluginEngineOptions>,
    Assignable<Contract.DomNames, typeof pluginDomNames>,
    Assignable<Contract.ContractVersion, NEStandardUIGlobalApi["contractVersion"]>
];
