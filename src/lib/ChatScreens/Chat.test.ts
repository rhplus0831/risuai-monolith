// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat as ChatRecord, MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";

// A chat row on the stored-translation path (`translation.md`): the LLM translator on
// `llmTranslationTarget: "message"` shows the held message's fresh stored translation through the
// normal display path, re-deriving it when the chat's refresh brings one (no remount), keeps the
// row's show/hide choice across a remount, requests a translation only when none is fresh, and edits
// through a captured session. The rendered path (`"rendered"`, or a row without a message id) is
// unchanged: `translateHTML` runs and the stored translation is never shown. Auto-show is the chat's
// own `autoTranslate`, counted only while a target language is set; on the rendered path a change of
// it on a mounted row starts or stops the translation.

const hoisted = vi.hoisted(() => ({
    alerts: { error: vi.fn(), confirm: vi.fn(), normal: vi.fn(), select: vi.fn() },
    auth: {
        fetch: null as
            null | ((path: string, init: RequestInit, options?: { beforeDispatch?: () => void }) => Promise<Response>),
    },
    translateHTML: vi.fn(async (html: string) => `[T]${html}`),
    edittrans: vi.fn((text: string) => text),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: hoisted.alerts.error,
        alertConfirm: hoisted.alerts.confirm,
        alertNormal: hoisted.alerts.normal,
        alertSelect: hoisted.alerts.select,
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string) => text),
    risuChatParserForDisplay: vi.fn((text: string) => text),
    ParseMarkdown: vi.fn(async (text: string) => `<p>${text}</p>`),
    trimMarkdown: vi.fn((html: string) => html),
    postTranslationParse: vi.fn(async (html: string) => html),
    parseMarkdownSafe: vi.fn((text: string) => text),
    isDisplayCbsHistoryFree: vi.fn(() => true),
    onStyleHistoryLoaded: vi.fn(() => () => {}),
}));
vi.mock("src/ts/parser/transformClient", () => ({
    captureTransform: vi.fn(() => null),
    rerenderMessage: vi.fn(),
    resetTransformEffects: vi.fn(),
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ createChatCopyName: vi.fn(() => "copy") }),
);
vi.mock("src/ts/model/modellist", () => ({ getModelInfo: vi.fn(() => ({ shortName: "model" })) }));
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("src/ts/process/tts", () => ({ sayTTS: vi.fn() }));
vi.mock("src/ts/util", async (importOriginal) => ({
    capitalize: (text: string) => text,
    getUserIcon: () => "",
    getUserName: () => "User",
    sleep: async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    sleepAbortable: (await importOriginal<typeof import("src/ts/util")>()).sleepAbortable,
    selectSingleFile: vi.fn(),
    selectFileByDom: vi.fn(),
    decryptBuffer: vi.fn(),
    encryptBuffer: vi.fn(),
    BufferToText: vi.fn(),
}));
vi.mock("src/ts/translator/translator", () => ({
    translateHTML: hoisted.translateHTML,
    getLLMCache: vi.fn(async () => null),
    llmTranslationCacheKey: (source: string) => `llm:k:${source}`,
    readLLMCacheEntry: vi.fn(async () => null),
    writeLLMCacheEntry: vi.fn(async () => undefined),
    applyEdittransToStoredTranslation: hoisted.edittrans,
    exportLLMCacheAsJSON: vi.fn(),
    importLLMCacheFromJSON: vi.fn(),
    clearLLMCache: vi.fn(),
}));
vi.mock("src/ts/storage/serverAuth", () => ({
    ensureAuth: async () => {},
    authFetch: (path: string, init: RequestInit, options?: { beforeDispatch?: () => void }) =>
        hoisted.auth.fetch!(path, init, options),
    getNodeServerProxyAuth: async () => "signed-token",
}));
vi.mock("src/ts/storage/resourceSync.svelte", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("resourceSync", {
        beginMutationScope: () => ({ resource: 0, chat: 0 }),
        flushResources: async () => ({ discarded: [], refused: [] }),
    }),
);

import { language } from "src/lang";
import { closePopupEditorSession, startPopupEditorSession } from "src/ts/popupEditorSession.svelte";
import { discardEditorDraft, editorDrafts, unsavedEditorDrafts } from "src/ts/gui/editorDrafts.svelte";
import * as popupEditorMode from "src/ts/gui/popupEditorMode";
import { runServerJob } from "src/ts/process/serverCommands";
import { characterList, selectedCharacter } from "src/ts/storage/characterStore.svelte";
import {
    ackChatWork,
    appendMessage,
    applyServerGeneration,
    assembleChats,
    chatHasUnackedWork,
    chatList,
    chatOwnerToken,
    chatWindow,
    createChat,
    endServerJob,
    findChat,
    forgetCharacter,
    hydrateChat,
    noteRemoteStreaming,
    patchMessage,
    removeMessages,
    seedChats,
    selectCandidate,
    selectChat,
    setChatMeta,
    setMessageText,
    setMessageTranslation,
    takeChatWork,
} from "src/ts/storage/chatStore.svelte";
import { setResourceEpoch } from "src/ts/storage/resourceClient";
import {
    messageEditorReplyKey,
    openCachedTranslationDraft,
    findMessageEditorDraft,
} from "src/ts/storage/messageEditorDrafts.svelte";
import { selectCharacter, selectModelPreset, selectPersona, selectPreset } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import {
    createSimpleCharacter,
    popUpEditorStore,
    popupStore,
    ReloadChatPointer,
    ReloadGUIPointer,
    reloadChatKey,
} from "src/ts/stores.svelte";
import { readLLMCacheEntry, writeLLMCacheEntry } from "src/ts/translator/translator";
import { activeStoredTranslations } from "src/ts/translator/storedTranslation.svelte";
import { resetRenderedTranslations, runningRenderedTranslations } from "src/ts/translator/translationBusy.svelte";
import { noteTranslationFrame, resetTranslationRuns } from "src/ts/translator/translationRuns.svelte";
import PopupEditor from "../Others/PopupEditor.svelte";
import PopupList from "../UI/PopupList.svelte";
import Chat from "./Chat.svelte";

const EPOCH = "00000000-0000-0000-0000-000000000000";
const rev = (n: number) => `${EPOCH}:1:${n}`;
const tr = (text: string, source: string, extra: Partial<MessageTranslation> = {}): MessageTranslation => ({
    text,
    sourceHash: translationSourceHash(source),
    targetLanguage: "ko",
    translatedAt: 1,
    ...extra,
});
const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

const fetchCalls: { path: string; body: Record<string, unknown> }[] = [];
let revision = 1;

/**
 * Installs the records and holds chat `chatId` of character `c` (messages a and b, defaulting to "A" and "B"), selected.
 * `autoTranslate` is the chat's own field; `translator` the target language (`ko`).
 */
function boot(
    chatId: string,
    options: {
        message?: string;
        translation?: MessageTranslation;
        autoTranslate?: boolean;
        target?: "message" | "rendered";
        translator?: string;
    } = {},
) {
    installFlatDatabase({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                firstMessage: "Hello",
                chatPage: 0,
                customscript: [],
                emotionImages: [],
                additionalAssets: [],
                triggerscript: [],
            },
        ],
        botPresets: [{ id: "p1", name: "P1" }],
        modelPresets: [{ id: "m1", name: "M1" }],
        personas: [{ id: "u1", name: "U1" }],
        translatorType: "llm",
        translator: options.translator ?? "ko",
        llmTranslationTarget: options.target ?? "message",
        translateBeforeHTMLFormatting: false,
        legacyTranslation: false,
        autoTranslateCachedOnly: false,
        showTranslationLoading: true,
        zoomsize: 100,
        lineHeight: 1.25,
        iconsize: 100,
        theme: "",
        enableBlockPartialEdit: false,
        enableDragPartialEdit: false,
    });
    selectPreset("p1");
    selectModelPreset("m1");
    selectPersona("u1");
    const data = {
        id: chatId,
        name: "K",
        note: "",
        localLore: [],
        ...(options.autoTranslate ? { autoTranslate: true } : {}),
        message: [
            {
                role: "char",
                data: options.message ?? "A",
                chatId: "a",
                ...(options.translation ? { translation: options.translation } : {}),
            },
            { role: "user", data: "B", chatId: "b" },
        ],
    } as unknown as ChatRecord;
    revision = 1;
    const listed = [{ characterId: "c", id: chatId, revision: rev(revision), trashedAt: null, data }];
    const orders = [{ characterId: "c", revision: rev(1), ids: [chatId] }];
    seedChats(listed, orders);
    assembleChats([selectedCharacter() ?? { chaId: "c" }] as never, listed, orders);
    selectCharacter("c");
    selectChat("c", chatId);
    setResourceEpoch("e1");
    const ref = { chaId: "c", chatId };
    const held = (id = "a") => findChat(ref)!.message.find((message) => message.chatId === id);
    /** The server's copy after the runner stored `translation` on message `id` (the chat's refresh). */
    const hydrate = (id: string, translation: MessageTranslation | undefined) => {
        revision += 1;
        return hydrateChat({
            characterId: "c",
            id: chatId,
            revision: rev(revision),
            data: JSON.parse(
                JSON.stringify({
                    ...findChat(ref)!,
                    message: findChat(ref)!.message.map((message) =>
                        message.chatId === id ? { ...message, translation } : { ...message },
                    ),
                }),
            ) as ChatRecord,
        });
    };
    return { ref, held, hydrate };
}

const mounted: ReturnType<typeof mount>[] = [];

