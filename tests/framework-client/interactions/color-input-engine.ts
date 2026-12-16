// `.ts` on the value imports, and types imported as types: `node --test` loads this module as it is.
import { ColorChannelAttribute, ColorFactorAttribute, ColorFormatAttribute, ColorHexAttribute, ColorHueAttribute, ColorInputClass, ColorInputHueThumbClass, ColorInputOpenClass, ColorInputPopupClass, ColorInputRowClass, ColorInputSquareThumbClass, ColorInputTextClass, ColorInputValueInputClass, ColorNameAttribute, ColorNameSelectedAttribute, ColorNoOpacityAttribute, ColorNoPaletteAttribute, ColorOpacityAttribute, ColorPaneAttribute, ColorPaneSelectedAttribute, ColorSquareAttribute, ColorTabAttribute, ColorTabSelectedAttribute, ColorToggleAttribute, cssAttributeValue, writeAttribute } from "../addressing/dom-attributes.ts";
import { componentParts } from "../addressing/dom-registry.ts";
import type { PropertyPatchTarget } from "../state/property-state-store.ts";
import { OwnedPopups } from "./owned-popup.ts";
import { observeComponents } from "./dom-mutations.ts";
import { isInert, isReadOnly } from "./interactive-state.ts";
import { PointerDrag } from "./pointer-drag.ts";
import { clampByte, toHexByte } from "../rendering/color-bytes.ts";

const PaletteColumns = 8;

/** What one colour input is currently showing; both the picked and the palette colour are kept. */
type ColorState = {
    pane: "picker" | "palette";
    /** Hue in degrees, saturation and value in 0..1 — the picker's own coordinates. */
    hue: number;
    saturation: number;
    value: number;
    opacity: number;
    /** The palette entry, when the colour came from there. */
    name: string | null;
    /** -10..10: the sign is the adjustment, the magnitude is the factor. */
    factor: number;
    /** Whether the control holds a colour at all. */
    held: boolean;
    /** Whether a person picked the pane; until they do it is re-derived on every read rather than remembered. */
    paneChosen: boolean;
};

/** A drag in progress over the picker's square or its hue bar. */
type ColorDragContext = {
    readonly input: HTMLElement;
    readonly element: HTMLElement;
    readonly surface: "square" | "hue";
    /** What the control held as the press began, which Escape puts back. */
    readonly stateBefore: ColorState | undefined;
    readonly valueBefore: string | null;
};

export type ColorInputEngineOptions = {
    readonly root?: ParentNode;
    readonly propertyPatchEngine?: PropertyPatchTarget;
};

/** The colour input's free picker and optional palette tab, both views of the canonical text in the hidden input. */
export class ColorInputEngine {
    private readonly options: ColorInputEngineOptions;
    private readonly root: ParentNode;
    private readonly states = new WeakMap<HTMLElement, ColorState>();
    private readonly clickListener: (domEvent: Event) => void;
    private readonly keyDownListener: (domEvent: Event) => void;
    private readonly inputListener: (domEvent: Event) => void;
    private readonly changeListener: (domEvent: Event) => void;
    private readonly observer: MutationObserver | null;

    // Waits for the click, not the press: a selection dragged out of a field is still work in the popup.
    private readonly popups = new OwnedPopups({
        show: ({ owner }) => owner.classList.add(ColorInputOpenClass),
        hide: ({ owner }) => owner.classList.remove(ColorInputOpenClass),
        sheetOnPhone: true,
        sheetSwipeHandleOnly: true
    });

