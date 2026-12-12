// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { saveOverUnseenMemory } from "src/ts/storage/tests/memoryEditorServer";

// `CharConfig`'s fields follow the selected character, which the previous/next character hotkeys
// change while a popup editor stays open. Each field passes its character as the popup's context,
// so a popup opened on one character is preserved after a switch without landing in the next
// one, even when both hold the same text. Mounted over the real records, selection, and popup
// editor; unrelated panels and file loading are doubled.

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        holdFileSrc: () => ({ src: Promise.resolve(""), release: () => {} }),
        getFileSrc: vi.fn(async () => ""),
    }),
);
vi.mock("src/ts/characters", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/characters")>()),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    countTokens: vi.fn(async () => 0),
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/RegexList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));

import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { applyRaw, recordData, patchRawCharacter } from "src/ts/storage/records.svelte";
import PromptPresetSettings from "src/lib/Setting/Pages/PromptPresetSettings.svelte";
import { editedPreset } from "src/ts/storage/settingsViews.svelte";
import CharConfig from "./CharConfig.svelte";
import { normalizeCharacter } from "../../../shared/characters";
import { language } from "src/lang";
import { alertReloadNotice, showHypaV2Alert } from "src/ts/alert";
import { noteGenerationFrame, resetGenerationProgress } from "src/ts/process/generationProgress.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { CharConfigSubMenu, closePopupEditorSession, popUpEditorStore } from "src/ts/stores.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import {
    captureChatBaseline,
    chatNoticeSeq,
    findChat,
    finishIdleChatRefresh,
    hasUnsavedChatWork,
    markChatStale,
    noteRemoteChat,
    seedChats,
    selectChat,
} from "src/ts/storage/chatStore.svelte";
import { selectCharacter, selection } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";

let instance: ReturnType<typeof mount> | null = null;

afterEach(() => {
    if (instance) unmount(instance);
    instance = null;
    closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    resetGenerationProgress();
    document.body.replaceChildren();
    vi.useRealTimers();
});

it("hides the character editor if a stale selection points to an archived group", () => {
    installFlatDatabaseWithChats({ characters: [{ chaId: "c", type: "character", name: "C", chats: [] }] });
    selectCharacter("c");
    CharConfigSubMenu.set(0);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    expect(target.querySelector("textarea")).not.toBeNull();

    patchRawCharacter("c", [["type", "group"]]);
    // Present a stale selection to exercise the editor's own archive boundary.
    selection.characterId = "c";
    try {
        flushSync();
        expect(target.childElementCount).toBe(0);
    } finally {
        selectCharacter(null);
    }
});

it("shows legacy object toggles as empty text and accepts edits", () => {
    const card = normalizeCharacter({ chaId: "c", name: "C", chats: [], customModuleToggle: "weather=Weather" });
    installFlatDatabaseWithChats({ characters: [card] });
    selectCharacter("c");
    CharConfigSubMenu.set(2);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    const input = [...target.querySelectorAll("textarea")].find((el) => el.value === card.customModuleToggle)!;
    patchRawCharacter("c", [["customModuleToggle", {}]]);
    flushSync();
    expect(input.value).toBe("");
    input.value = "time=Time";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(characterList()[0]).toMatchObject({ customModuleToggle: "time=Time" });
});

it("a field's popup writes the character it opened on; a character switch preserves its text without writing to either character", async () => {
    vi.useFakeTimers();
    const previousPopup = { ...popUpEditorStore };
    try {
        installFlatDatabaseWithChats({
            characters: ["c1", "c2"].map((chaId) => ({
                chaId,
                type: "character",
                name: chaId,
                desc: "",
                chatPage: 0,
                chats: [{ id: `${chaId}-chat`, name: "K", note: "", localLore: [], message: [] }],
            })),
        });
        settings.ui.longPressToPopupEditor = true;
        selectCharacter("c1");
        CharConfigSubMenu.set(0);
        const target = document.createElement("div");
        document.body.append(target);
        instance = mount(CharConfig, { target });
        flushSync();
        // The description is the tab's first field.
        const openDescriptionPopup = () => {
            target
                .querySelector("textarea")!
                .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            expect(popUpEditorStore).toMatchObject({ open: true, value: "" });
        };
        const closePopupWith = async (text: string) => {
            popUpEditorStore.value = text;
            closePopupEditorSession(popUpEditorStore.sessionId);
            await vi.advanceTimersByTimeAsync(100);
            flushSync();
            await vi.advanceTimersByTimeAsync(0);
            flushSync();
        };
        const descriptions = () => characterList().map((entry) => (entry as { desc: string }).desc);

        openDescriptionPopup();
        popUpEditorStore.value = "typed for c1";
        selectCharacter("c2");
        flushSync();
        await vi.advanceTimersByTimeAsync(100);
        flushSync();
        expect(popUpEditorStore.open).toBe(false);
        expect(descriptions()).toEqual(["", ""]);
        expect(editorDrafts.records).toMatchObject([{ value: "typed for c1", state: "preserved" }]);

        openDescriptionPopup();
        await closePopupWith("typed for c2");
        expect(descriptions()).toEqual(["", "typed for c2"]);
    } finally {
        popUpEditorStore.open = false;
        await vi.advanceTimersByTimeAsync(100);
        Object.assign(popUpEditorStore, previousPopup);
    }
});

