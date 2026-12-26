// Writes a property's text or attribute when it holds words, and falls back to a framework translation key when it is blank —
// or, with `IsFalse`, writes the fallback key only while blank and removes the attribute once the property holds words of its own.

import { FieldBoxClass, ImageInputPictureClass, ImageInputSurfaceClass, InputHeaderClass, InputHeaderRowClass, LanguageSwitcherAttribute, TextTitleClass, writeAttribute } from "../addressing/dom-attributes.ts";
import { isNullishValue, toDomString } from "../extensions/value-readers.ts";
import { getValueCondition } from "../metadata/metadata-index.ts";
import type { WebDomOperation } from "../metadata/metadata-index.ts";
import { clientStrings, forgetWords, readWords } from "../rendering/client-strings.ts";
import { writeLanguageSwitcherTriggerName } from "../rendering/language-switcher-name.ts";
import { isPhrase } from "../rendering/words.ts";

/** The operation's kind, as `WebComponentRendererBase.DefaultWordsOperationKind` spells it on the server. */
export const DefaultWordsOperationKind = "default-words";

/** The operation's kind, as `WebComponentRendererBase.FallbackNameOperationKind` spells it on the server. */
export const FallbackNameOperationKind = "fallback-name";

const FieldCaptionSelector = `:scope > .${InputHeaderClass} .${TextTitleClass}, :scope > .${InputHeaderRowClass} > .${InputHeaderClass} .${TextTitleClass}, :scope > .${FieldBoxClass} > .${InputHeaderClass} .${TextTitleClass}, :scope > .${FieldBoxClass} > .${InputHeaderRowClass} > .${InputHeaderClass} .${TextTitleClass}`;

export function writeDefaultWords(target: Element, operation: WebDomOperation, value: unknown): void {
    const attribute = operation.name ?? null;
    const key = operation.value ?? "";
    const text = isNullishValue(value) ? "" : toDomString(value);

    if (text.trim().length > 0) {
        forgetWords(target, attribute);

        if (getValueCondition(operation.condition) === "IsFalse") {
            if (attribute === null) {
                if (target.textContent !== "")
                    target.textContent = "";
            }
            else {
                writeAttribute(target, attribute, null);
            }

            return;
        }

        if (attribute === null) {
            if (target.textContent !== text)
                target.textContent = text;
        }
        else {
            writeAttribute(target, attribute, text);
        }

        return;
    }

    if (key.length > 0)
        clientStrings.write(target, attribute, key);
}

/** Writes `AccessibleName` onto `target`, falling back to the component's own caption or default words when blank. */
export function writeFallbackName(component: Element, target: Element, operation: WebDomOperation, value: unknown): void {
    const text = isNullishValue(value) ? "" : toDomString(value);

    if (text.trim().length > 0) {
        forgetWords(target, "aria-label");
        writeAttribute(target, "aria-label", text);
        return;
    }

    if (component.hasAttribute(LanguageSwitcherAttribute) && component.getAttribute(LanguageSwitcherAttribute) !== "field") {
        writeLanguageSwitcherTriggerName(component, target, clientStrings.language, false);
        return;
    }

    const key = operation.value ?? "";

    if (key === "ui.spinner.loading") {
        const spinnerTitle = component.lastElementChild;

        if (spinnerTitle !== null && (spinnerTitle.textContent ?? "").trim().length > 0) {
            forgetWords(target, "aria-label");
            writeAttribute(target, "aria-label", null);
        }
        else {
            clientStrings.write(target, "aria-label", key);
        }

        return;
    }

    const caption = component.querySelector<HTMLElement>(FieldCaptionSelector);

    if (caption !== null) {
        const words = readWords(caption, null);

        if (typeof words === "string" && words.length > 0) {
            clientStrings.write(target, "aria-label", words);
            return;
        }

        if (isPhrase(words)) {
            clientStrings.write(target, "aria-label", words.key, words.args);
            return;
        }

        const captionText = caption.textContent ?? "";

        if (captionText.trim().length > 0) {
            forgetWords(target, "aria-label");
            writeAttribute(target, "aria-label", captionText);
            return;
        }
    }

    if (target.classList.contains(ImageInputSurfaceClass)) {
        const picture = component.querySelector<HTMLImageElement>(`.${ImageInputPictureClass}`);
        const hasPicture = picture !== null && (picture.getAttribute("src") ?? "").trim().length > 0 && !picture.hasAttribute("hidden");

        clientStrings.write(target, "aria-label", hasPicture ? "ui.image.change" : "ui.image.choose");
        return;
    }

    if (key.length > 0) {
        clientStrings.write(target, "aria-label", key);
        return;
    }

    forgetWords(target, "aria-label");
    writeAttribute(target, "aria-label", null);
}
