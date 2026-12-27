// @vitest-environment happy-dom

import { observeMessagePositions } from "src/ts/storage/tests/observeMessagePositions";
import { flushSync, mount, tick, unmount } from "svelte";
import { fromStore, writable } from "svelte/store";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The modal's half of the generation fence (`docs/structure/memory.md`, UI and Invariants): over the real
// chat module, the HypaV3 modal writes nothing while a send of this tab (a `localSends` entry) or a job this
// tab follows (`followedJobs` → `generatingChatKeys`) runs in the chat. A change made meanwhile is undone
// in the copy with the `chatGenerating` notice and is not replayed when the fence drops; opening the window
// never writes the empty default of a chat without memory data, fenced or not; the V2→V3 conversion is
// disabled while fenced.

const mocks = vi.hoisted(() => ({
    alertError: vi.fn(),
    alertNormal: vi.fn(),
    alertNormalWait: vi.fn(async () => undefined),
    alertConfirm: vi.fn(async (_message: string) => true),
    /** The save loop's flush, as "Summarize now" awaits it (the loop itself is not under test here). */
    flushResources: vi.fn(async () => ({ discarded: [] as string[], refused: [] as string[] })),
    /** The memory task routes' answers. */
    authFetch: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: mocks.alertError,
        alertNormal: mocks.alertNormal,
        alertNormalWait: mocks.alertNormalWait,
        alertConfirm: mocks.alertConfirm,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);
vi.mock("src/ts/storage/resourceSync.svelte", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("resourceSync", { flushResources: mocks.flushResources }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/parser/transformClient", () => ({ captureTransform: vi.fn(), serverProcessScript: vi.fn() }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/translator/translator", () => ({
    translateHTML: vi.fn(async (text: string) => text),
    llmTranslationCacheKey: (text: string) => `key:${text}`,
    readLLMCacheEntry: vi.fn(async () => null),
}));
vi.mock("src/ts/plugins/apiV3/pluginContext", () => ({ capturePluginContext: vi.fn(() => null) }));
vi.mock("src/ts/process/memory/hypav3", () => ({
    summarize: vi.fn(),
    getCurrentHypaV3Preset: vi.fn(() => ({ settings: { processRegexScript: false } })),
}));
vi.mock("src/ts/stores.svelte", async () => {
    const { writable } = await import("svelte/store");
    return (await import("src/ts/tests/storesMock")).createStoresMock({
        hypaV3ModalOpen: writable(true),
        settingsOpen: writable(false),
        SettingsMenuIndex: writable(-1),
    });
});

import { sealHypaV3Data } from "../../../shared/structuredMemory.ts";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { MEMORY_TASKS_PATH } from "../../../shared/events.ts";
import type { MemoryTaskStatus } from "../../../shared/jobs.ts";
import { language } from "src/lang";
import { summarize, type SerializableHypaV3Data } from "src/ts/process/memory/hypav3";
import { chatStatusKey, generatingChatKeys } from "src/ts/process/chatStatus.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { noteMemoryTaskFrame, noteMemoryTaskHello, resetMemoryTasks } from "src/ts/process/memoryTasks.svelte";
import { followedJobs } from "src/ts/process/serverCommands";
import * as webllm from "src/ts/process/webllm";
import {
    acceptRemoteChat,
    findChat,
    forgetCharacter,
    hydrateChat,
    seedChats,
    selectChat,
    setChatMeta,
    setChatWorkListener,
    type ChatRef,
} from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { readLLMCacheEntry, translateHTML } from "src/ts/translator/translator";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import HypaV3Modal from "./HypaV3Modal.svelte";
import SummaryItem from "./HypaV3Modal/modal-summary-item.svelte";
import type { ExpandedMessageState } from "./HypaV3Modal/types";
import * as summaryActions from "./HypaV3Modal/utils";

const withData: ChatRef = { chaId: "c", chatId: "k" };
const withoutData: ChatRef = { chaId: "c", chatId: "n" };
const summaries = () => [
    { text: "one", chatMemos: ["m0"], isImportant: false },
    { text: "two", chatMemos: ["m1"], isImportant: false },
];
/** The last selection's `metrics` with the given recent and deferred summaries. */
const lastSelection = (recent: number[], deferred?: number[]) => ({
    lastImportantSummaries: [],
    lastRecentSummaries: recent,
    lastSimilarSummaries: [],
    lastRandomSummaries: [],
    ...(deferred ? { lastDeferredSummaries: deferred } : {}),
});
const storedMetrics = (ref: ChatRef) => findChat(ref)?.hypaV3Data?.metrics;
const hypaV2Data = {
    lastMainChunkID: 1,
    mainChunks: [{ id: 1, text: "chunk", chatMemos: ["m0"], lastChatMemo: "m0" }],
    chunks: [{ mainChunkID: 1, text: "chunk" }],
};
const mounted: ReturnType<typeof mount>[] = [];
const chatWork = vi.fn();
/** The sends begun on the registry, released at the test's end at the latest. */
const releases: (() => void)[] = [];
const send = (ref: ChatRef) => {
    const release = beginLocalSend(ref)!;
    expect(release).not.toBeNull();
    releases.push(release);
    flushSync();
    return release;
};

function install() {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                firstMessage: "Hello",
                chatPage: 0,
                chats: [
                    {
                        id: "k",
                        name: "K",
                        note: "",
                        localLore: [],
                        message: [
                            { role: "user", data: "first", chatId: "m0" },
                            { role: "char", data: "second", chatId: "m1" },
                        ],
                        hypaV3Data: { summaries: summaries(), categories: [] },
                    },
                    { id: "n", name: "N", note: "", localLore: [], message: [], hypaV2Data },
                ],
            },
        ],
        hypaV3: true,
    } as any);
}

function open(ref: ChatRef) {
    selectCharacter("c");
    selectChat(ref.chaId, ref.chatId);
    flushSync();
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(HypaV3Modal, { target }));
    flushSync();
    return {
        target,
        /** The first summary's text editor. */
        textarea: () => target.querySelector<HTMLTextAreaElement>("textarea")!,
        /** Types into the first summary and leaves the field, which saves the text without the typing delay. */
        type: (text: string) => {
            const input = target.querySelector<HTMLTextAreaElement>("textarea")!;
            input.value = text;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        },
        convertButton: () =>
            [...target.querySelectorAll("button")].find((button) =>
                button.parentElement?.textContent?.includes(language.hypaV3Modal.convertLabel),
            ) ?? null,
    };
}

const follow = (ref: ChatRef | null) => followedJobs.set(ref ? new Map([["job-1", chatStatusKey(ref)]]) : new Map());
const storedSummaries = (ref: ChatRef) => (findChat(ref)?.hypaV3Data as any)?.summaries?.map((s: any) => s.text);
const buttonWithIcon = (root: HTMLElement, icon: string) =>
    root.querySelector<HTMLButtonElement>(`button:has(.lucide-${icon})`)!;
const summaryRow = (textarea: HTMLTextAreaElement) => textarea.parentElement!.parentElement!;

function typeIn(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

function pressEnter(input: HTMLInputElement) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flushSync();
}

beforeEach(() => {
    mocks.alertConfirm.mockReset().mockResolvedValue(true);
    mocks.alertError.mockClear();
    mocks.alertNormalWait.mockClear();
    vi.mocked(summarize).mockReset();
    chatWork.mockClear();
    install();
    setChatWorkListener(chatWork);
    follow(null);
});

it("queues a local engine unload only when the modal closes", async () => {
    const unload = vi.spyOn(webllm, "unloadEngine");
    releases.push(() => unload.mockRestore());
    const modal = open(withData);
    vi.mocked(summarize).mockResolvedValueOnce("rerolled");
    buttonWithIcon(summaryRow(modal.textarea()), "refresh-cw").click();
    for (let i = 0; i < 6; i++) await tick();
    expect(summarize).toHaveBeenCalledOnce();
    expect(unload).not.toHaveBeenCalled();
    await unmount(mounted.pop()!);
    expect(unload).toHaveBeenCalledTimes(1);
});

it("waits for the full transcript before enabling summary reroll or showing the next summarization target", async () => {
    vi.useFakeTimers();
    releases.push(() => vi.useRealTimers());
    const data = {
        id: "k",
        name: "K",
        note: "",
        localLore: [],
        message: [
            { chatId: "m0", role: "user" as const, data: "First message outside the window" },
            { chatId: "m1", role: "char" as const, data: "Next message to summarize" },
        ],
        hypaV3Data: { summaries: [summaries()[0]], categories: [] },
    };
    seedChats([{ characterId: "c", id: "k", revision: "0f3d4b9a-0000-4000-8000-000000000001:1:0" }], []);
    expect(
        hydrateChat({
            characterId: "c",
            id: "k",
            revision: "0f3d4b9a-0000-4000-8000-000000000001:1:1",
            data: { ...data, message: data.message.slice(1) },
        }),
    ).toBe(true);
    const window = fromStore(
        writable<ReturnType<typeof chatStore.chatWindow>>({
            startIndex: 1,
            totalMessages: 2,
            hasOlder: true,
            hasNewer: false,
            omittedMeta: [],
            memoCount: 0,
            oocCount: 0,
        }),
    );
    const residency = vi.spyOn(chatStore, "chatWindow").mockImplementation(() => window.current);
    let finish!: (chat: Awaited<ReturnType<typeof chatStore.ensureFullChatLoaded>>) => void;
    const load = vi.spyOn(chatStore, "ensureFullChatLoaded").mockReturnValue(
        new Promise((resolve) => {
            finish = resolve;
        }),
    );
    const releasePin = vi.fn();
    const pin = vi.spyOn(chatStore, "pinChat").mockReturnValue(releasePin);
    releases.push(() => {
        residency.mockRestore();
        load.mockRestore();
        pin.mockRestore();
    });
    const modal = open(withData);
    for (let i = 0; i < 6; i++) await tick();
    const reroll = () => buttonWithIcon(summaryRow(modal.textarea()), "refresh-cw");
    expect(modal.textarea().value).toBe("one");
    expect(load).toHaveBeenCalledExactlyOnceWith(withData);
    expect(pin).toHaveBeenCalledWith(withData);
    expect(releasePin).not.toHaveBeenCalled();
    expect(modal.target.textContent).toContain(language.serverJob.chatLoading);
    expect(modal.target.querySelector("textarea[readonly]")).toBeNull();
    expect(modal.target.textContent).not.toContain(
        language.hypaV3Modal.nextSummarizationLabel.replace(
            "{0}",
            language.hypaV3Modal.nextSummarizationFirstMessageLabel,
        ),
    );
    expect(modal.target.textContent).not.toContain(language.hypaV3Modal.connectedMessageNotFoundLabel);
    expect(reroll().disabled).toBe(true);
    reroll().click();
    expect(summarize).not.toHaveBeenCalled();

    expect(hydrateChat({ characterId: "c", id: "k", revision: "0f3d4b9a-0000-4000-8000-000000000001:1:2", data })).toBe(
        true,
    );
    window.current = undefined;
    finish(findChat(withData));
    for (let i = 0; i < 6; i++) await tick();
    flushSync();
    expect(reroll().disabled).toBe(false);
    expect(modal.target.textContent).not.toContain(language.serverJob.chatLoading);
    expect(modal.target.textContent).toContain(language.hypaV3Modal.nextSummarizationLabel.replace("{0}", "m1"));
    expect(modal.target.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value).toBe(
        "Next message to summarize",
    );
});