const originalSummary = "old-message\nOriginal summary";
const generatedSummary = "latest-message\nGenerated summary";
const initialRevision = "11111111-2222-4333-8444-555555555555:1:1";
const jobRevision = "11111111-2222-4333-8444-555555555555:1:2";

function mountMemorySettings(chaId: string, algorithm: "supaMemory" | "hypaV2", supaMemoryData = originalSummary) {
    const chat = { chaId, chatId: "memory-chat" };
    installFlatDatabaseWithChats({
        characters: [
            normalizeCharacter({
                chaId,
                type: "character",
                name: chaId,
                chats: [
                    {
                        id: chat.chatId,
                        name: "Memory",
                        note: "",
                        localLore: [],
                        message: [],
                        supaMemoryData,
                    },
                ],
            }),
        ],
    });
    seedChats([{ characterId: chaId, id: chat.chatId, revision: initialRevision }], []);
    settings.ui.memoryAlgorithmType = algorithm;
    settings.memoryTranslateMedia.hypav2 = algorithm === "hypaV2";
    selectCharacter(chaId);
    selectChat(chaId, chat.chatId);
    CharConfigSubMenu.set(2);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    return { chat, target, workQueued: () => hasUnsavedChatWork((id) => id === chaId) };
}

function mountSupaMemory(chaId: string) {
    const editor = mountMemorySettings(chaId, "supaMemory");
    const input = [...editor.target.querySelectorAll("textarea")].find((field) => field.value === originalSummary)!;
    expect(input.value).toBe(originalSummary);
    const edit = (text: string) => {
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    return { ...editor, input, edit };
}

it("opens legacy HypaMemory checkpoints for independent edits without rewriting stored prefixes", () => {
    const latest = { id: "b", supa: "Recent", hypa: ["first", "next"] };
    const older = { id: "a", supa: "Earlier", hypa: [] };
    const memory = "hypa:\n" + JSON.stringify([latest, { ...older, hypaPrefix: 1 }]);
    const { chat, target, workQueued } = mountMemorySettings("hypa", "supaMemory", memory);
    const editor = [...target.querySelectorAll("textarea")].find((field) => field.value.startsWith("hypa:"))!;
    expect(JSON.parse(editor.value.slice("hypa:\n".length))).toEqual([latest, { ...older, hypa: ["first"] }]);
    expect(findChat(chat)?.supaMemoryData).toBe(memory);
    expect(workQueued()).toBe(false);
});

it("shows the job's summary in the open SupaMemory editor after an unseen memory write", async () => {
    const { chat, input, edit } = mountSupaMemory("stale-supa");
    const notice = vi.mocked(alertReloadNotice).mockClear();
    const { stored, reread } = await saveOverUnseenMemory(chat, { supaMemoryData: generatedSummary }, () => {
        expect(input.readOnly).toBe(false);
        edit("old-message\nCorrection from the old copy");
    });
    expect(stored.supaMemoryData).toBe(generatedSummary);
    expect(reread).toBe(true);
    flushSync();
    expect(input.value).toBe(generatedSummary);
    expect(notice).toHaveBeenCalledExactlyOnceWith(language.memoryEditRefused);
});

it("fences the SupaMemory editor until the generated summary and its cursor arrive", () => {
    const { chat, target, input, edit, workQueued } = mountSupaMemory("supa");
    const expectReadOnly = (notice: string) => {
        expect(input.readOnly).toBe(true);
        expect(input.disabled).toBe(false);
        expect(target.textContent).toContain(notice);
        edit("refused edit");
        expect(findChat(chat)?.supaMemoryData).toBe(originalSummary);
        expect(workQueued()).toBe(false);
    };
    expect(input.readOnly).toBe(false);
    const release = beginLocalSend(chat)!;
    try {
        flushSync();
        expectReadOnly(language.chatGenerating);
    } finally {
        release();
    }
    flushSync();
    expect(input.readOnly).toBe(false);

    const job = { jobId: "summary-job", characterId: chat.chaId, chatId: chat.chatId };
    noteGenerationFrame({
        ...job,
        state: "running",
        kind: "send",
        clientId: "other-tab",
        startedAt: 1,
        at: 1,
    });
    flushSync();
    expectReadOnly(language.chatGenerating);
    expect(noteRemoteChat(chat, jobRevision)).toBe("noticed");
    noteGenerationFrame({ ...job, state: "ended" });
    flushSync();
    expectReadOnly(language.memoryTasks.awaitingSync);

    const data = { ...captureChatBaseline(chat).chat, supaMemoryData: generatedSummary };
    expect(
        finishIdleChatRefresh(
            { characterId: chat.chaId, id: chat.chatId, revision: jobRevision, data },
            chatNoticeSeq(chat),
            initialRevision,
        ),
    ).toBe(true);
    flushSync();
    expect(input.readOnly).toBe(false);
    expect(input.value).toBe(generatedSummary);
    expect(workQueued()).toBe(false);
    edit(input.value + "\nManual correction");
    expect(findChat(chat)?.supaMemoryData).toBe("latest-message\nGenerated summary\nManual correction");
    expect(workQueued()).toBe(true);
});

it("opens the sidebar HypaV2 dialog during generation and initializes absent memory when idle", () => {
    const { chat, target, workQueued } = mountMemorySettings("hypa-sidebar", "hypaV2");
    const open = [...target.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.hypaMemoryV2Modal,
    )!;
    const show = vi.mocked(showHypaV2Alert);
    show.mockClear();
    const release = beginLocalSend(chat)!;
    try {
        flushSync();
        open.click();
        expect(show).toHaveBeenCalledTimes(1);
        expect(findChat(chat)?.hypaV2Data).toBeUndefined();
        expect(workQueued()).toBe(false);
    } finally {
        release();
    }
    flushSync();
    open.click();
    expect(show).toHaveBeenCalledTimes(2);
    expect(findChat(chat)?.hypaV2Data).toEqual({ lastMainChunkID: 0, mainChunks: [], chunks: [] });
});

it.each(["a revision notice", "a stale mark"] as const)(
    "pauses the open SupaMemory editor when %s arrives after the generation fence falls",
    (reason) => {
        const { chat, target, input, edit, workQueued } = mountSupaMemory(reason);
        const job = { jobId: "summary-job", characterId: chat.chaId, chatId: chat.chatId };
        noteGenerationFrame({ ...job, state: "running", kind: "send", clientId: "other-tab", startedAt: 1, at: 1 });
        flushSync();
        expect(input.readOnly).toBe(true);
        resetGenerationProgress();
        flushSync();
        expect(input.readOnly).toBe(false);

        const notice = reason === "a revision notice";
        if (notice) expect(noteRemoteChat(chat, jobRevision)).toBe("noticed");
        else expect(markChatStale(chat)).toBe(true);
        flushSync();
        expect(input.readOnly).toBe(true);
        expect(target.textContent).toContain(language.memoryTasks.awaitingSync);
        edit("refused while awaiting the read");
        expect(findChat(chat)?.supaMemoryData).toBe(originalSummary);
        expect(workQueued()).toBe(false);

        const data = captureChatBaseline(chat).chat;
        if (notice) data.supaMemoryData = generatedSummary;
        expect(
            finishIdleChatRefresh(
                { characterId: chat.chaId, id: chat.chatId, revision: notice ? jobRevision : initialRevision, data },
                chatNoticeSeq(chat),
                initialRevision,
            ),
        ).toBe(true);
        flushSync();
        expect(input.readOnly).toBe(false);
        expect(input.value).toBe(notice ? generatedSummary : originalSummary);
        expect(target.textContent).not.toContain(language.memoryTasks.awaitingSync);
        expect(workQueued()).toBe(false);
    },
);

it.each(["Description", "Main Prompt"] as const)(
    "preserves the %s popup when its real backing field is remotely replaced",
    async (field) => {
        vi.useFakeTimers();
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    desc: "stored description",
                    chats: [{ id: "k", name: "K", note: "", localLore: [], message: [] }],
                },
            ],
            botPresets: [{ id: "p", name: "P", mainPrompt: "stored prompt" }],
        });
        selectCharacter("c");
        CharConfigSubMenu.set(0);
        settings.ui.longPressToPopupEditor = true;
        const target = document.createElement("div");
        document.body.append(target);
        settings.ui.useLegacyGUI = true;
        instance = field === "Description" ? mount(CharConfig, { target }) : mount(PromptPresetSettings, { target });
        flushSync();
        const base = field === "Description" ? "stored description" : "stored prompt";
        const textarea = [...target.querySelectorAll("textarea")].find((field) => field.value === base)!;
        expect(textarea).toBeDefined();
        textarea.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(popUpEditorStore).toMatchObject({ open: true, value: base });
        popUpEditorStore.value = "My unsaved text";
        if (field === "Description") patchRawCharacter("c", [["desc", "Remote replacement"]]);
        else {
            const presets = JSON.parse(JSON.stringify(recordData("presets")));
            presets[0].mainPrompt = "Remote replacement";
            applyRaw("presets", presets);
        }
        flushSync();
        await tick();
        expect(popUpEditorStore.open).toBe(false);
        expect(field === "Description" ? (characterList()[0] as { desc: string }).desc : editedPreset.mainPrompt).toBe(
            "Remote replacement",
        );
        expect(textarea.value).toBe("Remote replacement");
        expect(editorDrafts.records).toHaveLength(1);
        expect(editorDrafts.records[0]).toMatchObject({ base, value: "My unsaved text", state: "conflicted" });
    },
);
