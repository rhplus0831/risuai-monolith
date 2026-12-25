// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { typeWithPendingChange } from "src/lib/UI/tests/pendingChange";
import { alertConfirm } from "src/ts/alert";
import { installBootRecords } from "src/ts/bootstrap";
import { RISU_PROMPT_DRAG_TYPE } from "src/ts/dragTypes";
import * as prompt from "src/ts/process/prompt";
import * as templates from "src/ts/process/templates/templateCheck";
import type { PromptItem } from "src/ts/process/prompt";
import { initializeChats, seedChats, selectChat } from "src/ts/storage/chatStore.svelte";
import { applyRaw, recordData } from "src/ts/storage/records.svelte";
import {
    flushResources,
    noteRemoteChanges,
    seedResources,
    startResourceSync,
    stopResourceSync,
} from "src/ts/storage/resourceSync.svelte";
import { selectCharacter, selectPreset } from "src/ts/storage/selection.svelte";
import { activeMainProfile, activePreset, editedPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import type { botPreset } from "../../../../shared/database.ts";
import { PRESET_DEFAULTS } from "../../../../shared/presets.ts";
import PromptSettings from "./PromptSettings.svelte";

const mocks = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>() }));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement | undefined;
afterEach(async () => {
    if (component) await unmount(component);
    target?.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

function render(props: { subMenu?: number } = {}) {
    target = document.createElement("div");
    document.body.append(target);
    component = mount(PromptSettings, { target, props });
    flushSync();
    return target;
}

const promptHandles = (page: HTMLElement) => [
    ...page.querySelectorAll<HTMLElement>('[draggable="true"][style*="cursor"]'),
];

it("expands and collapses every prompt editor and disables controls at the limits", async () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [], promptTemplate: [] });
    const page = render();
    const [expand, collapse] = [language.promptEditor.expandAll, language.promptEditor.collapseAll].map((label) =>
        [...page.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!,
    );
    const nameFields = () => promptHandles(page).map((handle) => handle.parentElement!.querySelector("input"));
    const disabled = () => [expand.disabled, collapse.disabled];
    expect(disabled()).toEqual([true, true]);

    editedPreset.promptTemplate = [
        { type: "plain", text: "", role: "system", type2: "normal", name: "Instructions" },
        { type: "chat", rangeStart: -1000, rangeEnd: "end", name: "History" },
    ];
    flushSync();
    expect(disabled()).toEqual([false, true]);
    expect(nameFields()).toEqual([null, null]);

    expand.click();
    flushSync();
    expect(nameFields().map((input) => input?.value)).toEqual(["Instructions", "History"]);
    expect(disabled()).toEqual([true, false]);

    collapse.click();
    flushSync();
    expect(nameFields()).toEqual([null, null]);
    expect(disabled()).toEqual([false, true]);

    expand.click();
    flushSync();
    for (const handle of promptHandles(page).reverse()) {
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        handle.querySelector("button")!.click();
        await tick();
        flushSync();
    }
    expect(promptHandles(page)).toHaveLength(0);
    expect(disabled()).toEqual([true, true]);

    editedPreset.promptTemplate = [{ type: "plain", text: "", role: "system", type2: "normal", name: "Remote" }];
    flushSync();
    expand.click();
    flushSync();
    expect(disabled()).toEqual([true, false]);
    editedPreset.promptTemplate = [];
    flushSync();
    expect(disabled()).toEqual([true, true]);
});

