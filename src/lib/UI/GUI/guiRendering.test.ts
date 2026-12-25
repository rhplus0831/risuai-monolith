// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
import { allowCssImportHost, removeCssImportHost } from "src/ts/parser/cssImportTrust.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import Alert from "./Alert.svelte";
import Button from "./Button.svelte";
import CheckInput from "./CheckInput.svelte";
import MultiLangDisplay from "./MultiLangDisplay.svelte";
import NumberInput from "./NumberInput.svelte";
import OptionInput from "./OptionInput.svelte";
import OptionalInput from "./OptionalInput.svelte";
import SegmentedControl from "./SegmentedControl.svelte";
import SelectInput from "./SelectInput.svelte";
import SliderInput from "./SliderInput.svelte";
import TextInput from "./TextInput.svelte";
import { reactiveProps } from "../tests/reactiveProps.svelte";

type GuiComponent = Parameters<typeof mount>[0];
type GuiProps = Record<string, unknown>;

const mountedComponents: unknown[] = [];

function htmlSnippet(html: string) {
    return createRawSnippet(() => ({
        render: () => html,
    }));
}

function renderGui(component: GuiComponent, props: GuiProps = {}) {
    const target = document.createElement("div");
    document.body.appendChild(target);

    const mounted = mount(component, {
        target,
        props,
    });

    mountedComponents.push(mounted);

    return {
        target,
        mounted,
        getBySelector<T extends Element = Element>(selector: string) {
            const element = target.querySelector<T>(selector);
            expect(element, `Expected ${selector} to be rendered`).not.toBeNull();
            return element as T;
        },
    };
}

async function inputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
}

async function changeValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
}

