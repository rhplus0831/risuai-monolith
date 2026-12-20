// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `botpreset.svelte` lists either preset kind. The model list selects, adds, copies, and removes
// model presets (a copy keeps its profile references; the model preset holds no key) and never
// touches the prompt presets; the prompt-only actions (export, import, comparison, the Ctrl+1..9
// numbers) stay on the prompt list.

const mocks = vi.hoisted(() => ({
    confirm: vi.fn(),
    error: vi.fn(),
    input: vi.fn(),
    select: vi.fn(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: mocks.confirm,
        alertError: mocks.error,
        alertInput: mocks.input,
        alertSelect: mocks.select,
    }),
);
// Reached through `stores.svelte.ts` and the preset functions' import path; nothing under test needs them.
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { MODEL_PRESET_DEFAULT_NAME, normalizeModelPreset, normalizeModelProfile } from "../../../shared/presets.ts";
import type { PromptItem, PromptItemCache, PromptItemPlain } from "src/ts/process/prompt";
import {
    settings,
    activePreset,
    activeModelPreset,
    activeMainProfile,
    editedPreset,
} from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { selectCharacter, selection, selectModelPreset, selectPreset } from "src/ts/storage/selection.svelte";
import { chatBinding, chatBindingPatch } from "src/ts/storage/chatBinding.svelte";
import { acceptRemoteChat, chatEntry, selectChat } from "src/ts/storage/chatStore.svelte";
import { language } from "src/lang";
import { downloadFile } from "src/ts/globalApi.svelte";
import * as presetStore from "src/ts/storage/presets.svelte";
import Botpreset from "./botpreset.svelte";

const mounted: ReturnType<typeof mount>[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function render(kind: "prompt" | "model") {
    const close = vi.fn();
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(Botpreset, { target, props: { kind, close } }));
    flushSync();
    const rows = () => [...target.querySelectorAll<HTMLButtonElement>("button[draggable]")];
    const rowNamed = (name: string) => {
        const row = rows().find((entry) => entry.textContent?.includes(name));
        expect(row, `Expected a row named ${name}`).toBeDefined();
        return row!;
    };
    const icon = (root: Element, name: string) => root.querySelector<HTMLElement>(`.lucide-${name}`)?.parentElement;
    return { target, close, rows, rowNamed, icon };
}

beforeEach(() => {
    installFlatDatabase({
        characters: [],
        useLegacyGUI: false,
        showPromptComparison: true,
        botPresets: [
            { id: "p1", name: "Prompt One", temperature: 80 },
            { id: "p2", name: "Prompt Two", temperature: 50 },
        ],
        modelPresets: [
            normalizeModelPreset({ name: "Model One", mainSlot: { profileId: "gpt" } }, { id: "m1" }),
            normalizeModelPreset({ name: "Model Two", mainSlot: { profileId: "claude" } }, { id: "m2" }),
        ],
        modelProfiles: [
            normalizeModelProfile({ id: "gpt", name: "GPT", modelId: "gpt4o" }),
            normalizeModelProfile({ id: "claude", name: "Claude", modelId: "claude" }),
        ],
    } as any);
    selectPreset("p1");
    selectModelPreset("m1");
});

afterEach(() => {
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    document.body.innerHTML = "";
    localStorage.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe("the model preset list", () => {
    it("lists the model presets with the selected one marked, without the prompt-only actions", () => {
        const list = render("model");
        expect(list.rows().map((row) => row.textContent?.trim())).toEqual(["Model One", "Model Two"]);
        expect(list.rowNamed("Model One").classList.contains("bg-selected")).toBe(true);
        expect(list.target.querySelector("h2")?.textContent).toBe("Model Presets");
        for (const prompt of ["share-2", "hard-drive-upload", "git-compare"]) {
            expect(list.target.querySelector(`.lucide-${prompt}`), prompt).toBeNull();
        }
    });

    it("selects a model preset on click and leaves the prompt preset selected", () => {
        const list = render("model");
        list.rowNamed("Model Two").click();
        flushSync();
        expect(activeModelPreset.id).toBe("m2");
        expect(activeMainProfile.modelId).toBe("claude");
        expect(activePreset.id).toBe("p1");
        expect(list.close).toHaveBeenCalledTimes(1);
    });

    it("adds a default model preset, and copies one with its profile references", () => {
        const list = render("model");
        list.icon(list.target, "plus")!.click();
        flushSync();
        expect(settings.modelPresets.map((preset) => preset.name)).toEqual([
            "Model One",
            "Model Two",
            MODEL_PRESET_DEFAULT_NAME,
        ]);

        list.icon(list.rowNamed("Model Two"), "copy")!.click();
        flushSync();
        const copy = settings.modelPresets[3];
        expect(copy.name).toBe("Model Two Copy");
        expect(copy.mainSlot).toEqual({ profileId: "claude" });
        expect(settings.modelProfiles).toHaveLength(2);
        expect(settings.presets).toHaveLength(2);
        expect(list.close).not.toHaveBeenCalled();
    });

    it("removes a model preset after the dialog, reselecting, but never the last one", async () => {
        const list = render("model");
        mocks.confirm.mockResolvedValueOnce(true);
        list.icon(list.rowNamed("Model One"), "trash")!.click();
        await settle();
        flushSync();
        expect(settings.modelPresets.map((preset) => preset.id)).toEqual(["m2"]);
        expect(activeModelPreset.id).toBe("m2");
        expect(settings.presets).toHaveLength(2);

        list.icon(list.rowNamed("Model Two"), "trash")!.click();
        await settle();
        expect(mocks.error).toHaveBeenCalledTimes(1);
        expect(mocks.confirm).toHaveBeenCalledTimes(1);
        expect(settings.modelPresets.map((preset) => preset.id)).toEqual(["m2"]);
    });

    it("renames a model preset in edit mode", () => {
        const list = render("model");
        list.icon(list.target, "pencil")!.click();
        flushSync();
        const input = list.target.querySelector<HTMLInputElement>("input")!;
        input.value = "Renamed";
        input.dispatchEvent(new Event("input"));
        flushSync();
        expect(settings.modelPresets[0].name).toBe("Renamed");
        expect(settings.presets[0].name).toBe("Prompt One");
    });
});

describe("the prompt preset list", () => {
    it("keeps the prompt actions and selects only the prompt preset", () => {
        const list = render("prompt");
        expect(list.target.querySelector("h2")?.textContent).toBe("Prompt Presets");
        expect(list.rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
            "1 Prompt One",
            "2 Prompt Two",
        ]);
        for (const prompt of ["share-2", "hard-drive-upload", "git-compare"]) {
            expect(list.target.querySelector(`.lucide-${prompt}`), prompt).not.toBeNull();
        }
        list.rowNamed("Prompt Two").click();
        flushSync();
        expect(activePreset.id).toBe("p2");
        expect(activeModelPreset.id).toBe("m1");
    });
});

// The row is a button, so an action's key event that kept its default action would activate the row too.
// happy-dom has no such native activation: `defaultPrevented` stands for it.
describe("the keyboard on a prompt preset's row actions", () => {
    type List = ReturnType<typeof render>;
    const actions: { action: string; icon: string; ranOnce: (list: List) => void | Promise<void> }[] = [
        {
            action: "compare",
            icon: "git-compare",
            // A second run would drop the pick again.
            ranOnce: (list) =>
                expect(
                    list.icon(list.rowNamed("Prompt Two"), "git-compare")!.classList.contains("text-green-500"),
                ).toBe(true),
        },
        {
            action: "copy",
            icon: "copy",
            ranOnce: () =>
                expect(settings.presets.map((preset) => preset.name)).toEqual([
                    "Prompt One",
                    "Prompt Two",
                    "Prompt Two Copy",
                ]),
        },
        {
            action: "share",
            icon: "share-2",
            ranOnce: async () => {
                await Promise.all(vi.mocked(presetStore.downloadPreset).mock.results.map(({ value }) => value));
                expect(downloadFile).toHaveBeenCalledExactlyOnceWith("Prompt Two_preset.risup", expect.anything());
            },
        },
        {
            action: "delete",
            icon: "trash",
            ranOnce: async () => {
                await settle();
                expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(`${language.removeConfirm}Prompt Two`);
                expect(settings.presets.map((preset) => preset.id)).toEqual(["p1"]);
            },
        },
    ];
    const cases = actions.flatMap((entry) => [
        { ...entry, keyName: "Enter", key: "Enter" },
        { ...entry, keyName: "Space", key: " " },
    ]);

    it.each(cases)("$keyName runs $action once without activating the row", async ({ icon, key, ranOnce }) => {
        vi.spyOn(presetStore, "downloadPreset");
        mocks.confirm.mockResolvedValueOnce(true);
        const list = render("prompt");
        const press = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        list.icon(list.rowNamed("Prompt Two"), icon)!.dispatchEvent(press);
        flushSync();

        await ranOnce(list);
        expect(press.defaultPrevented).toBe(true);
        expect(selection.presetId).toBe("p1");
        expect(list.close).not.toHaveBeenCalled();
    });
});

describe("prompt template comparison", () => {
    const plain: PromptItemPlain = { type: "plain", type2: "normal", role: "system", text: "Welcome" };
    const cache: PromptItemCache = { type: "cache", name: "Boundary", depth: 3, role: "assistant" };
    const note = { type: "authornote", innerFormat: "{{slot}}" } as const;
    const chat = { type: "chat", rangeStart: 0, rangeEnd: "end" } as const;

    async function compare(first: PromptItem[] | undefined, second: PromptItem[] | null) {
        installFlatDatabase({
            characters: [],
            showPromptComparison: true,
            botPresets: [
                {
                    id: "p1",
                    name: "One",
                    promptSettings: { sendChatAsSystem: true },
                    ...(first && { promptTemplate: first }),
                },
                { id: "p2", name: "Two", promptSettings: { sendChatAsSystem: true }, promptTemplate: second },
                { id: "p3", name: "Three", promptTemplate: [{ ...plain, name: "Unrelated" }] },
            ],
            promptDiffPrefs: {
                diffStyle: "intraline",
                formatStyle: "card",
                viewStyle: "unified",
                isGrouped: false,
                showOnlyChanges: true,
                contextRadius: 0,
            },
        });
        const list = render("prompt");
        const pick = (name: string) => {
            list.icon(list.rowNamed(name), "git-compare")!.click();
            flushSync();
        };
        pick("One");
        pick("Two");
        await vi.dynamicImportSettled();
        flushSync();
        const modal = () => list.target.querySelector(".z-50");
        const text = () => modal()?.textContent?.replace(/\s+/g, " ");
        const raw = () => {
            modal()!.querySelector<HTMLInputElement>('input[value="raw"]')!.click();
            flushSync();
        };
        const legacy = async () => {
            const label = [...modal()!.querySelectorAll("label")].find(
                (entry) => entry.textContent?.trim() === "Legacy",
            );
            label!.querySelector("input")!.click();
            flushSync();
            await vi.dynamicImportSettled();
        };
        return { list, pick, modal, text, raw, legacy };
    }

    it.each(["plain", "jailbreak", "cot"] as const)(
        "shows a %s role edit with Only changes in Card and Raw",
        async (type) => {
            const { raw, text } = await compare([{ ...plain, type }], [{ ...plain, type, role: "user" }]);
            expect(text()).toContain("Modified");
            expect(text()).toContain("system");
            expect(text()).toContain("user");
            raw();
            expect(text()).toContain("system");
            expect(text()).toContain("user");
            expect(text()).not.toContain("No changes");
        },
    );

    it.each([
        {
            label: "defaultPrompt",
            left: { ...note, defaultText: "Style\nUse verse" },
            right: { ...note, defaultText: "Style\nUse prose" },
            removed: "verse",
            added: "prose",
        },
        {
            label: "chatAsOriginalOnSystem",
            left: { ...chat, chatAsOriginalOnSystem: false },
            right: { ...chat, chatAsOriginalOnSystem: true },
            removed: "false",
            added: "true",
        },
    ] as const)("shows the $label edit in Card, Raw and Legacy", async ({ label, left, right, removed, added }) => {
        const { modal, text, raw, legacy } = await compare([left], [right]);
        const expectEdit = () => {
            expect.soft(text()).toContain(language[label]);
            expect.soft(modal()!.querySelector(".text-red-400")?.textContent).toBe(removed);
            expect.soft(modal()!.querySelector(".text-green-400")?.textContent).toBe(added);
        };
        expect.soft(text()).toContain("Modified");
        expectEdit();
        raw();
        expectEdit();
        await legacy();
        expectEdit();
    });

    it("treats omitted note defaults and original-role toggles as empty and off", async () => {
        const { text, raw, legacy } = await compare(
            [note, chat],
            [
                { ...note, defaultText: "" },
                { ...chat, chatAsOriginalOnSystem: false },
            ],
        );
        expect(text()).toContain("Cards changed: 0");
        raw();
        expect(text()).toContain("No changes");
        await legacy();
        expect(text()).toContain("No changes");
        expect(settings.presets[0].promptTemplate).toEqual([note, chat]);
    });

    it("compares a block's role against its implicit system role", async () => {
        const { text } = await compare([{ type: "persona" }], [{ type: "persona", role2: "bot" }]);
        expect(text()).toContain("Modified");
        expect(text()).toContain("system");
        expect(text()).toContain("bot");
    });

    it("includes role edits in the Legacy text comparison", async () => {
        const { legacy, text } = await compare([plain], [{ ...plain, role: "user" }]);
        await legacy();
        expect(text()).toContain("system");
        expect(text()).toContain("user");
    });

    it("shows bounded word and line diff stats and preserves text in Card and Legacy", async () => {
        const left = "가".repeat(320) + " shared";
        const right = "나".repeat(320) + " shared";
        const { modal, text, legacy } = await compare([{ ...plain, text: left }], [{ ...plain, text: right }]);
        expect.soft(text()).toContain(left);
        expect(text()).toContain(right);
        expect(text()).toContain("~1 / +0 / -0");

        modal()!.querySelector<HTMLInputElement>('input[value="line"]')!.click();
        flushSync();
        await vi.dynamicImportSettled();
        expect(text()).toContain("~0 / +1 / -1");

        await legacy();
        expect(text()).toContain(left);
        expect(text()).toContain(right);
    });

    it("counts an added Cache item and shows its name, role and depth", async () => {
        const { text } = await compare([plain], [plain, cache]);
        expect(text()).toContain("total 1 → 2");
        expect(text()).toContain("Added");
        expect(text()).toContain(cache.name);
        expect(text()).toContain(cache.role);
        expect(text()).toContain(`${language.depth}: ${cache.depth}`);
    });

    it.each([{ role: "all" }, { depth: 5 }] as const)("shows an isolated Cache change to %o", async (edit) => {
        const { text } = await compare([cache], [{ ...cache, ...edit }]);
        expect(text()).toContain("Modified");
        expect(text()).toContain(cache.name);
        expect(text()).toContain("role" in edit ? edit.role : String(edit.depth));
    });

    it("reads absent and null templates as empty without initializing either preset", async () => {
        const { text } = await compare(undefined, null);
        expect(text()).toContain("total 0 → 0");
        expect(settings.presets[0]).not.toHaveProperty("promptTemplate");
        expect(settings.presets[1].promptTemplate).toBeNull();
        settings.presets[1].promptTemplate = [plain];
        await vi.waitFor(() => expect(text()).toContain("Added"));
        expect(text()).toContain("total 0 → 1");
    });

    it("keeps the chosen presets and direction through a live reorder and edit", async () => {
        const { text } = await compare([plain], [plain, { ...plain, name: "Original" }]);
        expect(text()).toContain("Original");
        settings.presets.reverse();
        settings.presets[2].promptTemplate = [{ ...plain, name: "Revised" }];
        await vi.waitFor(() => expect(text()).toContain("Revised"));
        expect(text()).toContain("total 1 → 2");
        expect(text()).toContain("Original");
        expect(text()).not.toContain("Unrelated");
    });

    it.each([0, 1])("dismisses only the comparison when preset %i is deleted and clears both picks", async (index) => {
        const { list, modal, pick } = await compare([plain], [plain]);
        expect(modal()).not.toBeNull();
        settings.presets.splice(index, 1);
        flushSync();
        expect(modal()).toBeNull();
        expect(list.close).not.toHaveBeenCalled();
        pick("Three");
        expect(modal()).toBeNull();
        pick(index === 0 ? "Two" : "One");
        expect(modal()).not.toBeNull();
    });
});

// Without `chatRef` the list is the settings': it marks and picks the tab's selection, also with a
// chat open, names no chat, and leaves the open chat's binding. A list opened for a given chat
// (`chatRef`) picks for that chat, selected or not, marks its bound record that exists (none when
// unset or gone, never the view's tab fallback), names the chat, and closes when it is gone. A
// deletion names how many chats bind the record, leaves those chats as they are, and moves the
// tab's selection only when it named the record.
describe("the lists with a chat open", () => {
    const chat = (id: string, fields: Record<string, unknown> = {}) => ({
        id,
        name: id.toUpperCase(),
        note: "",
        localLore: [],
        message: [{ role: "char", data: "hi", chatId: `m-${id}` }],
        ...fields,
    });
    const refK = { chaId: "c", chatId: "k" };
    const refJ = { chaId: "c", chatId: "j" };

    /** The tab selects `p1`/`m1`; chat `k` binds `p2`/`m2`, chat `j` binds nothing; `k` is open. */
    beforeEach(() => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    chatPage: 0,
                    chats: [chat("k", { modelPresetId: "m2", promptPresetId: "p2" }), chat("j")],
                },
            ],
            useLegacyGUI: false,
            showPromptComparison: true,
            botPresets: [
                { id: "p1", name: "Prompt One", temperature: 80 },
                { id: "p2", name: "Prompt Two", temperature: 50 },
                { id: "p3", name: "Prompt Three", temperature: 30 },
            ],
            modelPresets: [
                normalizeModelPreset({ name: "Model One", mainSlot: { profileId: "gpt" } }, { id: "m1" }),
                normalizeModelPreset({ name: "Model Two", mainSlot: { profileId: "claude" } }, { id: "m2" }),
                normalizeModelPreset({ name: "Model Three", mainSlot: { profileId: "gpt" } }, { id: "m3" }),
            ],
            modelProfiles: [
                normalizeModelProfile({ id: "gpt", name: "GPT", modelId: "gpt4o" }),
                normalizeModelProfile({ id: "claude", name: "Claude", modelId: "claude" }),
            ],
        } as any);
        selectPreset("p1");
        selectModelPreset("m1");
        selectCharacter("c");
        selectChat("c", "k");
    });

    afterEach(() => {
        selectCharacter(null);
    });

    function renderFor(kind: "prompt" | "model", chatRef?: { chaId: string; chatId: string }) {
        const close = vi.fn();
        const target = document.createElement("div");
        document.body.appendChild(target);
        mounted.push(mount(Botpreset, { target, props: { kind, close, chatRef } }));
        flushSync();
        const rows = () => [...target.querySelectorAll<HTMLButtonElement>("button[draggable]")];
        const rowNamed = (name: string) => rows().find((entry) => entry.textContent?.includes(name))!;
        const selectedNames = () =>
            rows()
                .filter((row) => row.classList.contains("bg-selected"))
                .map((row) => row.textContent?.replace(/\s+/g, " ").trim());
        const icon = (root: Element, name: string) => root.querySelector<HTMLElement>(`.lucide-${name}`)?.parentElement;
        return { target, close, rows, rowNamed, selectedNames, icon };
    }

    it("without chatRef the list marks the tab's selection, names no chat, and a pick selects for the tab, leaving the open chat's binding", () => {
        const prompt = renderFor("prompt");
        expect(prompt.target.textContent).not.toContain(language.chatBinding.forChat("K"));
        // The open chat runs with its `p2`, but the settings' list is the tab's `p1`.
        expect(activePreset.id).toBe("p2");
        expect(editedPreset.id).toBe("p1");
        expect(prompt.selectedNames()).toEqual(["1 Prompt One"]);

        prompt.rowNamed("Prompt Three").click();
        flushSync();
        expect(selection.presetId).toBe("p3");
        expect(editedPreset.id).toBe("p3");
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2", modelPresetId: "m2" });
        expect(activePreset.id).toBe("p2");
        expect(prompt.close).toHaveBeenCalledTimes(1);

        const model = renderFor("model");
        expect(model.selectedNames()).toEqual(["Model One"]);
        model.rowNamed("Model Three").click();
        flushSync();
        expect(selection.modelPresetId).toBe("m3");
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2", modelPresetId: "m2" });
        expect(chatEntry(refJ)).not.toHaveProperty("promptPresetId");
        expect(chatEntry(refJ)).not.toHaveProperty("modelPresetId");
    });

    it("a list opened for the open chat marks its bound preset, names it, and a pick binds it, not the tab", () => {
        const prompt = renderFor("prompt", refK);
        expect(prompt.target.textContent).toContain(language.chatBinding.forChat("K"));
        // The edited view shows the tab's `p1`, but the highlight is the binding's.
        expect(editedPreset.id).toBe("p1");
        expect(prompt.selectedNames()).toEqual(["2 Prompt Two"]);

        prompt.rowNamed("Prompt Three").click();
        flushSync();
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p3", modelPresetId: "m2" });
        expect(selection.presetId).toBe("p1");
        expect(activePreset.id).toBe("p3");
        expect(prompt.close).toHaveBeenCalledTimes(1);

        const model = renderFor("model", refK);
        expect(model.selectedNames()).toEqual(["Model Two"]);
        model.rowNamed("Model Three").click();
        flushSync();
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p3", modelPresetId: "m3" });
        expect(selection.modelPresetId).toBe("m1");
        expect(chatEntry(refJ)).not.toHaveProperty("promptPresetId");
    });

    it("without chatRef the mark stays on the tab's selection whatever the open chat binds", () => {
        selectChat("c", "j");
        const prompt = renderFor("prompt");
        expect(prompt.selectedNames()).toEqual(["1 Prompt One"]);
        expect(prompt.target.textContent).not.toContain(language.chatBinding.forChat("J"));

        chatBindingPatch(refJ, { promptPresetId: "p-gone" });
        flushSync();
        expect(prompt.selectedNames()).toEqual(["1 Prompt One"]);
        chatBindingPatch(refJ, { promptPresetId: "p2" });
        flushSync();
        expect(activePreset.id).toBe("p2");
        expect(prompt.selectedNames()).toEqual(["1 Prompt One"]);
    });

    it("a list opened for a chat marks nothing for an unset or gone binding although the view falls back to the tab's preset", () => {
        selectChat("c", "j");
        const prompt = renderFor("prompt", refJ);
        expect(activePreset.id).toBe("p1");
        expect(prompt.selectedNames()).toEqual([]);
        expect(prompt.target.textContent).toContain(language.chatBinding.forChat("J"));

        chatBindingPatch(refJ, { promptPresetId: "p-gone" });
        flushSync();
        expect(prompt.selectedNames()).toEqual([]);
        chatBindingPatch(refJ, { promptPresetId: "p2" });
        flushSync();
        expect(prompt.selectedNames()).toEqual(["2 Prompt Two"]);
    });

    it("a list opened for a chat picks for that chat, not the open one, and closes when that chat is gone", () => {
        const prompt = renderFor("prompt", refJ);
        expect(prompt.target.textContent).toContain(language.chatBinding.forChat("J"));
        expect(prompt.selectedNames()).toEqual([]);
        prompt.rowNamed("Prompt Two").click();
        flushSync();
        expect(chatEntry(refJ)).toMatchObject({ promptPresetId: "p2" });
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2", modelPresetId: "m2" });
        expect(selection.presetId).toBe("p1");
        expect(prompt.close).toHaveBeenCalledTimes(1);

        const model = renderFor("model", refJ);
        // Another tab deleted the chat for good; a whole read finds it gone.
        acceptRemoteChat({ characterId: refJ.chaId, id: refJ.chatId, revision: null, data: null });
        expect(chatEntry(refJ)).toBeUndefined();
        flushSync();
        expect(model.close).toHaveBeenCalledTimes(1);
        expect(selection.modelPresetId).toBe("m1");
    });

    it("at home the list marks and picks the tab's selection and names no chat", () => {
        selectCharacter(null);
        const prompt = renderFor("prompt");
        expect(prompt.target.textContent).not.toContain("For this chat");
        expect(prompt.selectedNames()).toEqual(["1 Prompt One"]);
        prompt.rowNamed("Prompt Three").click();
        flushSync();
        expect(selection.presetId).toBe("p3");
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2" });
    });

    it("deleting a prompt preset names the chats bound to it, leaves them bound, and moves only a tab selection that named it", async () => {
        selectPreset("p3");
        const prompt = renderFor("prompt");
        mocks.confirm.mockResolvedValueOnce(true);
        prompt.icon(prompt.rowNamed("Prompt Two"), "trash")!.click();
        await settle();
        flushSync();
        expect(mocks.confirm).toHaveBeenLastCalledWith(
            `${language.removeConfirm}Prompt Two\n\n${language.chatBinding.usedByChats(1)}`,
        );
        expect(settings.presets.map((preset) => preset.id)).toEqual(["p1", "p3"]);
        // The chat keeps the id (shown as deleted); the tab's `p3` was not the deleted one and stays.
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2" });
        expect(chatBinding(refK)).toMatchObject({ ok: false });
        expect((chatBinding(refK) as { problems: unknown[] }).problems).toContainEqual({
            field: "promptPresetId",
            reason: "gone",
        });
        expect(selection.presetId).toBe("p3");

        // The tab's own preset deleted: the selection moves to the first remaining one, the chat is untouched.
        mocks.confirm.mockResolvedValueOnce(true);
        prompt.icon(prompt.rowNamed("Prompt Three"), "trash")!.click();
        await settle();
        flushSync();
        expect(mocks.confirm).toHaveBeenLastCalledWith(`${language.removeConfirm}Prompt Three`);
        expect(settings.presets.map((preset) => preset.id)).toEqual(["p1"]);
        expect(selection.presetId).toBe("p1");
        expect(chatEntry(refK)).toMatchObject({ promptPresetId: "p2" });
    });

    it("deleting a model preset names the chats bound to it and leaves them bound", async () => {
        const model = renderFor("model");
        mocks.confirm.mockResolvedValueOnce(true);
        model.icon(model.rowNamed("Model Two"), "trash")!.click();
        await settle();
        flushSync();
        expect(mocks.confirm).toHaveBeenLastCalledWith(
            `${language.removeConfirm}Model Two\n\n${language.chatBinding.usedByChats(1)}`,
        );
        expect(settings.modelPresets.map((preset) => preset.id)).toEqual(["m1", "m3"]);
        expect(chatEntry(refK)).toMatchObject({ modelPresetId: "m2" });
        expect(selection.modelPresetId).toBe("m1");
    });
});