function render(
    props: Partial<
        Pick<
            Parameters<typeof Chat>[1],
            | "message"
            | "messageId"
            | "idx"
            | "rerollIcon"
            | "altGreeting"
            | "onReroll"
            | "unReroll"
            | "onOpenInlineEditor"
        >
    > = {},
) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const instance = mount(Chat, {
        target,
        props: {
            message: props.message ?? "A",
            isLastMemory: false,
            idx: props.idx ?? 0,
            messageId: "messageId" in props ? props.messageId : "a",
            character: createSimpleCharacter(selectedCharacter()),
            name: "C",
            role: "char",
            img: "",
            ...props,
        },
    });
    mounted.push(instance);
    flushSync();
    const body = () => target.querySelector(".chattext")!;
    const text = () => body().textContent?.replace(/\s+/g, " ").trim() ?? "";
    const toggle = () => target.querySelector<HTMLButtonElement>(".button-icon-translate")!;
    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((entry) => entry.textContent?.includes(label)) ?? null;
    const textarea = () => target.querySelector<HTMLTextAreaElement>("textarea");
    const spinner = () => body().innerHTML.includes("animation: spin");
    /** The translation status line under the body, its announced label, and its ticking time. */
    const status = () => target.querySelector<HTMLElement>("[data-translation-status]");
    const statusLabel = () => status()?.querySelector('[role="status"]')?.textContent?.trim() ?? null;
    const statusTime = () => status()?.querySelector("[data-translation-elapsed]")?.textContent?.trim() ?? null;
    const toggleIcon = () => toggle().querySelector("svg")!.classList;
    const click = (element: HTMLElement | null) => {
        expect(element).not.toBeNull();
        element!.click();
        flushSync();
    };
    const expectText = (expected: string) => vi.waitFor(() => expect(text()).toBe(expected));
    return {
        target,
        instance,
        body,
        text,
        toggle,
        button,
        textarea,
        spinner,
        status,
        statusLabel,
        statusTime,
        toggleIcon,
        click,
        expectText,
        remount: () => {
            unmount(instance);
            mounted.splice(mounted.indexOf(instance), 1);
            return render(props);
        },
    };
}

function setReplyLock(ref: { chaId: string; chatId: string }, messageId?: string) {
    noteRemoteStreaming([
        {
            characterId: ref.chaId,
            id: ref.chatId,
            streaming: messageId ? [{ messageId, generationId: "reply", seq: 0 }] : [],
        },
    ]);
    flushSync();
}

beforeEach(() => {
    fetchCalls.length = 0;
    hoisted.alerts.error.mockReset();
    hoisted.alerts.confirm.mockReset();
    hoisted.alerts.confirm.mockResolvedValue(true);
    hoisted.translateHTML.mockClear();
    hoisted.edittrans.mockClear();
    vi.mocked(runServerJob).mockReset();
    vi.mocked(runServerJob).mockResolvedValue({ outcome: "refused", terminal: null });
    ReloadChatPointer.set({});
    hoisted.auth.fetch = async () => {
        throw new Error("no transport scripted");
    };
});

describe("chat row form submissions", () => {
    let previousClickToEdit: boolean;

    beforeEach(() => {
        previousClickToEdit = settings.ui.clickToEdit;
    });

    afterEach(() => {
        settings.ui.clickToEdit = previousClickToEdit;
    });

    const markup = `<form risu-form="survey">
        <input name="answer" value="initial">
        <input name="choices" value=""><input name="choices" value="second">
        <input name="choices" value="third"><input name="__proto__" value="data">
        <input type="file" name="attachment"><button type="submit">Submit</button>
    </form>`;

    async function renderForm(message = markup, messageId = "a") {
        const ui = render({ message, messageId });
        await ui.instance.whenRendered();
        flushSync();
        const form = ui.body().querySelector("form")!;
        expect(form).not.toBeNull();
        return { ui, form };
    }

    function submit(form: HTMLFormElement) {
        const event = new SubmitEvent("submit", { bubbles: true, cancelable: true });
        form.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
    }

    it("keeps form controls usable when click-to-edit is enabled", async () => {
        boot("form-click-to-edit");
        settings.ui.clickToEdit = true;
        const { ui, form } = await renderForm(
            markup.replace(
                "</form>",
                `<input type="checkbox" name="confirmed" value="yes">
                <select name="topic">
                    <option value="general">General</option>
                    <option value="details">Details</option>
                </select></form>`,
            ),
        );
        ui.click(form.querySelector<HTMLInputElement>('[name="answer"]'));
        await tick();
        flushSync();
        expect(ui.target.querySelector('form[risu-form="survey"]')).toBe(form);
        expect(ui.textarea()).toBeNull();

        const answer = form.querySelector<HTMLInputElement>('[name="answer"]')!;
        const confirmed = form.querySelector<HTMLInputElement>('[name="confirmed"]')!;
        const topic = form.querySelector<HTMLSelectElement>('[name="topic"]')!;
        expect(confirmed).not.toBeNull();
        expect(topic).not.toBeNull();
        expect(topic.options).toHaveLength(2);
        answer.value = "my Lua form answer";
        answer.dispatchEvent(new Event("input", { bubbles: true }));
        ui.click(confirmed);
        ui.click(topic);
        topic.value = "details";
        topic.dispatchEvent(new Event("change", { bubbles: true }));

        ui.click(form.querySelector<HTMLButtonElement>('button[type="submit"]'));
        await tick();
        flushSync();
        expect(runServerJob).toHaveBeenCalledTimes(1);
        expect(vi.mocked(runServerJob).mock.calls[0][1]).toMatchObject({
            kind: "command",
            command: {
                type: "form",
                key: "survey",
                values: { answer: "my Lua form answer", confirmed: "yes", topic: "details" },
            },
        });
        expect(ui.body().querySelector('form[risu-form="survey"]')).toBe(form);
        expect(ui.textarea()).toBeNull();
        expect(form.querySelector<HTMLInputElement>('[name="answer"]')!.value).toBe("my Lua form answer");
        expect(form.querySelector<HTMLInputElement>('[name="confirmed"]')!.checked).toBe(true);
        expect(form.querySelector<HTMLSelectElement>('[name="topic"]')!.value).toBe("details");
    });

    it("keeps the form mounted after an input click when click-to-edit is disabled", async () => {
        boot("form-without-click-to-edit");
        settings.ui.clickToEdit = false;
        const { ui, form } = await renderForm();
        ui.click(form.querySelector<HTMLInputElement>('[name="answer"]'));
        await tick();
        flushSync();
        expect(ui.target.querySelector('form[risu-form="survey"]')).toBe(form);
        expect(ui.textarea()).toBeNull();
    });

    it("opens the message editor when plain message text is clicked with click-to-edit enabled", async () => {
        boot("plain-text-click-to-edit");
        settings.ui.clickToEdit = true;
        const ui = render({ message: "Plain message text" });
        await ui.instance.whenRendered();
        flushSync();
        expect(ui.textarea()).toBeNull();
        ui.click(ui.body().querySelector("p"));
        await tick();
        flushSync();
        expect(ui.textarea()).not.toBeNull();
    });

    it("submits string values once to the chat captured before a pending job and a chat switch", async () => {
        const { ref } = boot("form-source");
        const second = createChat("c", {
            ...findChat(ref)!,
            id: "form-other",
            message: [{ role: "char", data: "Other chat", chatId: "other-message" }],
        });
        const pending = deferred<Awaited<ReturnType<typeof runServerJob>>>();
        vi.mocked(runServerJob).mockReturnValueOnce(pending.promise);
        const { form } = await renderForm();
        form.querySelector<HTMLInputElement>('[name="answer"]')!.value = "typed";
        const transfer = new DataTransfer();
        transfer.items.add(new File(["file contents"], "answer.txt", { type: "text/plain" }));
        form.querySelector<HTMLInputElement>('[type="file"]')!.files = transfer.files;

        submit(form);
        // The call must already exist before the selection changes or an awaited task runs.
        expect(runServerJob).toHaveBeenCalledTimes(1);
        const [capturedRef, request] = vi.mocked(runServerJob).mock.calls[0];
        expect(capturedRef).toEqual(ref);
        expect(request.kind).toBe("command");
        expect(request.command).toEqual({
            type: "form",
            key: "survey",
            values: { answer: "typed", choices: ["", "second", "third"], ["__proto__"]: "data" },
        });

        selectChat("c", second.id);
        flushSync();
        pending.resolve({ outcome: "started", terminal: null });
        await tick();
        flushSync();
        expect(runServerJob).toHaveBeenCalledTimes(1);
    });

    it("prevents navigation without sending unmarked forms or stale rows", async () => {
        boot("form-refusals");
        const unmarked = await renderForm('<form><input name="answer" value="typed"></form>');
        submit(unmarked.form);
        expect(runServerJob).not.toHaveBeenCalled();

        const stale = await renderForm(markup, "message-in-another-chat");
        submit(stale.form);
        await tick();
        expect(runServerJob).not.toHaveBeenCalled();
        expect(get(ReloadChatPointer)).toEqual({});
    });

    it("keeps typed values and the row reload counter on refusal and increments it for a started form", async () => {
        boot("form-reload");
        const key = reloadChatKey("a", 0);
        ReloadChatPointer.set({ [key]: 4, [reloadChatKey("b", 1)]: 9 });
        const { ui, form } = await renderForm();
        const answer = form.querySelector<HTMLInputElement>('[name="answer"]')!;
        answer.value = "keep my draft";
        submit(form);
        await tick();
        flushSync();
        expect(runServerJob).toHaveBeenCalledTimes(1);
        expect(get(ReloadChatPointer)).toEqual({ [key]: 4, [reloadChatKey("b", 1)]: 9 });
        expect(ui.body().querySelector("form")).toBe(form);
        expect(answer.value).toBe("keep my draft");

        vi.mocked(runServerJob).mockResolvedValueOnce({ outcome: "started", terminal: null });
        submit(form);
        await tick();
        flushSync();
        expect(runServerJob).toHaveBeenCalledTimes(2);
        expect(get(ReloadChatPointer)).toEqual({ [key]: 5, [reloadChatKey("b", 1)]: 9 });
    });
});

afterEach(() => {
    vi.useRealTimers();
    resetTranslationRuns();
    popupStore.children = null;
    popupStore.openId = 0;
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
    // The next test installs this character again, which would list the text of editors left open here.
    forgetCharacter("c", { discard: true });
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    document.body.innerHTML = "";
});

/** Scripts the transport: records each body and answers with `answer`. */
function answerWith(answer: (body: Record<string, unknown>) => Promise<Response>) {
    hoisted.auth.fetch = (path, init, options) => {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        fetchCalls.push({ path, body });
        options?.beforeDispatch?.();
        return answer(body);
    };
}

async function menuButton(row: ReturnType<typeof render>, label: string) {
    row.click(row.target.querySelector(".button-icon-menu"));
    await vi.advanceTimersByTimeAsync(0);
    const popupTarget = document.createElement("div");
    row.target.appendChild(popupTarget);
    mounted.push(mount(PopupList, { target: popupTarget }));
    flushSync();
    return row.button(label)!;
}

const branchButton = (row: ReturnType<typeof render>) => menuButton(row, language.branch);