    public constructor(options: ColorInputEngineOptions = {}) {
        this.options = options;
        this.root = options.root ?? document;
        this.clickListener = domEvent => this.handleClick(domEvent);
        this.keyDownListener = domEvent => this.handleKeyDown(domEvent as KeyboardEvent);
        this.inputListener = domEvent => this.handleInput(domEvent);
        this.changeListener = domEvent => this.handleFieldChange(domEvent);

        this.applyAll(this.root.querySelectorAll<HTMLElement>(`.${ColorInputClass}`));

        // A pushed value is a new colour to read: the swatch, the text and the picker all come from it.
        this.options.propertyPatchEngine?.addValueChangeHandler(change => {
            // The elements the patch landed on, not every one the id names: a package's clone of a template is patched alone.
            this.applyAll(componentParts(change.components, `.${ColorInputClass}`));
        });

        // The text format and optional parts are attributes on the root, so bound changes to them arrive as mutations.
        this.observer = observeComponents(
            this.root,
            `.${ColorInputClass}`,
            { childList: true, addedOnly: true, attributeFilter: [ColorFormatAttribute, ColorNoPaletteAttribute, ColorNoOpacityAttribute] },
            inputs => this.applyAll(inputs)
        );

        this.root.addEventListener("click", this.clickListener, true);
        this.root.addEventListener("keydown", this.keyDownListener, true);
        this.root.addEventListener("input", this.inputListener, true);
        this.root.addEventListener("change", this.changeListener, true);

        new PointerDrag<ColorDragContext>({
            root: this.root,
            resolveHandle: target => target.closest<HTMLElement>(`[${ColorSquareAttribute}], [${ColorHueAttribute}]`),
            // Read against the box, not as a delta from the press, so the colour under the pointer at the press is the first applied.
            begin: (handle, point) => {
                const input = handle.closest<HTMLElement>(`.${ColorInputClass}`);

                if (input === null || isInert(input) || isReadOnly(input))
                    return null;

                const context: ColorDragContext = {
                    input,
                    element: handle,
                    surface: handle.hasAttribute(ColorSquareAttribute) ? "square" : "hue",
                    stateBefore: this.states.get(input),
                    valueBefore: input.querySelector<HTMLInputElement>(`.${ColorInputValueInputClass}`)?.value ?? null
                };

                this.applyPoint(context, point);

                return context;
            },
            move: (context, _, point) => this.applyPoint(context, point),
            // Every position along the way was drawn; the colour the pointer let go on is the one sent, not one round trip per move.
            end: (_, context) => this.send(context.input),
            cancel: (_, context) => this.restore(context),
            takenBack: (_, context) => this.restore(context)
        });
    }

    public dispose(): void {
        this.root.removeEventListener("click", this.clickListener, true);
        this.root.removeEventListener("keydown", this.keyDownListener, true);
        this.root.removeEventListener("input", this.inputListener, true);
        this.root.removeEventListener("change", this.changeListener, true);
        this.observer?.disconnect();
    }

    private applyAll(inputs: Iterable<HTMLElement>): void {
        for (const input of inputs)
            this.applyState(input, this.readState(input));
    }

    /** The state the canonical value describes, or what the control already had if it has not changed. */
    private readState(input: HTMLElement): ColorState {
        const canonical = readValue(input);
        const existing = this.states.get(input);
        const pane = existing?.paneChosen === true ? offeredPane(input, existing.pane) : "picker";

        // A semantic role reads as nothing held; only `held` moves, so the picker keeps the coordinates it stood on.
        if (canonical.length === 0 || canonical.startsWith("@"))
            return { ...(existing ?? emptyState(pane)), pane, held: false };

        if (canonical.startsWith("#")) {
            const rgba = parseHex(canonical);

            if (rgba === null)
                return existing ?? emptyState(pane);

            const [red, green, blue, alpha] = rgba;

            // The trip through hex is lossy, so a colour the control already stands on keeps the coordinates it was picked at.
            if (existing !== undefined && existing.name === null && sameRgb(this.resolveRgb(input, existing), [red, green, blue]))
                return { ...existing, pane, opacity: alpha, held: true };

            const [hue, saturation, value] = rgbToHsv(red, green, blue);

            return { pane, hue, saturation, value, opacity: alpha, name: null, factor: 0, held: true, paneChosen: existing?.paneChosen === true };
        }

        const parts = canonical.split("/");
        const factor = Number(parts[2] ?? "0") * (parts[1] === "Shade" ? -1 : 1);
        const opacity = Number(parts[3] ?? "255");

        return { ...(existing ?? emptyState(pane)), pane, name: parts[0], factor, opacity, held: true };
    }