describe("the X of a block", () => {
    const plain = (text: string): PromptItem => ({ type: "plain", type2: "normal", role: "system", text });
    const texts = () => editedPreset.promptTemplate!.map((item) => (item.type === "plain" ? item.text : item.type));

    /** Presses X on the first block; the returned function answers its question. */
    function pressRemove(page: HTMLElement) {
        let answer!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        promptHandles(page)[0].querySelector("button")!.click();
        flushSync();
        return async (confirmed: boolean) => {
            answer(confirmed);
            await tick();
            flushSync();
        };
    }

    it.each<{ holds: string; item: PromptItem; name: string }>([
        { holds: "a text", item: plain("Main rules"), name: language.formating.plain },
        {
            holds: "a name",
            item: { type: "chat", rangeStart: -1000, rangeEnd: "end", name: "History" },
            name: "History",
        },
        {
            holds: "a default text",
            item: { type: "authornote", defaultText: "Stay in the scene" },
            name: language.formating.authorNote,
        },
        {
            holds: "a format of its own",
            item: { type: "persona", innerFormat: "<user>{{slot}}</user>" },
            name: language.formating.personaPrompt,
        },
    ])("asks when the block holds $holds", async ({ item, name }) => {
        installFlatDatabase({ characters: [], promptTemplate: [item, plain("Last")] });
        const page = render();
        const answer = pressRemove(page);
        expect(editedPreset.promptTemplate).toEqual([item, plain("Last")]);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.removeConfirm + name);
        await answer(false);
        expect(editedPreset.promptTemplate).toEqual([item, plain("Last")]);
        await pressRemove(page)(true);
        expect(editedPreset.promptTemplate).toEqual([plain("Last")]);
    });

    it("removes blocks without any text at once", () => {
        installFlatDatabase({
            characters: [],
            promptTemplate: [
                plain(""),
                { type: "persona", innerFormat: "{{slot}}", role2: "system" },
                { type: "cache", name: "", depth: 1, role: "all" },
                { type: "dynamic" },
            ],
        });
        const page = render();
        for (const left of [3, 2, 1, 0]) {
            promptHandles(page)[0].querySelector("button")!.click();
            flushSync();
            expect(editedPreset.promptTemplate).toHaveLength(left);
        }
        expect(alertConfirm).not.toHaveBeenCalled();
    });

    it.each<{ change: string; next: (rows: PromptItem[]) => PromptItem[]; left: string[] }>([
        { change: "moved the block", next: (rows) => [rows[1], rows[0]], left: ["Second"] },
        { change: "removed the block", next: (rows) => [rows[1]], left: ["Second"] },
    ])("removes only the block it asked about after a change elsewhere $change", async ({ next, left }) => {
        installFlatDatabase({ characters: [], promptTemplate: [plain("First"), plain("Second")] });
        const answer = pressRemove(render());
        editedPreset.promptTemplate = next(editedPreset.promptTemplate!);
        flushSync();
        await answer(true);
        expect(texts()).toEqual(left);
    });

    it("leaves another preset alone that is edited by the time of the answer", async () => {
        installFlatDatabase({
            characters: [],
            botPresets: ["a", "b"].map((id) => ({ id, name: id, promptTemplate: [plain(id)] })),
        });
        selectPreset("a");
        const answer = pressRemove(render());
        selectPreset("b");
        flushSync();
        expect(texts()).toEqual(["b"]);
        await answer(true);
        expect(settings.presets.map((preset) => preset.promptTemplate?.length)).toEqual([1, 1]);
    });
});

it("puts an unticked inner format back into its own block after the block moved", () => {
    const persona = (innerFormat: string | null): PromptItem => ({ type: "persona", innerFormat });
    installFlatDatabase({ characters: [], promptTemplate: [persona("<user>{{slot}}</user>"), persona(null)] });
    const page = render();
    promptHandles(page)[0].click();
    flushSync();
    const openBox = () => page.querySelector<HTMLInputElement>(`input[alt="${language.customInnerFormat}"]`)!;
    openBox().click();
    flushSync();
    expect(editedPreset.promptTemplate).toEqual([persona(null), persona(null)]);
    // The open block moves down: the first row now shows the other block.
    promptHandles(page)[0].querySelectorAll("button")[1].click();
    flushSync();
    openBox().click();
    flushSync();
    expect(editedPreset.promptTemplate).toEqual([persona(null), persona("<user>{{slot}}</user>")]);
    promptHandles(page)[1].click();
    promptHandles(page)[0].click();
    flushSync();
    openBox().click();
    flushSync();
    expect(editedPreset.promptTemplate).toEqual([persona("{{slot}}"), persona("<user>{{slot}}</user>")]);
});

