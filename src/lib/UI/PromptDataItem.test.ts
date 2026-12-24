// @vitest-environment happy-dom

import { flushSync, mount, unmount, type ComponentProps } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeSelect } from "./tests/changeSelect";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/process/modules", async (original) => ({
    ...(await original<typeof import("src/ts/process/modules")>()),
    moduleUpdate: vi.fn(),
}));

import { language } from "src/lang";
import { activePreset } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PromptDataItem from "./PromptDataItem.svelte";

const mounted: ReturnType<typeof mount>[] = [];
const targets: HTMLDivElement[] = [];

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabase({
        characters: [],
        promptTemplate: [{ type: "plain", type2: "normal", text: "Keep {{user}} literal", role: "system" }],
    });
});

afterEach(async () => {
    for (const component of mounted.splice(0)) await unmount(component);
    for (const target of targets.splice(0)) target.remove();
    vi.useRealTimers();
});

function render(props: Partial<ComponentProps<typeof PromptDataItem>> = {}) {
    const target = document.createElement("div");
    document.body.append(target);
    targets.push(target);
    mounted.push(
        mount(PromptDataItem, {
            target,
            props: {
                promptItem: activePreset.promptTemplate![0],
                isOpened: true,
                ...props,
            },
        }),
    );
    flushSync();
    return target;
}

const optionValues = (select: HTMLSelectElement) => [...select.options].map((option) => option.value);

function selectOption(select: HTMLSelectElement, value: string) {
    if (!optionValues(select).includes(value)) {
        throw new Error(`Option "${value}" not found in select`);
    }
    changeSelect(select, value);
    flushSync();
}

describe("PromptDataItem", () => {
    it("hides the single allowed type and special type, and renders a plain textarea with CBS off", () => {
        const target = render({ allowedTypes: ["plain"], showType2: false, cbs: false });
        const labels = [...target.querySelectorAll("span")].map((span) => span.textContent?.trim());
        expect(labels).not.toContain(language.type);
        expect(labels).not.toContain(language.specialType);
        const selects = [...target.querySelectorAll("select")];
        expect(selects.map(optionValues)).toEqual([["user", "bot", "system"]]);
        expect(target.querySelector("textarea")?.value).toBe("Keep {{user}} literal");
        expect(target.querySelector("[contenteditable=true]")).toBeNull();
    });

    it("keeps template types, special types and textarea editing by default, with cot gated by the preset", () => {
        const types = [
            "plain",
            "jailbreak",
            "chat",
            "persona",
            "description",
            "authornote",
            "lorebook",
            "memory",
            "postEverything",
            "chatML",
            "cache",
            "dynamic",
        ];
        for (const customChainOfThought of [false, true]) {
            const target = render({ promptSettings: { customChainOfThought, sendChatAsSystem: false } });
            const selects = [...target.querySelectorAll("select")];
            expect(selects.map(optionValues)).toEqual([
                customChainOfThought ? [...types, "cot"] : types,
                ["normal", "main", "globalNote"],
                ["user", "bot", "system"],
            ]);
            expect(target.querySelector("textarea")?.value).toBe("Keep {{user}} literal");
        }
    });

    it("preserves text, role, and type2 across plain, jailbreak, and cot type round-trips", () => {
        activePreset.promptTemplate = [{ type: "plain", type2: "main", text: "Preserve this text", role: "user" }];
        const target = render({
            promptItem: activePreset.promptTemplate[0],
            promptSettings: { customChainOfThought: true, sendChatAsSystem: false },
        });

        const typeSelect = () => target.querySelectorAll("select")[0];
        selectOption(typeSelect(), "jailbreak");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "jailbreak",
            type2: "main",
            text: "Preserve this text",
            role: "user",
        });

        selectOption(typeSelect(), "cot");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "cot",
            type2: "main",
            text: "Preserve this text",
            role: "user",
        });

        selectOption(typeSelect(), "plain");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "plain",
            type2: "main",
            text: "Preserve this text",
            role: "user",
        });
    });

    it("puts an inner format back when its box is unticked and ticked again", () => {
        activePreset.promptTemplate = [
            { type: "persona", innerFormat: "<user>\n{{slot}}\n</user>" },
            { type: "persona", innerFormat: null },
        ];
        const [first, second] = activePreset.promptTemplate.map((promptItem) => render({ promptItem }));
        const formats = () =>
            activePreset.promptTemplate!.map((item) => ("innerFormat" in item ? item.innerFormat : ""));
        const clickBox = (target: HTMLElement) => {
            target.querySelector<HTMLInputElement>(`input[alt="${language.customInnerFormat}"]`)!.click();
            flushSync();
        };
        clickBox(first);
        expect(formats()).toEqual([null, null]);
        clickBox(second);
        expect(formats()).toEqual([null, "{{slot}}"]);
        clickBox(first);
        expect(formats()).toEqual(["<user>\n{{slot}}\n</user>", "{{slot}}"]);
    });

    it("normalizes roles and defaults missing fields when transitioning from chatML, cache, chat, and block types", async () => {
        const unmountAll = async () => {
            for (const component of mounted.splice(0)) await unmount(component);
            for (const el of targets.splice(0)) el.remove();
        };

        // chatML -> plain preserves text and defaults role/type2
        activePreset.promptTemplate = [{ type: "chatML", text: "ChatML body" }];
        let target = render({ promptItem: activePreset.promptTemplate[0] });
        selectOption(target.querySelectorAll("select")[0], "plain");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "plain",
            type2: "normal",
            text: "ChatML body",
            role: "system",
        });
        await unmountAll();

        // cache (assistant) -> plain maps assistant -> bot and defaults missing text/type2
        activePreset.promptTemplate = [{ type: "cache", name: "c1", depth: 1, role: "assistant" }];
        target = render({ promptItem: activePreset.promptTemplate[0] });
        selectOption(target.querySelectorAll("select")[0], "plain");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "plain",
            type2: "normal",
            text: "",
            role: "bot",
        });
        await unmountAll();

        // cache (all) -> plain maps all -> system and defaults missing text/type2
        activePreset.promptTemplate = [{ type: "cache", name: "c2", depth: 1, role: "all" }];
        target = render({ promptItem: activePreset.promptTemplate[0] });
        selectOption(target.querySelectorAll("select")[0], "plain");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "plain",
            type2: "normal",
            text: "",
            role: "system",
        });
        await unmountAll();

        // chat -> plain defaults missing text/role/type2
        activePreset.promptTemplate = [{ type: "chat", rangeStart: 0, rangeEnd: "end" }];
        target = render({ promptItem: activePreset.promptTemplate[0] });
        selectOption(target.querySelectorAll("select")[0], "plain");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "plain",
            type2: "normal",
            text: "",
            role: "system",
        });
        await unmountAll();

        // block type with legacy "assistant" role2 normalizes to "bot" on type switch
        activePreset.promptTemplate = [{ type: "persona", role2: "assistant" as unknown as "bot" }];
        target = render({ promptItem: activePreset.promptTemplate[0] });
        selectOption(target.querySelectorAll("select")[0], "description");
        expect(activePreset.promptTemplate[0]).toMatchObject({
            type: "description",
            role2: "bot",
        });
    });
});