describe("branch memory cursors", () => {
    const earlier = { id: "a", supa: "Before A", hypa: [] };
    const later = { id: "b", supa: "Before B", hypa: [] };
    const legacy = (...rows: { id: string; supa: string; hypa: string[]; hypaPrefix?: number }[]) =>
        "hypa:\n" + JSON.stringify(rows);

    it.each([
        ["drops a SupaMemory cursor after the cut", "b", "b\nLater", undefined],
        ["keeps a SupaMemory cursor at the cut", "a", "a\nEarlier", "a\nEarlier"],
        ["keeps the greeting cursor", "firstMessage", "firstMessage\nIntro", "firstMessage\nIntro"],
        ["keeps the new chat cursor", "NewChat", "NewChat\nIntro", "NewChat\nIntro"],
        ["keeps only reachable legacy HypaMemory entries", "b", legacy(later, earlier), legacy(earlier)],
        [
            "restores a legacy HypaMemory prefix before dropping its source checkpoint",
            "b",
            legacy({ ...later, hypa: ["first", "second"] }, { ...earlier, hypaPrefix: 1 }),
            legacy({ ...earlier, hypa: ["first"] }),
        ],
        ["drops legacy HypaMemory when no cursor survives", "b", legacy(later), undefined],
    ] as const)("%s", async (_label, lastMemory, supaMemoryData, expected) => {
        vi.useFakeTimers();
        const { ref } = boot("summarized");
        answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
        setChatMeta(ref, { supaMemoryData, lastMemory });
        (await branchButton(render())).click();
        await vi.advanceTimersByTimeAsync(1);

        const copy = chatList("c").find(({ id }) => id !== ref.chatId)!;
        const branch = findChat({ ...ref, chatId: copy.id })!;
        expect(branch.supaMemoryData).toBe(expected);
        expect(branch.lastMemory).toBe(lastMemory === "b" ? undefined : lastMemory);
        expect(findChat(ref)).toMatchObject({ supaMemoryData, lastMemory });
    });
});

describe("branching a pinned chat", () => {
    it("drops the OOC log and segment from a branch while keeping its OOC toggles", async () => {
        vi.useFakeTimers();
        const { ref } = boot("ooc-source");
        answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
        const ooc = {
            oocLog: {
                q: { id: "q", segment: "s", anchorMessageId: "a", question: "Why?", answer: "Because.", time: 1 },
            },
            oocSegment: { id: "s", anchorMessageId: "a" },
            oocToggles: { mode: "ooc", detail: "0" },
        };
        setChatMeta(ref, ooc);
        const ui = render();
        ui.click(ui.target.querySelector(".button-icon-menu"));
        await vi.advanceTimersByTimeAsync(0);
        expect(popupStore.children).not.toBeNull();
        const popupTarget = document.createElement("div");
        ui.target.appendChild(popupTarget);
        mounted.push(mount(PopupList, { target: popupTarget }));
        flushSync();
        ui.click(ui.button(language.branch));
        await vi.advanceTimersByTimeAsync(1);

        expect(chatList("c")).toHaveLength(2);
        const branch = chatList("c").find((entry) => entry.id !== ref.chatId)!;
        const branchedChat = findChat({ chaId: "c", chatId: branch.id })!;
        expect(branchedChat).not.toHaveProperty("oocLog");
        expect(branchedChat).not.toHaveProperty("oocSegment");
        expect(branchedChat.oocToggles).toEqual(ooc.oocToggles);
        expect(findChat(ref)).toMatchObject(ooc);
    });

    it("creates an unpinned branch that keeps memos even for cut messages and requests memory from its source", async () => {
        vi.useFakeTimers();
        try {
            const { ref } = boot("pinned-source");
            answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
            const memos = {
                "opening-note": { text: "Keep this opening", messageIds: ["a"], createdAt: 10, updatedAt: 10 },
                "reply-note": {
                    text: "A private note on the cut reply",
                    messageIds: ["b"],
                    createdAt: 20,
                    updatedAt: 30,
                    pinned: true,
                },
            } satisfies ChatRecord["memos"];
            setChatMeta(ref, { pinned: true, memos });
            const ui = render();
            ui.click(ui.target.querySelector(".button-icon-menu"));
            await vi.advanceTimersByTimeAsync(0);
            expect(popupStore.children).not.toBeNull();
            const popupTarget = document.createElement("div");
            ui.target.appendChild(popupTarget);
            mounted.push(mount(PopupList, { target: popupTarget }));
            flushSync();
            ui.click(ui.button(language.branch));
            await vi.advanceTimersByTimeAsync(1);
            expect(chatList("c")).toHaveLength(2);
            const branch = chatList("c").find((entry) => entry.id !== ref.chatId)!;
            const branchedChat = findChat({ chaId: "c", chatId: branch.id })!;
            expect(branch).not.toHaveProperty("pinned");
            expect(branchedChat).not.toHaveProperty("pinned");
            expect(findChat(ref)).toHaveProperty("pinned", true);
            expect(branchedChat.message.filter(({ isComment }) => !isComment)).toEqual([
                { chatId: "a", role: "char", data: "A" },
            ]);
            expect(branchedChat.memos).toEqual(memos);
            expect(findChat(ref)?.message.map(({ chatId }) => chatId)).toEqual(["a", "b"]);
            expect(fetchCalls).toEqual([
                {
                    path: `/api/memory/structured/c/${encodeURIComponent(branch.id)}/inherit`,
                    body: { sourceChatId: ref.chatId },
                },
            ]);
        } finally {
            vi.useRealTimers();
        }
    });
});

// "Create Folder on Branch" reads the source chat's folder through `chatFolderOf`, so a `folderId`
// naming no folder of the character counts as no folder.
describe("branching with Create Folder on Branch", () => {
    async function branch() {
        const ui = render();
        ui.click(ui.target.querySelector(".button-icon-menu"));
        await vi.waitFor(() => expect(popupStore.children).not.toBeNull());
        const popupTarget = document.createElement("div");
        ui.target.appendChild(popupTarget);
        mounted.push(mount(PopupList, { target: popupTarget }));
        flushSync();
        ui.click(ui.button(language.branch));
        await vi.waitFor(() => expect(chatList("c")).toHaveLength(2));
    }
    const owner = () => characterList().find((entry) => entry?.chaId === "c")!;

    it("creates the branch folder for a chat whose folder id names no folder", async () => {
        const { ref } = boot("dangling-source");
        settings.ui.createFolderOnBranch = true;
        owner().chatFolders = [{ id: "other", name: "Other", folded: false }];
        setChatMeta(ref, { folderId: "gone" });
        await branch();
        const folders = owner().chatFolders;
        expect(folders.map((folder) => folder.name)).toEqual(["Branches of K", "Other"]);
        const branchFolder = folders[0].id;
        const copy = chatList("c").find((entry) => entry.id !== ref.chatId)!;
        expect(findChat(ref)?.folderId).toBe(branchFolder);
        expect(copy.folderId).toBe(branchFolder);
    });

    it("keeps a chat that is in an existing folder there, with no new folder", async () => {
        const { ref } = boot("filed-source");
        settings.ui.createFolderOnBranch = true;
        owner().chatFolders = [{ id: "f", name: "Folder", folded: false }];
        setChatMeta(ref, { folderId: "f" });
        await branch();
        expect(owner().chatFolders.map((folder) => folder.id)).toEqual(["f"]);
        const copy = chatList("c").find((entry) => entry.id !== ref.chatId)!;
        expect(findChat(ref)?.folderId).toBe("f");
        expect(copy.folderId).toBe("f");
    });
});

describe("branching while a reply generates", () => {
    it.each(["before the menu opens", "after the click"])(
        "leaves the chat and its folders alone when the reply locks %s",
        async (when) => {
            vi.useFakeTimers();
            const lockedBeforeClick = when === "before the menu opens";
            const { ref } = boot(lockedBeforeClick ? "locked-branch" : "branch-lock-race");
            settings.ui.createFolderOnBranch = true;
            answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
            if (lockedBeforeClick) setReplyLock(ref, "b");
            const branch = await branchButton(render({ message: "B", messageId: "b", idx: 1 }));
            expect(branch.disabled).toBe(lockedBeforeClick);
            branch.click();
            if (!lockedBeforeClick) setReplyLock(ref, "b");
            await vi.advanceTimersByTimeAsync(1);

            expect(chatList("c").map(({ id }) => id)).toEqual([ref.chatId]);
            expect(selectedCharacter()?.chatFolders ?? []).toEqual([]);
            expect(findChat(ref)?.folderId).toBeUndefined();
        },
    );

    it("copies through the preceding finished reply while the later reply generates", async () => {
        vi.useFakeTimers();
        const { ref } = boot("earlier-branch");
        settings.ui.createFolderOnBranch = true;
        answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
        setReplyLock(ref, "b");
        const branch = await branchButton(render());
        expect(branch.disabled).toBe(false);
        branch.click();
        await vi.advanceTimersByTimeAsync(1);

        const copy = chatList("c").find(({ id }) => id !== ref.chatId)!;
        expect(findChat({ ...ref, chatId: copy.id })?.message.filter(({ isComment }) => !isComment)).toEqual([
            { chatId: "a", role: "char", data: "A" },
        ]);
        expect((selectedCharacter()?.chatFolders ?? []).map(({ id }) => id)).toEqual([copy.folderId]);
    });
});

describe("earlier messages in a streaming tail window", () => {
    afterEach(() => endServerJob("tail-job"));

    async function streamingTail(action: string) {
        vi.useFakeTimers();
        const { ref } = boot(`tail-${action}`);
        const fixture = chatWindowFixture(ref);
        fixture.stored.message.unshift({ role: "char", data: "Older", chatId: "older" });
        await fixture.page(1, 2);
        expect(
            applyServerGeneration(ref, {
                jobId: "tail-job",
                generationId: `tail-generation-${action}`,
                messageId: "b",
                seq: 1,
                text: "Streaming",
            }),
        ).toBe(true);
        return { ref, fixture };
    }

    it.each([
        [language.disableMessage, true],
        [language.disableAbove, "allBefore"],
    ] as const)("applies %s to the held message without loading history", async (label, disabled) => {
        const { ref, fixture } = await streamingTail(label);
        (await menuButton(render(), label)).click();
        await vi.advanceTimersByTimeAsync(1);
        expect(findChat(ref)?.message[0]).toMatchObject({ chatId: "a", disabled });
        expect(fixture.fullReads()).toBe(0);
    });

    it("refuses the detached copy if a local edit lands during the read", async () => {
        const { ref, fixture } = await streamingTail("branch-edit");
        fixture.holdFullRead(async () => {
            setMessageText(ref, "a", "Changed");
        });
        (await branchButton(render())).click();
        await vi.advanceTimersByTimeAsync(1);
        expect(chatList("c").map((chat) => chat.id)).toEqual([ref.chatId]);
        expect(findChat(ref)?.message[0].data).toBe("Changed");
        expect(hoisted.alerts.error).toHaveBeenCalledOnce();
    });

    it("branches through an unlocked message without replacing the live tail", async () => {
        const { ref, fixture } = await streamingTail("branch");
        settings.ui.createFolderOnBranch = true;
        answerWith(async () => json(200, { revision: "memory-r1", inherited: true }));
        (await branchButton(render())).click();
        await vi.advanceTimersByTimeAsync(1);

        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        const copy = chatList("c").find(({ id }) => id !== ref.chatId)!;
        const branch = findChat({ ...ref, chatId: copy.id })!;
        expect(branch.message.filter((m) => !m.isComment).map((m) => m.chatId)).toEqual(["older", "a"]);
        expect(branch.folderId).toBe(findChat(ref)?.folderId);
        expect(chatWindow(ref)?.startIndex).toBe(1);
        expect(findChat(ref)?.message[1].data).toBe("Streaming");
        expect(fixture.fullReads()).toBe(1);
    });
});