describe("a template page without items", () => {
    const own = { type: "plain", text: "", role: "system", type2: "normal" };
    const texts = [
        { type: "plain", type2: "main", role: "system", text: "Main rules\nAct as {{char}}." },
        { type: "description" },
        { type: "chat", rangeStart: 0, rangeEnd: "end" },
        { type: "jailbreak", type2: "normal", role: "system", text: "Extra rules" },
        { type: "plain", type2: "globalNote", role: "system", text: "Last note" },
    ];
    /** The page of a preset with these texts, its Add button and the one that starts with the texts. */
    function open(promptTemplate: PromptItem[] | undefined) {
        installFlatDatabase({
            characters: [],
            mainPrompt: "Main rules",
            jailbreak: "Extra rules",
            globalNote: "Last note",
            promptPreprocess: true,
            additionalPrompt: "Act as {{char}}.",
            formatingOrder: ["main", "description", "chats", "lastChat", "jailbreak", "globalNote"],
            promptTemplate,
        });
        const page = render();
        const add = page.querySelector<HTMLButtonElement>(`[aria-label="${language.promptEditor.add}"]`)!;
        const start = () =>
            [...page.querySelectorAll("button")].find(
                (button) => button.textContent?.trim() === language.promptEditor.startFromTexts,
            );
        const press = (button: HTMLButtonElement) => (button.click(), flushSync());
        return { page, add, start, press };
    }

    it("adds the first item behind the preset's own texts when the preset has no template", () => {
        const { page, add, start, press } = open(undefined);
        for (const added of [[own], [own, own]]) {
            press(add);
            expect(editedPreset.promptTemplate).toEqual([...texts, ...added]);
            const opened = promptHandles(page).map((handle) => !!handle.parentElement!.querySelector("input"));
            expect(opened).toEqual([...texts.map(() => false), ...added.map(() => true)]);
        }
        expect(start()).toBeUndefined();
    });

    it.each(["chat", "description", "persona", "lorebook", "authornote"])(
        "opens the %s section that the preset's own texts bring instead of adding a second one",
        (type) => {
            installFlatDatabase({ characters: [], mainPrompt: "Main rules", promptTemplate: undefined });
            const page = render();
            const select = [...page.querySelectorAll("label")]
                .find((label) => label.textContent?.startsWith(language.promptEditor.addByType))!
                .querySelector("select")!;
            changeSelect(select, type);
            page.querySelector<HTMLButtonElement>(`[aria-label="${language.promptEditor.add}"]`)!.click();
            flushSync();
            const types = editedPreset.promptTemplate!.map((item) => item.type);
            expect(types.filter((other) => other === type)).toHaveLength(1);
            const opened = promptHandles(page).map((handle) => !!handle.parentElement!.querySelector("select"));
            expect(opened).toEqual(types.map((other) => other === type));
        },
    );

    it("leaves an emptied template to the person, who can start with the texts again by a button", () => {
        const { page, add, start, press } = open([]);
        press(add);
        expect(editedPreset.promptTemplate).toEqual([own]);
        expect(start()).toBeUndefined();
        editedPreset.promptTemplate = [];
        flushSync();
        press(start()!);
        expect(editedPreset.promptTemplate).toEqual(texts);
        expect(promptHandles(page)).toHaveLength(texts.length);
        expect(start()).toBeUndefined();
    });
});