it.each([
    ["prompt", "presetFolders", "Prompt", "p2"],
    ["model", "modelPresetFolders", "Model", "m2"],
] as const)(
    "moves, folds, renames and deletes %s preset folders while keeping the presets",
    async (kind, field, label, id) => {
        const list = render(kind);
        const { itemFolders: copy } = language;
        async function press(label: string, root: ParentNode = list.target) {
            root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
            await tick();
        }
        const toggle = () => list.target.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
        const rows = () => list.rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim());
        mocks.input.mockResolvedValueOnce("Favorites");
        await press(copy.newFolder);
        expect(settings[field]).toEqual([{ id: expect.any(String), name: "Favorites", data: [] }]);

        mocks.select.mockResolvedValueOnce("0");
        await press(copy.moveToFolder, list.rowNamed(`${label} Two`));
        expect(mocks.select).toHaveBeenCalledWith(["Favorites", copy.noFolder], copy.moveToWhich);
        expect(settings[field][0].data).toEqual([id]);
        const first = kind === "prompt" ? "1 Prompt One" : "Model One";
        const second = kind === "prompt" ? "2 Prompt Two" : "Model Two";
        expect(rows()).toEqual([second, first]);
        toggle().click();
        flushSync();
        expect(toggle().getAttribute("aria-expanded")).toBe("false");
        expect(rows()).toEqual([first]);
        toggle().click();
        flushSync();
        expect(rows()).toEqual([second, first]);

        mocks.input.mockResolvedValueOnce("Renamed");
        await press(`${copy.rename}: Favorites`);
        expect(toggle().textContent).toContain("Renamed");
        mocks.confirm.mockResolvedValueOnce(true);
        await press(`${copy.remove}: Renamed`);
        expect(settings[field]).toEqual([]);
        expect(rows()).toEqual([first, second]);

        mocks.input.mockResolvedValueOnce("Cleanup");
        await press(copy.newFolder);
        mocks.select.mockResolvedValueOnce("0");
        await press(copy.moveToFolder, list.rowNamed(`${label} Two`));
        mocks.confirm.mockResolvedValueOnce(true);
        list.icon(list.rowNamed(`${label} Two`), "trash")!.click();
        await tick();
        flushSync();
        expect(settings[field][0].data).toEqual([]);
        const presets: readonly { name?: string }[] = kind === "prompt" ? settings.presets : settings.modelPresets;
        expect(presets.map(({ name }) => name)).toEqual([`${label} One`]);
        expect(rows()).toEqual([first]);
    },
);