it("shows the next uncovered message after a nonadjacent merge and removal of the middle source", async () => {
    chatStore.replaceChat(withData, {
        ...findChat(withData)!,
        message: ["m0", "m1", "m2", "m3"].map((chatId) => ({ role: "user", chatId, data: "Story " + chatId })),
        hypaV3Data: {
            summaries: [
                { text: "Merged", chatMemos: ["m0", "m2"], isImportant: false },
                { text: "Middle", chatMemos: ["m1"], isImportant: false },
            ],
        },
    });
    const { target } = open(withData);
    const next = () => target.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value;
    await tick();
    expect(next()).toBe("Story m3");
    chatStore.removeMessages(withData, ["m1"]);
    flushSync();
    await tick();
    expect(next()).toBe("Story m3");
});

it("checks covered messages through one shared index and follows missing or removed IDs", async () => {
    const messages = Array.from({ length: 16 }, (_, i) => ({ role: "user" as const, data: "test", chatId: "m" + i }));
    const rows = Array.from({ length: 4 }, (_, i) => ({
        ...summaries()[0],
        chatMemos: messages.slice(4 * i, 4 * i + 4).map((message) => message.chatId),
    }));
    chatStore.replaceChat(withData, {
        ...findChat(withData)!,
        message: messages,
        hypaV3Data: { summaries: rows },
    });
    const measurePositions = await observeMessagePositions();
    const { target } = open(withData);
    const after = measurePositions();
    expect(after.builds).toBe(1);
    // One lookup per covered message and one for the footer.
    expect(after.lookups).toBe(messages.length + 1);
    const disabled = () =>
        [...target.querySelectorAll<HTMLButtonElement>("button:has(.lucide-refresh-cw)")].map(
            (button) => button.disabled,
        );
    expect(disabled()).toEqual([false, false, false, false]);
    chatStore.removeMessages(withData, ["m8", "m9", "m10"]);
    flushSync();
    expect(disabled()).toEqual([false, false, false, false]);
    chatStore.removeMessages(withData, ["m11"]);
    flushSync();
    expect(disabled()).toEqual([false, false, true, false]);
    chatStore.appendMessage(withData, messages[8]);
    flushSync();
    expect(disabled()).toEqual([false, false, false, false]);
});

it("keeps a previous chat's failed transcript load out of the newly selected chat", async () => {
    vi.useFakeTimers();
    releases.push(() => vi.useRealTimers());
    const residency = vi.spyOn(chatStore, "chatWindow").mockReturnValue({
        startIndex: 1,
        totalMessages: 3,
        hasOlder: true,
        hasNewer: false,
        omittedMeta: [],
        memoCount: 0,
        oocCount: 0,
    });
    let failOld!: (error: Error) => void;
    let failCurrent!: (error: Error) => void;
    const load = vi
        .spyOn(chatStore, "ensureFullChatLoaded")
        .mockReturnValueOnce(
            new Promise((_resolve, reject) => {
                failOld = reject;
            }),
        )
        .mockReturnValueOnce(
            new Promise((_resolve, reject) => {
                failCurrent = reject;
            }),
        );
    releases.push(() => {
        residency.mockRestore();
        load.mockRestore();
    });
    const releaseOld = vi.fn();
    const releaseCurrent = vi.fn();
    const pin = vi.spyOn(chatStore, "pinChat").mockReturnValueOnce(releaseOld).mockReturnValueOnce(releaseCurrent);
    releases.push(() => pin.mockRestore());
    const modal = open(withData);
    expect(load).toHaveBeenCalledExactlyOnceWith(withData);
    expect(pin).toHaveBeenCalledWith(withData);
    expect(releaseOld).not.toHaveBeenCalled();
    selectChat(withoutData.chaId, withoutData.chatId);
    flushSync();
    expect(load).toHaveBeenLastCalledWith(withoutData);
    expect(releaseOld).toHaveBeenCalledTimes(1);
    expect(pin).toHaveBeenLastCalledWith(withoutData);
    expect(releaseCurrent).not.toHaveBeenCalled();
    failOld(new Error("Old chat failed"));
    for (let i = 0; i < 6; i++) await tick();
    expect(modal.target.textContent).not.toContain("Old chat failed");
    expect(modal.target.textContent).not.toContain(language.chatLoadRetry);
    expect(modal.target.textContent).toContain(language.serverJob.chatLoading);
    failCurrent(new Error("Selected chat failed"));
    for (let i = 0; i < 6; i++) await tick();
    expect(modal.target.textContent).toContain(language.chatLoadFailed.replace("{0}", "Selected chat failed"));
    expect(
        [...modal.target.querySelectorAll("button")].some(
            (button) => button.textContent?.trim() === language.chatLoadRetry,
        ),
    ).toBe(true);
});

/** A summary of the messages "m0" and "m1", which can be opened, and its button that translates the opened one. */
function mountSummaryOfTwo() {
    selectCharacter(withData.chaId);
    selectChat(withData.chaId, withData.chatId);
    const target = document.createElement("div");
    document.body.append(target);
    const actions = vi.spyOn(summaryActions, "handleDualAction");
    const expanded = fromStore(writable<ExpandedMessageState | null>(null));
    mounted.push(
        mount(SummaryItem, {
            target,
            props: {
                readOnly: false,
                transcriptComplete: true,
                summaryIndex: 0,
                hypaV3Data: { summaries: [{ ...summaries()[0], chatMemos: ["m0", "m1"] }], categories: [] },
                summaryItemStateMap: new WeakMap(),
                rerolls: new Map(),
                get expandedMessageState() {
                    return expanded.current;
                },
                set expandedMessageState(value) {
                    expanded.current = value;
                },
                searchState: null,
                filterSelected: false,
                categories: [],
                onDeleteSummaries: () => {},
                textFlushes: new Set<() => void>(),
                onBeginTextEdit: () => null,
                onCommitText: () => {},
            },
        }),
    );
    flushSync();
    const connected = [...target.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.hypaV3Modal.connectedMessageCountLabel.replace("{0}", "2"),
    )!;
    const translateButton = buttonWithIcon(connected.parentElement!, "languages");
    const [, press] = actions.mock.calls.find(([element]) => element === translateButton)!;
    actions.mockRestore();
    return {
        expanded,
        expand(id: string) {
            [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === id)!.click();
            flushSync();
        },
        translate: async () => press!.onMainAction!(),
        /** A Shift-click or a double tap. */
        translateAgain: async () => press!.onAlternativeAction!(),
    };
}

it.each(["switching", "collapsing"] as const)(
    "settles an expanded message translation safely after %s the message",
    async (action) => {
        let finishTranslation!: (text: string) => void;
        let startTranslation!: () => void;
        const started = new Promise<void>((resolve) => (startTranslation = resolve));
        vi.mocked(translateHTML).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishTranslation = resolve;
                    startTranslation();
                }),
        );
        const { expanded, expand, translate } = mountSummaryOfTwo();
        expand("m0");
        const reading = expanded.current!;
        const finished = translate();
        await started;
        expect(translateHTML).toHaveBeenLastCalledWith("first", false, "", -1, false);
        expect(reading.isTranslating).toBe(true);

        expand(action === "switching" ? "m1" : "m0");
        finishTranslation("First message translation");
        await expect(finished).resolves.toBeUndefined();
        if (action === "switching")
            expect.soft(expanded.current).toMatchObject({ selectedChatMemo: "m1", translation: null });
        else expect(expanded.current).toBeNull();
        expect(reading.isTranslating).toBe(false);
    },
);

describe("translating an opened message again", () => {
    beforeEach(() => {
        settings.memoryTranslateMedia.translatorType = "llm";
        vi.mocked(translateHTML).mockClear();
        vi.mocked(readLLMCacheEntry).mockReset().mockResolvedValue("Corrected");
    });

    it("asks first when a translation is stored, and replaces only that one", async () => {
        const { expanded, expand, translateAgain } = mountSummaryOfTwo();
        expand("m0");
        mocks.alertConfirm.mockResolvedValueOnce(false);
        await translateAgain();
        expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(language.retranslateConfirm);
        expect(translateHTML).not.toHaveBeenCalled();
        expect(expanded.current).toMatchObject({ isTranslating: false, translation: null });

        vi.mocked(translateHTML).mockResolvedValueOnce("New");
        await translateAgain();
        const replaces = { key: "key:first", value: "Corrected" };
        expect(translateHTML).toHaveBeenCalledExactlyOnceWith("first", false, "", -1, replaces);
        expect(expanded.current).toMatchObject({ isTranslating: false, translation: "New" });
    });

    it("requests nothing when another message is opened while the question is open", async () => {
        const { expanded, expand, translateAgain } = mountSummaryOfTwo();
        expand("m0");
        mocks.alertConfirm.mockImplementationOnce(async () => {
            expand("m1");
            return true;
        });
        await translateAgain();
        expect(translateHTML).not.toHaveBeenCalled();
        expect(expanded.current).toMatchObject({ selectedChatMemo: "m1", isTranslating: false, translation: null });
    });

    it.each([
        ["nothing is stored", () => vi.mocked(readLLMCacheEntry).mockResolvedValue(null)],
        ["the store cannot be read", () => vi.mocked(readLLMCacheEntry).mockRejectedValue(new Error("Blocked"))],
        ["another translator is used", () => (settings.memoryTranslateMedia.translatorType = "google")],
    ])("does not ask when %s", async (_, prepare) => {
        prepare();
        const { expand, translateAgain } = mountSummaryOfTwo();
        expand("m0");
        await translateAgain();
        expect(mocks.alertConfirm).not.toHaveBeenCalled();
        expect(translateHTML).toHaveBeenCalledExactlyOnceWith("first", false, "", -1, true);
    });

    it("does not ask for a plain press, which shows the stored translation", async () => {
        const { expand, translate } = mountSummaryOfTwo();
        expand("m0");
        await translate();
        expect(mocks.alertConfirm).not.toHaveBeenCalled();
        expect(translateHTML).toHaveBeenCalledExactlyOnceWith("first", false, "", -1, false);
    });
});

it.each([{}, { summaries: null }, { summaries: "missing" }])(
    "keeps Reset reachable without saving a missing or malformed list on open (%j)",
    async (data) => {
        setChatMeta(withData, { hypaV3Data: data as SerializableHypaV3Data });
        chatWork.mockClear();
        const { target } = open(withData);
        expect(target.textContent).toContain(language.hypaV3Modal.noSummariesLabel);
        expect(chatWork).not.toHaveBeenCalled();
        expect(findChat(withData).hypaV3Data).toEqual(data);
        const menu = buttonWithIcon(target, "ellipsis-vertical");
        menu.click();
        flushSync();
        buttonWithIcon(menu.parentElement!.parentElement!, "trash-2").click();
        await tick();
        await tick();
        flushSync();
        expect(findChat(withData).hypaV3Data).toEqual({ summaries: [] });
    },
);