describe("the Disable toggles", () => {
    it("Disable Message and Cut Messages for AI queue a patch of the one `disabled` field, never the row", async () => {
        const { ref, held } = boot("toggles");
        const ui = render();
        /** Opens the row's menu (the minor buttons with their names) and clicks the button `label`. */
        const clickInMenu = async (label: string) => {
            ui.click(ui.target.querySelector(".button-icon-menu"));
            await vi.waitFor(() => expect(popupStore.children).not.toBeNull());
            const popupTarget = document.createElement("div");
            ui.target.appendChild(popupTarget);
            const popup = mount(PopupList, { target: popupTarget });
            flushSync();
            ui.click(ui.button(label));
            unmount(popup);
            popupTarget.remove();
            popupStore.children = null;
            popupStore.openId = 0;
        };
        /** The ops queued for the chat since the last call, acknowledged. */
        const queued = () => {
            const work = takeChatWork(new Set());
            revision += 1;
            ackChatWork(work, [{ characterId: "c", id: ref.chatId, revision: rev(revision) }], []);
            return work.groups[0]?.ops ?? [];
        };

        await clickInMenu(language.disableMessage);
        await vi.waitFor(() => expect(held()!.disabled).toBe(true));
        expect(queued()).toEqual([{ op: "patchMessage", id: "a", set: { disabled: true } }]);
        await clickInMenu(language.disableMessage);
        await vi.waitFor(() => expect(held()!.disabled).toBe(false));
        expect(queued()).toEqual([{ op: "patchMessage", id: "a", set: { disabled: false } }]);

        await clickInMenu(language.disableAbove);
        await vi.waitFor(() => expect(held()!.disabled).toBe("allBefore"));
        expect(queued()).toEqual([{ op: "patchMessage", id: "a", set: { disabled: "allBefore" } }]);
        await clickInMenu(language.disableAbove);
        await vi.waitFor(() => expect(held()!.disabled).toBe(false));
        expect(queued()).toEqual([{ op: "patchMessage", id: "a", set: { disabled: false } }]);
        expect(held()).toEqual({ role: "char", data: "A", chatId: "a", disabled: false });
    });
});

it.each([
    { row: "older reply", props: { rerollIcon: true } },
    { row: "alternate greeting", props: { altGreeting: true, idx: -1, messageId: undefined } },
])("disables both reroll arrows on an $row while another reply generates", ({ row, props }) => {
    const { ref } = boot(`reroll-${row}`);
    settings.ui.swipe = true;
    const onReroll = vi.fn();
    const unReroll = vi.fn();
    const ui = render({ ...props, onReroll, unReroll });
    const arrows = [
        {
            direction: "previous",
            button: ui.target.querySelector<HTMLButtonElement>(".button-icon-unreroll")!,
            action: unReroll,
        },
        {
            direction: "next",
            button: ui.target.querySelector<HTMLButtonElement>(".button-icon-reroll")!,
            action: onReroll,
        },
    ];
    for (const { button } of arrows) expect(button.disabled).toBe(false);
    setReplyLock(ref, "b");
    try {
        for (const { direction, button, action } of arrows) {
            expect.soft(button.disabled, direction).toBe(true);
            ui.click(button);
            expect.soft(action, direction).not.toHaveBeenCalled();
            action.mockClear();
        }
    } finally {
        setReplyLock(ref);
    }
    for (const { button, action } of arrows) {
        expect(button.disabled).toBe(false);
        ui.click(button);
        expect(action).toHaveBeenCalledTimes(1);
    }
});

describe("the stored path: display", () => {
    it("with the chat's autoTranslate on, shows the stored translation the refresh brings without a remount, the original again when it is cleared, and a replacement in its turn", async () => {
        const { ref, hydrate } = boot("k1", { autoTranslate: true });
        const ui = render();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(fetchCalls).toEqual([]);

        const T = tr("ㄱ", "A");
        expect(hydrate("a", T)).toBe(true);
        await ui.expectText("ㄱ");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        // The edittrans scripts ran on the shown translation; the rendered translation never did.
        expect(hoisted.edittrans).toHaveBeenCalledWith("ㄱ", expect.anything(), 0, null);
        expect(hoisted.translateHTML).not.toHaveBeenCalled();
        // The Retranslate and Edit controls are there, and the editor is enabled on a fresh translation.
        expect(ui.button(language.retranslate)).not.toBeNull();
        expect(ui.button(language.editTranslation)!.disabled).toBe(false);

        expect(setMessageTranslation(ref, "a", null)).toBe(true);
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(ui.button(language.editTranslation)!.disabled).toBe(true);

        // A replacement (a local write here: the queued clear defers a hydration) shows in its turn.
        expect(setMessageTranslation(ref, "a", tr("ㄴ", "A"))).toBe(true);
        await ui.expectText("ㄴ");
        // A translation of another text (stale) is not shown.
        setMessageText(ref, "a", "A edited");
        await ui.expectText("A");
        expect(fetchCalls).toEqual([]);
    });

    it("shows an empty stored translation as empty, not as the original", async () => {
        boot("k2", { autoTranslate: true, translation: tr("", "A") });
        const ui = render();
        await vi.waitFor(() => expect(ui.body().innerHTML).toContain("<p></p>"));
        expect(ui.text()).toBe("");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
    });

    it("the toggle shows a fresh translation without a request and hides it again; the choice survives a remount and wins over the chat's autoTranslate", async () => {
        const { ref } = boot("k3", { translation: tr("ㄱ", "A") });
        let ui = render();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(ui.button(language.retranslate)).toBeNull();

        ui.click(ui.toggle());
        await ui.expectText("ㄱ");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        expect(ui.button(language.retranslate)).not.toBeNull();
        expect(fetchCalls).toEqual([]);

        ui.click(ui.toggle());
        await ui.expectText("A");
        ui.click(ui.toggle());
        await ui.expectText("ㄱ");

        // The row remounts (the chat list rebuilds rows): the choice holds.
        ui = ui.remount();
        await ui.expectText("ㄱ");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);

        // An explicit hide also holds, over the chat's autoTranslate turned on meanwhile.
        ui.click(ui.toggle());
        await ui.expectText("A");
        setChatMeta(ref, { autoTranslate: true });
        flushSync();
        ui = ui.remount();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
    });

    it("auto-show follows the chat's flag, not another chat's or a global one: turning it on shows the fresh translation without a click, and off hides it; nothing shows without a target language", async () => {
        const { ref } = boot("k3b", { translation: tr("ㄱ", "A") });
        const ui = render();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);

        setChatMeta(ref, { autoTranslate: true });
        flushSync();
        await ui.expectText("ㄱ");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        expect(fetchCalls).toEqual([]);
        expect(hoisted.translateHTML).not.toHaveBeenCalled();

        // No target language: the flag counts for nothing (the stored translation is not shown).
        settings.memoryTranslateMedia.translator = "";
        flushSync();
        await ui.expectText("A");
        settings.memoryTranslateMedia.translator = "ko";
        flushSync();
        await ui.expectText("ㄱ");

        setChatMeta(ref, {}, ["autoTranslate"]);
        flushSync();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(fetchCalls).toEqual([]);
    });

    it("with the flag on but no target language, a mounted row shows the original and requests nothing", async () => {
        // Fake timers: the window below runs every timer the row could start (the rendered path's
        // 10 ms start included) and the work they chain, at once.
        vi.useFakeTimers();
        boot("k3c", { autoTranslate: true, translator: "", translation: tr("ㄱ", "A") });
        const ui = render();
        await ui.expectText("A");
        await vi.advanceTimersByTimeAsync(1000);
        expect(ui.text()).toBe("A");
        expect(fetchCalls).toEqual([]);
        expect(hoisted.translateHTML).not.toHaveBeenCalled();
    });
});