it("keeps archived prompts flat even when they belong to a folder", () => {
    settings.presets[0].archived = true;
    settings.presetFolders = [{ id: "folder", name: "Saved", data: ["p1"] }];
    const list = render("prompt");
    expect(list.rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual(["1 Prompt Two"]);
    list.target.querySelector<HTMLButtonElement>("[data-preset-archive-view]")!.click();
    flushSync();
    expect(list.rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Prompt One"]);
    expect(list.target.querySelector("button[aria-expanded]")).toBeNull();
    expect(list.target.querySelector(`[aria-label="${language.itemFolders.moveToFolder}"]`)).toBeNull();
    expect(settings.presetFolders[0].data).toEqual(["p1"]);
});

function dragPreset(source: HTMLElement, target: HTMLElement | null) {
    const store = new Map<string, string>();
    const dataTransfer = {
        effectAllowed: "move",
        dropEffect: "move",
        get types() {
            return [...store.keys()];
        },
        setData(type: string, value: string) {
            store.set(type, value);
        },
        getData(type: string) {
            return store.get(type) ?? "";
        },
        setDragImage() {},
    };
    expect(target, "drop destination").not.toBeNull();
    target!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);
    source.dispatchEvent(Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer }));
    const accepted = !target!.dispatchEvent(
        Object.assign(new Event("dragover", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 5 }),
    );
    if (accepted) {
        target!.dispatchEvent(
            Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 5 }),
        );
    }
    source.dispatchEvent(new Event("dragend", { bubbles: true }));
    flushSync();
    return accepted;
}