    /** Draws the state everywhere it shows, without writing the value back. */
    private applyState(input: HTMLElement, state: ColorState): void {
        const [red, green, blue] = this.resolveRgb(input, state);

        // A palette colour has no hue until it is resolved, and the picker tab has to open on the colour actually held.
        if (state.name !== null) {
            const [hue, saturation, value] = rgbToHsv(red, green, blue);

            state = { ...state, hue, saturation, value };
        }

        const previous = this.states.get(input);

        this.states.set(input, state);

        // On the root rather than the swatch: the swatch, the thumbs and the text across it all read the same colour.
        writeStyle(input, "--ui-color-input-color", state.held ? toRgbaCss(red, green, blue, state.opacity) : "transparent");
        writeStyle(input, "--ui-color-input-solid", toRgbaCss(red, green, blue, 255));
        writeTexts(input, state.held ? describe(input, red, green, blue, state.opacity) : "");

        this.applyPicker(input, state, red, green, blue);

        // Only on a change of name, factor or pane: a drag across the square changes none of them, and runs on every pointer move.
        if (previous === undefined || previous.name !== state.name || previous.factor !== state.factor || previous.pane !== state.pane || previous.held !== state.held) {
            this.applyPalette(input, state);
            this.applyPanes(input, state);
        }

        if (input.hasAttribute(ColorNoPaletteAttribute) && document.activeElement instanceof Element && document.activeElement.closest(`[${ColorTabAttribute}]`)?.closest(`.${ColorInputClass}`) === input)
            input.querySelector<HTMLElement>(`[${ColorHexAttribute}]`)?.focus({ preventScroll: true });
    }

    private applyPicker(input: HTMLElement, state: ColorState, red: number, green: number, blue: number): void {
        const square = input.querySelector<HTMLElement>(`[${ColorSquareAttribute}]`);
        const hue = input.querySelector<HTMLElement>(`[${ColorHueAttribute}]`);

        const [hueRed, hueGreen, hueBlue] = hsvToRgb(state.hue, 1, 1);

        writeStyle(input, "--ui-color-input-hue", toRgbaCss(hueRed, hueGreen, hueBlue, 255));

        if (square !== null) {
            const thumb = square.querySelector<HTMLElement>(`.${ColorInputSquareThumbClass}`);

            if (thumb !== null) {
                writeStyle(thumb, "left", `${state.saturation * 100}%`);
                writeStyle(thumb, "top", `${(1 - state.value) * 100}%`);
            }
        }

        if (hue !== null) {
            const thumb = hue.querySelector<HTMLElement>(`.${ColorInputHueThumbClass}`);

            if (thumb !== null)
                writeStyle(thumb, "top", `${(state.hue / 360) * 100}%`);
        }

        writeField(input, `[${ColorHexAttribute}]`, toHex(red, green, blue));
        writeField(input, `[${ColorChannelAttribute}="r"]`, String(red));
        writeField(input, `[${ColorChannelAttribute}="g"]`, String(green));
        writeField(input, `[${ColorChannelAttribute}="b"]`, String(blue));

        // How far along its track the opacity slider is filled: CSS cannot style the part left of the thumb.
        writeStyle(input, "--ui-color-input-opacity-fill", `${(state.opacity / 255) * 100}%`);
        writeSlider(input, `[${ColorOpacityAttribute}]`, state.opacity);
    }