it.each([null, "m1", { id: "m1" }])(
    "shows a summary with malformed chatMemos (%j) and keeps it on a sibling edit",
    (chatMemos) => {
        const stored = { ...summaries()[1], chatMemos };
        setChatMeta(withData, { hypaV3Data: { summaries: [summaries()[0], stored] } as SerializableHypaV3Data });
        chatWork.mockClear();
        const modal = open(withData);
        const second = modal.target.querySelectorAll("textarea")[1];
        expect(second.value).toBe("two");
        expect(summaryRow(second).textContent).toContain(
            language.hypaV3Modal.connectedMessageCountLabel.replace("{0}", "0"),
        );
        expect(chatWork).not.toHaveBeenCalled();
        modal.type("updated");
        expect(findChat(withData).hypaV3Data.summaries).toEqual([{ ...summaries()[0], text: "updated" }, stored]);
    },
);

async function searchFor(target: HTMLElement, query: string) {
    buttonWithIcon(target, "search").click();
    await tick();
    const search = target.querySelector<HTMLInputElement>(
        `input[placeholder="${language.hypaV3Modal.searchPlaceholder}"]`,
    )!;
    typeIn(search, query);
    pressEnter(search);
    await tick();
    await tick();
    return search;
}

describe("HypaV3 search", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        releases.push(() => vi.useRealTimers());
    });

    it("reveals a filtered match while navigating and restores the filter on close", async () => {
        const data = summaries();
        data[0].isImportant = true;
        setChatMeta(withData, { hypaV3Data: { summaries: data } });
        const { target } = open(withData);
        const match = () => [...target.querySelectorAll("textarea")].find((field) => field.value === "two");
        expect(match()).toBeUndefined();
        const search = await searchFor(target, "tw");
        expect(match()?.selectionStart).toBe(0);
        expect(match()?.selectionEnd).toBe(2);
        expect(search.isConnected).toBe(true);
        buttonWithIcon(target, "search").click();
        await tick();
        expect(match()).toBeUndefined();
    });

    it.each([true, false])(
        "expands connected messages and highlights a matching ID (filtered: %s)",
        async (filtered) => {
            const data = summaries();
            data[0].isImportant = filtered;
            data[1].chatMemos = ["abcd-1234"];
            setChatMeta(withData, { hypaV3Data: { summaries: data } });
            const { target } = open(withData);
            const match = () =>
                [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "abcd-1234");
            expect(match()).toBeUndefined();
            const search = await searchFor(target, "1234");
            expect(match()?.classList.contains("ring-2")).toBe(true);
            expect(search.isConnected).toBe(true);
        },
    );
});

it.each([1, 2])("cancels reset after a chat switch during confirmation %i", async (confirmation) => {
    setChatMeta(withoutData, {
        hypaV3Data: { summaries: [{ text: "other chat", chatMemos: [], isImportant: false }], categories: [] },
    });
    const { target } = open(withData);
    let answer!: (value: boolean) => void;
    const pending = new Promise<boolean>((resolve) => (answer = resolve));
    if (confirmation === 2) mocks.alertConfirm.mockResolvedValueOnce(true);
    mocks.alertConfirm.mockReturnValueOnce(pending);
    target.querySelector<HTMLButtonElement>("button:has(.lucide-ellipsis-vertical)")!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>("button:has(.lucide-trash-2)")!.click();
    await tick();
    expect(mocks.alertConfirm).toHaveBeenCalledTimes(confirmation);
    selectChat(withoutData.chaId, withoutData.chatId);
    flushSync();
    answer(true);
    await tick();
    await tick();
    flushSync();
    expect(storedSummaries(withData)).toEqual(["one", "two"]);
    expect(storedSummaries(withoutData)).toEqual(["other chat"]);
});