it("updates folder membership when dragging presets root-to-folder, folder-to-folder, and folder-to-root", () => {
    settings.presets = [
        { id: "p1", name: "One", temperature: 80 } as any,
        { id: "p2", name: "Two", temperature: 70 } as any,
        { id: "p3", name: "Three", temperature: 60 } as any,
        { id: "p4", name: "Four", temperature: 50 } as any,
    ];
    settings.presetFolders = [
        { id: "fa", name: "Alpha", data: ["p1"] },
        { id: "fb", name: "Beta", data: ["p3"] },
    ];
    const list = render("prompt");
    const dropOntoTop = (source: string, target: string) => dragPreset(list.rowNamed(source), list.rowNamed(target));

    // Root -> Folder Alpha (p2 before p1)
    dropOntoTop("Two", "One");
    expect(settings.presetFolders[0].data).toEqual(["p1", "p2"]);
    expect(settings.presets.map((p) => p.id)).toEqual(["p2", "p1", "p3", "p4"]);

    // Folder Alpha -> Folder Beta (p2 before p3)
    dropOntoTop("Two", "Three");
    expect(settings.presetFolders[0].data).toEqual(["p1"]);
    expect(settings.presetFolders[1].data).toEqual(["p3", "p2"]);

    // Folder Beta -> Root (p2 before p4)
    dropOntoTop("Two", "Four");
    expect(settings.presetFolders[0].data).toEqual(["p1"]);
    expect(settings.presetFolders[1].data).toEqual(["p3"]);
    expect(list.rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
        "1 One",
        "2 Three",
        "3 Two",
        "4 Four",
    ]);
});