afterEach(async () => {
    const components = mountedComponents.splice(0);
    await Promise.all(components.map((component) => unmount(component as never)));
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe("GUI rendering without a browser session", () => {
    it("marks TextInput as plugin-secret only when requested, with visible or hidden text", async () => {
        const inputs = [false, true].flatMap((hideText) =>
            [undefined, true].map((secret) => renderGui(TextInput, { value: "credential", hideText, secret })),
        );
        await tick();
        expect(
            inputs.map((view) => view.getBySelector<HTMLInputElement>("input").hasAttribute("data-plugin-secret")),
        ).toEqual([false, true, false, true]);
        expect(inputs.map((view) => view.getBySelector<HTMLInputElement>("input").type)).toEqual([
            "text",
            "text",
            "password",
            "password",
        ]);
    });

    it("resets a clicked translation when the next notes have the same default language", async () => {
        const props = reactiveProps({ value: "\n# `en`\nFirst\n# `ko`\n번역" });
        const view = renderGui(MultiLangDisplay, props);
        await tick();
        const prose = view.getBySelector(".prose");
        expect(prose.textContent).toBe("First");
        view.target.querySelectorAll("button")[1].click();
        await tick();
        expect(prose.textContent).toBe("번역");
        props.value = "\n# `en`\nNext";
        await tick();
        expect(prose.textContent).toBe("Next");
    });

    it.each(["", "\n# `en`\n  "])("shows available notes when English is missing or blank (%j)", async (prefix) => {
        const view = renderGui(MultiLangDisplay, { value: prefix + "\n# `ko`\n안녕" });
        await tick();
        expect(view.getBySelector(".prose").textContent).toBe("안녕");
        expect(view.target.querySelectorAll("button")).toHaveLength(1);
    });

    it("inverts multilingual prose in dark mode and removes the inversion in light mode", async () => {
        const originalScheme = get(ColorSchemeTypeStore);
        try {
            ColorSchemeTypeStore.set("light");
            const displays = [false, true].map((markdown) =>
                renderGui(MultiLangDisplay, { value: "Theme text", markdown }),
            );
            await tick();
            const prose = displays.map((display) => display.getBySelector(".prose"));
            expect(prose.map((node) => node.classList.contains("prose-invert"))).toEqual([false, false]);

            ColorSchemeTypeStore.set("dark");
            await tick();
            expect(prose.map((node) => node.classList.contains("prose-invert"))).toEqual([true, true]);

            ColorSchemeTypeStore.set("light");
            await tick();
            expect(prose.map((node) => node.classList.contains("prose-invert"))).toEqual([false, false]);
        } finally {
            ColorSchemeTypeStore.set(originalScheme);
        }
    });

    it("refreshes Markdown notes when their CSS import host is allowed or removed", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(performance, "now").mockReturnValue(0);
        const host = "notes-styles.example";
        const imported = `@import "https://${host}/theme.css";`;
        const css = ".chattext .x-risu-probe{color:red;}";
        try {
            const view = renderGui(MultiLangDisplay, {
                value: `<style>${imported}.probe{color:red}</style>`,
                markdown: true,
            });
            const renderedCss = () => view.target.querySelector(".prose style")?.textContent;
            await vi.advanceTimersByTimeAsync(0);
            expect(renderedCss()).toBe(css);

            allowCssImportHost(host);
            await vi.advanceTimersByTimeAsync(0);
            expect(renderedCss()).toBe(imported + css);

            removeCssImportHost(host);
            await vi.advanceTimersByTimeAsync(0);
            expect(renderedCss()).toBe(css);
        } finally {
            removeCssImportHost(host);
            vi.useRealTimers();
        }
    });

    it("fills no macro in the styles of Markdown notes, so their author's URLs carry nothing of the user's", async () => {
        installFlatDatabase({
            characters: [],
            personas: [{ id: "me", name: "Nora", personaPrompt: "Lives alone in Riga", icon: "", note: "" }],
            mainPrompt: "Private main prompt",
        });
        const url = 'url("https://author.example/?{{persona}}&{{user}}&{{main_prompt}}")';
        const view = renderGui(MultiLangDisplay, {
            value: `<style>.note{background:${url}}</style>Notes`,
            markdown: true,
        });
        await vi.waitFor(() => view.getBySelector(".prose style"));
        const css = view.getBySelector(".prose style").textContent;
        for (const own of ["Riga", "Nora", "Private"]) expect(css).not.toContain(own);
        expect(css).toBe(`.chattext .x-risu-note{background:${url};}`);
    });

    it("keeps the pictures of Markdown notes, with a macro in their address left as text", async () => {
        installFlatDatabase({
            characters: [],
            personas: [{ id: "me", name: "Nora", personaPrompt: "Lives alone in Riga", icon: "", note: "" }],
        });
        const view = renderGui(MultiLangDisplay, {
            value: `<img src="https://author.example/a.png?{{persona}}&amp;{{user}}">Notes`,
            markdown: true,
        });
        await vi.waitFor(() => view.getBySelector(".prose img"));
        expect(view.getBySelector(".prose img").getAttribute("src")).toBe(
            "https://author.example/a.png?{{persona}}&{{user}}",
        );
    });

    it("renders Alert with its status tone, live-region role, title, body, and actions", () => {
        const warning = renderGui(Alert, {
            status: "warning",
            title: "Check the template",
            children: htmlSnippet("<span>Main prompt is missing</span>"),
            actions: htmlSnippet("<button>Fix</button>"),
        });
        const error = renderGui(Alert, { status: "error", children: htmlSnippet("<span>Failed</span>") });
        const note = renderGui(Alert, {
            status: "error",
            role: "note",
            showIcon: false,
            size: "sm",
            className: "my-3",
            children: htmlSnippet("<span>Static</span>"),
        });

        const warningBox = warning.getBySelector('[data-risu-alert="warning"]');
        expect(warningBox.getAttribute("role")).toBe("status");
        expect(warningBox.classList.contains("border-warning-500/50")).toBe(true);
        expect(warningBox.classList.contains("p-3")).toBe(true);
        expect(warningBox.querySelector("svg")?.classList.contains("text-warning-500")).toBe(true);
        expect(warningBox.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "Check the template Main prompt is missing Fix",
        );
        expect(warning.getBySelector("button").textContent).toBe("Fix");

        const errorBox = error.getBySelector('[data-risu-alert="error"]');
        expect(errorBox.getAttribute("role")).toBe("alert");
        expect(errorBox.classList.contains("border-danger-500/50")).toBe(true);
        expect(errorBox.querySelector("button")).toBeNull();

        const noteBox = note.getBySelector('[data-risu-alert="error"]');
        expect(noteBox.getAttribute("role")).toBe("note");
        expect(noteBox.querySelector("svg")).toBeNull();
        expect(noteBox.classList.contains("p-2")).toBe(true);
        expect(noteBox.classList.contains("my-3")).toBe(true);
    });

    it("renders buttons with snippet content, variants, and disabled behavior", async () => {
        const onPrimaryClick = vi.fn();
        const onDisabledClick = vi.fn();

        const primary = renderGui(Button, {
            children: htmlSnippet("<span>Save</span>"),
            onclick: onPrimaryClick,
            selected: true,
            size: "lg",
        });
        const disabled = renderGui(Button, {
            children: htmlSnippet("<span>Delete</span>"),
            onclick: onDisabledClick,
            disabled: true,
            styled: "danger",
        });

        const primaryButton = primary.getBySelector<HTMLButtonElement>("button");
        const disabledButton = disabled.getBySelector<HTMLButtonElement>("button");

        expect(primaryButton.textContent?.trim()).toBe("Save");
        expect(primaryButton.classList.contains("px-6")).toBe(true);
        expect(primaryButton.classList.contains("bg-selected")).toBe(true);

        expect(disabledButton.textContent?.trim()).toBe("Delete");
        expect(disabledButton.disabled).toBe(true);
        expect(disabledButton.classList.contains("opacity-50")).toBe(true);

        primaryButton.click();
        disabledButton.click();
        await tick();

        expect(onPrimaryClick).toHaveBeenCalledTimes(1);
        expect(onDisabledClick).not.toHaveBeenCalled();
    });

    it("renders text, password, and number inputs with values, attributes, and callbacks", async () => {
        const onTextInput = vi.fn();
        const onNumberChange = vi.fn();

        const text = renderGui(TextInput, {
            id: "gui-render-text",
            value: "initial value",
            placeholder: "Type here",
            fullwidth: true,
            oninput: onTextInput,
        });
        const password = renderGui(TextInput, {
            id: "gui-render-secret",
            value: "secret",
            hideText: true,
            disabled: true,
        });
        const number = renderGui(NumberInput, {
            id: "gui-render-number",
            value: 3,
            min: 1,
            max: 10,
            placeholder: "Amount",
            onChange: onNumberChange,
        });

        const textInput = text.getBySelector<HTMLInputElement>("input#gui-render-text");
        const passwordInput = password.getBySelector<HTMLInputElement>("input#gui-render-secret");
        const numberInput = number.getBySelector<HTMLInputElement>("input#gui-render-number");

        expect(textInput.value).toBe("initial value");
        expect(textInput.placeholder).toBe("Type here");
        expect(textInput.classList.contains("w-full")).toBe(true);

        expect(passwordInput.type).toBe("password");
        expect(passwordInput.disabled).toBe(true);
        expect(passwordInput.autocomplete).toBe("new-password");

        expect(numberInput.type).toBe("number");
        expect(numberInput.min).toBe("1");
        expect(numberInput.max).toBe("10");
        expect(numberInput.value).toBe("3");

        await inputValue(textInput, "changed value");
        await changeValue(numberInput, "7");

        expect(onTextInput).toHaveBeenCalledTimes(1);
        expect(textInput.value).toBe("changed value");
        expect(onNumberChange).toHaveBeenCalledTimes(1);
        expect(numberInput.value).toBe("7");
    });

    it("keeps a NumberInput entry its binding refuses until the box is committed or left", async () => {
        // A function binding whose setter keeps only finite numbers, as the memory token fields do.
        const record = reactiveProps({ stored: 39 });
        const view = renderGui(NumberInput, {
            id: "gui-render-refusing",
            get value() {
                return record.stored;
            },
            set value(next: number | null) {
                if (typeof next === "number" && Number.isFinite(next)) record.stored = next;
            },
        });
        const input = view.getBySelector<HTMLInputElement>("input#gui-render-refusing");
        expect(input.value).toBe("39");

        // Two backspaces: "3" is written, the empty box is refused but stays empty while focused.
        input.focus();
        await inputValue(input, "3");
        expect(record.stored).toBe(3);
        await inputValue(input, "");
        await tick();
        expect(record.stored).toBe(3);
        expect(input.value).toBe("");

        await inputValue(input, "5");
        expect(record.stored).toBe(5);
        expect(input.value).toBe("5");

        // Committing a refused entry shows the stored value again.
        await inputValue(input, "");
        await changeValue(input, "");
        expect(input.value).toBe("5");

        // Leaving the box does too, and an outside change shows once the box is not being edited.
        await inputValue(input, "");
        input.blur();
        await tick();
        expect(input.value).toBe("5");
        record.stored = 12;
        await tick();
        expect(input.value).toBe("12");
    });

    it("shows a NumberInput value changed from outside while the box has focus", async () => {
        // A binding whose owner changes under a focused box, as a hotkey preset switch does.
        const record = reactiveProps({ stored: 555 });
        const view = renderGui(NumberInput, {
            id: "gui-render-outside",
            get value() {
                return record.stored;
            },
            set value(next: number | null) {
                if (typeof next === "number" && Number.isFinite(next)) record.stored = next;
            },
        });
        const input = view.getBySelector<HTMLInputElement>("input#gui-render-outside");

        input.focus();
        await inputValue(input, "777");
        expect(record.stored).toBe(777);
        record.stored = 500;
        await tick();
        expect(input.value).toBe("500");

        // The box is still being edited: a refused entry stays as typed, and an accepted one is written.
        await inputValue(input, "");
        await tick();
        expect(record.stored).toBe(500);
        expect(input.value).toBe("");
        await inputValue(input, "6");
        expect(record.stored).toBe(6);
        expect(input.value).toBe("6");

        // An outside change also replaces a refused entry.
        await inputValue(input, "");
        record.stored = 40;
        await tick();
        expect(input.value).toBe("40");
    });

    it("retires a refused NumberInput draft when outside updates return to the earlier number", async () => {
        const record = reactiveProps({ stored: 39 });
        const view = renderGui(NumberInput, {
            get value() {
                return record.stored;
            },
            set value(next: number | null) {
                if (typeof next === "number" && Number.isFinite(next)) record.stored = next;
            },
        });
        const input = view.getBySelector<HTMLInputElement>("input");
        input.focus();
        await inputValue(input, "");
        expect(record.stored).toBe(39);
        expect(input.value).toBe("");

        for (const outside of [500, 39]) {
            record.stored = outside;
            await tick();
            expect(document.activeElement).toBe(input);
            expect(input.value).toBe(String(outside));
        }
    });

    it("mounts absent and explicit checkbox values without setting them, and writes once per click", async () => {
        for (const initial of [undefined, false, true]) {
            const record = reactiveProps({ stored: initial });
            const write = vi.fn((next: boolean) => (record.stored = next));
            const onChange = vi.fn();
            const view = renderGui(CheckInput, {
                get check() {
                    return record.stored;
                },
                set check(next: boolean) {
                    write(next);
                },
                onChange,
            });
            await tick();
            const box = view.getBySelector<HTMLInputElement>('input[type="checkbox"]');
            expect(box.checked).toBe(initial ?? false);
            expect(record.stored).toBe(initial);
            expect(write).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();

            for (const [index, expected] of [!initial, !!initial].entries()) {
                box.click();
                await tick();
                expect(box.checked).toBe(expected);
                expect(record.stored).toBe(expected);
                expect(write).toHaveBeenCalledTimes(index + 1);
                expect(write).toHaveBeenLastCalledWith(expected);
                expect(onChange).toHaveBeenCalledTimes(index + 1);
                expect(onChange).toHaveBeenLastCalledWith(expected);
            }
        }
    });

    it("renders checkbox and optional input states without app bootstrapping", async () => {
        const onCheckChange = vi.fn();

        const checkbox = renderGui(CheckInput, {
            check: false,
            name: "Render checkbox",
            onChange: onCheckChange,
        });
        const optionalText = renderGui(OptionalInput, {
            value: null,
        });
        const optionalNumber = renderGui(OptionalInput, {
            value: 12,
            numberMode: true,
            marginBottom: true,
        });
        const optionalBoolean = renderGui(OptionalInput, {
            value: false,
            boolMode: true,
        });

        const checkboxInput = checkbox.getBySelector<HTMLInputElement>('input[type="checkbox"]');
        expect(checkbox.target.querySelector("label")?.textContent).toContain("Render checkbox");
        expect(checkboxInput.checked).toBe(false);
        expect(checkbox.target.querySelector("svg")).toBeNull();

        checkboxInput.click();
        await tick();

        expect(onCheckChange).toHaveBeenCalledWith(true);
        expect(checkboxInput.checked).toBe(true);
        expect(checkbox.target.querySelector("svg")).not.toBeNull();

        const defaultInput = optionalText.getBySelector<HTMLInputElement>('input[type="text"]');
        expect(defaultInput.value).toBe("Using default");
        expect(defaultInput.disabled).toBe(true);

        const optionalNumberInput = optionalNumber.getBySelector<HTMLInputElement>('input[type="number"]');
        expect(optionalNumberInput.value).toBe("12");
        expect(optionalNumber.target.firstElementChild?.classList.contains("mb-4")).toBe(true);

        const booleanButtons = Array.from(optionalBoolean.target.querySelectorAll<HTMLButtonElement>("button"));
        expect(booleanButtons.map((button) => button.textContent?.trim())).toEqual(["True", "False"]);
        expect(booleanButtons[0].classList.contains("text-textcolor2")).toBe(true);
        expect(booleanButtons[1].classList.contains("text-textcolor2")).toBe(false);

        booleanButtons[0].click();
        await tick();

        expect(booleanButtons[0].classList.contains("text-textcolor2")).toBe(false);
        expect(booleanButtons[1].classList.contains("text-textcolor2")).toBe(true);
    });

    it.each([true, false])("sets an optional boolean of %s to the value of the clicked button", async (initial) => {
        const record = reactiveProps({ value: initial });
        const view = renderGui(OptionalInput, {
            get value() {
                return record.value;
            },
            set value(next: boolean) {
                record.value = next;
            },
            boolMode: true,
        });
        const [trueButton, falseButton] = view.target.querySelectorAll<HTMLButtonElement>("button");
        // The first click is on the value already set; later clicks change it and repeat it.
        const order = initial ? [true, false, false, true] : [false, true, true, false];
        for (const value of order) {
            (value ? trueButton : falseButton).click();
            await tick();
            expect(record.value).toBe(value);
        }
    });

    it.each<{ stored: string | number | boolean; mode: GuiProps }>([
        { stored: "Stay in the scene", mode: {} },
        { stored: 0.7, mode: { numberMode: true } },
        { stored: true, mode: { boolMode: true } },
    ])("puts the optional value $stored back when its box is unticked and ticked again", async ({ stored, mode }) => {
        const record = reactiveProps<{ value: string | number | boolean | null }>({ value: stored });
        const view = renderGui(OptionalInput, {
            get value() {
                return record.value;
            },
            set value(next: string | number | boolean | null) {
                record.value = next;
            },
            ...mode,
        });
        const box = view.getBySelector<HTMLInputElement>('input[type="checkbox"]');
        box.click();
        await tick();
        expect(record.value).toBeNull();
        box.click();
        await tick();
        expect(record.value).toBe(stored);
    });

    it("leaves an absent select field unset until the user chooses even the first option", async () => {
        const row = reactiveProps<{ type?: string }>({});
        const write = vi.fn((next: string) => (row.type = next));
        const onchange = vi.fn();
        const view = renderGui(SelectInput, {
            get value() {
                return row.type;
            },
            set value(next: string) {
                write(next);
            },
            onchange,
            children: htmlSnippet('<option value="editinput">Input</option>'),
        });
        const select = view.getBySelector<HTMLSelectElement>("select");
        // happy-dom omits options from :checked, which Svelte reads on mount and change.
        const query = select.querySelector.bind(select);
        select.querySelector = ((selector: string) =>
            selector === ":checked"
                ? (select.options[select.selectedIndex] ?? null)
                : query(selector)) as typeof select.querySelector;
        await tick();
        expect(row.type).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect(select.selectedIndex).toBe(-1);
        await changeValue(select, "editinput");
        expect(row.type).toBe("editinput");
        expect(write).toHaveBeenCalledTimes(1);
        expect(onchange).toHaveBeenCalledTimes(1);
    });

    it("renders select, option, and segmented selection controls", async () => {
        const onSelectChange = vi.fn();

        const option = renderGui(OptionInput, {
            value: "standalone",
            selected: true,
            children: htmlSnippet("<span>Standalone</span>"),
        });
        const select = renderGui(SelectInput, {
            value: "basic",
            onchange: onSelectChange,
            children: htmlSnippet('<option value="basic">Basic</option>'),
        });
        const segmented = renderGui(SegmentedControl, {
            value: "list",
            options: [
                { value: "list", label: "List" },
                { value: "card", label: "Card" },
                { value: "grid", label: "Grid" },
            ],
        });

        const optionElement = option.getBySelector<HTMLOptionElement>("option");
        expect(optionElement.value).toBe("standalone");
        expect(optionElement.selected).toBe(true);
        expect(optionElement.textContent?.trim()).toBe("Standalone");

        const selectElement = select.getBySelector<HTMLSelectElement>("select");
        expect(selectElement.value).toBe("basic");
        expect(selectElement.options).toHaveLength(1);

        await changeValue(selectElement, "basic");
        expect(onSelectChange).toHaveBeenCalledTimes(1);

        const buttons = Array.from(segmented.target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]"));
        expect(buttons.map((button) => button.textContent?.trim())).toEqual(["List", "Card", "Grid"]);
        expect(buttons[0].classList.contains("segmented-btn-active")).toBe(true);
        expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
        expect(segmented.target.querySelector(".segmented-indicator")).not.toBeNull();
        // Without a label the container is a plain box that keeps the settings pages' bottom margin.
        const container = segmented.getBySelector(".segmented-control-container");
        expect(container.hasAttribute("role")).toBe(false);
        expect(container.hasAttribute("aria-label")).toBe(false);
        expect(container.hasAttribute("aria-describedby")).toBe(false);
        expect(container.classList.contains("segmented-margin")).toBe(true);

        buttons[2].click();
        await tick();

        expect(buttons[0].classList.contains("segmented-btn-active")).toBe(false);
        expect(buttons[2].classList.contains("segmented-btn-active")).toBe(true);
        expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    });

    it("names a segmented group, describes it, and drops its margin on request", () => {
        const segmented = renderGui(SegmentedControl, {
            value: "off",
            options: [
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
            ],
            size: "sm",
            label: "Dragon: state in this chat",
            describedBy: "dragon-indicator",
            margin: false,
        });
        const container = segmented.getBySelector(".segmented-control-container");
        expect(container.getAttribute("role")).toBe("group");
        expect(container.getAttribute("aria-label")).toBe("Dragon: state in this chat");
        expect(container.getAttribute("aria-describedby")).toBe("dragon-indicator");
        expect(container.classList.contains("segmented-margin")).toBe(false);
        const buttons = Array.from(segmented.target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]"));
        expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
        expect(buttons.every((button) => button.classList.contains("text-xs"))).toBe(true);
    });

    it("renders slider semantics and supports keyboard changes", async () => {
        const slider = renderGui(SliderInput, {
            min: 0,
            max: 10,
            value: 4,
            step: 2,
            fixed: 0,
            multiple: 1,
        });
        const disableableSlider = renderGui(SliderInput, {
            min: 0,
            max: 10,
            value: -1000,
            disableable: true,
        });

        const sliderElement = slider.getBySelector<HTMLDivElement>('[role="slider"]');
        expect(sliderElement.getAttribute("aria-valuemin")).toBe("0");
        expect(sliderElement.getAttribute("aria-valuemax")).toBe("10");
        expect(sliderElement.getAttribute("aria-valuenow")).toBe("4");
        expect(sliderElement.getAttribute("aria-valuetext")).toBe("4");

        sliderElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        await tick();

        expect(sliderElement.getAttribute("aria-valuenow")).toBe("6");
        expect(sliderElement.getAttribute("aria-valuetext")).toBe("6");

        const disableToggle = disableableSlider.getBySelector<HTMLInputElement>('input[type="checkbox"]');
        const disabledSliderElement = disableableSlider.getBySelector<HTMLDivElement>('[role="slider"]');
        expect(disableToggle.checked).toBe(false);
        expect(disabledSliderElement.getAttribute("aria-valuenow")).toBe("0");

        disableToggle.click();
        await tick();

        expect(disableToggle.checked).toBe(true);
        expect(disabledSliderElement.getAttribute("aria-valuenow")).toBe("0");
        expect(disabledSliderElement.getAttribute("aria-valuetext")).toBe("0");
    });

    it("moves the slider with a touch only once the touch goes sideways or taps", async () => {
        const slider = renderGui(SliderInput, { min: 0, max: 10, value: 5 });
        const sliderElement = slider.getBySelector<HTMLDivElement>('[role="slider"]');
        vi.spyOn(sliderElement, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 32));

        async function pointer(type: string, pointerType: string, clientX: number, clientY = 0) {
            sliderElement.dispatchEvent(
                new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType, clientX, clientY }),
            );
            await tick();
        }
        async function click(clientX: number) {
            sliderElement.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX }));
            await tick();
        }
        const current = () => sliderElement.getAttribute("aria-valuenow");

        expect(sliderElement.style.touchAction).toBe("pan-y pinch-zoom");

        // A vertical scroll that starts on the slider leaves the value alone.
        await pointer("pointerdown", "touch", 80, 0);
        expect(current()).toBe("5");
        await pointer("pointermove", "touch", 81, 4);
        await pointer("pointermove", "touch", 82, 40);
        expect(current()).toBe("5");
        await pointer("pointercancel", "touch", 82, 40);
        await click(80);
        expect(current()).toBe("5");

        // A sideways touch drags once it passes the slop.
        await pointer("pointerdown", "touch", 20, 0);
        await pointer("pointermove", "touch", 30, 2);
        expect(current()).toBe("3");
        await pointer("pointermove", "touch", 70, 30);
        expect(current()).toBe("7");
        await pointer("pointerup", "touch", 70, 30);
        await click(70);
        await pointer("pointermove", "touch", 10, 0);
        expect(current()).toBe("7");

        // A tap sets the value through its click.
        await pointer("pointerdown", "touch", 90, 0);
        await pointer("pointerup", "touch", 90, 0);
        expect(current()).toBe("7");
        await click(90);
        expect(current()).toBe("9");

        // A mouse press still moves the value at once.
        await pointer("pointerdown", "mouse", 10, 0);
        expect(current()).toBe("1");
        await pointer("pointerup", "mouse", 10, 0);
        await click(10);
        await pointer("pointermove", "mouse", 60, 0);
        expect(current()).toBe("1");
    });
});