describe("the stored path: requests", () => {
    it("the toggle requests a translation when none is fresh: pending until the refresh lands, spinner, disabled controls, and the stored translation shown after", async () => {
        // The request's wait for the refresh polls every 100 ms against a 15 s Date.now deadline: both
        // run on fake time (the render polls advance it as they check).
        vi.useFakeTimers();
        const { hydrate, held } = boot("k4");
        const answer = deferred<Response>();
        answerWith(() => answer.promise);
        const ui = render();
        await ui.expectText("A");

        ui.click(ui.toggle());
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        expect(fetchCalls[0].path).toBe("/api/translate/message");
        expect(fetchCalls[0].body).toMatchObject({ characterId: "c", chatId: "k4", messageId: "a", force: false });
        await vi.waitFor(() => expect(ui.toggle().classList.contains("translating")).toBe(true));
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        expect(ui.spinner()).toBe(true);
        expect(ui.button(language.retranslate)!.disabled).toBe(true);
        expect(ui.button(language.editTranslation)!.disabled).toBe(true);
        // A second click while pending joins nothing new.
        ui.click(ui.toggle());
        ui.click(ui.toggle());
        expect(fetchCalls).toHaveLength(1);

        // The answer alone shows nothing: the row waits for the held message.
        const T = tr("ㄱ", "A");
        answer.resolve(json(200, { outcome: "applied", translation: T }));
        await vi.advanceTimersByTimeAsync(150);
        expect(ui.spinner()).toBe(true);
        expect(ui.toggle().classList.contains("translating")).toBe(true);

        // The refresh lands: the row shows it, and the next poll ends the request.
        expect(hydrate("a", T)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        flushSync();
        expect(ui.toggle().classList.contains("translating")).toBe(false);
        await ui.expectText("ㄱ");
        expect(ui.spinner()).toBe(false);
        expect(ui.button(language.retranslate)!.disabled).toBe(false);
        expect(ui.button(language.editTranslation)!.disabled).toBe(false);
        expect(held()!.translation).toEqual(T);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        expect(hoisted.translateHTML).not.toHaveBeenCalled();
    });

    it("a failed request alerts, leaves nothing shown and the toggle off, and the next click retries; hiding while pending shows the original and keeps the request", async () => {
        boot("k5");
        let fail = true;
        const second = deferred<Response>();
        answerWith(async () => {
            if (fail) {
                return json(502, { error: "The provider refused" });
            }
            return second.promise;
        });
        const ui = render();
        await ui.expectText("A");

        ui.click(ui.toggle());
        await vi.waitFor(() => expect(hoisted.alerts.error).toHaveBeenCalledTimes(1));
        expect(hoisted.alerts.error).toHaveBeenCalledWith(`${language.translationFailed}: The provider refused`);
        await vi.waitFor(() => expect(ui.toggle().classList.contains("translating")).toBe(false));
        expect(ui.text()).toBe("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(ui.spinner()).toBe(false);

        fail = false;
        ui.click(ui.toggle());
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(2));
        await vi.waitFor(() => expect(ui.spinner()).toBe(true));
        // Hide while pending: the original shows, no spinner, the request goes on.
        ui.click(ui.toggle());
        await vi.waitFor(() => expect(ui.spinner()).toBe(false));
        expect(ui.text()).toBe("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(ui.toggle().classList.contains("translating")).toBe(true);
        // Show again: nothing new is requested while pending.
        ui.click(ui.toggle());
        expect(fetchCalls).toHaveLength(2);
        await vi.waitFor(() => expect(ui.spinner()).toBe(true));
        second.resolve(json(200, { outcome: "ignored", translation: null }));
        await vi.waitFor(() => expect(hoisted.alerts.error).toHaveBeenCalledTimes(2));
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.translationSourceChanged);
        await vi.waitFor(() => expect(ui.toggle().classList.contains("translating")).toBe(false));
        expect(ui.text()).toBe("A");
    });

    it("Retranslate confirms with the message captured before the dialog, requests with force after a yes, and does nothing after a no or for a message gone meanwhile", async () => {
        const { ref } = boot("k6", { autoTranslate: true, translation: tr("ㄱ", "A") });
        answerWith(async () => json(200, { outcome: "fresh", translation: tr("ㄱ", "A") }));
        const ui = render();
        await ui.expectText("ㄱ");

        const no = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => no.promise);
        ui.click(ui.button(language.retranslate));
        expect(hoisted.alerts.confirm).toHaveBeenCalledWith(language.retranslateConfirm);
        no.resolve(false);
        await tick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fetchCalls).toEqual([]);

        const yes = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => yes.promise);
        ui.click(ui.button(language.retranslate));
        yes.resolve(true);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        expect(fetchCalls[0].body).toMatchObject({ messageId: "a", chatId: "k6", force: true });
        await vi.waitFor(() => expect(ui.button(language.retranslate)!.disabled).toBe(false));

        // The message leaves during the dialog: nothing is requested.
        const late = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => late.promise);
        ui.click(ui.button(language.retranslate));
        removeMessages(ref, ["a"]);
        flushSync();
        late.resolve(true);
        await tick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fetchCalls).toHaveLength(1);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("Retranslate keeps a translation corrected by hand elsewhere while its question is open", async () => {
        const { hydrate } = boot("k7", { autoTranslate: true, translation: tr("ㄱ", "A") });
        answerWith(async () => json(200, { outcome: "ignored", translation: null }));
        const ui = render();
        await ui.expectText("ㄱ");

        const question = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => question.promise);
        ui.click(ui.button(language.retranslate));
        expect(hydrate("a", tr("고친 ㄱ", "A", { edited: true }))).toBe(true);
        question.resolve(true);
        await vi.waitFor(() => expect(hoisted.alerts.error).toHaveBeenCalledTimes(1));
        expect(fetchCalls).toEqual([]);
        expect(hoisted.alerts.error).toHaveBeenCalledWith(language.translationEditPreserved);
        await ui.expectText("고친 ㄱ");
    });
});

describe("the stored path: the status line", () => {
    it("shows the request under the body and outside it, waiting until the POST leaves, then running with its time; the toggle spins, and the original stays shown with Show Translation Loading off", async () => {
        vi.useFakeTimers();
        const { hydrate } = boot("ks1");
        settings.ui.showTranslationLoading = false;
        const dispatch = deferred<void>();
        const answer = deferred<Response>();
        hoisted.auth.fetch = async (path, init, options) => {
            fetchCalls.push({ path, body: JSON.parse(init.body as string) as Record<string, unknown> });
            await dispatch.promise;
            options?.beforeDispatch?.();
            return answer.promise;
        };
        const ui = render();
        await ui.expectText("A");
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);

        ui.click(ui.toggle());
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        flushSync();
        expect(ui.status()!.dataset.translationStatus).toBe("waiting");
        expect(ui.statusLabel()).toBe(language.translationStatus.waiting);
        expect(ui.body().contains(ui.status())).toBe(false);
        expect(ui.text()).toBe("A");
        expect(ui.spinner()).toBe(false);
        expect(ui.toggle().classList.contains("button-icon-translate")).toBe(true);
        expect(ui.toggle().classList.contains("translating")).toBe(true);
        expect(ui.toggleIcon().contains("lucide-loader-circle")).toBe(true);
        expect(ui.toggleIcon().contains("animate-spin")).toBe(true);
        expect(ui.toggle().title).toBe(language.translationStatus.waiting);

        dispatch.resolve();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        expect(ui.statusTime()).toBe("· 0:00");
        await vi.advanceTimersByTimeAsync(12_000);
        flushSync();
        // The live region announces the state; the ticking time sits beside it.
        expect(ui.statusLabel()).toBe(language.translationStatus.running);
        expect(ui.statusTime()).toBe("· 0:12");
        expect(ui.toggle().title).toBe(language.translationStatus.running);
        expect(ui.text()).toBe("A");
        await vi.advanceTimersByTimeAsync(63_000);
        flushSync();
        expect(ui.statusTime()).toBe("· 1:15");

        // Hidden while it runs: the request goes on, and so does the line.
        ui.click(ui.toggle());
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        ui.click(ui.toggle());
        const T = tr("ㄱ", "A");
        answer.resolve(json(200, { outcome: "applied", translation: T }));
        await vi.advanceTimersByTimeAsync(150);
        flushSync();
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        expect(hydrate("a", T)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);
        expect(ui.toggle().title).toBe("");
        await ui.expectText("ㄱ");
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("keeps a failure under the body; Retry repeats the request as forced as it was without asking again and shows the translation, and dismiss removes the line", async () => {
        boot("ks2", { autoTranslate: true, translation: tr("ㄱ", "A") });
        settings.ui.showTranslationLoading = false;
        let answer = async (): Promise<Response> => json(502, { error: "The provider refused" });
        answerWith(() => answer());
        const ui = render();
        await ui.expectText("ㄱ");

        ui.click(ui.button(language.retranslate));
        await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("failed"));
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(
            `${language.translationFailed}: The provider refused`,
        );
        expect(ui.statusLabel()).toBe(language.translationFailed);
        expect(ui.body().contains(ui.status())).toBe(false);
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);
        expect(ui.text()).toBe("ㄱ");

        // Hidden by the user, then Retry: forced again, no question, and the translation shown.
        ui.click(ui.toggle());
        await ui.expectText("A");
        expect(ui.status()?.dataset.translationStatus).toBe("failed");
        hoisted.alerts.confirm.mockClear();
        const retried = deferred<Response>();
        answer = () => retried.promise;
        ui.click(ui.button(language.translationStatus.retry));
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(2));
        expect(fetchCalls[1].body).toMatchObject({ messageId: "a", chatId: "ks2", force: true });
        expect(hoisted.alerts.confirm).not.toHaveBeenCalled();
        await ui.expectText("ㄱ");
        await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("running"));

        retried.resolve(json(504, {}));
        await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("failed"));
        ui.click(ui.target.querySelector<HTMLElement>(`[aria-label="${language.translationStatus.dismiss}"]`));
        expect(ui.status()).toBeNull();
        expect(fetchCalls).toHaveLength(2);
    });

    it.each(["this tab's request", "a run from elsewhere"])(
        "Retry of %s keeps a translation corrected by hand while it ran",
        async (failing) => {
            const own = failing === "this tab's request";
            const chatId = own ? "ks2-own" : "ks2-elsewhere";
            const { hydrate } = boot(chatId, { autoTranslate: true, translation: tr("ㄱ", "A") });
            const failed = deferred<void>();
            answerWith(async () => {
                await failed.promise;
                return json(502, { error: "The provider refused" });
            });
            const ui = render();
            await ui.expectText("ㄱ");
            const run = { runId: "r", characterId: "c", chatId, messageId: "a", startedAt: 1_000, at: 1_000 };
            if (own) ui.click(ui.button(language.retranslate));
            else noteTranslationFrame({ state: "running", ...run });
            await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("running"));
            expect(hydrate("a", tr("고친 ㄱ", "A", { edited: true }))).toBe(true);
            failed.resolve();
            if (!own) noteTranslationFrame({ state: "ended", ...run, outcome: "failed" });
            await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("failed"));
            const requests = fetchCalls.length;
            hoisted.alerts.error.mockClear();

            ui.click(ui.button(language.translationStatus.retry));
            await vi.waitFor(() => expect(hoisted.alerts.error).toHaveBeenCalledTimes(1));
            expect(fetchCalls).toHaveLength(requests);
            expect(hoisted.alerts.error).toHaveBeenCalledWith(language.translationEditPreserved);
            await ui.expectText("고친 ㄱ");
        },
    );

    it("shows the message's server run from the feed without a request here: its part, time and retries beside the announced state, the toggle's spin, and a Cancel that asks the server", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(100_000);
        boot("ks3");
        settings.ui.showTranslationLoading = false;
        const cancels: { path: string; method?: string }[] = [];
        hoisted.auth.fetch = async (path, init) => {
            cancels.push({ path, method: init.method });
            return json(200, { cancelled: true });
        };
        const ui = render();
        await ui.expectText("A");
        const run = { runId: "r", characterId: "c", chatId: "ks3", messageId: "a", startedAt: 1_000 };
        noteTranslationFrame({ state: "running", ...run, at: 13_000, part: { index: 2, total: 6 } });
        flushSync();
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        expect(ui.statusLabel()).toBe(language.translationStatus.running);
        expect(ui.statusTime()).toBe("· 0:12");
        expect(ui.status()!.querySelector("[data-translation-part]")!.textContent).toBe("2/6");
        expect(ui.toggle().classList.contains("translating")).toBe(true);
        expect(ui.toggleIcon().contains("lucide-loader-circle")).toBe(true);
        expect(ui.text()).toBe("A");

        // A later frame neither moves the start nor keeps an old count.
        await vi.advanceTimersByTimeAsync(3_000);
        noteTranslationFrame({ state: "running", ...run, at: 20_000, part: { index: 3, total: 6 }, retry: 1 });
        flushSync();
        const retried = language.serverJob.retried.replace("{count}", "1");
        expect(ui.status()!.textContent!.replace(/\s+/g, " ").trim()).toBe(
            `${language.translationStatus.running} 3/6 · 0:15 · ${retried} ${language.cancel}`,
        );
        expect(ui.statusLabel()).toBe(language.translationStatus.running);

        ui.click(ui.button(language.cancel));
        await vi.advanceTimersByTimeAsync(0);
        expect(cancels).toEqual([{ path: "/api/translate/message/c/ks3/a", method: "DELETE" }]);
        // The line stays until the run's end arrives.
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        noteTranslationFrame({ state: "ended", ...run, outcome: "cancelled" });
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggle().classList.contains("translating")).toBe(false);
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("hides inline waiting/running status when generationProgressWindow is on, keeping failures inline and exposing active runs", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(100_000);
        boot("ks4");
        settings.ui.showTranslationLoading = false;
        settings.ui.generationProgressWindow = true;
        const answer = deferred<Response>();
        answerWith(() => answer.promise);
        const ui = render();
        await ui.expectText("A");

        ui.click(ui.toggle());
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-loader-circle")).toBe(true);
        expect(activeStoredTranslations()).toMatchObject([
            { characterId: "c", chatId: "ks4", messageId: "a", kind: "running" },
        ]);

        answer.resolve(json(502, { error: "Provider error" }));
        await vi.waitFor(() => expect(ui.status()?.dataset.translationStatus).toBe("failed"));
        expect(ui.statusLabel()).toBe(language.translationFailed);
        expect(activeStoredTranslations()).toEqual([]);
    });
});