it("adds a prompt of the selected type with defaults and opens its editor", () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [], promptTemplate: [] });
    const page = render();
    const add = page.querySelector<HTMLButtonElement>(`[aria-label="${language.promptEditor.add}"]`)!;
    const select = [...page.querySelectorAll("label")]
        .find((label) => label.textContent?.startsWith(language.promptEditor.addByType))!
        .querySelector("select")!;
    const defaults: PromptItem[] = [
        { type: "plain", text: "", role: "system", type2: "normal" },
        { type: "jailbreak", text: "", role: "system", type2: "normal" },
        { type: "cot", text: "", role: "system", type2: "normal" },
        { type: "chat", rangeStart: -1000, rangeEnd: "end" },
        { type: "persona", role2: "system" },
        { type: "description", role2: "system" },
        { type: "lorebook", role2: "system" },
        { type: "postEverything", role2: "system" },
        { type: "memory", role2: "system" },
        { type: "authornote", defaultText: "", role2: "system" },
        { type: "chatML", text: "" },
        { type: "cache", name: "", depth: 1, role: "all" },
    ];
    for (const item of defaults) {
        changeSelect(select, item.type);
        add.click();
        flushSync();
        expect(editedPreset.promptTemplate?.at(-1)).toEqual(item);
        expect(promptHandles(page).at(-1)?.parentElement?.querySelector("input")).toBeInstanceOf(HTMLInputElement);
    }
    expect(editedPreset.promptTemplate).toEqual(defaults);
});

function startDrag(source: HTMLElement) {
    const dataTransfer = new DataTransfer();
    // happy-dom's DragEvent lacks mouse coordinates and data transfer.
    dataTransfer.setDragImage = () => {};
    const dispatch = (target: HTMLElement, type: string) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: 20 });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        target.dispatchEvent(event);
        flushSync();
    };
    dispatch(source, "dragstart");
    expect([...dataTransfer.types]).toEqual(["text/plain", RISU_PROMPT_DRAG_TYPE]);
    return dispatch;
}

it("keeps the remaining prompt rows when the server removes the dragged row", () => {
    vi.useFakeTimers();
    const template = ["First prompt", "Last prompt"].map((name): PromptItem => ({
        type: "plain",
        type2: "normal",
        role: "system",
        name,
        text: name,
    }));
    const id = installFlatDatabase({ characters: [], promptTemplate: template });
    const page = render();
    const [first, last] = promptHandles(page);
    vi.spyOn(first.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 60));
    const drag = startDrag(last);
    drag(first, "dragover");
    expect(promptHandles(page)[0].textContent).toContain("Last prompt");

    applyRaw("presets", [{ id, name: id, promptTemplate: [template[0]] }]);
    flushSync();
    drag(promptHandles(page)[0], "drop");
    vi.advanceTimersByTime(0);

    expect(promptHandles(page).map((row) => row.querySelector("span")?.textContent)).toEqual(["First prompt"]);
    expect(editedPreset.promptTemplate).toEqual([template[0]]);
});