    private applyPalette(input: HTMLElement, state: ColorState): void {
        const chips = [...input.querySelectorAll<HTMLElement>(`[${ColorNameAttribute}]`)];
        const activeName = state.held && chips.some(chip => chip.getAttribute(ColorNameAttribute) === state.name)
            ? state.name
            : chips[0]?.getAttribute(ColorNameAttribute) ?? null;

        for (const chip of chips) {
            const name = chip.getAttribute(ColorNameAttribute);
            const selected = state.held && name === state.name;

            chip.toggleAttribute(ColorNameSelectedAttribute, selected);
            writeAttribute(chip, "aria-pressed", selected ? "true" : "false");
            writeAttribute(chip, "tabindex", name === activeName ? "0" : "-1");
        }

        // The palette entry before any shade or tint: what the factor slider's track runs through.
        const chip = state.name === null ? null : input.querySelector<HTMLElement>(`[${ColorNameAttribute}="${cssAttributeValue(state.name)}"]`);
        const base = chip === null ? null : parseHex(chip.style.getPropertyValue("--ui-color-input-chip").trim());

        writeStyle(input, "--ui-color-input-base", base === null ? "transparent" : toRgbaCss(base[0], base[1], base[2], 255));
        writeSlider(input, `[${ColorFactorAttribute}]`, state.factor);
    }

    private applyPanes(input: HTMLElement, state: ColorState): void {
        for (const pane of input.querySelectorAll<HTMLElement>(`[${ColorPaneAttribute}]`))
            pane.toggleAttribute(ColorPaneSelectedAttribute, pane.getAttribute(ColorPaneAttribute) === state.pane);

        for (const tab of input.querySelectorAll<HTMLElement>(`[${ColorTabAttribute}]`)) {
            const selected = tab.getAttribute(ColorTabAttribute) === state.pane;

            tab.toggleAttribute(ColorTabSelectedAttribute, selected);
            writeAttribute(tab, "aria-selected", selected ? "true" : "false");
        }
    }

    /** The colour a state resolves to; a palette entry's shade/tint maths must match `ColorVariant`. */
    private resolveRgb(input: HTMLElement, state: ColorState): [number, number, number] {
        if (state.name === null)
            return hsvToRgb(state.hue, state.saturation, state.value);

        const chip = input.querySelector<HTMLElement>(`[${ColorNameAttribute}="${cssAttributeValue(state.name)}"]`);
        const base = chip === null ? null : parseHex(chip.style.getPropertyValue("--ui-color-input-chip").trim());

        if (base === null)
            return hsvToRgb(state.hue, state.saturation, state.value);

        return adjust([base[0], base[1], base[2]], state.factor);
    }

    private handleClick(domEvent: Event): void {
        if (!(domEvent.target instanceof Element))
            return;

        const input = domEvent.target.closest<HTMLElement>(`.${ColorInputClass}`);

        if (input === null || isInert(input))
            return;

        const toggle = domEvent.target.closest<HTMLElement>(`[${ColorToggleAttribute}]`);

        if (toggle !== null) {
            domEvent.preventDefault();
            this.toggle(input);
            return;
        }

        const tab = domEvent.target.closest<HTMLElement>(`[${ColorTabAttribute}]`);

        if (tab !== null) {
            domEvent.preventDefault();

            const pane = tab.getAttribute(ColorTabAttribute);
            const state = this.states.get(input);

            if (state !== undefined && (pane === "picker" || (pane === "palette" && !input.hasAttribute(ColorNoPaletteAttribute))))
                this.applyState(input, { ...state, pane, paneChosen: true });

            return;
        }

        const chip = domEvent.target.closest<HTMLElement>(`[${ColorNameAttribute}]`);

        if (chip !== null) {
            domEvent.preventDefault();

            if (!input.hasAttribute(ColorNoPaletteAttribute)) {
                this.commit(input, state => ({ ...state, name: chip.getAttribute(ColorNameAttribute) }));
                chip.focus({ preventScroll: true });
            }

            return;
        }

        // Anywhere on the control opens it, not just the button; inside the popup is where the picking happens.
        const popup = input.querySelector<HTMLElement>(`.${ColorInputPopupClass}`);

        if (popup === null || !domEvent.composedPath().includes(popup)) {
            domEvent.preventDefault();
            this.toggle(input);
        }
    }