describe("the stored path: the full editor", () => {
    it("records the stored translation's place before rendering the automatic popup field without revealing it", async () => {
        vi.useFakeTimers();
        boot("stored-translation-popup", { autoTranslate: true, translation: tr("Stored", "A") });
        const onOpenInlineEditor = vi.fn();
        const ui = render({ onOpenInlineEditor });
        onOpenInlineEditor.mockImplementation(() => expect(ui.textarea()).toBeNull());
        await ui.instance.whenRendered();

        ui.click(ui.button(language.editTranslation));

        expect(popUpEditorStore).toMatchObject({ open: true, value: "Stored" });
        expect(onOpenInlineEditor).toHaveBeenCalledExactlyOnceWith(false);
    });

    it("keeps a stored translation draft selectable and disables Save and Retranslate until the reply unlocks", async () => {
        const { ref, held } = boot("locked-translation", { autoTranslate: true, translation: tr("Stored", "A") });
        settings.ui.disableAutoPopupMessageEditor = true;
        const openAtPlace = vi.fn();
        const ui = render({ onOpenInlineEditor: (reveal = true) => openAtPlace(reveal) });
        await ui.instance.whenRendered();
        const retranslate = ui.button(language.retranslate)!;
        expect(retranslate.disabled).toBe(false);
        hoisted.alerts.confirm.mockResolvedValue(false);
        setReplyLock(ref, "a");
        try {
            expect.soft(retranslate.disabled).toBe(true);
            ui.click(retranslate);
            expect.soft(hoisted.alerts.confirm).not.toHaveBeenCalled();
            expect(fetchCalls).toEqual([]);
        } finally {
            setReplyLock(ref);
        }
        expect(retranslate.disabled).toBe(false);

        ui.click(ui.button(language.editTranslation));
        expect(openAtPlace).toHaveBeenCalledExactlyOnceWith(true);
        const draft = ui.textarea()!;
        draft.value = "My translation";
        draft.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        const save = ui.button(language.editTranslationSave)!;
        expect(save.disabled).toBe(false);
        expect(draft.readOnly).toBe(false);
        setReplyLock(ref, "a");
        try {
            expect.soft(save.disabled).toBe(true);
            ui.click(save);
            expect(held()!.translation?.text).toBe("Stored");
            expect.soft(draft.readOnly).toBe(true);
            draft.select();
            expect(draft.value.slice(draft.selectionStart, draft.selectionEnd)).toBe("My translation");
        } finally {
            setReplyLock(ref);
        }
        expect(draft.readOnly).toBe(false);
        expect(save.disabled).toBe(false);
        ui.click(save);
        await tick();
        expect(held()!.translation).toMatchObject({ text: "My translation", edited: true });
    });

    it("neither saves nor closes the translation while the pointer rests on its text", async () => {
        vi.useFakeTimers();
        const { held } = boot("held-translation", { autoTranslate: true, translation: tr("Stored", "A") });
        settings.ui.disableAutoPopupMessageEditor = true;
        const ui = render();
        await ui.instance.whenRendered();
        ui.click(ui.button(language.editTranslation));
        const box = ui.textarea()!;
        box.value = "My unfinished translation";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, pointerId: 1 }));
        await vi.advanceTimersByTimeAsync(500);
        flushSync();
        expect(held()!.translation?.text).toBe("Stored");
        expect(ui.textarea()?.value).toBe("My unfinished translation");
    });

    it("opens on the fresh translation, keeps the draft when the text changed since, cancels without writing, and writes `edited: true` on save", async () => {
        const { ref, held } = boot("k7", { autoTranslate: true, translation: tr("ㄱ", "A", { presetId: "tp" }) });
        const ui = render();
        await ui.expectText("ㄱ");

        ui.click(ui.button(language.editTranslation));
        expect(ui.textarea()).not.toBeNull();
        expect(ui.textarea()!.value).toBe("ㄱ");
        expect(ui.button(language.editTranslationSave)).not.toBeNull();
        expect(ui.button(language.cancel)).not.toBeNull();
        // The toggle is off while the editor is open.
        expect(ui.toggle().disabled).toBe(true);

        ui.textarea()!.value = "ㄴ";
        ui.textarea()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        setMessageText(ref, "a", "A edited");
        flushSync();
        ui.click(ui.button(language.editTranslationSave));
        await tick();
        expect(hoisted.alerts.error).toHaveBeenCalledWith(language.translationEditStale);
        expect(ui.textarea()).not.toBeNull();
        expect(ui.textarea()!.value).toBe("ㄴ");
        expect((held()!.translation as MessageTranslation).text).toBe("ㄱ");

        ui.click(ui.button(language.cancel));
        expect(ui.textarea()).toBeNull();
        expect((held()!.translation as MessageTranslation).text).toBe("ㄱ");

        setMessageText(ref, "a", "A");
        flushSync();
        await ui.expectText("ㄱ");
        ui.click(ui.button(language.editTranslation));
        ui.textarea()!.value = "ㄷ";
        ui.textarea()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        ui.click(ui.button(language.editTranslationSave));
        await tick();
        flushSync();
        expect(ui.textarea()).toBeNull();
        expect(held()!.translation).toMatchObject({
            text: "ㄷ",
            sourceHash: translationSourceHash("A"),
            presetId: "tp",
            targetLanguage: "ko",
            edited: true,
        });
        await ui.expectText("ㄷ");
        expect(hoisted.alerts.error).toHaveBeenCalledTimes(1);
    });

    it("retains a stored translation draft across remounts and warns before overwriting an outside change", async () => {
        const { held, hydrate } = boot("translation-draft", { autoTranslate: true, translation: tr("Stored", "A") });
        settings.ui.disableAutoPopupMessageEditor = true;
        let ui = render();
        await ui.expectText("Stored");
        ui.click(ui.button(language.editTranslation));
        ui.textarea()!.value = "My translation";
        ui.textarea()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        ui = ui.remount();
        expect(ui.textarea()?.value).toBe("My translation");
        hydrate("a", tr("Changed elsewhere", "A"));
        flushSync();
        expect(ui.textarea()!.value).toBe("My translation");
        expect(ui.target.textContent).toContain(language.translationEditorChangedElsewhere);
        ui = ui.remount();
        expect(ui.textarea()?.value).toBe("My translation");
        expect(ui.target.textContent).toContain(language.translationEditorChangedElsewhere);
        ui.click(ui.button(language.editTranslationSave));
        await tick();
        flushSync();
        expect(held()!.translation).toMatchObject({ text: "My translation", edited: true });
        expect(ui.textarea()).toBeNull();
        expect(ui.target.textContent).not.toContain(language.translationEditorChangedElsewhere);
        await ui.expectText("My translation");
        ui.click(ui.button(language.editTranslation));
        ui.textarea()!.value = "Discard this";
        ui.textarea()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        ui.click(ui.button(language.cancel));
        ui = ui.remount();
        await ui.expectText("My translation");
        expect(ui.textarea()).toBeNull();
        ui.click(ui.button(language.editTranslation));
        expect(ui.textarea()!.value).toBe("My translation");
    });

    it("an open editor keeps its Save and Cancel when the settings switch to the rendered path meanwhile, and saves to the target it opened on", async () => {
        const { held } = boot("k8", { autoTranslate: true, translation: tr("ㄱ", "A") });
        const ui = render();
        await ui.expectText("ㄱ");
        ui.click(ui.button(language.editTranslation));
        ui.textarea()!.value = "ㄹ";
        ui.textarea()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        settings.memoryTranslateMedia.llmTranslationTarget = "rendered";
        flushSync();
        expect(ui.textarea()).not.toBeNull();
        expect(ui.button(language.editTranslationSave)).not.toBeNull();
        expect(ui.button(language.cancel)).not.toBeNull();
        expect(ui.button(language.editTranslationSave)!.disabled).toBe(false);

        ui.click(ui.button(language.editTranslationSave));
        await tick();
        flushSync();
        expect(ui.textarea()).toBeNull();
        expect(held()!.translation).toMatchObject({ text: "ㄹ", edited: true });
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });
});