it("checks and counts the template only while its tab is visible", () => {
    vi.useFakeTimers();
    installFlatDatabase({
        characters: [],
        promptSettings: { ...PRESET_DEFAULTS.promptSettings },
        promptTemplate: [{ type: "plain", type2: "normal", role: "system", text: "Begin." }],
    });
    const count = vi.spyOn(prompt, "tokenizePreset").mockResolvedValue(1);
    const check = vi.spyOn(templates, "templateCheck");
    const page = render({ subMenu: 1 });
    const switchTab = (label: string) => {
        [...page.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
        flushSync();
    };
    expect.soft(count).not.toHaveBeenCalled();
    expect.soft(check).not.toHaveBeenCalled();
    switchTab(language.template);
    expect(page.textContent).toContain("No main prompt entry found");
    expect(count).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledTimes(1);

    editedPreset.promptTemplate = [];
    flushSync();
    switchTab(language.settings);
    vi.advanceTimersByTime(400);
    expect(count).toHaveBeenCalledTimes(2);
    switchTab(language.template);
    expect(count).toHaveBeenCalledTimes(4);
});

it("recounts both displayed totals after changing the main model with the prompt template unchanged", async () => {
    vi.useFakeTimers();
    const template: PromptItem[] = [
        { type: "plain", type2: "normal", role: "system", text: "Describe the scene." },
        { type: "plain", type2: "normal", role: "system", text: "Continue the story." },
    ];
    installFlatDatabase({
        aiModel: "gpt-3.5-turbo",
        useTokenizerCaching: false,
        promptTemplate: structuredClone(template),
        characters: [],
    });
    activeMainProfile.modelId = "gpt-3.5-turbo";

    const requests: { scope: { aiModel: string }; texts: string[] }[] = [];
    mocks.authFetch.mockImplementation(async (path, init) => {
        expect(path).toBe("/api/tokens/count");
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as (typeof requests)[number];
        requests.push(body);
        return Response.json({ counts: body.texts.map(() => (body.scope.aiModel === "gpt-3.5-turbo" ? 11 : 29)) });
    });

    const target = render();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    // Both totals include the two text items: 2 × the server's count for this model.
    expect(target.textContent).toContain("22 Approximate Tokens");
    expect(target.textContent).toContain("22 Exact Tokens");
    expect(requests.flatMap((request) => request.texts)).toEqual(
        expect.arrayContaining(["Describe the scene.", "Continue the story."]),
    );
    const initialRequests = requests.length;

    activeMainProfile.modelId = "gpt4om";
    flushSync();
    await vi.advanceTimersByTimeAsync(399);
    expect(requests).toHaveLength(initialRequests);
    expect(target.textContent).toContain("22 Approximate Tokens");
    expect(target.textContent).toContain("22 Exact Tokens");
    await vi.advanceTimersByTimeAsync(1);
    // Drain the tokenizer's queued zero-delay request batch.
    await vi.runOnlyPendingTimersAsync();
    flushSync();
    expect(target.textContent).toContain("58 Approximate Tokens");
    expect(target.textContent).toContain("58 Exact Tokens");
    const recounted = requests.slice(initialRequests);
    expect(recounted).not.toHaveLength(0);
    expect(recounted.every((request) => request.scope.aiModel === "gpt4om")).toBe(true);
    expect(recounted.flatMap((request) => request.texts)).toEqual(
        expect.arrayContaining(["Describe the scene.", "Continue the story."]),
    );
    expect(activePreset.promptTemplate).toEqual(template);
});

it("hides the stored group role and template in prompt settings", () => {
    vi.useFakeTimers();
    installFlatDatabase({
        groupOtherBotRole: "assistant",
        groupTemplate: "Archived speaker: {{slot}}",
        characters: [],
    });
    const page = render({ subMenu: 1 });
    expect(page.querySelector("[data-preset-ooc-toggles]")).not.toBeNull();
    const rolePickers = [...page.querySelectorAll("select")].filter((field) => field.value === "assistant");
    editedPreset.groupOtherBotRole = "system";
    flushSync();
    expect.soft(rolePickers.filter((field) => field.value === "system")).toHaveLength(0);
    expect([...page.querySelectorAll("textarea")].map((field) => field.value)).not.toContain(
        "Archived speaker: {{slot}}",
    );
});

it("shows Format Group in Single only for an enabled preset and removes it when unchecked", () => {
    vi.useFakeTimers();
    installFlatDatabase({
        botPresets: [
            { id: "default", name: "Default" },
            {
                id: "legacy",
                name: "Legacy",
                promptSettings: { ...PRESET_DEFAULTS.promptSettings, sendName: true },
            },
        ],
        characters: [],
    });
    selectPreset("default");
    const page = render({ subMenu: 1 });
    const groupFormatCheckbox = () =>
        [...page.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
            (field) => field.alt === language.formatGroupInSingle,
        );
    expect.soft(groupFormatCheckbox()).toBeUndefined();
    selectPreset("legacy");
    flushSync();
    const checkbox = groupFormatCheckbox();
    expect(checkbox).toHaveProperty("checked", true);
    checkbox!.click();
    flushSync();
    expect(editedPreset.promptSettings.sendName).toBe(false);
    expect(groupFormatCheckbox()).toBeUndefined();
});

it("keeps the OOC toggle editor collapsed behind a count of the preset's forced keys", () => {
    mocks.authFetch.mockImplementation(async () => Response.json({ counts: [] }));
    installFlatDatabase({
        customPromptTemplateToggle: "ooc=OOC mode\nstyle=Answer style=select=Brief,Detailed",
        oocToggles: { ooc: "1", retired: "0" },
        characters: [],
    });
    const section = render({ subMenu: 1 }).querySelector("[data-preset-ooc-toggles]")!;
    const header = section.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const headerText = () => header.textContent!.replace(/\s+/g, " ").trim();
    expect(header.getAttribute("aria-expanded")).toBe("false");
    // A key the definitions no longer hold is still sent, so it counts.
    expect(headerText()).toBe("OOC session toggles 2 forced");
    expect(section.querySelector("[data-ooc-toggle-editor]")).toBeNull();

    header.click();
    flushSync();
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(section.textContent).toContain("These values are forced on the toggles for an OOC session question.");
    const choice = (key: string) => section.querySelector<HTMLSelectElement>(`[data-ooc-toggle="${key}"] select`)!;
    const choose = (key: string, option: number) => {
        choice(key).value = choice(key).options[option].value;
        choice(key).dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
    };
    choose("style", 2);
    expect(editedPreset.oocToggles).toEqual({ ooc: "1", retired: "0", style: "1" });
    expect(headerText()).toBe("OOC session toggles 3 forced");
    choose("ooc", 0);
    choose("style", 0);
    section.querySelector<HTMLButtonElement>('button[aria-label="Remove stale OOC toggle: retired"]')!.click();
    flushSync();
    expect(editedPreset.oocToggles).toEqual({});
    expect(headerText()).toBe("OOC session toggles");
    expect(header.getAttribute("aria-expanded")).toBe("true");
});

it.each(["another preset is selected", "another device deletes it"])(
    "keeps the text typed in a prompt item out of the next preset when %s",
    (way) => {
        vi.useFakeTimers();
        const preset = (id: string, text: string) => ({
            id,
            name: id,
            promptTemplate: [{ type: "plain", type2: "normal", role: "system", text }] as PromptItem[],
        });
        installFlatDatabase({ botPresets: [preset("a", "a prompt"), preset("b", "b prompt")], characters: [] });
        selectPreset("a");
        const page = render();
        [...page.querySelectorAll("button")]
            .find((button) => button.textContent?.trim() === language.promptEditor.expandAll)!
            .click();
        flushSync();
        const change = typeWithPendingChange(page.querySelector("textarea")!, "typed for a");
        const deleted = way === "another device deletes it";
        if (deleted) applyRaw("presets", [preset("b", "b prompt")]);
        else selectPreset("b");
        flushSync();
        expect(change).toHaveBeenCalledOnce();
        expect(editedPreset.id).toBe("b");
        expect(recordData<botPreset[]>("presets")!.map((entry) => entry.promptTemplate![0])).toMatchObject([
            ...(deleted ? [] : [{ text: "typed for a" }]),
            { text: "b prompt" },
        ]);
    },
);

it.each(["text", "textarea"])(
    "stores a forced OOC %s value in its own preset when another preset is selected",
    (kind) => {
        mocks.authFetch.mockImplementation(async () => Response.json({ counts: [] }));
        installFlatDatabase({
            botPresets: ["a", "b"].map((id) => ({
                id,
                name: id,
                customPromptTemplateToggle: `mood=Mood=${kind}`,
                oocToggles: { mood: `${id} mood` },
            })),
            characters: [],
        });
        selectPreset("a");
        const section = render({ subMenu: 1 }).querySelector("[data-preset-ooc-toggles]")!;
        section.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
        flushSync();
        const change = typeWithPendingChange(
            section.querySelector<HTMLInputElement | HTMLTextAreaElement>(
                '[data-ooc-toggle="mood"] :is(input, textarea)',
            )!,
            "typed for a",
        );
        selectPreset("b");
        flushSync();
        expect(change).toHaveBeenCalledOnce();
        expect(recordData<botPreset[]>("presets")!.map((preset) => preset.oocToggles)).toEqual([
            { mood: "typed for a" },
            { mood: "b mood" },
        ]);
    },
);

it("reorders within a preset and discards a drag when its source preset is deleted", async () => {
    vi.useFakeTimers();
    const server = await StoreBackedServer.create({ feed: true });
    mocks.authFetch.mockImplementation(async (path, init, options) => {
        options?.beforeDispatch?.();
        if (path === "/api/tokens/count") {
            const { texts } = JSON.parse(String(init?.body)) as { texts: string[] };
            return Response.json({ counts: texts.map(() => 0) });
        }
        return server.fetch(path, init);
    });

    try {
        server.set(
            "presets",
            "main",
            ["X", "Y"].map((id) => ({
                id,
                name: id,
                promptTemplate: [1, 2, 3].map((row): PromptItem => ({
                    type: "plain",
                    type2: "normal",
                    role: "system",
                    name: `${id}${row}`,
                    text: `${id}${row}`,
                })),
            })),
        );
        server.set("modelPresets", "main", [{ id: "m", name: "Model" }]);
        server.set("personas", "main", [{ id: "u", name: "User" }]);
        server.set("characters", "c", { chaId: "c", type: "character", name: "Character" });
        server.store.applyChanges({
            ops: [],
            chats: [
                {
                    characterId: "c",
                    chatId: "chat",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "chat",
                                name: "Chat",
                                note: "",
                                message: [],
                                localLore: [],
                                promptPresetId: "X",
                                modelPresetId: "m",
                                bindedPersona: "u",
                            },
                        },
                    ],
                },
            ],
        });
        const snapshot = await server.readAllWithChats();
        seedResources(snapshot);
        seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
        installBootRecords(snapshot);
        initializeChats();
        startResourceSync();
        selectCharacter("c");
        selectChat("c", "chat");
        selectPreset("Y");

        const target = render();
        const handles = () => promptHandles(target);
        const displayedOrder = () => handles().map((handle) => handle.querySelector("span")?.textContent);
        const draggingRows = () => handles().filter((handle) => handle.parentElement?.classList.contains("opacity-50"));
        const savedPresets = () => server.record("presets", "main")!.data as botPreset[];
        const savedOrder = (id: string) =>
            savedPresets()
                .find((preset) => preset.id === id)
                ?.promptTemplate?.map((row) => row.name);

        expect(activePreset.id).toBe("X");
        expect(displayedOrder()).toEqual(["Y1", "Y2", "Y3"]);
        const refusedDrag = startDrag(handles()[0]);
        expect(draggingRows()).toHaveLength(1);
        selectPreset("X");
        flushSync();
        refusedDrag(handles()[2], "dragover");
        refusedDrag(handles()[2], "drop");
        expect(draggingRows()).toHaveLength(0);

        // Revisit the source without firing dragend, which also clears the drag state.
        selectPreset("Y");
        flushSync();
        expect.soft(draggingRows()).toHaveLength(0);
        const [source, , destination] = handles();
        const drag = startDrag(source);
        expect.soft(displayedOrder()).toEqual(["Y1", "Y2", "Y3"]);
        drag(destination, "dragover");
        drag(destination, "drop");
        drag(source, "dragend");
        await flushResources();
        expect(displayedOrder()).toEqual(["Y2", "Y3", "Y1"]);
        expect(savedOrder("Y")).toEqual(["Y2", "Y3", "Y1"]);

        const staleSource = handles()[0];
        const staleDrag = startDrag(staleSource);
        server.onFeed = (event) => {
            if (event.type === "change") noteRemoteChanges(event.changes);
        };
        server.set(
            "presets",
            "main",
            savedPresets().filter((preset) => preset.id !== "Y"),
        );
        await vi.advanceTimersByTimeAsync(1500);
        flushSync();
        const fallbackOrder = ["X1", "X2", "X3"];
        expect(displayedOrder()).toEqual(fallbackOrder);

        const fallbackDestination = handles()[2];
        staleDrag(fallbackDestination, "dragover");
        expect.soft(displayedOrder()).toEqual(fallbackOrder);
        staleDrag(fallbackDestination, "drop");
        staleDrag(staleSource, "dragend");
        await flushResources();
        expect.soft(displayedOrder()).toEqual(fallbackOrder);
        expect(savedOrder("X")).toEqual(fallbackOrder);
    } finally {
        selectCharacter(null);
        stopResourceSync();
        server.close();
    }
});
