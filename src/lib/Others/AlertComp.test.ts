// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    alertInput,
    alertRequestData,
    alertSelect,
    alertWait,
    dismissReloadNotice,
    reloadNotice,
    showHypaV2Alert,
    type alertData,
} from "src/ts/alert";
import { saveOverUnseenMemory } from "src/ts/storage/tests/memoryEditorServer";
import { NEXT_DIALOG_GAP_MS, type AlertDialog } from "src/ts/alertQueue";
import { streamToFile } from "src/ts/drive/streamToFile";
import { LocalWriter } from "src/ts/globalApi.svelte";
import { initHotkey } from "src/ts/hotkey";
import { noteGenerationFrame, resetGenerationProgress } from "src/ts/process/generationProgress.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { alertStore, settingsOpen } from "src/ts/stores.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { findCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import {
    applyServerGeneration,
    assembleChats,
    captureChatBaseline,
    chatNoticeSeq,
    endServerJob,
    findChat,
    finishIdleChatRefresh,
    hasUnsavedChatWork,
    noteRemoteChat,
    noteRemoteStreaming,
    seedChats,
    selectChat,
    setChatMeta,
    setChatWorkListener,
} from "src/ts/storage/chatStore.svelte";
import SideChatList from "src/lib/SideBars/SideChatList.svelte";
import AlertComp from "./AlertComp.svelte";
import { language } from "src/lang";
import { startPopupEditorSession, closePopupEditorSession, popUpEditorStore } from "src/ts/popupEditorSession.svelte";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import * as sourcemap from "src/ts/sourcemap";
import * as tokenizer from "src/ts/tokenizer";

const dialogs: AlertDialog[] = [];
let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;
let composer: HTMLTextAreaElement;
let sidebar: ReturnType<typeof mount> | undefined;

function open(data: alertData) {
    const dialog = alertStore.open(data);
    dialogs.push(dialog);
    return dialog;
}

async function showAlert() {
    component = mount(AlertComp, { target });
    flushSync();
    await tick();
}

async function hideAlert() {
    if (component) {
        await unmount(component);
        component = undefined;
    }
    await tick();
}

function dialogPanel() {
    const panel = target.querySelector<HTMLDivElement>("[data-alert-dialog] > div");
    expect(panel).not.toBeNull();
    return panel!;
}

function stroke(key: string) {
    const active = document.activeElement!;
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    active.dispatchEvent(event);
    active.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    return event;
}

beforeAll(() => {
    initHotkey();
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    installFlatDatabase({ characters: [], botPresets: [{ id: "preset", name: "Preset" }] });
    settingsOpen.set(false);
    window.dispatchEvent(new Event("blur"));
    target = document.createElement("div");
    composer = document.createElement("textarea");
    composer.className = "text-input-area";
    document.body.append(composer, target);
    composer.focus();
});

afterEach(async () => {
    resetGenerationProgress();
    setChatWorkListener(null);
    for (const dialog of dialogs.splice(0)) dialog.cancel();
    alertStore.answer("");
    await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
    alertStore.answer("");
    alertStore.clearStatus();
    if (sidebar) await unmount(sidebar);
    sidebar = undefined;
    await hideAlert();
    closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
    document.body.replaceChildren();
    window.dispatchEvent(new Event("blur"));
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it.each([0, 1])("keeps version action %i at its original index when a label contains pipes", async (index) => {
    const text = language.characterVersions;
    const display = text.activateAsk("1.0||beta");
    const choices = [text.activateKeepChats, text.activateMoveChats];
    const answer = alertSelect(choices, display);
    await showAlert();
    const panel = dialogPanel();
    const buttons = Array.from(panel.querySelectorAll("button"));
    expect(panel.textContent).toContain(display);
    expect(buttons.map((button) => button.textContent.trim())).toEqual(choices);
    buttons[index].click();
    await expect(answer).resolves.toBe(String(index));
});

it.each(["Keep||Move", "__DISPLAY__Select||Keep||Move"])("accepts a legacy select message %s", async (msg) => {
    const dialog = open({ type: "select", msg });
    await showAlert();
    const buttons = Array.from(dialogPanel().querySelectorAll("button"));
    expect(buttons.map((button) => button.textContent.trim())).toEqual(["Keep", "Move"]);
    buttons[0].click();
    await expect(dialog.closed).resolves.toBe("0");
});

it("keeps a literal display prefix and pipes in option labels", async () => {
    const choices = ["__DISPLAY__1||2", "a|", "b"];
    const answer = alertSelect(choices);
    await showAlert();
    const buttons = Array.from(dialogPanel().querySelectorAll("button"));
    expect(buttons.map((button) => button.textContent.trim())).toEqual(choices);
    buttons[1].click();
    await expect(answer).resolves.toBe("1");
});

describe("dialogs keep their requested character and chat", () => {
    const ref = (chaId: string) => ({ chaId, chatId: `chat-${chaId}` });
    const memory = (owner: string) => ({
        lastMainChunkID: 1,
        chunks: [{ mainChunkID: 1, text: `${owner} chunk` }],
        mainChunks: [
            { id: 1, text: `${owner} summary`, chatMemos: [`message-${owner}`], lastChatMemo: `message-${owner}` },
        ],
    });
    function installChats(extraChat = false) {
        installFlatDatabaseWithChats({
            characters: ["a", "b", "c"].map((id) => ({
                chaId: id,
                type: "character",
                name: id,
                firstMessage: `Greeting ${id}`,
                alternateGreetings: [`Greeting ${id}`],
                chatFolders: [],
                chats: (id === "a" && extraChat ? ["a", "a-other"] : [id]).map((owner) => ({
                    id: `chat-${owner}`,
                    name: `Chat ${owner}`,
                    fmIndex: 0,
                    message: [{ chatId: `message-${owner}`, role: "user", data: `Branch ${owner}` }],
                    hypaV2Data: memory(owner),
                })),
            })),
        });
        select("a");
    }
    function select(id: string) {
        selectCharacter(id);
        selectChat(id, `chat-${id}`);
        flushSync();
    }
    async function showQueued(blocker: AlertDialog) {
        blocker.cancel();
        await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
        await showAlert();
    }
    function edit(text: string) {
        const input = target.querySelector<HTMLTextAreaElement>("textarea")!;
        expect(input).not.toBeNull();
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    function memoryTab(label: "Chunks" | "Summarized") {
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
        flushSync();
        return target.querySelector<HTMLTextAreaElement>("textarea")!;
    }
    const initialRevision = "11111111-2222-4333-8444-555555555555:1:1";
    const jobRevision = "11111111-2222-4333-8444-555555555555:1:2";
    async function openMemoryFor(chaId: string) {
        const chat = ref(chaId);
        installChats();
        seedChats([{ characterId: chaId, id: chat.chatId, revision: initialRevision }], []);
        select(chaId);
        showHypaV2Alert();
        await showAlert();
        return chat;
    }

    it.each(["this tab's job", "the change feed"])(
        "disables Create a Copy when %s locks a message after Chat Options opens",
        async (origin) => {
            installChats(true);
            const chat = { chaId: "a", chatId: "chat-a-other" };
            const listTarget = document.createElement("div");
            document.body.append(listTarget);
            sidebar = mount(SideChatList, { target: listTarget, props: { chara: findCharacter(chat.chaId)! } });
            flushSync();
            listTarget.querySelector<HTMLElement>(`[data-risu-chat-id="${chat.chatId}"] [role="button"]`)!.click();
            await showAlert();
            const copy = [...dialogPanel().querySelectorAll("button")].find(
                (button) => button.textContent?.trim() === language.createCopy,
            )!;
            expect(copy.disabled).toBe(false);

            const message = { messageId: "message-a-other", generationId: `reply-${origin}`, seq: 1 };
            const jobId = "job-a-other";
            const feed = { characterId: chat.chaId, id: chat.chatId };
            const fromJob = origin === "this tab's job";
            if (fromJob) applyServerGeneration(chat, { ...message, jobId, text: "The door opened and" });
            else noteRemoteStreaming([{ ...feed, streaming: [message] }]);
            try {
                flushSync();
                expect(copy.disabled).toBe(true);
            } finally {
                if (fromJob) endServerJob(jobId);
                else noteRemoteStreaming([{ ...feed, streaming: [] }]);
            }
            flushSync();
            expect(copy.disabled).toBe(false);
        },
    );

    it("shares the main greeting branch when an alternate greeting index is out of range", async () => {
        installChats(true);
        setChatMeta(ref("a"), { fmIndex: 99 });
        setChatMeta({ chaId: "a", chatId: "chat-a-other" }, { fmIndex: -1 });
        open({ type: "branches", msg: "", chaId: "a" });
        await showAlert();

        const nodes = target.querySelectorAll<HTMLElement>('[role="table"]');
        expect(nodes).toHaveLength(3); // One greeting with a reply in each branch.
        nodes[2].dispatchEvent(new MouseEvent("mouseenter"));
        flushSync();
        expect(target.textContent).toContain("Branch a-other");
    });

    it("shows the requested character's branches after selection changes while queued and while open", async () => {
        installChats();
        const blocker = open({ type: "normal", msg: "Before branches" });
        const listTarget = document.createElement("div");
        document.body.append(listTarget);
        sidebar = mount(SideChatList, { target: listTarget, props: { chara: findCharacter("a")! } });
        flushSync();
        listTarget.querySelector<HTMLButtonElement>("button:has(.lucide-split)")!.click();
        select("b");
        await showQueued(blocker);

        function hoverMessage() {
            const nodes = target.querySelectorAll<HTMLElement>('[role="table"]');
            expect(nodes).toHaveLength(2); // Greeting and the one message of character a.
            nodes[1].dispatchEvent(new MouseEvent("mouseenter"));
            flushSync();
            expect(target.textContent).toContain("Branch a");
            expect(target.textContent).not.toContain("Branch b");
            expect(target.textContent).not.toContain("Branch c");
            nodes[1].dispatchEvent(new MouseEvent("mouseleave"));
            flushSync();
        }
        hoverMessage();
        select("c");
        await tick();
        hoverMessage();
    });

    it("updates greeting branches and loads new active chats while the dialog is open", async () => {
        installChats(true);
        setChatMeta(ref("a"), { fmIndex: -1 });
        const load = vi.spyOn(chatStore, "loadChats").mockResolvedValue([]);
        open({ type: "branches", msg: "", chaId: "a" });
        await showAlert();

        const nodes = () => target.querySelectorAll('[role="table"]');
        // The main and alternate greetings initially share a root.
        expect(nodes()).toHaveLength(3);
        expect(load).not.toHaveBeenCalled();
        updateCharacter("a", { alternateGreetings: ["A different greeting"] });
        flushSync();
        expect(nodes()).toHaveLength(4);
        expect(load).not.toHaveBeenCalled();

        const ids = ["chat-a", "chat-a-other", "new-chat"];
        expect(
            chatStore.applyRemoteCollection({
                characterId: "a",
                order: { characterId: "a", revision: initialRevision, ids },
                chats: ids.map((id) => ({ characterId: "a", id, name: id, revision: initialRevision, fmIndex: 0 })),
            }),
        ).toBe(true);
        flushSync();
        expect(chatStore.activeChatList("a").map(({ id }) => id)).toEqual(ids);
        expect(findChat({ chaId: "a", chatId: "new-chat" })).toBeUndefined();
        expect(load).toHaveBeenCalledExactlyOnceWith("a");
    });

    it("shows and saves HypaV2 chunks and summaries to the requested chat across queued and open selection changes", async () => {
        installChats(true);
        const blocker = open({ type: "normal", msg: "Before memory" });
        showHypaV2Alert();
        select("b");
        await showQueued(blocker);
        expect(target.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("a chunk");
        edit("a chunk edited");

        selectCharacter("a");
        selectChat("a", "chat-a-other");
        flushSync();
        expect(target.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("a chunk edited");
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Summarized")!.click();
        flushSync();
        expect(target.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("a summary");
        edit("a summary edited");

        expect(findChat(ref("a"))?.hypaV2Data).toEqual({
            ...memory("a"),
            chunks: [{ mainChunkID: 1, text: "a chunk edited" }],
            mainChunks: [{ ...memory("a").mainChunks[0], text: "a summary edited" }],
        });
        expect(findChat(ref("b"))?.hypaV2Data).toEqual(memory("b"));
        expect(findChat(ref("c"))?.hypaV2Data).toEqual(memory("c"));
        expect(findChat({ chaId: "a", chatId: "chat-a-other" })?.hypaV2Data).toEqual(memory("a-other"));

        setChatMeta(ref("a"), {}, ["hypaV2Data"]);
        const work = vi.fn();
        setChatWorkListener(work);
        expect(() => flushSync()).not.toThrow();
        expect(target.querySelector("textarea")).toBeNull();
        expect(work).not.toHaveBeenCalled();
    });

    it("keeps a HypaV2 parent below its popup and preserves the child before parent teardown", async () => {
        installChats();
        showHypaV2Alert();
        await showAlert();
        const layer = target.querySelector<HTMLElement>("[data-alert-dialog]")!;
        expect(getComputedStyle(layer).zIndex).toBe("1100");
        const field = target.querySelector("textarea")!;
        const handle = startPopupEditorSession(field.value, undefined, undefined, undefined, { opener: field });
        popUpEditorStore.value = "Unsaved child text";
        flushSync();
        expect(popUpEditorStore.parentAlert).toBe(alertStore.visibleHandle());
        expect(getComputedStyle(layer).zIndex).toBe("1100");
        alertStore.visibleHandle()!.cancel();
        expect(popUpEditorStore.open).toBe(false);
        expect(layer.isConnected).toBe(true);
        expect(editorDrafts.records).toMatchObject([{ value: "Unsaved child text", state: "preserved" }]);
        expect(await handle.closed).toMatchObject({ reason: "invalidate", value: "Unsaved child text" });
        expect(findChat(ref("a"))?.hypaV2Data).toEqual(memory("a"));
    });

    it("keeps both HypaV2 lists read-only during generation and edits the chunks delivered by the idle read", async () => {
        const chat = await openMemoryFor("b");
        const original = memory(chat.chaId);
        const job = { jobId: "preview", characterId: chat.chaId, chatId: chat.chatId };
        const workQueued = () => hasUnsavedChatWork((id) => id === chat.chaId);
        const expectReadOnly = (notice: string) => {
            for (const tab of ["Chunks", "Summarized"] as const) {
                const input = memoryTab(tab);
                expect(input.readOnly, tab).toBe(true);
                expect(input.disabled, tab).toBe(false);
                expect(dialogPanel().querySelector('[role="status"]')?.textContent).toBe(notice);
                edit("refused edit");
                expect(workQueued()).toBe(false);
                expect(findChat(chat)?.hypaV2Data).toEqual(original);
            }
        };

        const release = beginLocalSend(chat)!;
        try {
            flushSync();
            expectReadOnly(language.chatGenerating);
        } finally {
            release();
        }
        expect(memoryTab("Chunks").readOnly).toBe(false);

        noteGenerationFrame({ ...job, state: "running", kind: "preview", clientId: "other-tab", startedAt: 1, at: 1 });
        flushSync();
        expectReadOnly(language.chatGenerating);
        expect(noteRemoteChat(chat, jobRevision)).toBe("noticed");
        noteGenerationFrame({ ...job, state: "ended" });
        flushSync();
        expectReadOnly(language.memoryTasks.awaitingSync);

        const data = captureChatBaseline(chat).chat;
        data.hypaV2Data = {
            lastMainChunkID: 2,
            chunks: [...original.chunks, { mainChunkID: 2, text: "generated chunk" }],
            mainChunks: [
                { id: 2, text: "generated summary", chatMemos: ["new-message"], lastChatMemo: "new-message" },
                ...original.mainChunks,
            ],
        };
        expect(
            finishIdleChatRefresh(
                { characterId: chat.chaId, id: chat.chatId, revision: jobRevision, data },
                chatNoticeSeq(chat),
                initialRevision,
            ),
        ).toBe(true);
        flushSync();
        expect(workQueued()).toBe(false);

        const chunks = memoryTab("Chunks");
        expect(chunks.readOnly).toBe(false);
        expect([...target.querySelectorAll("textarea")].map((field) => field.value)).toEqual([
            "b chunk",
            "generated chunk",
        ]);
        edit("corrected chunk");
        const summaries = memoryTab("Summarized");
        expect(summaries.readOnly).toBe(false);
        expect(summaries.value).toBe("generated summary");
        edit("generated summary corrected");
        expect(findChat(chat)?.hypaV2Data).toEqual({
            lastMainChunkID: 2,
            chunks: [
                { mainChunkID: 1, text: "corrected chunk" },
                { mainChunkID: 2, text: "generated chunk" },
            ],
            mainChunks: [
                { ...data.hypaV2Data.mainChunks[0], text: "generated summary corrected" },
                original.mainChunks[0],
            ],
        });
        expect(workQueued()).toBe(true);
    });

    it("pauses the open HypaV2 dialog when a revision notice arrives after disconnect", async () => {
        const chat = await openMemoryFor("c");
        const job = { jobId: "summary-job", characterId: chat.chaId, chatId: chat.chatId };
        noteGenerationFrame({ ...job, state: "running", kind: "send", clientId: "other-tab", startedAt: 1, at: 1 });
        flushSync();
        const input = target.querySelector<HTMLTextAreaElement>("textarea")!;
        expect(input.readOnly).toBe(true);
        resetGenerationProgress();
        flushSync();
        expect(input.readOnly).toBe(false);

        expect(noteRemoteChat(chat, jobRevision)).toBe("noticed");
        flushSync();
        expect(input.readOnly).toBe(true);
        expect(dialogPanel().querySelector('[role="status"]')?.textContent).toBe(language.memoryTasks.awaitingSync);
        edit("refused after reconnect");
        const workQueued = () => hasUnsavedChatWork((id) => id === chat.chaId);
        expect(workQueued()).toBe(false);
        expect(findChat(chat)?.hypaV2Data).toEqual(memory("c"));

        const data = captureChatBaseline(chat).chat;
        data.hypaV2Data!.chunks[0].text = "generated while disconnected";
        expect(
            finishIdleChatRefresh(
                { characterId: chat.chaId, id: chat.chatId, revision: jobRevision, data },
                chatNoticeSeq(chat),
                initialRevision,
            ),
        ).toBe(true);
        flushSync();
        expect(input.readOnly).toBe(false);
        expect(input.value).toBe("generated while disconnected");
        expect(dialogPanel().querySelector('[role="status"]')).toBeNull();
        expect(workQueued()).toBe(false);
    });

    it("shows the job's chunks in the open HypaV2 editor after an unseen memory write", async () => {
        const chat = await openMemoryFor("a");
        const hypaV2Data = memory("a");
        hypaV2Data.chunks[0].text = "New job chunk";
        try {
            const { stored, reread } = await saveOverUnseenMemory(chat, { hypaV2Data }, () => {
                expect(target.querySelector("textarea")!.readOnly).toBe(false);
                edit("Correction from the old copy");
            });
            expect(stored.hypaV2Data).toEqual(hypaV2Data);
            expect(reread).toBe(true);
            flushSync();
            expect(target.querySelector("textarea")!.value).toBe("New job chunk");
            expect(get(reloadNotice)).toBe(language.memoryEditRefused);
        } finally {
            dismissReloadNotice();
        }
    });

    it.each(["unloaded", "without memory"])(
        "shows no HypaV2 editor and writes nothing when the requested chat is %s",
        async (state) => {
            installChats();
            const blocker = open({ type: "normal", msg: "Before unavailable memory" });
            showHypaV2Alert();
            select("b");
            if (state === "without memory") {
                setChatMeta(ref("a"), {}, ["hypaV2Data"]);
            } else {
                const otherChat = JSON.parse(JSON.stringify(findChat(ref("b"))!));
                assembleChats(
                    [{ chaId: "a" }, { chaId: "b" }],
                    [
                        { characterId: "a", id: "chat-a", revision: "r1", name: "Chat a", fmIndex: 0 },
                        { characterId: "b", id: "chat-b", revision: "r1", trashedAt: null, data: otherChat },
                    ],
                    [
                        { characterId: "a", revision: "o1", ids: ["chat-a"] },
                        { characterId: "b", revision: "o1", ids: ["chat-b"] },
                    ],
                );
                expect(findChat(ref("a"))).toBeUndefined();
            }
            const work = vi.fn();
            setChatWorkListener(work);
            await showQueued(blocker);

            expect(target.querySelector("textarea")).toBeNull();
            expect(work).not.toHaveBeenCalled();
            expect(findChat(ref("b"))?.hypaV2Data).toEqual(memory("b"));
            expect(findChat(ref("a"))?.hypaV2Data).toBeUndefined();
        },
    );
});

it("offers only tokens, metadata and the saved prompt in the generation info dialog", async () => {
    vi.spyOn(tokenizer, "tokenize").mockResolvedValue(1);
    alertRequestData({
        idx: 1,
        genInfo: { generationId: "reply-id", model: "Model A", inputTokens: 20, outputTokens: 10, maxContext: 100 },
        message: {
            role: "char",
            data: "Reply",
            // Imported messages can carry malformed entries alongside valid ones.
            promptInfo: {
                promptToggles: [null, { key: "Style", value: "Short" }],
                promptText: [null, { role: "user", content: "Saved prompt" }],
            },
        },
    });
    await showAlert();

    const panel = dialogPanel();
    const buttons = [...panel.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent.trim())).toEqual([
        language.tokens,
        language.metaData,
        language.prompt,
        "✖",
    ]);
    const [tokens, metadata, prompt, close] = buttons;
    expect(panel.textContent).toContain(`20 ${language.tokens}`);
    metadata.click();
    await tick();
    expect(panel.textContent).toContain("reply-id");
    prompt.click();
    await tick();
    expect(panel.textContent).toContain("Style");
    expect(panel.textContent).toContain("Short");
    expect(panel.textContent).toContain("Saved prompt");
    tokens.click();
    await tick();
    expect(panel.textContent).toContain(`10 ${language.tokens}`);
    close.click();
    expect(alertStore.hasDialogs()).toBe(false);
});

describe("alert dialog focus and keyboard answers", () => {
    it("renders alertInput's secret option as a marker on its visible field and leaves ordinary prompts unmarked", async () => {
        for (const secret of [true, false]) {
            const answer = alertInput("Value", undefined, "Initial value", secret ? { secret: true } : undefined);
            await showAlert();
            const input = target.querySelector<HTMLInputElement>("#alert-input")!;
            expect(input.type).toBe("text");
            expect(input.hasAttribute("data-plugin-secret")).toBe(secret);
            expect(input.value).toBe("Initial value");
            input.value = "Typed value";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await tick();
            stroke("Enter");
            await expect(answer).resolves.toBe("Typed value");
            await hideAlert();
            await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
        }
    });

    it.each([
        ["Enter", "yes"],
        ["Escape", ""],
    ])("takes focus from the composer so a fresh %s answers an ask dialog, then returns focus", async (key, answer) => {
        expect(document.activeElement).toBe(composer);
        const dialog = open({ type: "ask", msg: "Continue?" });
        await showAlert();
        expect(document.activeElement).toBe(dialogPanel());

        expect(stroke(key).defaultPrevented).toBe(true);
        expect(alertStore.hasDialogs()).toBe(false);
        await expect(dialog.closed).resolves.toBe(answer);
        await hideAlert();
        expect(document.activeElement).toBe(composer);
    });

    it("returns focus to the original composer only after the queued dialogs finish, across unmounts", async () => {
        const first = open({ type: "normal", msg: "First notice" });
        const second = open({ type: "ask", msg: "Continue?" });
        await showAlert();
        expect(document.activeElement).toBe(dialogPanel());
        stroke("Enter");
        expect(alertStore.dialogVisible()).toBe(false);
        await expect(first.closed).resolves.toBe("yes");

        // App unmounts AlertComp while the queue publishes type "none" between dialogs.
        await hideAlert();
        expect(alertStore.hasDialogs()).toBe(true);
        expect(document.activeElement).not.toBe(composer);
        await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
        await showAlert();
        expect(document.activeElement).toBe(dialogPanel());
        stroke("Escape");
        expect(alertStore.hasDialogs()).toBe(false);
        await expect(second.closed).resolves.toBe("");
        await hideAlert();
        expect(document.activeElement).toBe(composer);
    });

    it("preserves focus moved elsewhere before the last dialog closes", async () => {
        const dialog = open({ type: "ask", msg: "Continue?" });
        await showAlert();
        expect(document.activeElement).toBe(dialogPanel());
        const other = document.createElement("input");
        document.body.append(other);
        other.focus();
        dialog.cancel();
        await expect(dialog.closed).resolves.toBe("");
        await hideAlert();
        expect(document.activeElement).toBe(other);
    });

    it("runs Cancel on a cancellable wait and removes the button on a plain wait", async () => {
        const onCancel = vi.fn();
        alertWait("Uploading", undefined, onCancel);
        await showAlert();
        const buttons = () =>
            [...target.querySelectorAll("button")].filter((button) => button.textContent?.trim() === language.cancel);
        expect(buttons()).toHaveLength(1);
        buttons()[0].click();
        expect(onCancel).toHaveBeenCalledOnce();

        alertWait("Saving");
        flushSync();
        expect(target.textContent).toContain("Saving");
        expect(target.querySelector("button")).toBeNull();
    });

    it("leaves the composer focused when wait and progress overlays appear", async () => {
        for (const type of ["wait", "progress"] as const) {
            alertStore.set({ type, msg: "Working", submsg: "50" });
            await showAlert();
            expect(dialogPanel().textContent).toContain("Working");
            expect(document.activeElement).toBe(composer);
            alertStore.clearStatus();
            await hideAlert();
        }
    });

    it.each([
        ["Enter", "Edited answer"],
        ["Escape", ""],
    ])("focuses an input dialog's own field and answers a fresh %s there", async (key, answer) => {
        const dialog = open({ type: "input", msg: "Name", defaultValue: "Initial answer" });
        await showAlert();
        const input = target.querySelector<HTMLInputElement>("#alert-input")!;
        expect(input).not.toBeNull();
        expect(document.activeElement).toBe(input);

        composer.focus();
        expect(stroke("Enter").defaultPrevented).toBe(false);
        expect(alertStore.dialogVisible()).toBe(true);
        input.focus();
        input.value = "Edited answer";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await tick();
        expect(stroke(key).defaultPrevented).toBe(true);
        expect(alertStore.hasDialogs()).toBe(false);
        await expect(dialog.closed).resolves.toBe(answer);
        await hideAlert();
        expect(document.activeElement).toBe(composer);
    });
});

describe("streamed download waits", () => {
    function download() {
        const cancel = vi.fn();
        const sink = { abort: vi.fn(), close: vi.fn() };
        vi.spyOn(LocalWriter.prototype, "init").mockImplementation(async function () {
            this.writer = new WritableStream<Uint8Array>(sink).getWriter();
            return true;
        });
        let source: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                source = controller;
            },
            cancel,
        });
        const result = streamToFile(new Response(body), "Saving", "Archive");
        return { source, result, cancel, sink };
    }

    it.each(["before", "after"])("restores Cancel when Escape closes an error %s the first chunk", async (when) => {
        const { source, result, cancel, sink } = download();
        if (when === "after") source.enqueue(new Uint8Array(1024));
        await vi.advanceTimersByTimeAsync(0);
        await showAlert();
        const wait = get(alertStore);
        expect(wait.msg).toBe(when === "after" ? "Saving... (1.0 KB)" : "Saving...");

        open({ type: "error", msg: "Generation failed" });
        await tick();
        expect(dialogPanel().textContent).toContain("Generation failed");
        stroke("Escape");
        await tick();
        // No new bytes arrive to refresh the wait after Escape's toast.
        expect(get(alertStore)).toBe(wait);
        const button = dialogPanel().querySelector("button");
        expect(button?.textContent.trim()).toBe(language.cancel);
        button!.click();
        await expect(result).resolves.toBeNull();
        expect(cancel).toHaveBeenCalledOnce();
        expect(sink.abort).toHaveBeenCalledOnce();
        expect(sink.close).not.toHaveBeenCalled();
        expect(alertStore.status()).toBeNull();
    });

    it.each(["completes", "fails"])("retires the hidden wait when a download %s behind a dialog", async (outcome) => {
        const { source, result } = download();
        const dialog = open({ type: "ask", msg: "Continue?" });
        if (outcome === "completes") {
            source.close();
            await expect(result).resolves.toBe(true);
        } else {
            source.error(new Error("Disconnected"));
            await expect(result).rejects.toThrow("Disconnected");
        }
        expect(alertStore.visibleHandle()).toBe(dialog);
        expect(alertStore.status()).toBeNull();
        alertStore.answer("yes");
        await expect(dialog.closed).resolves.toBe("yes");
        expect(get(alertStore).type).toBe("none");
    });
});

describe("stack trace translation ownership", () => {
    async function toggleDetails(label: string) {
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
        flushSync();
        await vi.dynamicImportSettled();
        flushSync();
    }

    it.each(["translated", "unavailable", "rejected"] as const)(
        "keeps an earlier error's %s trace result out of a later error across a wait status",
        async (outcome) => {
            const pending: {
                trace: string;
                resolve: (result: sourcemap.StackTraceTranslationResult) => void;
                reject: (error: Error) => void;
            }[] = [];
            vi.spyOn(sourcemap, "translateStackTrace").mockImplementation(
                (trace) => new Promise((resolve, reject) => pending.push({ trace, resolve, reject })),
            );
            const first = open({ type: "error", msg: "Error A", stackTrace: "raw trace A" });
            await showAlert();
            await vi.dynamicImportSettled();
            expect(pending).toHaveLength(0);
            await toggleDetails(language.showErrorDetails);
            expect(pending.map(({ trace }) => trace)).toEqual(["raw trace A"]);
            first.cancel();
            alertStore.set({ type: "wait", msg: "Waiting between errors" });
            flushSync();
            expect(target.textContent).toContain("Waiting between errors");
            await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);
            open({ type: "error", msg: "Error B", stackTrace: "raw trace B" });
            flushSync();
            expect(pending).toHaveLength(1);
            await toggleDetails(language.showErrorDetails);
            await toggleDetails(language.hideErrorDetails);
            await toggleDetails(language.showErrorDetails);
            expect(pending.map(({ trace }) => trace)).toEqual(["raw trace A", "raw trace B"]);
            const details = () => target.querySelector("pre")!.textContent!;
            expect(details()).toContain(language.translating);

            if (outcome === "rejected") pending[0].reject(new Error("A's map failed"));
            else pending[0].resolve({ didTranslate: outcome === "translated", stackTrace: "translated trace A" });
            await tick();
            flushSync();
            expect.soft(details()).toContain("raw trace B");
            expect.soft(details()).not.toContain("translated trace A");
            expect.soft(details()).not.toContain(language.stackTraceTranslationFailed);
            expect.soft(details()).toContain(language.translating);
            expect(pending.map(({ trace }) => trace)).toEqual(["raw trace A", "raw trace B"]);

            pending[1].resolve({ didTranslate: true, stackTrace: "translated trace B" });
            await tick();
            flushSync();
            expect(details()).toContain("translated trace B");
            expect(details()).not.toContain(language.translating);
            expect(details()).not.toContain(language.stackTraceTranslationFailed);
        },
    );
});

it("paints a visible alert above an ordinary popup and restores the popup after dismissal", async () => {
    const popup = startPopupEditorSession("base");
    const alert = open({ type: "normal", msg: "Above editor" });
    await showAlert();
    expect(getComputedStyle(target.querySelector<HTMLElement>("[data-alert-dialog]")!).zIndex).toBe("1102");
    stroke("Escape");
    await alert.closed;
    flushSync();
    expect(popUpEditorStore.open).toBe(true);
    expect(target.querySelector("[data-alert-dialog]")).toBeNull();
    closePopupEditorSession(popup.id, "unmount");
    await popup.closed;
});

describe("requestdata per-reply memory and cache diagnostics", () => {
    function baseContext(overrides: Record<string, unknown> = {}) {
        return {
            v: 1 as const,
            maxContext: 20_000,
            maxResponse: 1_000,
            input: 18_000,
            sections: [
                { kind: "memory" as const, tokens: 2_000 },
                { kind: "lorebook" as const, tokens: 600 },
                { kind: "history" as const, tokens: 15_400 },
            ],
            adjustment: 0,
            attributionExact: true,
            history: { total: 6, kept: 3, totalUser: 3, keptUser: 2, droppedTokens: 1_500 },
            lore: {
                budgetUsed: 600,
                budget: 2_000,
                rejectedCount: 0,
                rejectedTokens: 0,
                active: 1,
                cache: { mode: "snapshot" as const, card: 600, retained: 0, tail: 0 },
            },
            memory: {
                kind: "structuredMemory" as const,
                tokens: 2_000,
                dynamic: 820,
                coverage: "covered" as const,
                placement: { action: "reused" as const, midTermIncluded: true },
            },
            tokenScope: "scope",
            historyDigest: "digest",
            ...overrides,
        };
    }

    it("renders separate long-term memory, dynamic section, lorebook, and provider cache rows alongside usage", async () => {
        alertRequestData({
            idx: 3,
            chatRef: { chaId: "char-1", chatId: "chat-1" },
            message: { chatId: "m-reply", role: "char", data: "Hello", time: 1_000 },
            genInfo: {
                model: "claude-sonnet-4-5-20250929",
                generationId: "gen-1",
                requestId: "req-42",
                inputTokens: 18_000,
                outputTokens: 200,
                maxContext: 20_000,
                usage: {
                    inputTokens: 18_000,
                    uncachedInputTokens: 4_800,
                    cacheReadTokens: 12_000,
                    cacheWriteTokens: 1_200,
                    outputTokens: 200,
                    totalTokens: 18_200,
                    source: "provider",
                },
                context: baseContext(),
            },
        });
        await showAlert();
        const panel = dialogPanel();
        expect(panel.querySelector("[data-geninfo-provider-usage]")).not.toBeNull();
        expect(panel.querySelector("[data-geninfo-cache-diagnostics]")).not.toBeNull();
        expect(panel.querySelector("[data-geninfo-long-term]")?.textContent?.trim()).toBe(
            language.promptInspector.longTermReused,
        );
        expect(panel.querySelector("[data-geninfo-dynamic]")?.textContent?.trim()).toBe(
            `${language.promptInspector.dynamicMidTermIncluded} · ${language.promptInspector.dynamicMemoryTokens((820).toLocaleString())}`,
        );
        expect(panel.querySelector("[data-geninfo-lorebook]")?.textContent?.trim()).toBe(
            language.promptInspector.loreSnapshotReused,
        );
        expect(panel.querySelector("[data-geninfo-provider-cache]")?.textContent?.trim()).toBe(
            language.promptInspector.providerCacheSummary(
                (18_000).toLocaleString(),
                (12_000).toLocaleString(),
                (1_200).toLocaleString(),
            ),
        );
    });

    it("shows placement diagnostics even without provider usage, distinguishes rebuild reasons and staged reuse, and safely displays legacy reports", async () => {
        // 1. Rebuilt with ttl_expired and no usage -> placement rows shown, provider cache marked unavailable.
        alertRequestData({
            idx: 4,
            message: { chatId: "m-rebuilt", role: "char", data: "Reply", time: 2_000 },
            genInfo: {
                model: "claude-sonnet-4-5-20250929",
                generationId: "gen-2",
                inputTokens: 10_000,
                outputTokens: 100,
                maxContext: 20_000,
                context: baseContext({
                    lore: {
                        budgetUsed: 400,
                        budget: 2_000,
                        rejectedCount: 0,
                        rejectedTokens: 0,
                        active: 1,
                        cache: {
                            mode: "snapshot" as const,
                            card: 400,
                            retained: 0,
                            tail: 0,
                            reason: "memoryRebuilt" as const,
                        },
                    },
                    memory: {
                        kind: "structuredMemory" as const,
                        tokens: 1_500,
                        dynamic: 300,
                        coverage: "covered" as const,
                        placement: {
                            action: "rebuilt" as const,
                            reason: "ttl_expired" as const,
                            midTermIncluded: false,
                        },
                    },
                }),
            },
        });
        await showAlert();
        let panel = dialogPanel();
        expect(panel.querySelector("[data-geninfo-provider-usage]")).toBeNull();
        expect(panel.querySelector("[data-geninfo-long-term]")?.textContent?.trim()).toBe(
            language.promptInspector.longTermRebuiltReasons.ttl_expired,
        );
        expect(panel.querySelector("[data-geninfo-lorebook]")?.textContent?.trim()).toBe(
            language.promptInspector.loreSnapshotReasons.memoryRebuilt,
        );
        expect(panel.querySelector("[data-geninfo-provider-cache]")?.textContent?.trim()).toBe(
            language.promptInspector.diagUnavailable,
        );
        await hideAlert();
        alertStore.answer("");
        await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);

        // 2. Staged reuse + cacheReadTokens === 0 -> still reports reused with staged note (never misinterprets read=0 as rebuild!).
        alertRequestData({
            idx: 5,
            message: { chatId: "m-staged", role: "char", data: "Reply", time: 3_000 },
            genInfo: {
                model: "gpt-4o",
                generationId: "gen-3",
                inputTokens: 8_000,
                outputTokens: 100,
                maxContext: 20_000,
                usage: {
                    inputTokens: 8_000,
                    uncachedInputTokens: 8_000,
                    cacheReadTokens: 0,
                    outputTokens: 100,
                    totalTokens: 8_100,
                    source: "provider",
                },
                context: baseContext({
                    memory: {
                        kind: "structuredMemory" as const,
                        tokens: 1_200,
                        dynamic: 400,
                        coverage: "covered" as const,
                        placement: {
                            action: "reused" as const,
                            staged: true,
                            midTermIncluded: true,
                        },
                    },
                }),
            },
        });
        await showAlert();
        panel = dialogPanel();
        expect(panel.querySelector("[data-geninfo-long-term]")?.textContent?.trim()).toBe(
            language.promptInspector.longTermReusedStaged,
        );
        await hideAlert();
        alertStore.answer("");
        await vi.advanceTimersByTimeAsync(NEXT_DIALOG_GAP_MS);

        // 3. Legacy Structured Memory report without `placement` -> safely shows unavailable for long-term placement.
        alertRequestData({
            idx: 6,
            message: { chatId: "m-legacy", role: "char", data: "Legacy", time: 4_000 },
            genInfo: {
                model: "gpt-4o",
                generationId: "gen-4",
                inputTokens: 5_000,
                outputTokens: 100,
                maxContext: 20_000,
                context: baseContext({
                    memory: {
                        kind: "structuredMemory" as const,
                        tokens: 900,
                        coverage: "covered" as const,
                    },
                }),
            },
        });
        await showAlert();
        panel = dialogPanel();
        expect(panel.querySelector("[data-geninfo-long-term]")?.textContent?.trim()).toBe(
            language.promptInspector.diagUnavailable,
        );
    });
});