describe("the rendered path is unchanged", () => {
    it("on `rendered` the row translates the rendered output through translateHTML and never shows or requests the stored translation", async () => {
        boot("k9", { autoTranslate: true, target: "rendered", translation: tr("ㄱ", "A") });
        const ui = render();
        await vi.waitFor(() => expect(hoisted.translateHTML).toHaveBeenCalled());
        await ui.expectText("[T]A");
        expect(ui.text()).not.toContain("ㄱ");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        expect(fetchCalls).toEqual([]);
        expect(hoisted.edittrans).not.toHaveBeenCalled();

        ui.click(ui.toggle());
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        expect(fetchCalls).toEqual([]);
    });

    it("on `rendered`, toggling the chat's flag on a mounted row starts the auto translation and stops it again", async () => {
        // Fake timers: each "nothing more" window runs the row's 10 ms start and every timer after it.
        vi.useFakeTimers();
        const { ref } = boot("k9b", { target: "rendered" });
        const ui = render();
        await ui.expectText("A");
        await vi.advanceTimersByTimeAsync(1000);
        expect(hoisted.translateHTML).not.toHaveBeenCalled();
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);

        setChatMeta(ref, { autoTranslate: true });
        flushSync();
        await vi.waitFor(() => expect(hoisted.translateHTML).toHaveBeenCalled());
        await ui.expectText("[T]A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(true);
        const calls = hoisted.translateHTML.mock.calls.length;

        setChatMeta(ref, {}, ["autoTranslate"]);
        flushSync();
        await ui.expectText("A");
        expect(ui.toggle().classList.contains("text-blue-400")).toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(hoisted.translateHTML.mock.calls.length).toBe(calls);
        expect(fetchCalls).toEqual([]);
    });

    it.each(["body reload", "index shift"])(
        "keeps an explicit rendered translation choice on %s until the auto flag changes",
        async (change) => {
            vi.useFakeTimers();
            const { ref } = boot(`rendered-${change}`, { autoTranslate: true, target: "rendered" });
            const ui = render();
            const settle = async () => {
                flushSync();
                await vi.advanceTimersByTimeAsync(20);
                await ui.instance.whenRendered();
            };
            await settle();
            expect(ui.text()).toBe("[T]A");
            ui.click(ui.toggle());
            await settle();
            expect(ui.text()).toBe("A");
            hoisted.translateHTML.mockClear();

            if (change === "body reload") ReloadGUIPointer.update((value) => value + 1);
            else ui.instance.updateRow({ idx: 1 });
            await settle();
            expect(ui.text()).toBe("A");
            expect(hoisted.translateHTML).not.toHaveBeenCalled();

            setChatMeta(ref, { autoTranslate: false });
            await settle();
            setChatMeta(ref, { autoTranslate: true });
            await settle();
            expect(ui.text()).toBe("[T]A");
        },
    );

    it("on `rendered`, shows nothing for a translation that ends within 300 ms, and a longer one from 300 ms with its time from the start", async () => {
        vi.useFakeTimers();
        boot("kr1", { target: "rendered" });
        const ui = render();
        await ui.expectText("A");
        const quick = deferred<string>();
        hoisted.translateHTML.mockImplementationOnce(() => quick.promise);
        ui.click(ui.toggle());
        await vi.advanceTimersByTimeAsync(0);
        expect(hoisted.translateHTML).toHaveBeenCalledTimes(1);
        expect(ui.toggle().classList.contains("translating")).toBe(true);
        await vi.advanceTimersByTimeAsync(250);
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);
        quick.resolve("[T]<p>A</p>");
        await vi.advanceTimersByTimeAsync(500);
        flushSync();
        await ui.expectText("[T]A");
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);

        const slow = deferred<string>();
        hoisted.translateHTML.mockImplementationOnce(() => slow.promise);
        ui.click(ui.toggle());
        await ui.expectText("A");
        ui.click(ui.toggle());
        await vi.advanceTimersByTimeAsync(0);
        expect(hoisted.translateHTML).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(299);
        flushSync();
        expect(ui.status()).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        flushSync();
        expect(ui.status()!.dataset.translationStatus).toBe("running");
        expect(ui.statusLabel()).toBe(language.translationStatus.running);
        expect(ui.statusTime()).toBe("· 0:00");
        expect(ui.toggleIcon().contains("lucide-loader-circle")).toBe(true);
        // The rendered path's translation is this tab's own and has no Cancel.
        expect(ui.status()!.querySelector("button")).toBeNull();
        await vi.advanceTimersByTimeAsync(700);
        flushSync();
        expect(ui.statusTime()).toBe("· 0:01");
        slow.resolve("[T]<p>A</p>");
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-languages")).toBe(true);
        await ui.expectText("[T]A");
    });

    it("reports delayed rendered-path translations to runningRenderedTranslations and hides inline running status when generationProgressWindow is on", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(50_000);
        boot("k9b", { target: "rendered" });
        settings.ui.showTranslationLoading = false;
        settings.ui.generationProgressWindow = true;
        const slow = deferred<string>();
        hoisted.translateHTML.mockImplementationOnce(() => slow.promise);
        const ui = render();
        await ui.expectText("A");

        const startedAt = Date.now();
        ui.click(ui.toggle());
        await vi.advanceTimersByTimeAsync(299);
        flushSync();
        expect(runningRenderedTranslations()).toEqual([]);
        expect(ui.status()).toBeNull();

        await vi.advanceTimersByTimeAsync(1);
        flushSync();
        expect(ui.status()).toBeNull();
        expect(ui.toggleIcon().contains("lucide-loader-circle")).toBe(true);
        expect(runningRenderedTranslations()).toMatchObject([
            { characterId: "c", chatId: "k9b", messageId: "a", startedAt },
        ]);

        slow.resolve("[T]<p>A</p>");
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(runningRenderedTranslations()).toEqual([]);
        await ui.expectText("[T]A");
        resetRenderedTranslations();
    });

    it("a row without a message id (the greeting) keeps the rendered path under `message`", async () => {
        boot("k10", { autoTranslate: true, translation: tr("ㄱ", "A") });
        const ui = render({ message: "Hello", messageId: undefined, idx: -1 });
        await vi.waitFor(() => expect(hoisted.translateHTML).toHaveBeenCalled());
        await ui.expectText("[T]Hello");
        ui.click(ui.toggle());
        await ui.expectText("Hello");
        expect(fetchCalls).toEqual([]);
    });
});

describe("cached translation drafts", () => {
    async function renderTranslatedRow(props?: Parameters<typeof render>[0]) {
        const row = render(props);
        await vi.advanceTimersByTimeAsync(20);
        await row.instance.whenRendered();
        expect(row.text()).toBe("[T]A");
        return row;
    }

    async function openTranslation(row: ReturnType<typeof render>) {
        row.click(row.button(language.editTranslation));
        await vi.advanceTimersByTimeAsync(0);
        expect(row.textarea()).not.toBeNull();
        return row.textarea()!;
    }

    const type = (field: HTMLTextAreaElement, value: string) => {
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(readLLMCacheEntry).mockReset().mockResolvedValue("Cached reply");
    });
    afterEach(() => {
        vi.mocked(readLLMCacheEntry).mockReset().mockResolvedValue(null);
        vi.mocked(writeLLMCacheEntry).mockReset().mockResolvedValue(undefined);
        vi.restoreAllMocks();
    });

    it("records the cached translation's place before rendering the automatic popup field without revealing it", async () => {
        boot("cached-translation-popup", { autoTranslate: true, target: "rendered" });
        const onOpenInlineEditor = vi.fn();
        const row = await renderTranslatedRow({ onOpenInlineEditor });
        onOpenInlineEditor.mockImplementation(() => expect(row.textarea()).toBeNull());

        await openTranslation(row);

        expect(popUpEditorStore).toMatchObject({ open: true, value: "Cached reply" });
        expect(onOpenInlineEditor).toHaveBeenCalledExactlyOnceWith(false);
    });

    it.each(["inline", "expanded"])("recovers the %s draft after the row remounts", async (mode) => {
        boot(`cache-remount-${mode}`, { autoTranslate: true, target: "rendered" });
        settings.ui.disableAutoPopupMessageEditor = true;
        const openAtPlace = vi.fn();
        const row = await renderTranslatedRow({ onOpenInlineEditor: (reveal = true) => openAtPlace(reveal) });
        let field = await openTranslation(row);
        expect(openAtPlace).toHaveBeenCalledExactlyOnceWith(true);
        expect(field.value).toBe("Cached reply");
        if (mode === "expanded") {
            vi.spyOn(popupEditorMode, "readPopupEditorMonaco").mockReturnValue(false);
            row.click(row.target.querySelector(`button[aria-label="${language.hotkeyDesc.popupEditor}"]`));
            const popupTarget = document.createElement("div");
            document.body.append(popupTarget);
            mounted.push(mount(PopupEditor, { target: popupTarget }));
            flushSync();
            field = popupTarget.querySelector("textarea")!;
        }
        type(field, "My translation draft");

        const replacement = row.remount();
        await vi.advanceTimersByTimeAsync(20);
        await replacement.instance.whenRendered();
        expect((await openTranslation(replacement)).value).toBe("My translation draft");
    });

    it.each(["candidate", "generation"])(
        "keeps drafts separate for each %s with the same rendered text",
        async (kind) => {
            const { ref } = boot(`same-rendered-text-${kind}`, { autoTranslate: true, target: "rendered" });
            settings.ui.disableAutoPopupMessageEditor = true;
            if (kind === "candidate") {
                patchMessage(ref, "a", {
                    candidates: [
                        { id: "first", data: "A" },
                        { id: "second", data: "A" },
                    ],
                    selected: 0,
                });
            }
            const select = async (id: string) => {
                if (kind === "candidate") selectCandidate(ref, "a", id);
                else patchMessage(ref, "a", { generationInfo: { generationId: id } });
                flushSync();
                await vi.advanceTimersByTimeAsync(0);
            };
            await select("first");
            const row = await renderTranslatedRow();
            type(await openTranslation(row), "First reply draft");

            await select("second");
            expect(row.textarea()).toBeNull();
            const second = await openTranslation(row);
            expect(second.value).toBe("Cached reply");
            type(second, "Second reply draft");
            await select("first");
            expect((await openTranslation(row)).value).toBe("First reply draft");
        },
    );

    it("requires a fresh Save after a pending cache read discovers an outside edit", async () => {
        boot("cache-save-conflict", { autoTranslate: true, target: "rendered" });
        settings.ui.disableAutoPopupMessageEditor = true;
        const row = await renderTranslatedRow();
        type(await openTranslation(row), "My translation draft");
        let cached = "A newer translation from another tab";
        const read = deferred<string>();
        vi.mocked(readLLMCacheEntry).mockReturnValue(read.promise);
        vi.mocked(writeLLMCacheEntry).mockImplementation(async (_key, text) => {
            cached = text;
        });

        const save = row.button(language.editTranslationSave)!;
        row.click(save);
        const disabledWhileReading = save.disabled;
        row.click(save);
        read.resolve(cached);
        await vi.advanceTimersByTimeAsync(0);

        expect(cached).toBe("A newer translation from another tab");
        expect(disabledWhileReading).toBe(true);
        expect(row.target.querySelector('[role="status"]')?.textContent).toBe(
            language.translationEditorChangedElsewhere,
        );
        expect(row.textarea()?.value).toBe("My translation draft");
        row.click(row.button(language.editTranslationSave));
        await vi.advanceTimersByTimeAsync(0);
        expect(cached).toBe("My translation draft");
        expect(row.textarea()).toBeNull();
    });

    it("keeps Save disabled through a pending cache write", async () => {
        boot("cache-write-pending", { autoTranslate: true, target: "rendered" });
        settings.ui.disableAutoPopupMessageEditor = true;
        const row = await renderTranslatedRow();
        type(await openTranslation(row), "My translation draft");
        const write = deferred<void>();
        vi.mocked(writeLLMCacheEntry).mockReturnValue(write.promise);

        const save = row.button(language.editTranslationSave)!;
        row.click(save);
        await vi.advanceTimersByTimeAsync(0);
        expect(writeLLMCacheEntry).toHaveBeenCalledOnce();
        expect(save.disabled).toBe(true);
        row.click(save);
        await vi.advanceTimersByTimeAsync(0);
        expect(writeLLMCacheEntry).toHaveBeenCalledOnce();

        write.resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(row.textarea()).toBeNull();
    });

    it.each(["gains", "loses"])("reopens the same cache draft after the reply %s a candidate ID", async (change) => {
        const { ref } = boot(`cache-candidate-id-${change}`, { autoTranslate: true, target: "rendered" });
        settings.ui.disableAutoPopupMessageEditor = true;
        const generationInfo = { generationId: "reply-generation" };
        const withCandidate = () =>
            patchMessage(ref, "a", {
                generationInfo,
                candidates: [
                    { id: "first", data: "A", generationInfo },
                    { id: "second", data: "B" },
                ],
                selected: 0,
            });
        const standalone = () => patchMessage(ref, "a", { generationInfo }, ["candidates", "selected"]);
        const gainsId = change === "gains";
        if (gainsId) standalone();
        else withCandidate();
        const row = await renderTranslatedRow();
        type(await openTranslation(row), "My translation draft");
        const [key] = vi.mocked(readLLMCacheEntry).mock.lastCall!;
        const hold = () => openCachedTranslationDraft(ref, "a", key, messageEditorReplyKey(ref, "a"), "Cached reply");
        const original = hold();
        original.release();

        if (gainsId) withCandidate();
        else standalone();
        flushSync();
        expect((await openTranslation(row)).value).toBe("My translation draft");
        const reopened = hold();
        expect(reopened.draft).toBe(original.draft);
        reopened.release();
    });
});