    /** Walks the 8-column palette chart with arrow keys (`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`, `Home`, `End`). */
    private handleKeyDown(domEvent: KeyboardEvent): void {
        if (domEvent.altKey || domEvent.ctrlKey || domEvent.metaKey || domEvent.shiftKey)
            return;

        if (!(domEvent.target instanceof HTMLElement) || domEvent.target instanceof HTMLInputElement)
            return;

        const popup = domEvent.target.closest<HTMLElement>(`.${ColorInputPopupClass}`);

        if (popup === null)
            return;

        const input = popup.closest<HTMLElement>(`.${ColorInputClass}`);

        if (input === null || isInert(input) || isReadOnly(input) || input.hasAttribute(ColorNoPaletteAttribute))
            return;

        const state = this.states.get(input);

        if (state?.pane !== "palette")
            return;

        const chips = [...input.querySelectorAll<HTMLElement>(`[${ColorNameAttribute}]`)];

        if (chips.length === 0)
            return;

        const focusedChip = domEvent.target.closest<HTMLElement>(`[${ColorNameAttribute}]`);
        const currentIndex = focusedChip !== null
            ? chips.indexOf(focusedChip)
            : chips.findIndex(chip => chip.hasAttribute(ColorNameSelectedAttribute));

        const nextIndex = stepPaletteIndex(domEvent.key, currentIndex, chips.length);

        if (nextIndex === null)
            return;

        const nextChip = chips[nextIndex];

        if (nextChip === undefined)
            return;

        domEvent.preventDefault();
        this.commit(input, current => ({ ...current, name: nextChip.getAttribute(ColorNameAttribute) }));
        nextChip.focus({ preventScroll: true });
    }

    /** Drawn live while a slider moves, since a colour that only appears on release cannot be judged; sent on its `change`. */
    private handleInput(domEvent: Event): void {
        if (!(domEvent.target instanceof HTMLInputElement))
            return;

        const input = domEvent.target.closest<HTMLElement>(`.${ColorInputClass}`);

        if (input === null)
            return;

        if (domEvent.target.hasAttribute(ColorFactorAttribute)) {
            if (!input.hasAttribute(ColorNoPaletteAttribute))
                this.commit(input, state => ({ ...state, factor: Number(domEvent.target instanceof HTMLInputElement ? domEvent.target.value : 0) }), false);

            return;
        }

        if (domEvent.target.hasAttribute(ColorOpacityAttribute) && !input.hasAttribute(ColorNoOpacityAttribute))
            this.commit(input, state => ({ ...state, opacity: clampByte(Number(domEvent.target instanceof HTMLInputElement ? domEvent.target.value : 255)) }), false);
    }