describe("HypaV3Modal's summary identity after deletion", () => {
    const four = () => [
        ...summaries(),
        { text: "three", chatMemos: ["m2"], isImportant: false },
        { text: "four", chatMemos: ["m3"], isImportant: false },
    ];
    function openFour() {
        setChatMeta(withData, { hypaV3Data: { summaries: four(), categories: [] } });
        return open(withData).target;
    }
    const row = (target: HTMLElement, text: string) =>
        summaryRow([...target.querySelectorAll("textarea")].find((textarea) => textarea.value === text)!);
    const boxes = (target: HTMLElement) => [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const selectedTexts = (target: HTMLElement) =>
        boxes(target)
            .filter((box) => box.checked)
            .map((box) => box.closest("div.flex-col")!.querySelector("textarea")!.value);
    function selectFirstAndThird(target: HTMLElement) {
        buttonWithIcon(target, "square-pen").click();
        flushSync();
        boxes(target)[0].click();
        boxes(target)[2].click();
        flushSync();
        expect(selectedTexts(target)).toEqual(["one", "three"]);
    }
    async function deleteFrom(target: HTMLElement, text: string, after: boolean) {
        buttonWithIcon(row(target, text), after ? "scissors-line-dashed" : "trash-2").click();
        // Drain the resolved dialog answers and Svelte's update, including Delete after's second confirmation.
        await tick();
        await tick();
        flushSync();
    }
    function bulkImportant(target: HTMLElement) {
        target.querySelector<HTMLButtonElement>("button.border-secondary-600")!.click();
        flushSync();
    }

    it("reuses unchanged rows through consecutive external appends without retaining a pending delete", async () => {
        const modal = open(withData);
        const { target } = modal;
        const editors = () => [...target.querySelectorAll("textarea")];
        const previous = editors();
        let answer!: (value: boolean) => void;
        mocks.alertConfirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        buttonWithIcon(row(target, "one"), "trash-2").click();
        let remounts = 0;
        for (const size of [3, 4]) {
            setChatMeta(withData, { hypaV3Data: { summaries: four().slice(0, size), categories: [] } });
            flushSync();
            const current = editors();
            remounts += previous.filter((editor, i) => current[i] !== editor).length;
            previous.push(current.at(-1)!);
        }
        answer(true);
        await tick();
        expect(storedSummaries(withData)).toEqual(["one", "two", "three", "four"]);
        expect(remounts).toBe(0);
        modal.type("edited");
        expect(storedSummaries(withData)).toEqual(["edited", "two", "three", "four"]);
    });

    it("keeps later selections on their summaries and drops a deleted selection after Delete this", async () => {
        const target = openFour();
        selectFirstAndThird(target);
        await deleteFrom(target, "one", false);

        expect(mocks.alertConfirm).toHaveBeenCalledWith(language.hypaV3Modal.deleteThisConfirmMessage);
        expect(storedSummaries(withData)).toEqual(["two", "three", "four"]);
        expect(selectedTexts(target)).toEqual(["three"]);
        bulkImportant(target);
        expect(
            findChat(withData)?.hypaV3Data?.summaries.map(({ text, isImportant }) => ({ text, isImportant })),
        ).toEqual([
            { text: "two", isImportant: false },
            { text: "three", isImportant: true },
            { text: "four", isImportant: false },
        ]);
    });

    it("moves the last selection's badges past a deleted summary and drops the deleted ones' badges", async () => {
        setChatMeta(withData, {
            hypaV3Data: { summaries: four(), categories: [], metrics: lastSelection([1, 3], [2]) },
        });
        const { target } = open(withData);
        await deleteFrom(target, "two", false);
        expect(storedSummaries(withData)).toEqual(["one", "three", "four"]);
        expect(storedMetrics(withData)).toEqual(lastSelection([2], [1]));
        const ready = [...target.querySelectorAll<HTMLElement>("[data-hypa-ready]")];
        expect(ready.map((badge) => badge.closest("div.flex-col")!.querySelector("textarea")!.value)).toEqual([
            "three",
        ]);

        await deleteFrom(target, "one", true);
        expect(storedSummaries(withData)).toEqual(["one"]);
        expect(storedMetrics(withData)).toEqual(lastSelection([]));
    });

    it("drops deleted selections after Delete after and applies a bulk action only to the surviving selection", async () => {
        const target = openFour();
        selectFirstAndThird(target);
        await deleteFrom(target, "two", true);

        expect(mocks.alertConfirm.mock.calls.map(([message]) => message)).toEqual([
            language.hypaV3Modal.deleteAfterConfirmMessage,
            language.hypaV3Modal.deleteAfterConfirmSecondMessage,
        ]);
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(selectedTexts(target)).toEqual(["one"]);
        bulkImportant(target);
        expect(
            findChat(withData)?.hypaV3Data?.summaries.map(({ text, isImportant }) => ({ text, isImportant })),
        ).toEqual([
            { text: "one", isImportant: true },
            { text: "two", isImportant: false },
        ]);
    });

    const tagInput = (target: HTMLElement) =>
        target.querySelector<HTMLInputElement>(`input[placeholder="${language.hypaV3Modal.newTagName}"]`);
    function openTags(target: HTMLElement, text: string) {
        [...row(target, text).querySelectorAll("button")]
            .find((button) => button.title === language.hypaV3Modal.tagManager)!
            .click();
        flushSync();
        const input = tagInput(target)!;
        expect(input).not.toBeNull();
        expect(input.value).toBe("");
        input.value = "unfinished tag";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        return input;
    }

    it.each(["shifted", "deleted"])(
        "closes the tag manager when a local delete leaves its summary %s",
        async (change) => {
            const target = openFour();
            openTags(target, change === "shifted" ? "two" : "four");
            await deleteFrom(target, change === "shifted" ? "one" : "two", change === "deleted");

            expect(tagInput(target)).toBeNull();
            expect(storedSummaries(withData)).toEqual(change === "shifted" ? ["two", "three", "four"] : ["one", "two"]);
            openTags(target, change === "shifted" ? "three" : "two");
            // Reopening starts clean and cannot apply the former summary's pending edit.
            expect(findChat(withData)?.hypaV3Data?.summaries.every((summary) => !summary.tags?.length)).toBe(true);
        },
    );

    it.each(["replacement", "missing"])(
        "closes the tag manager safely when another writer leaves a %s target",
        (change) => {
            const target = openFour();
            openTags(target, "four");
            const replacement =
                change === "missing"
                    ? summaries()
                    : four().map((summary) => ({ ...summary, text: `${summary.text} remote` }));
            setChatMeta(withData, { hypaV3Data: { summaries: replacement, categories: [] } });
            expect(() => flushSync()).not.toThrow();

            expect(tagInput(target)).toBeNull();
            expect(storedSummaries(withData)).toEqual(
                change === "missing" ? ["one", "two"] : ["one remote", "two remote", "three remote", "four remote"],
            );
            expect(findChat(withData)?.hypaV3Data?.summaries.every((summary) => !summary.tags?.length)).toBe(true);
        },
    );
});

afterEach(async () => {
    setChatWorkListener(null);
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    for (const release of releases.splice(0)) {
        release();
    }
    // The work listener leaves edits queued, which would block hydration of the next fixture.
    forgetCharacter(withData.chaId);
    for (const { id } of editorDrafts.records) discardEditorDraft(id);
    document.body.replaceChildren();
});

it("shows which limit to raise when a rerolled summary was cut off, and keeps the old one", async () => {
    const row = summaryRow(open(withData).textarea());
    const message = language.hypaV3Modal.summaryCutOff;
    vi.mocked(summarize).mockRejectedValueOnce(new Error(message, { cause: "length" }));
    buttonWithIcon(row, "refresh-cw").click();
    for (let i = 0; i < 6; i++) await tick();
    expect(row.querySelector<HTMLTextAreaElement>('textarea[tabindex="-1"]')!.value).toBe(message);
    expect(buttonWithIcon(row, "check").disabled).toBe(true);
    expect(storedSummaries(withData)).toEqual(["one", "two"]);
});

it("keeps reroll status text out of saved summaries and accepts a successful retry", async () => {
    const row = summaryRow(open(withData).textarea());
    let fail!: (error: Error) => void;
    const pending = new Promise<string>((_, reject) => (fail = reject));
    vi.mocked(summarize).mockReturnValueOnce(pending).mockResolvedValueOnce("new summary");
    const settle = async () => {
        for (let i = 0; i < 6; i++) await tick();
    };
    const retry = buttonWithIcon(row, "refresh-cw");
    const preview = () => row.querySelector<HTMLTextAreaElement>('textarea[tabindex="-1"]')!;
    const apply = () => buttonWithIcon(row, "check");
    const checkStatus = () => {
        apply().click();
        flushSync();
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(apply().disabled).toBe(true);
        expect(buttonWithIcon(apply().parentElement!, "languages").disabled).toBe(true);
        expect(preview().readOnly).toBe(true);
    };

    retry.click();
    await settle();
    checkStatus();
    expect(vi.mocked(summarize).mock.lastCall?.[2]?.signal?.aborted).toBe(false);
    fail(new Error("retry"));
    await settle();
    expect(preview().value).toBe("Reroll failed");
    checkStatus();
    retry.click();
    await settle();
    expect(preview().readOnly).toBe(false);
    expect(preview().value).toBe("new summary");
    preview().value = "edited summary";
    preview().dispatchEvent(new Event("input", { bubbles: true }));
    apply().click();
    flushSync();
    expect(storedSummaries(withData)).toEqual(["edited summary", "two"]);
});

it("aborts a cancelled reroll and leaves a replacement pending until the window closes", async () => {
    const modal = open(withData);
    const row = summaryRow(modal.textarea());
    const requests: ((text: string) => void)[] = [];
    vi.mocked(summarize).mockImplementation(() => new Promise<string>((resolve) => requests.push(resolve)));
    const reroll = async () => {
        buttonWithIcon(row, "refresh-cw").click();
        for (let i = 0; i < 6; i++) await tick();
        return vi.mocked(summarize).mock.lastCall?.[2]?.signal;
    };
    const first = await reroll();
    buttonWithIcon(row, "x").click();
    flushSync();
    expect(first?.aborted).toBe(true);
    const next = await reroll();
    requests[0]("stale answer");
    await tick();
    expect(next?.aborted).toBe(false);
    expect(row.querySelector<HTMLTextAreaElement>('textarea[tabindex="-1"]')?.value).toBe("Loading...");
    await unmount(mounted.pop()!);
    expect(next?.aborted).toBe(true);
    requests[1]("late answer");
});

describe("HypaV3Modal's reroll preview", () => {
    const third = { text: "three", chatMemos: ["m2"], isImportant: false };
    const settle = async () => {
        for (let i = 0; i < 6; i++) await tick();
        flushSync();
    };
    const preview = (target: HTMLElement) =>
        target.querySelector<HTMLTextAreaElement>('textarea[tabindex="-1"]:not([readonly])');
    const drafts = () => editorDrafts.records.map(({ state, label, value }) => ({ state, label, value }));
    const { summaryNumberLabel, rerolledSummaryLabel } = language.hypaV3Modal;
    const label = `${summaryNumberLabel.replace("{0}", "1")}: ${rerolledSummaryLabel}`;
    const editedDraft = (state: "preserved" | "conflicted") => [{ state, label, value: "rerolled, edited" }];
    function toggleImportantFilter(target: HTMLElement) {
        buttonWithIcon(target, "star").click();
        flushSync();
    }
    function edit(target: HTMLElement, text: string) {
        preview(target)!.value = text;
        preview(target)!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    async function openRerolled({ edited = true } = {}) {
        const modal = open(withData);
        vi.mocked(summarize).mockResolvedValueOnce("rerolled");
        buttonWithIcon(summaryRow(modal.textarea()), "refresh-cw").click();
        await settle();
        expect(preview(modal.target)?.value).toBe("rerolled");
        if (edited) edit(modal.target, "rerolled, edited");
        return modal.target;
    }

    /** Runs the server's prompt step of the next send on the chat as this tab holds it. */
    async function nextSend(ref: ChatRef) {
        // A computed specifier keeps the server's type graph out of the client's type check.
        const harnessPath = "../../../server/src/tests/assembleHarness.ts";
        const { contextAssembly } = await import(/* @vite-ignore */ harnessPath);
        const { message, hypaV3Data } = JSON.parse(JSON.stringify(findChat(ref)));
        const request = vi.fn(async (_formated: unknown) => ({ type: "success", result: "made by the send" }));
        const { run, chat } = contextAssembly({ hypaV3: true, storeMemory: true, messages: message, request });
        chat.hypaV3Data = hypaV3Data;
        await run();
        return { summaries: chat.hypaV3Data.summaries, summarized: JSON.stringify(request.mock.calls) };
    }

    it.each([
        { place: "last", later: [], next: "m3" },
        { place: "earlier", later: [{ text: "later", chatMemos: ["m3", "m4"], isImportant: false }], next: "m5" },
    ])(
        "replaces the $place summary without its deleted message, and the next send keeps it",
        async ({ later, next }) => {
            // m1 was deleted. The messages do not fit the context, so the send summarizes what no summary covers.
            const story = ["m0", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"];
            const text = (chatId: string) => `${chatId}. `.repeat(15);
            chatStore.replaceChat(withData, {
                ...findChat(withData)!,
                message: story.map((chatId) => ({ role: "user", chatId, data: text(chatId) })),
                hypaV3Data: { summaries: [{ ...summaries()[0], chatMemos: ["m0", "m1", "m2"] }, ...later] },
            });
            const target = await openRerolled({ edited: false });
            expect(vi.mocked(summarize).mock.lastCall![0].map(({ content }) => content)).toEqual([
                text("m0"),
                text("m2"),
            ]);
            buttonWithIcon(preview(target)!.closest("div.flex-col")!, "check").click();
            flushSync();
            expect(storedSummaries(withData)).toEqual(["rerolled", ...later.map(({ text }) => text)]);

            const sent = await nextSend(withData);
            expect(sent.summaries.map(({ text }) => text)).toEqual([
                "rerolled",
                ...later.map(({ text }) => text),
                "made by the send",
            ]);
            expect(sent.summarized).toContain(text(next));
            for (const covered of ["m0", "m2"]) expect(sent.summarized).not.toContain(text(covered));
        },
    );

    it("shows its edited text again after a filter hid the row", async () => {
        const target = await openRerolled();
        toggleImportantFilter(target);
        expect(target.querySelector("textarea")).toBeNull();
        toggleImportantFilter(target);
        expect(preview(target)?.value).toBe("rerolled, edited");
        buttonWithIcon(preview(target)!.closest("div.flex-col")!, "check").click();
        flushSync();
        expect(storedSummaries(withData)).toEqual(["rerolled, edited", "two"]);
        expect(preview(target)).toBeNull();
        expect(drafts()).toEqual([]);
    });

    it("shows an answer that arrives while a filter hides the row", async () => {
        const { target, textarea } = open(withData);
        let answer!: (text: string) => void;
        vi.mocked(summarize).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        buttonWithIcon(summaryRow(textarea()), "refresh-cw").click();
        await settle();
        toggleImportantFilter(target);
        answer("rerolled");
        await settle();
        toggleImportantFilter(target);
        expect(preview(target)?.value).toBe("rerolled");
    });

    it.each([
        { place: "after", rows: [...summaries(), third], stored: ["rerolled, edited", "two", "three"] },
        { place: "before", rows: [third, ...summaries()], stored: ["three", "rerolled, edited", "two"] },
    ])("stays with its summary when another writer adds one $place it", async ({ place, rows, stored }) => {
        const target = await openRerolled();
        const box = preview(target);
        setChatMeta(withData, { hypaV3Data: { summaries: rows, categories: [] } });
        flushSync();
        // A summary made by a reply must not take the caret from the box.
        if (place === "after") expect(preview(target)).toBe(box);
        const row = preview(target)?.closest("div.flex-col");
        expect(row?.querySelector("textarea")?.value).toBe("one");
        expect(preview(target)?.value).toBe("rerolled, edited");
        buttonWithIcon(row as HTMLElement, "check").click();
        flushSync();
        expect(storedSummaries(withData)).toEqual(stored);
    });

    it("stays when the deletion of another summary is refused and undone", async () => {
        const target = await openRerolled();
        let answer!: (value: boolean) => void;
        mocks.alertConfirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        const second = [...target.querySelectorAll("textarea")].find((field) => field.value === "two")!;
        buttonWithIcon(summaryRow(second), "trash-2").click();
        const release = send(withData);
        answer(true);
        await settle();
        expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(language.chatGenerating);
        release();
        flushSync();
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(preview(target)?.value).toBe("rerolled, edited");
    });

    it.each([
        { change: "corrects", rows: [{ ...summaries()[0], text: "one, corrected" }, summaries()[1]] },
        { change: "removes", rows: [summaries()[1]] },
    ])("leaves its edited text as a conflicted draft when another writer $change its summary", async ({ rows }) => {
        const target = await openRerolled();
        setChatMeta(withData, { hypaV3Data: { summaries: rows, categories: [] } });
        flushSync();
        expect(preview(target)).toBeNull();
        expect(target.querySelector("textarea")!.value).toBe(rows[0].text);
        expect(drafts()).toEqual(editedDraft("conflicted"));
    });

    it.each(["the window closes", "another chat is selected", "its summary is deleted", "Reroll is pressed again"])(
        "leaves its edited text as an unsaved draft when %s",
        async (event) => {
            const target = await openRerolled();
            if (event === "the window closes") await unmount(mounted.pop()!);
            else if (event === "another chat is selected") selectChat(withoutData.chaId, withoutData.chatId);
            else if (event === "its summary is deleted") buttonWithIcon(target, "trash-2").click();
            else {
                vi.mocked(summarize).mockResolvedValueOnce("rerolled again");
                buttonWithIcon(summaryRow(target.querySelector("textarea")!), "refresh-cw").click();
            }
            await settle();
            expect(preview(target)?.value).toBe(event === "Reroll is pressed again" ? "rerolled again" : undefined);
            expect(drafts()).toEqual(editedDraft("preserved"));
        },
    );

    it.each([
        { end: "was not edited and the window closes", edited: false },
        { end: "was cancelled", edited: true },
    ])("leaves no draft when it $end", async ({ edited }) => {
        const target = await openRerolled({ edited });
        if (edited) buttonWithIcon(preview(target)!.closest("div.flex-col")!, "x").click();
        await settle();
        await unmount(mounted.pop()!);
        expect(drafts()).toEqual([]);
    });
});

describe("HypaV3Modal's ready summaries", () => {
    it("marks the summaries the last selection deferred outside the selected filter", () => {
        const metrics = {
            lastImportantSummaries: [],
            lastRecentSummaries: [0],
            lastSimilarSummaries: [],
            lastRandomSummaries: [],
            lastDeferredSummaries: [1],
        };
        setChatMeta(withData, { hypaV3Data: { summaries: summaries(), categories: [], metrics } });
        const { target } = open(withData);
        const ready = [...target.querySelectorAll<HTMLElement>("[data-hypa-ready]")];
        expect(ready).toHaveLength(1);
        expect(ready[0].title).toBe(language.hypaV3Modal.readyBadgeHelp);
        expect(ready[0].closest("div.flex-col")!.querySelector("textarea")!.value).toBe("two");
    });
});

describe("HypaV3Modal's write fence", () => {
    it("fences summary and bulk edits through the search highlight and keeps the summary text selectable", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const modal = open(withData);
            modal.type("one, drafted");
            const field = modal.textarea();
            const row = summaryRow(field);
            const retrySummary = buttonWithIcon(row, "refresh-cw");
            vi.mocked(summarize).mockResolvedValueOnce("A new summary");
            retrySummary.click();
            for (let i = 0; i < 6; i++) await tick();
            const rerolled = row.querySelector<HTMLTextAreaElement>('textarea[tabindex="-1"]')!;
            expect(rerolled.value).toBe("A new summary");
            expect(rerolled.readOnly).toBe(false);

            const bulkMode = buttonWithIcon(modal.target, "square-pen");
            bulkMode.click();
            flushSync();
            const selections = [...modal.target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
            expect(selections).toHaveLength(2);
            for (const selection of selections) selection.click();
            flushSync();
            const bulkNumbers = modal.target.querySelector<HTMLInputElement>('input[placeholder="1,3,5-8"]')!;
            const bulkActions = bulkNumbers.closest<HTMLElement>(".sticky")!;
            const bulkButton = (label: string) =>
                [...bulkActions.querySelectorAll("button")].find((button) => button.textContent.trim() === label)!;
            const search = await searchFor(modal.target, "drafted");
            expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe("drafted");
            expect(field.readOnly).toBe(true);

            const more = buttonWithIcon(modal.target, "ellipsis-vertical");
            more.click();
            flushSync();
            const controls = {
                "summary importance": buttonWithIcon(row, "star"),
                "summary tags": row.querySelector<HTMLButtonElement>(
                    `button[title="${language.hypaV3Modal.tagManager}"]`,
                )!,
                "summary retry": retrySummary,
                "apply rerolled summary": buttonWithIcon(row, "check"),
                "summary deletion": buttonWithIcon(row, "trash-2"),
                "summary delete after": buttonWithIcon(row, "scissors-line-dashed"),
                "reset memory": buttonWithIcon(more.parentElement!.parentElement!, "trash-2"),
                "bulk mode": bulkMode,
                "summary selection": selections[0],
                "bulk category": bulkActions.querySelector("select")!,
                "bulk importance": buttonWithIcon(bulkActions, "star"),
                "bulk range": bulkNumbers,
                "bulk select range": bulkButton(language.select),
                "bulk clear selection": bulkButton(language.cancel),
                "bulk apply category": bulkButton(language.apply),
                "bulk resummarize": bulkButton(language.hypaV3Modal.reSummarize),
            };
            for (const [label, control] of Object.entries(controls)) expect(control.disabled, label).toBe(false);
            const release = send(withData);
            for (const [label, control] of Object.entries(controls)) expect.soft(control.disabled, label).toBe(true);
            expect.soft(rerolled.readOnly, "rerolled summary").toBe(true);
            vi.advanceTimersByTime(300);
            expect(document.activeElement).toBe(search);
            expect.soft(field.readOnly, "summary after the search timer").toBe(true);
            field.select();
            expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe("one, drafted");
            expect(mocks.alertError).not.toHaveBeenCalled();

            release();
            flushSync();
            expect(field.readOnly).toBe(false);
            expect(rerolled.readOnly).toBe(false);
            expect(rerolled.value).toBe("A new summary");
            for (const [label, control] of Object.entries(controls)) expect(control.disabled, label).toBe(false);
            modal.type(field.value + " and revised");
            expect(storedSummaries(withData)).toEqual(["one, drafted and revised", "two"]);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        { action: "add", name: "new tag", expected: ["old tag", "keep", "new tag"] },
        { action: "rename", name: "renamed tag", expected: ["renamed tag", "keep"] },
    ])("retains a pending tag $action when Enter is pressed while fenced", ({ action, name, expected }) => {
        setChatMeta(withData, {
            hypaV3Data: {
                summaries: [{ ...summaries()[0], tags: ["old tag", "keep"] }, summaries()[1]],
                categories: [],
            },
        });
        const modal = open(withData);
        summaryRow(modal.textarea())
            .querySelector<HTMLButtonElement>(`button[title="${language.hypaV3Modal.tagManager}"]`)!
            .click();
        flushSync();
        const addField = modal.target.querySelector<HTMLInputElement>(
            `input[placeholder="${language.hypaV3Modal.newTagName}"]`,
        )!;
        const manager = addField.closest<HTMLElement>(".max-w-md")!;
        const add = [...manager.querySelectorAll("button")].find(
            (button) => button.textContent.trim() === language.add,
        )!;
        let input = addField;
        let submit = add;
        if (action === "rename") {
            buttonWithIcon(manager, "square-pen").click();
            flushSync();
            input = manager.querySelector<HTMLInputElement>("input:not([placeholder])")!;
            submit = buttonWithIcon(manager, "check");
        }
        typeIn(input, name);
        const edit = buttonWithIcon(manager, "square-pen");
        const remove = buttonWithIcon(manager, "trash-2");
        const release = send(withData);
        for (const button of new Set([add, edit, remove, submit])) expect.soft(button.disabled).toBe(true);
        expect.soft(input.readOnly).toBe(true);
        pressEnter(input);
        expect.soft(mocks.alertError).not.toHaveBeenCalled();
        expect(input.value).toBe(name);
        expect(findChat(withData)?.hypaV3Data?.summaries[0].tags).toEqual(["old tag", "keep"]);

        release();
        flushSync();
        expect(input.readOnly).toBe(false);
        expect(submit.disabled).toBe(false);
        pressEnter(input);
        expect(findChat(withData)?.hypaV3Data?.summaries[0].tags).toEqual(expected);
    });

    it("keeps a pending category name while its edit controls are fenced and saves it after release", async () => {
        const categories = [
            { id: "dock", name: "Dock" },
            { id: "gate", name: "Gate" },
        ];
        setChatMeta(withData, { hypaV3Data: { summaries: summaries(), categories } });
        const modal = open(withData);
        buttonWithIcon(modal.target, "tag").click();
        flushSync();
        const manager = modal.target.querySelector("h2")!.parentElement!.parentElement!;
        buttonWithIcon(manager, "square-pen").click();
        flushSync();
        const input = manager.querySelector<HTMLInputElement>(
            `input[placeholder="${language.hypaV3Modal.categoryName}"]`,
        )!;
        typeIn(input, "Harbor");
        await tick();
        const controls = ["plus", "square-pen", "trash-2", "check"].map((icon) => buttonWithIcon(manager, icon));
        for (const control of controls) expect(control.disabled).toBe(false);
        const save = buttonWithIcon(manager, "check");

        const release = send(withData);
        for (const control of controls) expect.soft(control.disabled).toBe(true);
        expect.soft(input.readOnly).toBe(true);
        save.click();
        flushSync();
        expect.soft(mocks.alertError).not.toHaveBeenCalled();
        expect(manager.contains(input)).toBe(true);
        expect(input.value).toBe("Harbor");
        expect(findChat(withData)?.hypaV3Data?.categories).toEqual(categories);

        release();
        flushSync();
        expect(input.readOnly).toBe(false);
        expect(save.disabled).toBe(false);
        save.click();
        flushSync();
        expect(findChat(withData)?.hypaV3Data?.categories).toEqual([{ id: "dock", name: "Harbor" }, categories[1]]);
    });

    describe("deleting a category", () => {
        const categories = [
            { id: "dock", name: "Dock" },
            { id: "empty", name: "" },
        ];
        const sorted = () => ({
            summaries: summaries().map((summary) => ({ ...summary, categoryId: "dock" })),
            categories: categories.map((category) => ({ ...category })),
        });
        const stored = (ref: ChatRef) => {
            const data = findChat(ref)?.hypaV3Data;
            return { names: data?.categories?.map(({ name }) => name), of: data?.summaries.map((s) => s.categoryId) };
        };
        const untouched = { names: ["Dock", ""], of: ["dock", "dock"] };

        /** Opens the manager and presses Delete on the category shown as `label`; the returned function answers. */
        function pressDelete(label: string) {
            const modal = open(withData);
            buttonWithIcon(modal.target, "tag").click();
            flushSync();
            const manager = modal.target.querySelector("h2")!.parentElement!.parentElement!;
            let answer!: (confirmed: boolean) => void;
            mocks.alertConfirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
            const row = [...manager.querySelectorAll("div")].find(
                (div) => div.querySelector(":scope > button")?.textContent?.trim() === label,
            )!;
            buttonWithIcon(row, "trash-2").click();
            flushSync();
            return async (confirmed: boolean) => {
                answer(confirmed);
                await tick();
                flushSync();
            };
        }

        it.each([
            { answer: false, expected: untouched },
            { answer: true, expected: { names: [""], of: [undefined, undefined] } },
        ])("asks first, with its name and the number of its summaries (answer: $answer)", async (row) => {
            setChatMeta(withData, { hypaV3Data: sorted() });
            const answer = pressDelete("Dock (2)");
            expect(stored(withData)).toEqual(untouched);
            expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Dock[^]*2/));
            await answer(row.answer);
            expect(stored(withData)).toEqual(row.expected);
        });

        it("deletes a category without a name and without summaries at once", () => {
            setChatMeta(withData, { hypaV3Data: sorted() });
            pressDelete("(0)");
            expect(mocks.alertConfirm).not.toHaveBeenCalled();
            expect(stored(withData)).toEqual({ names: ["Dock"], of: ["dock", "dock"] });
        });

        it("leaves another chat alone that holds the same category and was selected during the question", async () => {
            setChatMeta(withData, { hypaV3Data: sorted() });
            setChatMeta(withoutData, { hypaV3Data: sorted() });
            const answer = pressDelete("Dock (2)");
            selectChat(withoutData.chaId, withoutData.chatId);
            flushSync();
            await answer(true);
            expect(stored(withData)).toEqual(untouched);
            expect(stored(withoutData)).toEqual(untouched);
        });
    });

    it("writes an edit through the chat module and preserves existing legacy selections", () => {
        setChatMeta(withData, { hypaV3Data: { summaries: summaries(), lastSelectedSummaries: [1] } });
        chatWork.mockClear();
        const modal = open(withData);
        modal.type("one, edited");
        expect(storedSummaries(withData)).toEqual(["one, edited", "two"]);
        expect(findChat(withData)?.hypaV3Data?.lastSelectedSummaries).toEqual([1]);
        expect(chatWork).toHaveBeenCalled();
        expect(mocks.alertError).not.toHaveBeenCalled();
    });

    it("undoes an edit with the notice while a job this tab follows runs in the chat, and does not replay it when the job ends", () => {
        const modal = open(withData);
        follow(withData);
        flushSync();
        chatWork.mockClear();

        modal.type("one, edited");
        expect(mocks.alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(modal.textarea().value).toBe("one");
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();

        // The job ends: nothing pending is written.
        follow(null);
        flushSync();
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();

        // The next edit writes again.
        modal.type("one, later");
        expect(storedSummaries(withData)).toEqual(["one, later", "two"]);
        expect(mocks.alertError).toHaveBeenCalledTimes(1);
    });

    it("is fenced by this tab's own send of the chat and not by a send of another chat", () => {
        const modal = open(withData);
        send(withoutData);
        modal.type("one, edited");
        expect(storedSummaries(withData)).toEqual(["one, edited", "two"]);
        expect(mocks.alertError).not.toHaveBeenCalled();

        const release = send(withData);
        modal.type("one, again");
        expect(mocks.alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(modal.textarea().value).toBe("one, edited");
        expect(storedSummaries(withData)).toEqual(["one, edited", "two"]);

        // The send's end replays nothing and opens the fence; the other chat's send still does not fence.
        release();
        flushSync();
        expect(storedSummaries(withData)).toEqual(["one, edited", "two"]);
        modal.type("one, after");
        expect(storedSummaries(withData)).toEqual(["one, after", "two"]);
        expect(mocks.alertError).toHaveBeenCalledTimes(1);
    });

    it("keeps the copy in step with a change of the chat (a job's write) made while fenced", () => {
        const modal = open(withData);
        follow(withData);
        flushSync();
        // The job's write reaching the mirror: the copy follows, nothing is written back, no notice.
        chatWork.mockClear();
        setChatMeta(withData, {
            hypaV3Data: {
                summaries: [...summaries(), { text: "three", chatMemos: ["m2"], isImportant: false }],
                categories: [],
            },
        });
        flushSync();
        expect(modal.target.querySelectorAll("textarea")).toHaveLength(3);
        expect(storedSummaries(withData)).toEqual(["one", "two", "three"]);
        expect(mocks.alertError).not.toHaveBeenCalled();
    });

    it("never writes the empty default of a chat without memory data while fenced, nor when the fence drops", () => {
        follow(withoutData);
        const modal = open(withoutData);
        expect(findChat(withoutData)?.hypaV3Data).toBeUndefined();
        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(chatWork).not.toHaveBeenCalled();

        // Conversion becomes available when the job releases the chat.
        const convert = modal.convertButton();
        expect(convert?.disabled).toBe(true);
        convert!.click();
        flushSync();
        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(mocks.alertNormalWait).not.toHaveBeenCalled();
        expect(findChat(withoutData)?.hypaV3Data).toBeUndefined();

        // The job ends (the mirror may not hold its write yet): the empty copy is not written over it.
        follow(null);
        flushSync();
        expect(convert!.disabled).toBe(false);
        expect(findChat(withoutData)?.hypaV3Data).toBeUndefined();
        expect(chatWork).not.toHaveBeenCalled();
    });

    it("opens a chat without memory data without writing to it, and saves the first edit", async () => {
        const write = vi.spyOn(chatStore, "setChatMeta");
        releases.push(() => write.mockRestore());
        const modal = open(withoutData);
        // Another device may have made the chat's summaries since this tab read it.
        expect(findChat(withoutData)?.hypaV3Data).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect(chatWork).not.toHaveBeenCalled();
        expect(mocks.alertError).not.toHaveBeenCalled();

        buttonWithIcon(modal.target, "tag").click();
        flushSync();
        const manager = modal.target.querySelector("h2")!.parentElement!.parentElement!;
        buttonWithIcon(manager, "plus").click();
        flushSync();
        const name = `input[placeholder="${language.hypaV3Modal.categoryName}"]`;
        typeIn(manager.querySelector<HTMLInputElement>(name)!, "Harbor");
        await tick();
        buttonWithIcon(manager, "check").click();
        flushSync();
        expect(findChat(withoutData)?.hypaV3Data).toEqual({
            summaries: [],
            categories: [
                { id: "", name: language.hypaV3Modal.unclassified },
                { id: expect.any(String), name: "Harbor" },
            ],
        });
        expect(write).toHaveBeenCalledOnce();
        expect(chatWork).toHaveBeenCalled();
    });
});

describe("HypaV3Modal's typed summary text", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        releases.push(() => vi.useRealTimers());
    });

    /** Types one keystroke's text into the first summary; the field keeps the focus. */
    const keystroke = (modal: ReturnType<typeof open>, text: string) => {
        modal.textarea().value = text;
        modal.textarea().dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    /** The events of a field the user leaves after editing it. */
    const leaveField = (modal: ReturnType<typeof open>) => {
        modal.textarea().dispatchEvent(new Event("change", { bubbles: true }));
        modal.textarea().dispatchEvent(new FocusEvent("blur"));
    };
    const passTypingDelay = () => {
        vi.advanceTimersByTime(300);
        flushSync();
    };
    /** Counts the serializations of the chat's whole list, by a text only its last summary holds. */
    function countListSerializations() {
        const spy = vi.spyOn(JSON, "stringify");
        releases.push(() => spy.mockRestore());
        return () =>
            spy.mock.results.filter(({ value }) => typeof value === "string" && value.includes('"text":"two"')).length;
    }

    it.each(["300 ms after the last keystroke", "as soon as the field is left"])(
        "writes a burst of typing once, %s",
        (moment) => {
            const modal = open(withData);
            chatWork.mockClear();
            const serializations = countListSerializations();
            for (const text of ["one,", "one, t", "one, typed"]) {
                vi.advanceTimersByTime(299);
                keystroke(modal, text);
            }
            vi.advanceTimersByTime(299);
            flushSync();
            expect(modal.textarea().value).toBe("one, typed");
            expect(storedSummaries(withData)).toEqual(["one", "two"]);
            expect(chatWork).not.toHaveBeenCalled();
            expect(serializations()).toBe(0);

            if (moment === "as soon as the field is left") leaveField(modal);
            else vi.advanceTimersByTime(1);
            expect(storedSummaries(withData)).toEqual(["one, typed", "two"]);
            const written = serializations();
            passTypingDelay();
            // Comparing the edit copy may serialize it once more; reading the chat back would add another.
            expect(serializations() - written).toBeLessThanOrEqual(1);
            expect(chatWork).toHaveBeenCalledOnce();
            expect(modal.textarea().value).toBe("one, typed");
        },
    );

    it("serializes the list no more often for a long burst than for one keystroke", () => {
        const modal = open(withData);
        const serializations = countListSerializations();
        const costOf = (texts: string[]) => {
            const before = serializations();
            for (const text of texts) keystroke(modal, text);
            passTypingDelay();
            expect(storedSummaries(withData)).toEqual([texts.at(-1), "two"]);
            return serializations() - before;
        };
        const single = costOf(["a"]);
        expect(costOf(Array.from({ length: 12 }, (_, i) => "b".repeat(i + 1)))).toBe(single);
    });

    it.each(["the modal closes", "the page is left", "the page is about to unload", "another chat is selected"])(
        "saves waiting text to the chat it was typed in when %s",
        async (event) => {
            setChatMeta(withoutData, { hypaV3Data: { summaries: summaries(), categories: [] } });
            // The save loop listens from boot, before the modal opens, and sends what is queued by then.
            let queuedForSaveLoop: unknown;
            const saveLoop = () => (queuedForSaveLoop = storedSummaries(withData));
            for (const type of ["pagehide", "beforeunload"]) {
                window.addEventListener(type, saveLoop);
                releases.push(() => window.removeEventListener(type, saveLoop));
            }
            const modal = open(withData);
            keystroke(modal, "one, typed");
            if (event === "the modal closes") await unmount(mounted.pop()!);
            else if (event === "another chat is selected") {
                selectChat(withoutData.chaId, withoutData.chatId);
                flushSync();
                expect(modal.textarea().value).toBe("one");
            } else {
                window.dispatchEvent(new Event(event === "the page is left" ? "pagehide" : "beforeunload"));
                expect(queuedForSaveLoop).toEqual(["one, typed", "two"]);
            }
            await tick();
            expect(storedSummaries(withData)).toEqual(["one, typed", "two"]);
            passTypingDelay();
            expect(storedSummaries(withData)).toEqual(["one, typed", "two"]);
            expect(storedSummaries(withoutData)).toEqual(["one", "two"]);
        },
    );

    it("refuses a keystroke at once while fenced, and waiting text when its delay ends behind a fence", () => {
        const modal = open(withData);
        chatWork.mockClear();
        keystroke(modal, "one, waiting");
        let release = send(withData);
        expect(mocks.alertError).not.toHaveBeenCalled();
        passTypingDelay();
        expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(language.chatGenerating);
        expect(modal.textarea().value).toBe("one");

        keystroke(modal, "one, refused");
        expect(mocks.alertError).toHaveBeenCalledTimes(2);
        expect(modal.textarea().value).toBe("one");
        release();

        // A refused keystroke also drops the text that waited when the fence arrived.
        keystroke(modal, "one, waiting again");
        release = send(withData);
        keystroke(modal, "one, waiting again!");
        expect(mocks.alertError).toHaveBeenCalledTimes(3);
        expect(modal.textarea().value).toBe("one");
        release();
        passTypingDelay();
        leaveField(modal);
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();
    });

    it("writes nothing to a chat that went to the trash while text was waiting", () => {
        const revision = (n: number) => `0f3d4b9a-0000-4000-8000-000000000001:1:${n}`;
        seedChats([{ characterId: "c", id: "k", revision: revision(1) }], []);
        // The modal shows this chat next; with memory data it needs no initialization write.
        setChatMeta(withoutData, { hypaV3Data: { summaries: summaries(), categories: [] } });
        const modal = open(withData);
        keystroke(modal, "one, typed");
        chatStore.installChatTrashState(withData, revision(2), 1);
        chatWork.mockClear();
        flushSync();
        passTypingDelay();
        expect(chatStore.isActiveChat(withData)).toBe(false);
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();
    });

    it("adds typed text to another writer's change that arrives while it waits", () => {
        const modal = open(withData);
        keystroke(modal, "one, typed");
        const remote = [
            summaries()[0],
            { ...summaries()[1], text: "two, remote" },
            { text: "three", chatMemos: ["m2"], isImportant: false },
        ];
        setChatMeta(withData, { hypaV3Data: { summaries: remote, categories: [] } });
        flushSync();
        passTypingDelay();
        expect(storedSummaries(withData)).toEqual(["one, typed", "two, remote", "three"]);
        expect(modal.textarea().value).toBe("one, typed");
    });

    it("keeps another writer's change when the modal closes in the same update", async () => {
        const modal = open(withData);
        keystroke(modal, "one, typed");
        setChatMeta(withData, {
            hypaV3Data: { summaries: [summaries()[0], { ...summaries()[1], text: "two, remote" }], categories: [] },
        });
        await unmount(mounted.pop()!);
        await tick();
        passTypingDelay();
        expect(storedSummaries(withData)?.[1]).toBe("two, remote");
    });
});

// A bulk resummary resolves its selection by summary identity (`summaryKey`) in the copy at Retry and
// Apply, so a change of the chat that replaces the copy during the summarization await merges the
// selected summaries or is refused, never others.
describe("HypaV3Modal's bulk resummary", () => {
    const three = () => [...summaries(), { text: "three", chatMemos: ["m2"], isImportant: false }];

    // Two summaries without message ids share one identity (`summaryKey` "[]"), as legacy ones can.
    const sharedKey = () => [
        { text: "one", chatMemos: [], isImportant: false },
        { text: "two", chatMemos: [], isImportant: false },
        { text: "three", chatMemos: ["m2"], isImportant: false },
    ];

    async function resummarizeFirstAndLast(initial = three(), metrics?: ReturnType<typeof lastSelection>) {
        setChatMeta(withData, { hypaV3Data: { summaries: initial, categories: [], ...(metrics ? { metrics } : {}) } });
        const modal = open(withData);
        const button = (match: (button: HTMLButtonElement) => boolean) =>
            [...modal.target.querySelectorAll("button")].find(match)!;
        button((b) => b.querySelector(".lucide-square-pen") !== null).click();
        flushSync();
        const boxes = modal.target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
        expect(boxes).toHaveLength(3);
        boxes[0].click();
        boxes[2].click();
        flushSync();

        let finish!: (text: string) => void;
        let fail!: (error: Error) => void;
        vi.mocked(summarize).mockImplementation(
            () => new Promise<string>((resolve, reject) => ([finish, fail] = [resolve, reject])),
        );
        button((b) => b.textContent?.trim() === language.hypaV3Modal.reSummarize).click();
        flushSync();
        expect(vi.mocked(summarize).mock.calls[0][0].map((m: any) => m.content)).toEqual(["one", "three"]);
        return {
            modal,
            finish: async (text: string) => {
                finish(text);
                await Promise.resolve();
                await Promise.resolve();
                flushSync();
            },
            fail: (error: Error) => fail(error),
            apply: () => {
                button((b) => b.title === language.apply).click();
                flushSync();
            },
            retry: () => {
                button((b) => b.title === language.hypaV3Modal.retry).click();
                flushSync();
            },
        };
    }

    it("drops the merged summaries' last-selection badges and keeps the others on their summaries", async () => {
        const run = await resummarizeFirstAndLast(three(), lastSelection([1, 2], [0]));
        await run.finish("merged");
        run.apply();
        expect(storedSummaries(withData)).toEqual(["merged", "two"]);
        expect(storedMetrics(withData)).toEqual(lastSelection([1]));
    });

    it("keeps a finished bulk summary available and disables Retry and Apply until the fence clears", async () => {
        const run = await resummarizeFirstAndLast();
        await run.finish("merged");
        const buttons = [language.hypaV3Modal.retry, language.apply].map((title) =>
            run.modal.target.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!,
        );
        for (const button of buttons) expect(button.disabled).toBe(false);
        const release = send(withData);
        for (const button of buttons) expect.soft(button.disabled, button.title).toBe(true);
        run.apply();
        flushSync();
        expect.soft(mocks.alertError).not.toHaveBeenCalled();
        expect(storedSummaries(withData)).toEqual(["one", "two", "three"]);
        expect([...run.modal.target.querySelectorAll("textarea")].some((field) => field.value === "merged")).toBe(true);

        release();
        flushSync();
        for (const button of buttons) expect(button.disabled).toBe(false);
        run.apply();
        expect(storedSummaries(withData)).toEqual(["merged", "two"]);
    });

    it("aborts the previous bulk request on a new run and the active one on close", async () => {
        const { modal, finish } = await resummarizeFirstAndLast();
        const calls = vi.mocked(summarize).mock.calls;
        [...modal.target.querySelectorAll("button")]
            .find((button) => button.textContent?.trim() === language.hypaV3Modal.reSummarize)!
            .click();
        expect(calls.map((call) => call[2]?.signal?.aborted)).toEqual([true, false]);
        await unmount(mounted.pop()!);
        expect(calls[1][2]?.signal?.aborted).toBe(true);
        await finish("late answer");
        expect(mocks.alertNormalWait).not.toHaveBeenCalled();
    });

    it("keeps a cancelled bulk resummary hidden when its pending request resolves", async () => {
        const run = await resummarizeFirstAndLast();
        const target = run.modal.target;
        expect(target.textContent).toContain(language.hypaV3Modal.reSummarizeResult);

        [...target.querySelectorAll("button")].find((button) => button.title === language.cancel)!.click();
        flushSync();
        expect(target.textContent).not.toContain(language.hypaV3Modal.reSummarizeResult);

        expect(vi.mocked(summarize).mock.calls[0][2]?.signal?.aborted).toBe(true);
        await run.finish("late summary");

        expect(target.textContent).not.toContain(language.hypaV3Modal.reSummarizeResult);
        expect([...target.querySelectorAll("textarea")].map((textarea) => textarea.value)).not.toContain(
            "late summary",
        );
    });

    it.each(["summary", "failure"])(
        "ends a running bulk resummary when another chat is selected, before its %s arrives",
        async (answer) => {
            vi.spyOn(console, "error").mockImplementation(() => {});
            releases.push(() => vi.mocked(console.error).mockRestore());
            setChatMeta(withoutData, { hypaV3Data: { summaries: summaries(), categories: [] } });
            const run = await resummarizeFirstAndLast();
            const { target } = run.modal;
            selectChat(withoutData.chaId, withoutData.chatId);
            flushSync();
            expect(target.textContent).not.toContain(language.hypaV3Modal.reSummarizeResult);
            expect(vi.mocked(summarize).mock.calls[0][2]?.signal?.aborted).toBe(true);
            if (answer === "failure") run.fail(new Error("late failure"));
            else await run.finish("late summary");
            for (let i = 0; i < 6; i++) await tick();
            expect(target.textContent).not.toContain(language.hypaV3Modal.reSummarizeResult);
            expect([...target.querySelectorAll("textarea")].map((field) => field.value)).not.toContain("late summary");
            expect(mocks.alertNormalWait).not.toHaveBeenCalled();
        },
    );

    it("removes a shown bulk result when another chat is selected", async () => {
        setChatMeta(withoutData, { hypaV3Data: { summaries: summaries(), categories: [] } });
        const run = await resummarizeFirstAndLast();
        await run.finish("merged");
        expect(run.modal.target.textContent).toContain(language.hypaV3Modal.reSummarizeResult);
        selectChat(withoutData.chaId, withoutData.chatId);
        flushSync();
        expect(run.modal.target.textContent).not.toContain(language.hypaV3Modal.reSummarizeResult);
    });

    it("clears the bulk-edit selection when another writer replaces the memory data", () => {
        const modal = open(withData);
        [...modal.target.querySelectorAll("button")]
            .find((button) => button.querySelector(".lucide-square-pen") !== null)!
            .click();
        flushSync();
        const boxes = () => [...modal.target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
        expect(boxes()).toHaveLength(2);
        boxes()[0].click();
        flushSync();
        expect(boxes().map((box) => box.checked)).toEqual([true, false]);

        setChatMeta(withData, {
            hypaV3Data: {
                summaries: [{ text: "zero", chatMemos: ["m9"], isImportant: false }, ...summaries()],
                categories: [],
            },
        });
        flushSync();

        expect([...modal.target.querySelectorAll("textarea")].map((textarea) => textarea.value)).toEqual([
            "zero",
            "one",
            "two",
        ]);
        expect(boxes().map((box) => box.checked)).toEqual([false, false, false]);
    });

    it("merges the selected summaries after a write shifted them during the summarization", async () => {
        const run = await resummarizeFirstAndLast();
        // A memory write lands meanwhile: a summary placed before the selected ones replaces the copy.
        setChatMeta(withData, {
            hypaV3Data: {
                summaries: [{ text: "zero", chatMemos: ["m9"], isImportant: false }, ...three()],
                categories: [],
            },
        });
        flushSync();
        await run.finish("merged");

        run.apply();
        expect(mocks.alertError).not.toHaveBeenCalled();
        const stored = (findChat(withData)?.hypaV3Data as any).summaries;
        expect(stored.map((s: any) => s.text)).toEqual(["zero", "merged", "two"]);
        expect(stored[1].chatMemos).toEqual(["m0", "m2"]);
    });

    it("retries with the selected summaries' texts after the copy was replaced", async () => {
        const run = await resummarizeFirstAndLast();
        await run.finish("first");
        setChatMeta(withData, {
            hypaV3Data: {
                summaries: [{ text: "zero", chatMemos: ["m9"], isImportant: false }, ...three()],
                categories: [],
            },
        });
        flushSync();

        vi.mocked(summarize).mockResolvedValue("second");
        run.retry();
        expect(vi.mocked(summarize).mock.calls[1][0].map((m: any) => m.content)).toEqual(["one", "three"]);
        await Promise.resolve();
        await Promise.resolve();
        flushSync();
        run.apply();
        expect(storedSummaries(withData)).toEqual(["zero", "second", "two"]);
    });

    it("refuses with the notice when a selected summary is gone, and writes nothing", async () => {
        const run = await resummarizeFirstAndLast();
        // A write removes a selected summary meanwhile (another tab's delete, a job's orphan cleanup).
        setChatMeta(withData, { hypaV3Data: { summaries: summaries(), categories: [] } });
        flushSync();
        await run.finish("merged");
        chatWork.mockClear();

        run.apply();
        expect(mocks.alertError).toHaveBeenCalledWith(language.hypaV3Modal.bulkResummaryTargetsGone);
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();

        mocks.alertError.mockClear();
        run.retry();
        expect(mocks.alertError).toHaveBeenCalledWith(language.hypaV3Modal.bulkResummaryTargetsGone);
        expect(vi.mocked(summarize)).toHaveBeenCalledTimes(1);
    });

    it.each(["in its own box", "on another device"])(
        "keeps a selected summary corrected %s since the request and merges the correction after Retry",
        async (place) => {
            const run = await resummarizeFirstAndLast();
            const texts = () => [...run.modal.target.querySelectorAll("textarea")].map((field) => field.value);
            if (place === "in its own box") {
                run.modal.textarea().value = "one, corrected";
                run.modal.textarea().dispatchEvent(new Event("input", { bubbles: true }));
            } else {
                const [first, ...rest] = three();
                setChatMeta(withData, {
                    hypaV3Data: { summaries: [{ ...first, text: "one, corrected" }, ...rest], categories: [] },
                });
            }
            flushSync();
            await run.finish("merged");
            run.apply();
            expect(storedSummaries(withData)).toEqual(["one, corrected", "two", "three"]);
            expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(language.hypaV3Modal.bulkResummaryTargetsGone);
            expect(texts()).toContain("merged");

            run.retry();
            expect(vi.mocked(summarize).mock.calls[1][0].map((m: any) => m.content)).toEqual([
                "one, corrected",
                "three",
            ]);
            await run.finish("merged with the correction");
            run.apply();
            expect(storedSummaries(withData)).toEqual(["merged with the correction", "two"]);
        },
    );

    it("merges summaries that share an identity with another while the copy is not replaced", async () => {
        const run = await resummarizeFirstAndLast(sharedKey());
        await run.finish("merged");

        run.apply();
        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(storedSummaries(withData)).toEqual(["merged", "two"]);
    });

    it("refuses a target whose identity was shared once the copy is replaced, rather than merging the other one", async () => {
        const run = await resummarizeFirstAndLast(sharedKey());
        // The selected "one" is removed meanwhile; the unselected "two" now has its identity alone.
        setChatMeta(withData, { hypaV3Data: { summaries: sharedKey().slice(1), categories: [] } });
        flushSync();
        await run.finish("merged");

        run.apply();
        expect(mocks.alertError).toHaveBeenCalledWith(language.hypaV3Modal.bulkResummaryTargetsGone);
        expect(storedSummaries(withData)).toEqual(["two", "three"]);
    });
});

// The modal's half of the memory task fence (`memoryTasks.svelte.ts`): over the real chat module, an
// edit is refused with `editFenced` while the chat's task runs and until the mirror holds the
// terminal's revision, and accepted after; lore is not fenced by a task; "Summarize now" fences the
// chat from before its flush, shows the answer's notice, and offers Cancel while a start waits.
describe("HypaV3Modal's memory task fence", () => {
    const E = "0f3d4b9a-0000-4000-8000-000000000001";
    const rev = (n: number) => `${E}:1:${n}`;
    const frame = (status: MemoryTaskStatus) => noteMemoryTaskFrame({ characterId: "c", chatId: "k", status });
    /** The chat as the server holds it after a task wrote these summaries. */
    const serverCopy = (texts: string[]) => ({
        ...JSON.parse(JSON.stringify(findChat(withData))),
        hypaV3Data: {
            summaries: texts.map((text, index) => ({ text, chatMemos: [`m${index}`], isImportant: false })),
            categories: [],
        },
    });
    const json = (status: number, body: unknown) => Response.json(body, { status });
    const taskBlock = (target: HTMLElement) => target.querySelector<HTMLElement>("[data-risu-memory-task]")!;
    const startButton = (target: HTMLElement) =>
        target.querySelector<HTMLButtonElement>("[data-risu-memory-task-start]")!;
    const cancelButton = (target: HTMLElement) =>
        target.querySelector<HTMLButtonElement>("[data-risu-memory-task-cancel]");
    const syncLine = (target: HTMLElement) => target.querySelector("[data-risu-memory-task-sync]");
    /** The microtasks of a click's action (the flush, the request, its JSON, the notice), no timer. */
    const settleMicrotasks = async () => {
        for (let i = 0; i < 50; i++) {
            await Promise.resolve();
        }
    };

    beforeEach(() => {
        // The fixture's chats hold no revision; the fence compares real tokens.
        seedChats(
            [
                { characterId: "c", id: "k", revision: rev(2) },
                { characterId: "c", id: "n", revision: rev(2) },
            ],
            [{ characterId: "c", revision: rev(1), ids: ["k", "n"] }],
        );
        resetMemoryTasks();
        mocks.alertNormal.mockClear();
        mocks.flushResources.mockReset().mockResolvedValue({ discarded: [], refused: [] });
        mocks.authFetch.mockReset();
    });

    afterEach(() => resetMemoryTasks());

    it("polls for a held revision only, keeping the sync notice through uncertain and listing fences", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        releases.push(() => vi.useRealTimers());
        const modal = open(withData);
        const idle = vi.getTimerCount();
        mocks.authFetch.mockRejectedValueOnce(new Error("start answer lost"));
        startButton(modal.target).click();
        await settleMicrotasks();
        flushSync();
        expect(syncLine(modal.target)).not.toBeNull();
        expect.soft(vi.getTimerCount() - idle, "uncertain").toBe(0);
        noteMemoryTaskHello([]);
        flushSync();
        expect(syncLine(modal.target)).not.toBeNull();
        expect.soft(vi.getTimerCount() - idle, "listing").toBe(0);
        frame({
            taskId: "A",
            state: "done",
            done: 1,
            total: 1,
            terminalRevision: rev(3),
            lastCommittedRevision: rev(3),
        });
        flushSync();
        expect(vi.getTimerCount() - idle).toBe(1);
        expect(hydrateChat({ characterId: "c", id: "k", revision: rev(3), data: serverCopy(["one", "two"]) })).toBe(
            true,
        );
        flushSync();
        expect(syncLine(modal.target)).toBeNull();
        expect(vi.getTimerCount() - idle).toBe(0);
    });

    it("refuses an edit while the task runs and until the terminal's revision is in the mirror, and accepts after", () => {
        const modal = open(withData);
        expect(modal.textarea().readOnly).toBe(false);
        expect(taskBlock(modal.target).dataset.risuMemoryTask).toBe("none");
        expect(startButton(modal.target).disabled).toBe(false);
        expect(cancelButton(modal.target)).toBeNull();

        frame({ taskId: "A", state: "running", done: 0, total: 1 });
        flushSync();
        expect(taskBlock(modal.target).dataset.risuMemoryTask).toBe("running");
        expect(taskBlock(modal.target).textContent).toContain(language.memoryTasks.running(0, 1));
        expect(startButton(modal.target).disabled).toBe(true);
        expect(cancelButton(modal.target)).not.toBeNull();
        expect.soft(modal.textarea().readOnly, "running task").toBe(true);
        modal.type("one, edited");
        expect(mocks.alertError).toHaveBeenCalledWith(language.memoryTasks.editFenced);
        expect(modal.textarea().value).toBe("one");
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(chatWork).not.toHaveBeenCalled();
        // Lore writes are not fenced by a task: the generation fence does not know the chat.
        expect(generatingChatKeys().has(chatStatusKey(withData))).toBe(false);

        // The task ends at a revision the mirror lacks: still refused, waiting for the read.
        frame({
            taskId: "A",
            state: "done",
            done: 1,
            total: 1,
            terminalRevision: rev(3),
            lastCommittedRevision: rev(3),
        });
        flushSync();
        expect(taskBlock(modal.target).dataset.risuMemoryTask).toBe("done");
        expect(syncLine(modal.target)).not.toBeNull();
        expect(startButton(modal.target).disabled).toBe(false);
        expect(cancelButton(modal.target)).toBeNull();
        expect.soft(modal.textarea().readOnly, "terminal revision pending").toBe(true);
        modal.type("one, again");
        expect(mocks.alertError).toHaveBeenCalledTimes(2);
        expect(mocks.alertError).toHaveBeenLastCalledWith(language.memoryTasks.editFenced);
        expect(modal.textarea().value).toBe("one");
        expect(storedSummaries(withData)).toEqual(["one", "two"]);

        // The read lands (the chat is replaced, which the fence reads reactively): the copy follows
        // the task's summaries, the line goes, and the next edit is written.
        expect(
            hydrateChat({ characterId: "c", id: "k", revision: rev(3), data: serverCopy(["one", "two", "three"]) }),
        ).toBe(true);
        flushSync();
        expect(modal.target.querySelectorAll("textarea")).toHaveLength(3);
        expect(syncLine(modal.target)).toBeNull();
        expect(modal.textarea().readOnly).toBe(false);
        modal.type("one, later");
        expect(storedSummaries(withData)).toEqual(["one, later", "two", "three"]);
        expect(mocks.alertError).toHaveBeenCalledTimes(2);
        expect(chatWork).toHaveBeenCalled();
    });

    it("fences the chat during Summarize now's flush, shows the refusal, and offers Cancel for a waiting start", async () => {
        const modal = open(withData);
        let finishFlush!: (value: { discarded: string[]; refused: string[] }) => void;
        mocks.flushResources.mockReturnValueOnce(new Promise((resolve) => (finishFlush = resolve)));
        mocks.authFetch.mockResolvedValueOnce(
            json(503, { error: "Memory tasks are not enabled", reason: "notEnabled" }),
        );
        startButton(modal.target).click();
        flushSync();
        expect(startButton(modal.target).disabled).toBe(true);
        // An edit while the flush runs would escape it: refused and undone.
        modal.type("one, edited");
        expect(mocks.alertError).toHaveBeenCalledWith(language.memoryTasks.editFenced);
        expect(modal.textarea().value).toBe("one");
        expect(storedSummaries(withData)).toEqual(["one", "two"]);
        expect(mocks.authFetch).not.toHaveBeenCalled();

        finishFlush({ discarded: [], refused: [] });
        await settleMicrotasks();
        flushSync();
        expect(mocks.authFetch).toHaveBeenCalledTimes(1);
        expect(mocks.authFetch.mock.calls[0][0]).toBe(MEMORY_TASKS_PATH);
        expect(mocks.authFetch.mock.calls[0][1]).toMatchObject({ method: "POST" });
        expect(JSON.parse(mocks.authFetch.mock.calls[0][1]!.body as string)).toEqual({ characterId: "c", chatId: "k" });
        expect(mocks.alertError).toHaveBeenLastCalledWith(language.memoryTasks.notEnabled);
        expect(startButton(modal.target).disabled).toBe(false);
        // Released: the next edit is written.
        modal.type("one, edited");
        expect(storedSummaries(withData)).toEqual(["one, edited", "two"]);

        // A `pendingManual` answer: its notice and line, and Cancel ends the waiting start.
        mocks.authFetch.mockResolvedValueOnce(json(200, { outcome: "pendingManual" }));
        startButton(modal.target).click();
        await settleMicrotasks();
        flushSync();
        expect(mocks.alertNormal).toHaveBeenCalledWith(language.memoryTasks.pendingManual);
        expect(taskBlock(modal.target).textContent).toContain(language.memoryTasks.pendingManual);
        expect(cancelButton(modal.target)).not.toBeNull();
        mocks.authFetch.mockResolvedValueOnce(json(200, { cancelled: true }));
        cancelButton(modal.target)!.click();
        await settleMicrotasks();
        flushSync();
        expect(mocks.authFetch).toHaveBeenLastCalledWith(
            `${MEMORY_TASKS_PATH}/c/k`,
            expect.objectContaining({ method: "DELETE" }),
        );
        expect(cancelButton(modal.target)).toBeNull();
        expect(taskBlock(modal.target).textContent).not.toContain(language.memoryTasks.pendingManual);
    });
});

it("opens a held projection as empty HypaV3 data after switching algorithms, without writing over it", () => {
    acceptRemoteChat({
        characterId: "c",
        id: "k",
        revision: "epoch:1:2",
        data: {
            ...JSON.parse(JSON.stringify(findChat(withData))),
            memoryMode: "hypaV3",
            hypaV2Data,
            hypaV3Data: sealHypaV3Data({ summaries: summaries() }),
        },
    });
    chatWork.mockClear();
    const { target, convertButton } = open(withData);
    expect([...target.querySelectorAll("textarea")].map((input) => input.value)).not.toContain("one");
    expect([...target.querySelectorAll("textarea")].map((input) => input.value)).not.toContain("two");
    expect(findChat(withData)!.hypaV3Data).toHaveProperty("structuredMemoryProjection");
    expect(chatWork).not.toHaveBeenCalled();
    convertButton()!.click();
    flushSync();
    expect(storedSummaries(withData)).toEqual(["chunk"]);
    expect(findChat(withData)!.hypaV3Data).not.toHaveProperty("structuredMemoryProjection");
});