it.each([
    { kind: "prompt", destination: "folder" },
    { kind: "model", destination: "folder" },
    { kind: "prompt", destination: "root" },
    { kind: "model", destination: "root" },
] as const)("moves a $kind preset into an empty $destination", ({ kind, destination }) => {
    const prompt = kind === "prompt";
    const ids = prompt ? ["p1", "p2"] : ["m1", "m2"];
    const folderField = prompt ? "presetFolders" : "modelPresetFolders";
    const folder = { id: "folder", name: "Travel", data: destination === "folder" ? [] : ids };
    settings[folderField] = [folder];
    const list = render(kind);
    const name = prompt ? "Prompt One" : "Model One";
    const label = destination === "folder" ? folder.name : language.itemFolders.noFolder;
    const group = () => list.target.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`);
    const dropTarget =
        destination === "folder"
            ? ([...list.target.querySelectorAll("button")].find((button) =>
                  button.textContent?.includes(folder.name),
              ) ?? null)
            : group();
    expect(group()?.querySelectorAll("button[draggable]").length ?? 0).toBe(0);

    const accepted = dragPreset(list.rowNamed(name), dropTarget);

    expect(settings[folderField][0].data).toEqual(destination === "folder" ? [ids[0]] : [ids[1]]);
    expect(accepted).toBe(true);
    expect(group()?.contains(list.rowNamed(name))).toBe(true);
});