    private handleFieldChange(domEvent: Event): void {
        if (!(domEvent.target instanceof HTMLInputElement))
            return;

        const field = domEvent.target;
        const input = field.closest<HTMLElement>(`.${ColorInputClass}`);

        if (input === null)
            return;

        // A slider let go: what its `input` events drew is sent now.
        if (field.hasAttribute(ColorFactorAttribute)) {
            if (!input.hasAttribute(ColorNoPaletteAttribute))
                this.send(input);

            return;
        }

        if (field.hasAttribute(ColorOpacityAttribute)) {
            if (!input.hasAttribute(ColorNoOpacityAttribute))
                this.send(input);

            return;
        }

        if (field.hasAttribute(ColorHexAttribute)) {
            const rgba = parseHex(field.value, !input.hasAttribute(ColorNoOpacityAttribute));

            if (rgba === null) {
                const state = this.states.get(input);

                if (state !== undefined) {
                    const [red, green, blue] = this.resolveRgb(input, state);

                    field.value = toHex(red, green, blue);
                }

                this.applyAll([input]);
                return;
            }

            const [hue, saturation, value] = rgbToHsv(rgba[0], rgba[1], rgba[2]);

            this.commit(input, state => ({ ...state, hue, saturation, value, opacity: rgba[3], name: null }));
            return;
        }

        const channel = field.getAttribute(ColorChannelAttribute);

        if (channel === null)
            return;

        const state = this.states.get(input);

        if (state === undefined)
            return;

        const [red, green, blue] = this.resolveRgb(input, state);
        const channels: Record<string, number> = { r: red, g: green, b: blue };

        channels[channel] = clampByte(Number(field.value));

        const [hue, saturation, value] = rgbToHsv(channels["r"], channels["g"], channels["b"]);

        this.commit(input, current => ({ ...current, hue, saturation, value, name: null }));
    }

    /** The square and the hue bar are read against their own box, at whatever the pointer's position is now. */
    private applyPoint(context: ColorDragContext, point: { readonly x: number; readonly y: number }): void {
        const { input, element, surface } = context;
        const rect = element.getBoundingClientRect();

        if (surface === "hue") {
            const ratio = clampRatio((point.y - rect.top) / rect.height);

            this.commit(input, state => ({ ...state, hue: ratio * 360, name: null }), false);
            return;
        }

        const saturation = clampRatio((point.x - rect.left) / rect.width);
        const value = 1 - clampRatio((point.y - rect.top) / rect.height);

        this.commit(input, state => ({ ...state, saturation, value, name: null }), false);
    }

    /** Puts back the colour the drag began on, drawn and in the hidden input, and sends nothing: the value never changed. */
    private restore(context: ColorDragContext): void {
        if (context.stateBefore !== undefined)
            this.applyState(context.input, context.stateBefore);

        const valueInput = context.input.querySelector<HTMLInputElement>(`.${ColorInputValueInputClass}`);

        if (valueInput !== null && context.valueBefore !== null)
            valueInput.value = context.valueBefore;
    }

    /** Draws the new state and writes it into the hidden input, raising its two-way change unless a gesture is still moving. */
    private commit(input: HTMLElement, next: (state: ColorState) => ColorState, send = true): void {
        const state = this.states.get(input);

        if (state === undefined || isInert(input) || isReadOnly(input))
            return;

        const nextState = next(state);
        // Picking is what makes a control that held nothing hold something, so the flag is set once here.
        const updated: ColorState = {
            ...nextState,
            opacity: input.hasAttribute(ColorNoOpacityAttribute) ? 255 : nextState.opacity,
            held: true
        };

        this.applyState(input, updated);

        const valueInput = input.querySelector<HTMLInputElement>(`.${ColorInputValueInputClass}`);

        if (valueInput === null)
            return;

        // Written while a gesture still moves too, so a re-read meanwhile (a patched format) reads the colour on screen.
        valueInput.value = toCanonical(updated, this.resolveRgb(input, updated));

        if (send)
            this.send(input);
    }

    /** Sends what the hidden input holds through its two-way change. */
    private send(input: HTMLElement): void {
        if (isReadOnly(input))
            return;

        input.querySelector<HTMLInputElement>(`.${ColorInputValueInputClass}`)?.dispatchEvent(new Event("change", { bubbles: true }));
    }