it.each([
    { kind: "message", outcome: "invalidation" },
    { kind: "message", outcome: "supersession" },
    { kind: "translation", outcome: "invalidation" },
    { kind: "translation", outcome: "supersession" },
] as const)(
    "preserves the automatic $kind popup on $outcome without saving into the message",
    async ({ kind, outcome }) => {
        vi.useFakeTimers();
        const { ref, held } = boot(`popup-${kind}-${outcome}`, {
            autoTranslate: kind === "translation",
            translation: tr("Stored", "A"),
        });
        settings.ui.disableAutoPopupMessageEditor = false;
        const row = render();
        await row.instance.whenRendered();
        row.click(
            kind === "message" ? row.target.querySelector(".button-icon-edit") : row.button(language.editTranslation),
        );
        flushSync();
        const base = kind === "message" ? "A" : "Stored";
        expect(popUpEditorStore).toMatchObject({ open: true, value: base });
        popUpEditorStore.value = "My unsaved popup text";
        if (outcome === "supersession") startPopupEditorSession("Another editor");
        else if (kind === "message") setMessageText(ref, "a", "Remote message");
        else setMessageTranslation(ref, "a", tr("Remote translation", "A"));
        flushSync();
        await tick();
        await tick();
        expect(popUpEditorStore.open).toBe(outcome === "supersession");
        if (outcome === "supersession") expect(popUpEditorStore.value).toBe("Another editor");
        const retained = editorDrafts.records.filter((record) => record.state !== "editing");
        expect(retained).toHaveLength(1);
        expect(retained[0]).toMatchObject({
            base,
            value: "My unsaved popup text",
            state: outcome === "invalidation" ? "conflicted" : "preserved",
        });
        expect(held()?.data).toBe(kind === "message" && outcome === "invalidation" ? "Remote message" : "A");
        expect(held()?.translation?.text).toBe(
            kind === "translation" && outcome === "invalidation" ? "Remote translation" : "Stored",
        );
        expect(findMessageEditorDraft(ref, "a", kind)?.text).toBe("My unsaved popup text");
        expect(findMessageEditorDraft(ref, "b", kind)).toBeUndefined();
        expect(fetchCalls).toEqual([]);
        expect(writeLLMCacheEntry).not.toHaveBeenCalled();
    },
);

it.each([
    { kind: "message", end: "superseded" },
    { kind: "message", end: "unmounted" },
    { kind: "translation", end: "superseded" },
    { kind: "translation", end: "unmounted" },
] as const)(
    "counts the text of the $end popup once as unsaved, and no longer once the inline $kind editor saved it",
    async ({ kind, end }) => {
        vi.useFakeTimers();
        const { held } = boot(`popup-${kind}-${end}`, {
            autoTranslate: kind === "translation",
            translation: tr("Stored", "A"),
        });
        settings.ui.disableAutoPopupMessageEditor = false;
        let row = render();
        await row.instance.whenRendered();
        const pencil = () => row.target.querySelector<HTMLElement>(".button-icon-edit");
        row.click(kind === "message" ? pencil() : row.button(language.editTranslation));
        flushSync();
        popUpEditorStore.value = "My unsaved popup text";
        if (end === "superseded") closePopupEditorSession(startPopupEditorSession("Another editor").id);
        else {
            settings.ui.disableAutoPopupMessageEditor = true;
            await unmount(mounted.pop()!);
            row = render();
        }
        await tick();
        flushSync();
        expect(row.textarea()?.value).toBe("My unsaved popup text");
        expect(unsavedEditorDrafts().map(({ value }) => value)).toEqual(["My unsaved popup text"]);

        row.click(kind === "message" ? pencil() : row.button(language.editTranslationSave));
        await tick();
        flushSync();
        expect(kind === "message" ? held()?.data : held()?.translation?.text).toBe("My unsaved popup text");
        expect(unsavedEditorDrafts()).toEqual([]);
    },
);

describe("message removal 3-way choice (VDL-23)", () => {
    async function openRemovalChoice() {
        settings.ui.askRemoval = true;
        settings.ui.instantRemove = true;
        const row = render();
        await row.instance.whenRendered();
        const choice = deferred<string>();
        hoisted.alerts.select.mockReturnValueOnce(choice.promise);
        row.click(row.target.querySelector(".button-icon-remove"));
        await tick();
        expect(hoisted.alerts.select).toHaveBeenCalledOnce();
        return {
            row,
            async choose(answer: string) {
                choice.resolve(answer);
                await tick();
            },
        };
    }

    it.each([
        { label: "Escape / empty dismissal", answer: "", remaining: ["a", "b", "c"] },
        { label: "explicit Cancel", answer: "0", remaining: ["a", "b", "c"] },
        { label: "malformed selection", answer: "1junk", remaining: ["a", "b", "c"] },
        { label: "remove only this message", answer: "1", remaining: ["b", "c"] },
        { label: "remove captured suffix only", answer: "2", remaining: ["c"] },
    ])("$label ($answer) removes the exact intended messages", async ({ answer, remaining }) => {
        const { ref } = boot(`remove-${answer || "empty"}`);
        const { choose } = await openRemovalChoice();

        // Append a new message while the choice dialog waits; even suffix removal must only delete pre-captured IDs.
        appendMessage(ref, { role: "char", data: "C", chatId: "c" });

        await choose(answer);

        expect(findChat(ref)!.message.map((entry) => entry.chatId)).toEqual(remaining);
    });

    it("ignores a pending suffix removal when a new owner reuses the chat and message ids", async () => {
        const { ref } = boot("remove-owner");
        const owner = chatOwnerToken(ref.chaId);
        const { choose } = await openRemovalChoice();

        boot(ref.chatId, { message: "Replacement" });
        expect(chatOwnerToken(ref.chaId)).not.toBe(owner);
        await choose("2");

        expect(findChat(ref)?.message).toEqual([
            { role: "char", chatId: "a", data: "Replacement" },
            { role: "user", chatId: "b", data: "B" },
        ]);
        expect(chatHasUnackedWork(ref)).toBe(false);
    });

    it("refuses deletion with a generating error when the message locks while awaiting confirmation, and keeps immediate Shift-delete", async () => {
        const { ref } = boot("remove-lock-and-shift");
        const { row, choose } = await openRemovalChoice();
        setReplyLock(ref, "a");
        try {
            await choose("1");
            expect(hoisted.alerts.error).toHaveBeenCalledWith(language.chatGenerating);
            expect(findChat(ref)!.message.map((entry) => entry.chatId)).toEqual(["a", "b"]);
        } finally {
            setReplyLock(ref);
        }

        // Shift-delete remains immediate with zero dialogs.
        vi.clearAllMocks();
        row.target
            .querySelector<HTMLButtonElement>(".button-icon-remove")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        flushSync();
        expect(hoisted.alerts.confirm).not.toHaveBeenCalled();
        expect(hoisted.alerts.select).not.toHaveBeenCalled();
        expect(findChat(ref)!.message.map((entry) => entry.chatId)).toEqual([]);
    });
});
