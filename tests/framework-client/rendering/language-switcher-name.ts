// Names the language switcher's button trigger (and its unmarked hover tooltip) from the offered choices and active language.

import { LanguageAttribute, LanguageSwitcherChoiceClass, TooltipAttribute } from "../addressing/dom-attributes.ts";
import { clientStrings, readWords } from "./client-strings.ts";
import type { ClientStringKey } from "./client-strings.ts";
import { isPhrase } from "./words.ts";

const SwitchKey: ClientStringKey = "ui.language.switch";
const CurrentKey: ClientStringKey = "ui.language.current";

/** Whether words were written from the button's name: the switcher's own tooltip or fallback label, never an author's. */
function isLanguageSwitcherNameWords(words: unknown): boolean {
    return isPhrase(words) && (words.key === SwitchKey || words.key === CurrentKey);
}

/** Writes the language switcher button's fallback `aria-label` (and unmarked tooltip when `syncTooltip` is true) for `language`. */
export function writeLanguageSwitcherTriggerName(switcher: Element, trigger: Element, language: string, syncTooltip: boolean): void {
    const choices = [...switcher.querySelectorAll<HTMLElement>(`.${LanguageSwitcherChoiceClass}`)];

    if (choices.length < 2)
        return;

    const namedTooltip = syncTooltip && isLanguageSwitcherNameWords(readWords(switcher, TooltipAttribute));
    const other = choices.find(choice => choice.getAttribute(LanguageAttribute) !== language) ?? choices[0];
    const otherLanguage = other.getAttribute(LanguageAttribute) ?? "";
    const [key, args] = choices.length === 2
        ? [SwitchKey, { language: nameOf(choices, language), code: codeOf(language), other: nameOf(choices, otherLanguage), otherCode: codeOf(otherLanguage) }]
        : [CurrentKey, { language: nameOf(choices, language), code: codeOf(language) }];

    if (!syncTooltip || !trigger.hasAttribute("aria-label") || isLanguageSwitcherNameWords(readWords(trigger, "aria-label")))
        clientStrings.write(trigger, "aria-label", key, args);

    if (namedTooltip)
        clientStrings.write(switcher, TooltipAttribute, key, args);
}

/** A language named in itself: as the list names it, else — one the switcher does not offer — as the browser does, capitalised. */
function nameOf(choices: readonly HTMLElement[], language: string): string {
    const listed = choices.find(choice => choice.getAttribute(LanguageAttribute) === language)?.textContent;

    if (listed !== null && listed !== undefined && listed.length > 0)
        return listed;

    try {
        const name = new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;

        return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
    }
    catch {
        return codeOf(language);
    }
}

/** The two-letter code the button shows: the language before any script or region ("ZH" for zh-Hans). */
function codeOf(language: string): string {
    return language.split("-")[0].toUpperCase();
}