    private toggle(input: HTMLElement | null): void {
        if (input === null)
            return;

        if (this.popups.isOpen(input)) {
            this.popups.close(input);
            return;
        }

        const popup = input.querySelector<HTMLElement>(`.${ColorInputPopupClass}`);

        if (popup === null)
            return;

        const anchor = input.querySelector<HTMLElement>(`.${ColorInputRowClass}`);
        const toggle = anchor?.querySelector<HTMLElement>(`[${ColorToggleAttribute}]`) ?? null;
        const initialFocus = input.hasAttribute(ColorNoPaletteAttribute)
            ? popup.querySelector<HTMLElement>(`[${ColorHexAttribute}]`)
            : popup.querySelector<HTMLElement>(`[${ColorTabSelectedAttribute}]`);

        this.popups.open({
            owner: input,
            popup,
            anchor: anchor ?? input,
            placement: { placement: "bottom-start" },
            openers: toggle === null ? [] : [toggle],
            // The toggle carries the field's caption.
            namedBy: toggle,
            focus: initialFocus ?? true
        });
    }
}

// Both panes are always in the DOM; the free picker is always offered, and the palette hands over to it when turned off.
function offeredPane(input: HTMLElement, preferred: "picker" | "palette"): "picker" | "palette" {
    return preferred === "palette" && !input.hasAttribute(ColorNoPaletteAttribute) ? "palette" : "picker";
}

function stepPaletteIndex(key: string, currentIndex: number, count: number): number | null {
    if (currentIndex < 0) {
        switch (key) {
            case "ArrowRight":
            case "ArrowDown":
            case "Home":
                return 0;
            case "ArrowLeft":
            case "ArrowUp":
            case "End":
                return count - 1;
            default:
                return null;
        }
    }

    const column = currentIndex % PaletteColumns;

    switch (key) {
        case "ArrowLeft":
            return currentIndex > 0 ? currentIndex - 1 : null;
        case "ArrowRight":
            return currentIndex + 1 < count ? currentIndex + 1 : null;
        case "ArrowUp":
            return currentIndex >= PaletteColumns ? currentIndex - PaletteColumns : null;
        case "ArrowDown":
            return currentIndex + PaletteColumns < count ? currentIndex + PaletteColumns : null;
        case "Home":
            return currentIndex - column;
        case "End":
            return Math.min(count - 1, currentIndex + (PaletteColumns - 1 - column));
        default:
            return null;
    }
}

function emptyState(pane: "picker" | "palette"): ColorState {
    return { pane, hue: 0, saturation: 1, value: 1, opacity: 255, name: null, factor: 0, held: false, paneChosen: false };
}

function sameRgb(left: readonly number[], right: readonly number[]): boolean {
    return left[0] === right[0] && left[1] === right[1] && left[2] === right[2];
}

function readValue(input: HTMLElement): string {
    return input.querySelector<HTMLInputElement>(`.${ColorInputValueInputClass}`)?.value.trim() ?? "";
}

/** The canonical text the server reads back: a palette colour keeps its name, a picked one travels as hex. */
function toCanonical(state: ColorState, rgb: [number, number, number]): string {
    if (state.name !== null) {
        const adjustment = state.factor === 0 ? "None" : (state.factor < 0 ? "Shade" : "Tint");

        return `${state.name}/${adjustment}/${Math.abs(state.factor)}/${state.opacity}`;
    }

    const hex = toHex(rgb[0], rgb[1], rgb[2]);

    return state.opacity === 255 ? hex : `${hex}${toHexByte(state.opacity)}`;
}

function describe(input: HTMLElement, red: number, green: number, blue: number, opacity: number): string {
    if (input.getAttribute(ColorFormatAttribute) === "rgb") {
        return opacity === 255
            ? `rgb(${red}, ${green}, ${blue})`
            : `rgba(${red}, ${green}, ${blue}, ${(opacity / 255).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")})`;
    }

    const hex = toHex(red, green, blue);

    return opacity === 255 ? hex : `${hex}${toHexByte(opacity)}`;
}

/** Written only when it differs: an unconditional `textContent` write is a mutation that wakes this engine's own observer. */
function writeTexts(input: HTMLElement, value: string): void {
    for (const element of input.querySelectorAll<HTMLElement>(`.${ColorInputTextClass}`)) {
        if (element.textContent !== value)
            element.textContent = value;
    }
}

function writeStyle(element: HTMLElement | null, property: string, value: string): void {
    if (element !== null && element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
}

function writeField(input: HTMLElement, selector: string, value: string): void {
    const field = input.querySelector<HTMLInputElement>(selector);

    // Not while it is being typed into: rewriting the field under the caret makes a hex impossible to type.
    if (field !== null && field !== document.activeElement && field.value !== value)
        field.value = value;
}

// Every match, not the first: each pane draws its own opacity slider.
function writeSlider(input: HTMLElement, selector: string, value: number): void {
    const text = String(value);

    for (const slider of input.querySelectorAll<HTMLInputElement>(selector)) {
        if (slider !== document.activeElement && slider.value !== text)
            slider.value = text;

        const readout = slider.nextElementSibling;

        if (readout !== null && readout.textContent !== text)
            readout.textContent = text;
    }
}

/** Shade and tint, exactly as `ColorVariant.ToColor` computes them. */
function adjust(rgb: [number, number, number], factor: number): [number, number, number] {
    if (factor === 0)
        return rgb;

    const normalized = Math.abs(factor) / 10;

    return factor < 0
        ? [clampByte(rgb[0] * (1 - normalized)), clampByte(rgb[1] * (1 - normalized)), clampByte(rgb[2] * (1 - normalized))]
        : [
            clampByte(rgb[0] + ((255 - rgb[0]) * normalized)),
            clampByte(rgb[1] + ((255 - rgb[1]) * normalized)),
            clampByte(rgb[2] + ((255 - rgb[2]) * normalized))
        ];
}

function parseHex(text: string, allowAlpha = true): [number, number, number, number] | null {
    const digits = text.trim().replace(/^#/, "");

    if (!/^[0-9a-fA-F]+$/.test(digits))
        return null;

    if (digits.length === 3) {
        return [
            parseInt(digits[0] + digits[0], 16),
            parseInt(digits[1] + digits[1], 16),
            parseInt(digits[2] + digits[2], 16),
            255
        ];
    }

    if (digits.length !== 6 && (!allowAlpha || digits.length !== 8))
        return null;

    return [
        parseInt(digits.slice(0, 2), 16),
        parseInt(digits.slice(2, 4), 16),
        parseInt(digits.slice(4, 6), 16),
        digits.length === 8 ? parseInt(digits.slice(6, 8), 16) : 255
    ];
}

function toHex(red: number, green: number, blue: number): string {
    return `#${toHexByte(red)}${toHexByte(green)}${toHexByte(blue)}`;
}

function toRgbaCss(red: number, green: number, blue: number, opacity: number): string {
    return `rgba(${red}, ${green}, ${blue}, ${(opacity / 255).toFixed(3)})`;
}

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
    const r = red / 255;
    const g = green / 255;
    const b = blue / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;

    let hue = 0;

    if (delta !== 0) {
        if (max === r)
            hue = ((g - b) / delta) % 6;
        else if (max === g)
            hue = ((b - r) / delta) + 2;
        else
            hue = ((r - g) / delta) + 4;

        hue *= 60;

        if (hue < 0)
            hue += 360;
    }

    return [hue, max === 0 ? 0 : delta / max, max];
}

function hsvToRgb(hue: number, saturation: number, value: number): [number, number, number] {
    const chroma = value * saturation;
    const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
    const match = value - chroma;

    const [r, g, b] = hue < 60 ? [chroma, secondary, 0]
        : hue < 120 ? [secondary, chroma, 0]
            : hue < 180 ? [0, chroma, secondary]
                : hue < 240 ? [0, secondary, chroma]
                    : hue < 300 ? [secondary, 0, chroma]
                        : [chroma, 0, secondary];

    return [clampByte((r + match) * 255), clampByte((g + match) * 255), clampByte((b + match) * 255)];
}

function clampRatio(value: number): number {
    return Math.min(1, Math.max(0, value));
}
