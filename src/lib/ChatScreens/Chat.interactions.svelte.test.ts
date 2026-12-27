// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import type { MemoryReceipt } from "../../../shared/structuredMemory.ts";
import type { TransformRequest, TransformResponse } from "../../../shared/transform.ts";
import type { ResourceReadRefsResult } from "../../../shared/resources.ts";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("src/ts/translator/translator", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/translator/translator")>()),
    translateHTML: vi.fn(async (html: string) => `<p>Translated: ${html}</p>`),
}));

import { language } from "src/lang";
import {
    alertConfirm,
    alertError,
    alertInput,
    alertRequestData,
    alertSelect,
    alertToast,
    doingAlert,
} from "src/ts/alert";
import { chatFoldedStateMessageIndex, foldChatToMessage } from "src/ts/globalApi.svelte";
import { displaySettingsItems } from "src/ts/setting/displaySettingsData.svelte";
import { captureTransform, rerenderMessage, serverProcessScript } from "src/ts/parser/transformClient";
import * as parser from "src/ts/parser/parser.svelte";
import { mediaQuestion } from "src/ts/parser/remoteMediaTrust.svelte";
import * as popupEditorMode from "src/ts/gui/popupEditorMode";
import * as serverAuth from "src/ts/storage/serverAuth";
import * as diagnostics from "src/ts/diagnostics/collector";
import { chatCheckpointsDialog } from "src/ts/checkpoints/chatCheckpoints.svelte";
import { cancelMessageJump, pendingMessageJump } from "src/ts/messageSearch.svelte";
import { runServerButton, runServerJob, runServerManualTrigger } from "src/ts/process/serverCommands";
import { characterList, updateCharacter } from "src/ts/storage/characterStore.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import {
    appendMessage,
    createChat,
    findChat,
    noteRemoteStreaming,
    patchMessage,
    removeMessages,
    selectChat,
    seedChats,
    setChatMeta,
    setMessageText,
    setMessageTranslation,
} from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { memoPanelOpen } from "src/ts/screenVisibility";
import { createChatSaveCycle } from "src/ts/storage/tests/chatStoreSave";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import {
    bookmarkListOpen,
    chatBindingDialog,
    createSimpleCharacter,
    openModelPresetList,
    openPersonaList,
    openPresetList,
    popUpEditorStore,
    popupStore,
    ReloadChatPointer,
} from "src/ts/stores.svelte";
import { translateHTML } from "src/ts/translator/translator";
import BookmarkList from "../Others/BookmarkList.svelte";
import MemoPanel from "../Others/MemoPanel.svelte";
import PopupEditor from "../Others/PopupEditor.svelte";
import PopupList from "../UI/PopupList.svelte";
import Chat from "./Chat.svelte";
import Chats from "./Chats.svelte";
import { takeMessageSelection } from "./messageSelection";

const ref = { chaId: "owner", chatId: "own-chat" };
const otherRef = { chaId: "other", chatId: "other-chat" };
const mounted: ReturnType<typeof mount>[] = [];

class TrackedBookmarkMessage {
    role: "user" | "char";
    chatId: string;
    #data = $state("");
    constructor(role: "user" | "char", chatId: string, initial: string, onRead: (chatId: string) => void) {
        this.role = role;
        this.chatId = chatId;
        this.#data = initial;
        Object.defineProperty(this, "data", {
            configurable: true,
            enumerable: true,
            get: () => {
                onRead(chatId);
                return this.#data;
            },
            set: (next: string) => {
                this.#data = next;
            },
        });
    }
}
const markup = `<input name="draft" value="initial">
    <div risu-btn="lua-action"><b>Run button</b></div>
    <span risu-trigger="manual-action"><b>Run trigger</b></span>
    <form risu-form="survey"><input name="answer" value="initial"><button>Submit</button></form>`;

function target() {
    const element = document.createElement("div");
    document.body.append(element);
    return element;
}

async function settle(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

function renderChat(message = markup, row: { messageId?: string; idx?: number; isComment?: boolean } = {}) {
    const element = target();
    const instance = mount(Chat, {
        target: element,
        props: {
            chatRef: ref,
            messageId: "message",
            message,
            idx: 0,
            role: "char",
            name: "Owner",
            character: createSimpleCharacter(characterList().find((character) => character.chaId === ref.chaId)),
            isLastMemory: false,
            ...row,
        },
    });
    mounted.push(instance);
    flushSync();
    return {
        element,
        instance,
        remove: async () => {
            mounted.splice(mounted.indexOf(instance), 1);
            await unmount(instance);
            element.remove();
        },
    };
}

function renderChats() {
    const element = target();
    const props = $state({
        messages: findChat(ref)!.message,
        currentCharacter: characterList().find((character) => character.chaId === ref.chaId)!,
        currentUsername: "User",
        userIcon: "",
        onReroll: () => {},
        unReroll: () => {},
        loadPages: 30,
        suspendTrim: false,
        hasNewUnreadMessage: false,
    });
    const instance = mount(Chats, { target: element, props });
    mounted.push(instance);
    flushSync();
    return { element, instance, props };
}

function renderBookmarks() {
    const element = target();
    bookmarkListOpen.set(true);
    mounted.push(mount(BookmarkList, { target: element }));
    flushSync();
    return element;
}

/** The server's display answer for each row of a chat it holds: the text as sent. */
function answerTransforms() {
    vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
        expect(path).toBe("/api/transform");
        const body = JSON.parse(init!.body as string) as TransformRequest;
        const results: TransformResponse["results"] = [];
        const same: TransformResponse["same"] = [];
        for (const { id, knownKey, source } of body.targets) {
            // A cached message can send only its digest. Confirm the existing text in that case.
            if (source === undefined) same.push({ id, key: knownKey! });
            else results.push({ id, ok: true, text: source, emotions: [], key: id, cached: false });
        }
        return Response.json({ results, same });
    });
}

function click(element: Element, selector: string) {
    const control = element.querySelector<HTMLElement>(selector);
    expect(control).not.toBeNull();
    control!.click();
    flushSync();
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(doingAlert).mockReturnValue(false);
    vi.mocked(runServerButton).mockResolvedValue("refused");
    vi.mocked(runServerManualTrigger).mockResolvedValue("refused");
    ReloadChatPointer.set({});
    bookmarkListOpen.set(false);
    chatBindingDialog.set(null);
    chatCheckpointsDialog.set(null);
    openPresetList.set(false);
    openModelPresetList.set(false);
    openPersonaList.set(false);
    seedChats([], []);
    installFlatDatabaseWithChats({
        characters: [ref, otherRef].map((address) => ({
            chaId: address.chaId,
            type: "character",
            name: address.chaId,
            image: "",
            firstMessage: "Hello",
            alternateGreetings: [],
            customscript: [],
            emotionImages: [],
            additionalAssets: [],
            triggerscript: [],
            chats: [
                {
                    id: address.chatId,
                    name: address.chatId,
                    note: "",
                    localLore: [],
                    message: [{ role: "char", chatId: "message", data: markup }],
                },
            ],
        })),
        personas: [{ id: "persona", name: "User", personaPrompt: "", icon: "" }],
        botPresets: [{ id: "preset", name: "Preset" }],
        translator: "",
        theme: "standard",
        zoomsize: 100,
        lineHeight: 1.25,
        iconsize: 100,
        clickToEdit: false,
        enableBlockPartialEdit: false,
        enableDragPartialEdit: false,
        autoScrollToNewMessage: false,
        alwaysScrollToNewMessage: false,
    });
    selectChat(ref.chaId, ref.chatId);
    selectChat(otherRef.chaId, otherRef.chatId);
    selectCharacter(ref.chaId);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // Resets the page-visibility mirror and drains pending display transform retries between tests.
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    flushSync();
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe("memos from message popups", () => {
    const labels = language.chatMemos;
    const source = "Before **remember this** after.";

    function resetMemoUi() {
        document.getSelection()?.removeAllRanges();
        // Consuming this fixture's message also clears a collapsed selection retained by the singleton.
        takeMessageSelection("message");
        memoPanelOpen.set(false);
        popupStore.children = null;
        popupStore.openId = 0;
        popupStore.mouseX = 0;
        popupStore.mouseY = 0;
    }

    beforeEach(() => {
        resetMemoUi();
        setMessageText(ref, "message", source);
        setChatMeta(ref, { memos: {} });
    });

    afterEach(resetMemoUi);

    async function openMessageMenu(element: Element) {
        click(element, ".button-icon-menu");
        await settle(); // PopupButton's zero-delay toggle publishes the snippet.
        expect(popupStore.children).not.toBeNull();
        const menu = target();
        mounted.push(mount(PopupList, { target: menu }));
        flushSync();
        await settle(); // PopupList installs its document click listener after another zero-delay step.
        return menu;
    }

    function renderMemoPanel() {
        const panel = target();
        mounted.push(mount(MemoPanel, { target: panel }));
        flushSync();
        return panel;
    }

    it.each([
        {
            behavior: "opens an unsaved memo with selected text from the message popup",
            text: "remember this",
            alreadyOpen: false,
        },
        {
            behavior: "opens an unsaved source-only memo when no text is selected",
            text: "",
            alreadyOpen: false,
        },
        {
            behavior: "adds a source draft to an already-mounted memo panel",
            text: "remember this",
            alreadyOpen: true,
        },
    ])("$behavior", async ({ text, alreadyOpen }) => {
        const { element, instance } = renderChat(source);
        await settle(10);
        await instance.whenRendered();
        let panel: HTMLDivElement | undefined;
        if (alreadyOpen) {
            memoPanelOpen.set(true);
            panel = renderMemoPanel();
            expect(panel.querySelector("textarea")).toBeNull();
        }

        if (text) {
            const range = document.createRange();
            range.selectNodeContents(element.querySelector(".chattext strong")!);
            const selection = document.getSelection()!;
            selection.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
            // Touching the popup can collapse the selection before the memo action runs.
            selection.collapseToEnd();
            document.dispatchEvent(new Event("selectionchange"));
            await settle(5_000);
        }

        const menu = await openMessageMenu(element);
        click(menu, ".button-icon-memo");
        expect(get(memoPanelOpen)).toBe(true);
        panel ??= renderMemoPanel();
        const editor = () => panel!.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${labels.text}"]`);
        expect(editor()?.value).toBe(text);
        expect(panel.querySelector(`button[title="${labels.jumpToSource}"]`)?.textContent?.trim()).toBe(
            "owner: Before **remember this** after.",
        );
        expect(findChat(ref)?.memos).toEqual({});

        vi.mocked(alertSelect).mockResolvedValueOnce("0");
        click(panel, `button[aria-label="${labels.close}"]`);
        await settle();
        const leave = language.unsavedEditorDrafts;
        expect(alertSelect).toHaveBeenCalledExactlyOnceWith(
            [leave.stay, leave.keepAndLeave, leave.discard],
            leave.leaveQuestion,
        );
        expect(get(memoPanelOpen)).toBe(true);
        expect(editor()?.value).toBe(text);
        expect(findChat(ref)?.memos).toEqual({});

        const save = [...panel.querySelectorAll("button")].find((button) => button.textContent?.trim() === labels.save);
        expect(save).toBeDefined();
        save!.click();
        flushSync();
        expect(editor()).toBeNull();
        expect(Object.values(findChat(ref)!.memos!)).toEqual([
            { text, messageIds: ["message"], createdAt: Date.now(), updatedAt: Date.now() },
        ]);
    });

    it("omits the memo action from a message without an id", async () => {
        const { element } = renderChat("Greeting without an id", { messageId: undefined, idx: -1 });
        await settle(10);
        const menu = await openMessageMenu(element);
        expect(menu.querySelector("button")).not.toBeNull();
        expect(menu.querySelector(".button-icon-memo")).toBeNull();
        expect(get(memoPanelOpen)).toBe(false);
    });

    it("shows only Remove and no memo action for a comment row", async () => {
        const { element } = renderChat("A comment", { isComment: true });
        await settle(10);
        const buttons = [...element.querySelectorAll("button")];
        expect(buttons).toHaveLength(1);
        expect(buttons[0].classList.contains("button-icon-remove")).toBe(true);
        expect(element.querySelector(".button-icon-memo, .button-icon-menu")).toBeNull();
        expect(get(memoPanelOpen)).toBe(false);
    });
});

describe("chat message interactions", () => {
    it("recovers a paragraph draft when its reply unlocks", async () => {
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
                observe() {
                    this.callback([{ isIntersecting: true }]);
                }
                disconnect() {}
            },
        );
        settings.ui.enableBlockPartialEdit = true;
        setMessageText(ref, "message", "Opening\n\nEnding");
        const { element, instance } = renderChat("Opening\n\nEnding");
        await settle(10);
        await instance.whenRendered();
        vi.spyOn(document, "elementFromPoint").mockImplementation(() => element.querySelector(".chattext p"));
        const field = () => document.querySelector<HTMLTextAreaElement>(".partial-edit-textarea");
        const open = async () => {
            document.dispatchEvent(new MouseEvent("mousemove", { clientX: 5, clientY: 5 }));
            await settle(32);
            click(document.body, ".partial-edit-btn-edit");
            await settle();
            expect(field()).not.toBeNull();
            return field()!;
        };
        const area = await open();
        area.value = "My opening";
        area.dispatchEvent(new Event("input", { bubbles: true }));
        noteRemoteStreaming([
            {
                characterId: ref.chaId,
                id: ref.chatId,
                streaming: [{ messageId: "message", generationId: "reply", seq: 0 }],
            },
        ]);
        try {
            await settle();
            expect(field()).toBeNull();
            expect(findChat(ref)?.message[0].data).toBe("Opening\n\nEnding");
        } finally {
            noteRemoteStreaming([{ characterId: ref.chaId, id: ref.chatId, streaming: [] }]);
            await settle();
        }
        expect((await open()).value).toBe("My opening");
        const parse = vi.spyOn(parser, "risuChatParserForDisplay");
        click(document.body, ".partial-edit-modal .partial-edit-save-btn");
        await instance.whenRendered();
        expect(element.querySelector(".chattext")?.textContent).toContain("My opening");
        expect(parse).toHaveBeenCalledOnce();
        expect(findChat(ref)?.message[0].data).toBe("My opening\n\nEnding");
    });

    const memory: MemoryReceipt = { state: "recorded", pages: [], refused: [], unverified: [], warnings: [] };

    it("hides the model button for a receipt-only generation info and keeps it for a model", async () => {
        updateCharacter(ref.chaId, { supaMemory: true });
        setChatMeta(ref, { memoryMode: "structuredMemory" });
        settings.ui.requestInfoInsideChat = true;
        patchMessage(ref, "message", { generationInfo: { memory } });
        const { element: transcript, instance } = renderChats();
        await settle(10);
        await instance.whenRendered();
        const element = transcript.querySelector('[data-chat-id="message"]')!;
        const buttonLabels = () => [...element.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(element.querySelector("[data-memory-receipt]")?.textContent).toContain("Recorded");
        expect(buttonLabels()).not.toContain("Unknown");
        expect(buttonLabels()).not.toContain("GPT-4o");

        patchMessage(ref, "message", { generationInfo: { memory, model: "gpt4o" } });
        flushSync();
        await instance.whenRendered();
        expect(buttonLabels()).toContain("GPT-4o");
    });

    it.each(["mobilechat", "cardboard"])("shows a receipt-only footer in the %s theme", async (theme) => {
        updateCharacter(ref.chaId, { supaMemory: true });
        setChatMeta(ref, { memoryMode: "structuredMemory", autoTranslate: true });
        settings.ui.requestInfoInsideChat = true;
        settings.memoryTranslateMedia.translatorType = "llm";
        settings.memoryTranslateMedia.translator = "ko";
        settings.memoryTranslateMedia.llmTranslationTarget = "message";
        patchMessage(ref, "message", { generationInfo: { memory, model: "gpt4o" } });
        setMessageTranslation(ref, "message", {
            text: "Stored translation",
            sourceHash: translationSourceHash(markup),
            targetLanguage: "ko",
            translatedAt: 1,
        });
        const { element: transcript, instance } = renderChats();
        await settle(10);
        await instance.whenRendered();
        const element = transcript.querySelector('[data-chat-id="message"]')!;
        const buttonLabels = () => [...element.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(buttonLabels()).toContain("GPT-4o");
        expect(buttonLabels()).toContain(language.retranslate);
        expect(buttonLabels()).toContain(language.editTranslation);

        settings.ui.theme = theme;
        flushSync();
        await settle(10);
        await instance.whenRendered();
        const receipts = element.querySelectorAll("[data-memory-receipt]");
        expect(receipts).toHaveLength(1);
        expect(receipts[0].textContent).toContain("Recorded");
        expect(
            element.querySelector(".chattext")!.compareDocumentPosition(receipts[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(buttonLabels()).not.toContain("GPT-4o");
        expect(buttonLabels()).not.toContain("Unknown");
        expect(buttonLabels()).not.toContain(language.retranslate);
        expect(buttonLabels()).not.toContain(language.editTranslation);
    });

    it("shows memory receipts only when Structured Memory is selected for the live assistant row", async () => {
        updateCharacter(ref.chaId, { supaMemory: true });
        setChatMeta(ref, { memoryMode: "structuredMemory" });
        const { element, instance } = renderChat();
        await settle(10);
        await instance.whenRendered();
        expect(element.querySelectorAll("[data-memory-receipt]")).toHaveLength(1);

        setChatMeta(ref, { memoryMode: "hypaV3" });
        flushSync();
        expect(element.querySelector("[data-memory-receipt]"), "hypaV3").toBeNull();

        setChatMeta(ref, {}, ["memoryMode"]);
        flushSync();
        expect(element.querySelector("[data-memory-receipt]"), "unset").toBeNull();
    });

    it("switches from a folded chat with no stale fold index and opens the next chat's full window", async () => {
        appendMessage(ref, { chatId: "a-last", role: "char", data: "A last" });
        const next = createChat(ref.chaId, {
            ...findChat(ref)!,
            id: "next-chat",
            // Copied chats share message ids; leaking this fold at index 1 would hide b-last.
            message: ["b-first", "message", "b-last"].map((id) => ({ chatId: id, role: "char", data: id })),
        });
        const { element, props, instance } = renderChats();
        foldChatToMessage("message");
        flushSync();
        expect(chatFoldedStateMessageIndex.index).toBe(0);
        expect(element.querySelectorAll(".chat-message-container")).toHaveLength(1);

        selectChat(ref.chaId, next.id!);
        // No flush or await: opening the next transcript must never read the old fold.
        expect(chatFoldedStateMessageIndex.index).toBe(-1);
        props.messages = next.message;
        const observer = new MutationObserver(() => {});
        observer.observe(element, { childList: true, subtree: true });
        flushSync();
        const inserted = observer
            .takeRecords()
            .flatMap((record) => [...record.addedNodes])
            .filter(
                (node): node is HTMLElement => node instanceof HTMLElement && node.matches(".chat-message-container"),
            );
        observer.disconnect();
        expect(inserted.map((row) => row.querySelector<HTMLElement>(".risu-chat")?.dataset.chatId).sort()).toEqual([
            "b-first",
            "b-last",
            "message",
        ]);
        await settle(10);
        await instance.whenRendered();
        expect(element.textContent).toContain("b-first");
        expect(element.textContent).toContain("b-last");
    });

    it("draws the configured memory limit only on the transcript's lastMemory row and explains the setting", async () => {
        appendMessage(ref, { chatId: "newer", role: "char", data: "Newer" });
        setChatMeta(ref, { lastMemory: "message" });
        settings.ui.showMemoryLimit = true;
        settings.ui.memoryLimitThickness = 3;
        const { element } = renderChats();
        const preview = renderChat().element;
        await settle(10);
        const row = (id: string) => element.querySelector<HTMLElement>(`.risu-chat[data-chat-id="${id}"]`)!;
        expect(row("message").style.borderTopWidth).toBe("3px");
        expect(row("newer").style.borderTopWidth).toBe("");
        expect(preview.querySelector<HTMLElement>(".risu-chat")!.style.borderTopWidth).toBe("");

        settings.ui.memoryLimitThickness = 7;
        setChatMeta(ref, { lastMemory: "newer" });
        flushSync();
        expect(row("message").style.borderTopWidth).toBe("");
        expect(row("newer").style.borderTopWidth).toBe("7px");
        settings.ui.showMemoryLimit = false;
        flushSync();
        expect(row("message").style.borderTopWidth).toBe("");
        expect(row("newer").style.borderTopWidth).toBe("");
        const helpKey = displaySettingsItems.find((item) => item.id === "display.showMemoryLimit")?.helpKey;
        expect(helpKey).toEqual(expect.any(String));
        expect(language.help[helpKey as keyof typeof language.help]?.trim()).toBeTruthy();
    });

    it("sends a mounted row's button, manual trigger, and form to its owning chat after selection changes", async () => {
        const nextChat = createChat(otherRef.chaId, { ...findChat(otherRef)!, id: "next-chat" });
        selectChat(otherRef.chaId, otherRef.chatId);
        selectCharacter(otherRef.chaId);
        const { element, instance } = renderChats();
        await settle(10);
        await instance.whenRendered();
        const row = element.querySelector(".chat-message-container");

        selectChat(otherRef.chaId, nextChat.id);
        flushSync();
        await settle(10);
        await instance.whenRendered();
        expect(element.querySelector(".chat-message-container")).toBe(row);
        const form = element.querySelector<HTMLFormElement>("form[risu-form]")!;
        form.querySelector<HTMLInputElement>("input")!.value = "my answer";
        click(element, "[risu-btn] b");
        click(element, "[risu-trigger] b");
        form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
        await settle();

        expect(runServerButton).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ chaId: ref.chaId }),
            "lua-action",
            ref,
        );
        expect(runServerManualTrigger).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ chaId: ref.chaId }),
            "manual-action",
            ref,
            expect.anything(),
        );
        expect(runServerJob).toHaveBeenCalledExactlyOnceWith(
            ref,
            expect.objectContaining({ command: { type: "form", key: "survey", values: { answer: "my answer" } } }),
        );
    });

    it("keeps typed input after a refused Lua button and reloads the row after a started button", async () => {
        const { element, instance } = renderChats();
        await settle(10);
        await instance.whenRendered();
        const input = element.querySelector<HTMLInputElement>('input[name="draft"]')!;
        input.value = "keep my typing";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        for (const outcome of ["refused", "followed", "unknown"] as const) {
            vi.mocked(runServerButton).mockResolvedValueOnce(outcome);
            click(element, "[risu-btn]");
            await settle(10);
            await instance.whenRendered();
            expect(element.querySelector<HTMLInputElement>('input[name="draft"]')?.value, outcome).toBe(
                "keep my typing",
            );
            expect(element.querySelector('input[name="draft"]'), outcome).toBe(input);
        }
        expect(runServerButton).toHaveBeenCalledTimes(3);

        vi.mocked(runServerButton).mockResolvedValueOnce("started");
        click(element, "[risu-btn]");
        await settle(10);
        await instance.whenRendered();
        expect(runServerButton).toHaveBeenCalledTimes(4);
        const replacement = element.querySelector<HTMLInputElement>('input[name="draft"]');
        expect(replacement).not.toBe(input);
        expect(replacement?.value).toBe("initial");
    });

    it("runs div buttons and span triggers without opening the click-to-edit message editor", async () => {
        settings.ui.clickToEdit = true;
        const { element, instance } = renderChat();
        await settle(10);
        await instance.whenRendered();
        click(element, "div[risu-btn] b");
        await settle();
        expect(runServerButton).toHaveBeenCalledTimes(1);
        expect(element.querySelector(".message-edit-area")).toBeNull();
        click(element, "span[risu-trigger] b");
        await settle();
        expect(runServerManualTrigger).toHaveBeenCalledTimes(1);
        expect(element.querySelector(".message-edit-area")).toBeNull();
    });

    it("asks about a tapped picture's server without opening the click-to-edit message editor", async () => {
        settings.ui.clickToEdit = true;
        updateCharacter(ref.chaId, { remoteMedia: { allowed: [], refused: ["a.example"] } });
        const { element, instance } = renderChat('<p>text</p><img src="https://a.example/a.png">');
        await settle(10);
        await instance.whenRendered();
        expect(mediaQuestion(ref.chaId)).toEqual([]);
        click(element, ".chattext img");
        await settle();
        expect(mediaQuestion(ref.chaId)).toEqual([{ server: "a.example", href: "https://a.example/a.png" }]);
        expect(element.querySelector(".message-edit-area")).toBeNull();
        click(element, ".chattext p");
        await settle();
        expect(element.querySelector(".message-edit-area")).not.toBeNull();
    });

    it("leaves the scroll position to a jump and marks appended replies unread while it owns scrolling", async () => {
        settings.ui.autoScrollToNewMessage = true;
        settings.ui.alwaysScrollToNewMessage = true;
        const { element, props, instance } = renderChats();
        await settle(10);
        await instance.whenRendered();
        // happy-dom has no layout: every row sits 50px from the top of the page and is 400px tall,
        // and the scroller starts at 100px.
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
            return this === element ? new DOMRect(0, 100, 300, 400) : new DOMRect(0, 50, 300, 400);
        });
        appendMessage(ref, { chatId: "before-jump", role: "char", data: "Before the jump" });
        flushSync();
        // The reversed scroller moves up by the 50px the new reply's top sits above it.
        expect(element.scrollTop).toBe(-50);

        props.suspendTrim = true;
        flushSync();
        element.scrollTop = -200;
        await settle(1000);
        expect(element.scrollTop).toBe(-200);

        appendMessage(ref, { chatId: "during-jump", role: "char", data: "During the jump" });
        flushSync();
        await settle(1000);
        expect(element.scrollTop).toBe(-200);
        expect(props.hasNewUnreadMessage).toBe(true);

        props.suspendTrim = false;
        flushSync();
        appendMessage(ref, { chatId: "after-jump", role: "char", data: "After the jump" });
        flushSync();
        expect(element.scrollTop).toBe(-250);
    });
});

describe("display transform recovery", () => {
    let requests: TransformRequest[];
    let respond: (body: TransformRequest) => Response | Promise<Response>;
    const success = (body: TransformRequest) =>
        Response.json({
            results: body.targets.map((target) => ({
                id: target.id,
                ok: true,
                text: `Rendered: ${target.source}`,
                emotions: [],
                key: target.id,
                cached: false,
            })),
        });
    const setVisible = (visible: boolean) => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        flushSync();
    };
    const generation = () => captureTransform(0)!.generation;

    beforeEach(() => {
        requests = [];
        respond = success;
        // Keep batching on its 16ms fallback so retry boundaries do not depend on frame alignment.
        vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(0);
        setVisible(true);
        window.dispatchEvent(new Event("online"));
        flushSync();
        seedChats([{ characterId: ref.chaId, id: ref.chatId, revision: "r1" }], []);
        vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
            expect(path).toBe("/api/transform");
            const body = JSON.parse(init!.body as string) as TransformRequest;
            requests.push(body);
            return respond(body);
        });
    });

    it("keeps a newer successful render and its cached result when another failed row retries", async () => {
        const source = 'Raw reply <input name="draft" value="initial">';
        appendMessage(ref, { chatId: "pending", role: "char", data: "Still failed" });
        const targets = (messageId: string) =>
            requests.flatMap((request) => request.targets).filter((target) => target.messageId === messageId);
        respond = () => Response.json({ error: "Unavailable" }, { status: 503 });
        const failed = renderChat(source);
        const pending = renderChat("Still failed", { messageId: "pending", idx: 1 });
        await settle(16);
        expect(targets("message")).toHaveLength(1);
        expect(targets("pending")).toHaveLength(1);
        expect(failed.element.querySelector(".chattext")!.textContent).not.toContain("Rendered:");

        rerenderMessage(ref, "message");
        await failed.remove();
        respond = success;
        const current = renderChat(source);
        await settle(16);
        expect(current.element.querySelector(".chattext")!.textContent).toContain("Rendered: Raw reply");
        expect(targets("message").map((target) => !!target.noCache)).toEqual([false, true]);
        const goodKey = targets("message")[1].id;
        const input = current.element.querySelector<HTMLInputElement>('input[name="draft"]')!;
        input.value = "keep my typing";

        // The other row still needs recovery, so this must exercise an actual retry round.
        await settle(5_000);
        await settle(16);
        expect(targets("pending").map((target) => !!target.noCache)).toEqual([false, true]);
        expect(pending.element.querySelector(".chattext")!.textContent).toContain("Rendered: Still failed");
        expect(targets("message").map((target) => !!target.noCache)).toEqual([false, true]);
        expect(current.element.querySelector('input[name="draft"]')).toBe(input);
        expect(input.value).toBe("keep my typing");

        // A later ordinary mount must still confirm the good result through the tab cache.
        await current.remove();
        respond = (body) =>
            Response.json({
                results: [],
                same: body.targets.map((target) => ({ id: target.id, key: target.knownKey })),
            });
        const remounted = renderChat(source);
        await settle(16);
        expect(targets("message")).toHaveLength(3);
        expect(targets("message")[2]).toMatchObject({ knownKey: goodKey });
        expect(targets("message")[2].noCache).toBeUndefined();
        expect(remounted.element.querySelector(".chattext")!.textContent).toContain("Rendered: Raw reply");
    });

    it("retries a failed target after a different target of the same row succeeds in the same generation", async () => {
        const targets = (source: string) =>
            requests.flatMap((request) => request.targets).filter((target) => target.source === source);
        respond = (body) =>
            Response.json({
                results: body.targets.map((target) => ({ id: target.id, ok: false, error: "Unavailable" })),
            });
        const failed = renderChat("Failed display");
        await settle(16);
        expect(failed.element.querySelector(".chattext")!.textContent).toContain("Failed display");
        expect(failed.element.querySelector(".chattext")!.textContent).not.toContain("Rendered:");

        // A later translation target belongs to this message, without a Re-render.
        respond = success;
        const sibling = serverProcessScript(
            { chaId: ref.chaId, type: "simple" },
            "Successful display",
            "editdisplay",
            0,
            {},
            captureTransform(0)!,
            "translation",
        );
        await settle(16);
        expect((await sibling).data).toBe("Rendered: Successful display");
        expect(targets("Failed display").map((target) => !!target.noCache)).toEqual([false]);
        expect(targets("Successful display").map((target) => !!target.noCache)).toEqual([false]);

        await settle(5_000);
        await settle(16);
        expect(targets("Failed display").map((target) => !!target.noCache)).toEqual([false, true]);
        expect(failed.element.querySelector(".chattext")!.textContent).toContain("Rendered: Failed display");
    });

    it("drops a failed source's retry once an edited source renders, and still retries the edit's failure", async () => {
        const unavailable = () => Response.json({ error: "Unavailable" }, { status: 503 });
        respond = unavailable;
        const old = renderChat("Old reply");
        await settle(16);
        expect(requests).toHaveLength(1);

        // An edit, or a saved edit from another tab, mounts the transcript row again with the new text.
        await old.remove();
        respond = success;
        const row = renderChat('New reply <input name="draft" value="initial">');
        await settle(16);
        expect(requests).toHaveLength(2);
        const input = row.element.querySelector<HTMLInputElement>('input[name="draft"]')!;
        input.value = "keep my typing";
        await settle(5_000);
        await settle(16);
        expect(requests).toHaveLength(2);
        expect(row.element.querySelector('input[name="draft"]')).toBe(input);
        expect(input.value).toBe("keep my typing");

        respond = unavailable;
        row.instance.updateRow({ message: "Third reply" });
        flushSync();
        await settle(16);
        expect(requests).toHaveLength(3);
        respond = success;
        await settle(5_000);
        await settle(16);
        expect(requests).toHaveLength(4);
        expect(row.element.querySelector(".chattext")!.textContent).toContain("Rendered: Third reply");
    });

    it("retries only failed mounted rows once per round with 5s doubling backoff capped at 60s", async () => {
        appendMessage(ref, { chatId: "unaffected", role: "char", data: "Untouched" });
        const unaffected = renderChat("Untouched", { idx: 1, messageId: "unaffected" });
        await settle(16);
        await settle();
        const unaffectedBody = unaffected.element.querySelector(".chattext")!.innerHTML;
        const initialGeneration = generation();
        const notice = vi.spyOn(diagnostics, "recordClientEvent");
        respond = async () => {
            throw new TypeError("No transform response");
        };
        const row = renderChat("Raw reply");
        await settle(16);
        await settle();
        expect(row.element.querySelector(".chattext")!.textContent).toContain("Raw reply");
        expect(row.element.querySelector(".chattext")!.textContent).not.toContain("Rendered:");
        expect(notice).toHaveBeenCalledExactlyOnceWith({ kind: "notice", notice: "transformFailed" });
        expect(requests).toHaveLength(2);

        const delays = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000];
        for (const [round, delay] of delays.entries()) {
            if (round === delays.length - 1) respond = success;
            await settle(delay - 1);
            expect(generation(), `before retry ${round + 1}`).toBe(initialGeneration + round);
            expect(requests).toHaveLength(2 + round);
            await settle(1);
            expect(generation(), `at retry ${round + 1}`).toBe(initialGeneration + round + 1);
            await settle(16);
            await settle();
            expect(requests).toHaveLength(3 + round);
            expect(requests.at(-1)!.targets).toEqual([expect.objectContaining({ messageId: "message" })]);
            expect(unaffected.element.querySelector(".chattext")!.innerHTML).toBe(unaffectedBody);
        }
        expect(row.element.querySelector(".chattext")!.textContent).toContain("Rendered: Raw reply");
        await settle(120_000);
        window.dispatchEvent(new Event("online"));
        await settle(16);
        expect(requests).toHaveLength(8);
        expect(generation()).toBe(initialGeneration + delays.length);
    });

    it.each([
        ["a source over the size limit", "x".repeat(512 * 1024 + 1), success],
        ["a 400", "Malformed reply", () => Response.json({ error: "Malformed" }, { status: 400 })],
        [
            "a target the server marks permanent",
            "Huge transcript reply",
            (body: TransformRequest) =>
                Response.json({
                    results: body.targets.map((target) => ({
                        id: target.id,
                        ok: false,
                        error: "Over the limit",
                        permanent: true,
                    })),
                }),
        ],
    ])("does not retry %s while the row stays mounted; a later mount renders it again", async (_, source, refuse) => {
        vi.mocked(alertToast).mockClear();
        respond = refuse;
        const row = renderChat(source);
        await settle(16);
        await settle();
        const sent = requests.length;
        const initialGeneration = generation();
        expect(row.element.querySelector(".chattext")!.textContent).not.toContain("Rendered:");
        expect(alertToast).toHaveBeenCalledOnce();

        await settle(5 * 60_000);
        expect(requests).toHaveLength(sent);
        expect(generation()).toBe(initialGeneration);
        expect(alertToast).toHaveBeenCalledOnce();

        await row.remove();
        renderChat(source);
        await settle(16);
        await settle();
        expect(alertToast).toHaveBeenCalledTimes(2);
    });

    it("splits a refused request of several targets at once and sends its rows apart", async () => {
        appendMessage(ref, { chatId: "second", role: "char", data: "Second reply" });
        // The sum is refused; each row alone fits.
        respond = (body) =>
            body.targets.length > 1
                ? Response.json({ error: "Request body too large" }, { status: 413 })
                : success(body);
        renderChat("First reply");
        renderChat("Second reply", { messageId: "second", idx: 1 });
        await settle(16);
        await settle();
        expect(requests.map((request) => request.targets.length)).toEqual([2, 1, 1]);
        expect(requests.slice(1).flatMap((request) => request.targets.map((target) => target.source))).toEqual(
            expect.arrayContaining(["First reply", "Second reply"]),
        );
        // Nothing is left for a retry round.
        await settle(5_000);
        await settle(16);
        await settle();
        expect(requests).toHaveLength(3);
    });

    it("ends an older generation's pending retry when the newer render fails permanently", async () => {
        respond = () => Response.json({ error: "Unavailable" }, { status: 503 });
        const row = renderChat("Raw reply");
        await settle(16);
        await settle();
        rerenderMessage(ref, "message");
        await row.remove();
        respond = () => Response.json({ error: "Malformed" }, { status: 400 });
        renderChat("Raw reply");
        await settle(16);
        await settle();
        const sent = requests.length;
        await settle(5 * 60_000);
        expect(requests).toHaveLength(sent);
    });

    it("does not retry stale display failures, editprocess failures, or failures without a captured message id", async () => {
        const row = renderChat("Current reply");
        await settle(16);
        await settle();
        let rejectOld!: (error: Error) => void;
        respond = () =>
            new Promise<Response>((_resolve, reject) => {
                rejectOld = reject;
            });
        const old = serverProcessScript(
            { chaId: ref.chaId },
            "Old reply",
            "editdisplay",
            0,
            {},
            captureTransform(0)!,
            "message",
        );
        await settle(16);
        rerenderMessage(ref, "message");
        const currentGeneration = generation();
        rejectOld(new TypeError("No old transform response"));
        await old;
        respond = async () => {
            throw new TypeError("No transform response");
        };
        const process = serverProcessScript(
            { chaId: ref.chaId },
            "Process text",
            "editprocess",
            0,
            {},
            captureTransform(0)!,
            "message",
        );
        const anonymous = serverProcessScript(
            { chaId: ref.chaId },
            "Greeting",
            "editdisplay",
            -1,
            {},
            captureTransform(-1)!,
            "text",
        );
        await settle(16);
        await Promise.all([process, anonymous]);
        expect(requests).toHaveLength(4);
        respond = success;
        await settle(60_000);
        window.dispatchEvent(new Event("online"));
        await settle(16);
        expect(requests).toHaveLength(4);
        expect(generation()).toBe(currentGeneration);
        expect(row.element.querySelector(".chattext")!.textContent).toContain("Rendered: Current reply");
    });

    it.each(["visible again", "online"])("retries pending rows immediately when the page is %s", async (recovery) => {
        respond = async () => {
            throw new TypeError("No transform response");
        };
        const row = renderChat("Interrupted reply");
        await settle(16);
        await settle();
        const initialGeneration = generation();
        expect(requests).toHaveLength(1);
        respond = success;
        if (recovery === "visible again") {
            setVisible(false);
            await settle(120_000);
            expect(requests).toHaveLength(1);
            expect(generation()).toBe(initialGeneration);
            setVisible(true);
        } else {
            window.dispatchEvent(new Event("online"));
            flushSync();
        }
        // The row starts a new render now; only the transform batch waits for its 16ms dispatch.
        expect(generation()).toBe(initialGeneration + 1);
        await settle(16);
        await settle();
        expect(requests).toHaveLength(2);
        expect(row.element.querySelector(".chattext")!.textContent).toContain("Rendered: Interrupted reply");
        await settle(60_000);
        expect(requests).toHaveLength(2);
    });
});

describe("bookmark list interactions", () => {
    beforeAll(() => StoreBackedServer.preload());

    it.each([
        { action: "adding", held: ["old"], elsewhere: ["old", "new"], expected: ["old", "new", "message"] },
        { action: "removing", held: ["message", "old"], elsewhere: ["message", "new"], expected: ["new"] },
    ])("keeps the bookmarks and names another tab changed when $action one", async (row) => {
        settings.ui.enableBookmark = true;
        const server = await StoreBackedServer.create();
        onTestFinished(() => server.close());
        const names = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, `Name of ${id}`]));
        for (const { chaId, chatId } of [ref, otherRef]) {
            const chat = JSON.parse(JSON.stringify(findChat({ chaId, chatId })));
            Object.assign(chat, { bookmarks: row.held, bookmarkNames: names(row.held) });
            // The other tests of this file leave unsaved work behind.
            chatStore.forgetCharacter(chaId);
            server.set("characters", chaId, { chaId, name: chaId });
            server.chatBatch([{ characterId: chaId, chatId, baseRevision: null, ops: [{ op: "create", chat }] }]);
        }
        const read = server.store.readKinds([], { chats: true });
        seedChats(read.chats!, read.chatOrders!);
        chatStore.assembleChats(characterList(), read.chats!, read.chatOrders!);
        const stored = () => server.chat(ref.chaId, ref.chatId)!;
        // Another tab changes the list. This one has not received it.
        server.chatBatch([
            {
                characterId: ref.chaId,
                chatId: ref.chatId,
                baseRevision: stored().revision,
                ops: [{ op: "meta", set: { bookmarks: row.elsewhere, bookmarkNames: names(row.elsewhere) } }],
            },
        ]);

        if (row.action === "adding") vi.mocked(alertInput).mockResolvedValueOnce("Name of message");
        else vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        answerTransforms();
        const { element } = renderChat();
        await settle(16);
        click(element, ".button-icon-menu");
        await settle();
        const menu = target();
        mounted.push(mount(PopupList, { target: menu }));
        await settle();
        click(menu, ".button-icon-bookmark");
        await settle(1);
        const { take, applyAndAck } = createChatSaveCycle(chatStore, server.store);
        applyAndAck(take());
        expect(stored().data.bookmarks).toEqual(row.expected);
        expect(stored().data.bookmarkNames).toEqual(names(row.expected));
    });

    it.each([
        { action: "another bookmark is added", removed: false },
        { action: "the target message is removed", removed: true },
    ])("keeps live bookmarks if $action while naming a bookmark", async ({ removed }) => {
        settings.ui.enableBookmark = true;
        appendMessage(ref, { role: "char", chatId: "another", data: "Another message" });
        let answer!: (name: string) => void;
        vi.mocked(alertInput).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        const { element } = renderChat();
        click(element, ".button-icon-menu");
        await settle();
        const menu = target();
        mounted.push(mount(PopupList, { target: menu }));
        await settle();
        click(menu, ".button-icon-bookmark");
        await settle(1);
        expect(alertInput).toHaveBeenCalledWith(language.bookmarkAskNameOrDefault, [], "");

        setChatMeta(ref, { bookmarks: ["another"], bookmarkNames: { another: "Added elsewhere" } });
        if (removed) removeMessages(ref, ["message"]);
        answer("My bookmark");
        await settle();

        expect(findChat(ref)).toMatchObject({
            bookmarks: removed ? ["another"] : ["another", "message"],
            bookmarkNames: removed
                ? { another: "Added elsewhere" }
                : { another: "Added elsewhere", message: "My bookmark" },
        });
    });

    it.each([
        { answer: false, bookmarks: ["message", "another"], names: { message: "Dock", another: "Gate" } },
        { answer: true, bookmarks: ["another"], names: { another: "Gate" } },
    ])("asks before the message menu removes a named bookmark (answer: $answer)", async (row) => {
        settings.ui.enableBookmark = true;
        setChatMeta(ref, { bookmarks: ["message"], bookmarkNames: { message: "Dock" } });
        let answer!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        const { element } = renderChat();
        click(element, ".button-icon-menu");
        await settle();
        const menu = target();
        mounted.push(mount(PopupList, { target: menu }));
        await settle();
        const label = menu.querySelector(".button-icon-bookmark")!.textContent!.trim();
        click(menu, ".button-icon-bookmark");
        await settle(1);
        expect(findChat(ref)).toMatchObject({ bookmarks: ["message"], bookmarkNames: { message: "Dock" } });
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Dock"));
        expect(label).toBe(language.bookmarkRemove);

        // A bookmark added elsewhere while the question is open stays.
        setChatMeta(ref, { bookmarks: ["message", "another"], bookmarkNames: { message: "Dock", another: "Gate" } });
        answer(row.answer);
        await settle();
        expect(findChat(ref)?.bookmarks).toEqual(row.bookmarks);
        expect(findChat(ref)?.bookmarkNames).toEqual(row.names);
    });

    it("removes a bookmark without a name from the message menu at once", async () => {
        settings.ui.enableBookmark = true;
        setChatMeta(ref, { bookmarks: ["message"] });
        const { element } = renderChat();
        click(element, ".button-icon-menu");
        await settle();
        const menu = target();
        mounted.push(mount(PopupList, { target: menu }));
        await settle();
        click(menu, ".button-icon-bookmark");
        await settle(1);
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(findChat(ref)?.bookmarks).toEqual([]);
    });

    it("recovers an expanded draft when the bookmark preview reopens", async () => {
        settings.ui.disableAutoPopupMessageEditor = true;
        vi.spyOn(popupEditorMode, "readPopupEditorMonaco").mockReturnValue(false);
        setMessageText(ref, "message", "Bookmarked reply");
        setChatMeta(ref, { bookmarks: ["message"] });
        const element = renderBookmarks();
        const list = mounted.at(-1)!;
        click(element, `button[title="${language.expandAll}"]`);
        await settle(10);
        click(element, ".button-icon-edit");
        await settle();
        click(element, `button[aria-label="${language.hotkeyDesc.popupEditor}"]`);
        const popupTarget = target();
        mounted.push(mount(PopupEditor, { target: popupTarget }));
        flushSync();
        const field = popupTarget.querySelector("textarea")!;
        field.value = "My bookmark draft";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(popUpEditorStore.value).toBe("My bookmark draft");

        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await settle();
        expect(popUpEditorStore.open).toBe(false);
        expect(get(bookmarkListOpen)).toBe(true);

        element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        expect(get(bookmarkListOpen)).toBe(false);
        await unmount(list);
        mounted.splice(mounted.indexOf(list), 1);

        const reopened = renderBookmarks();
        click(reopened, `button[title="${language.expandAll}"]`);
        await settle();
        if (!reopened.querySelector(".message-edit-area")) click(reopened, ".button-icon-edit");
        expect(reopened.querySelector<HTMLTextAreaElement>(".message-edit-area")?.value).toBe("My bookmark draft");
        expect(findChat(ref)?.message[0].data).toBe("Bookmarked reply");
    });

    it("keeps bookmarks open on Escape under an alert, picker, binding dialog, or checkpoints dialog", () => {
        const element = renderBookmarks();
        const escape = () => {
            element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            flushSync();
        };
        const layers: [string, (open: boolean) => unknown][] = [
            ["alert", (open) => vi.mocked(doingAlert).mockReturnValue(open)],
            ["prompt preset picker", (open) => openPresetList.set(open)],
            ["model preset picker", (open) => openModelPresetList.set(open)],
            ["persona picker", (open) => openPersonaList.set(open)],
            ["chat binding dialog", (open) => chatBindingDialog.set(open ? ref : null)],
            ["checkpoints dialog", (open) => chatCheckpointsDialog.set(open ? ref : null)],
        ];
        for (const [name, layer] of layers) {
            layer(true);
            escape();
            expect(get(bookmarkListOpen), name).toBe(true);
            layer(false);
        }
        escape();
        expect(get(bookmarkListOpen)).toBe(false);
    });

    it("shows streaming bookmark chunks without auto-translating until the stream ends", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        settings.memoryTranslateMedia.translator = "ko";
        settings.memoryTranslateMedia.llmTranslationTarget = "message";
        settings.memoryTranslateMedia.autoTranslateCachedOnly = false;
        setChatMeta(ref, { bookmarks: ["message"], autoTranslate: true });
        const chunk = (text: string) => {
            setMessageText(ref, "message", text);
            setMessageTranslation(ref, "message", {
                text: "Stored translation",
                sourceHash: translationSourceHash(text),
                targetLanguage: "ko",
                translatedAt: 1,
            });
        };
        chunk("First chunk");
        // Isolate the display signal so the fixture can update each chunk's stored translation.
        let streaming = $state(true);
        const chat = await import("src/ts/storage/chatStore.svelte");
        vi.spyOn(chat, "isStreamingMessage").mockImplementation(
            (target, id) =>
                streaming && target?.chaId === ref.chaId && target.chatId === ref.chatId && id === "message",
        );
        const element = renderBookmarks();
        click(element, `button[title="${language.expandAll}"]`);
        await settle(1000);
        expect(element.querySelector(".chattext")?.textContent).toContain("First chunk");
        expect(translateHTML).not.toHaveBeenCalled();

        chunk("Final chunk");
        flushSync();
        await settle(1000);
        expect(element.querySelector(".chattext")?.textContent).toContain("Final chunk");
        expect(translateHTML).not.toHaveBeenCalled();

        streaming = false;
        flushSync();
        await settle(1000);
        expect(translateHTML).toHaveBeenCalledOnce();
        expect(element.querySelector(".chattext")?.textContent).toContain("Translated:");
    });

    it("skips message body reads when no bookmarks exist and ignores unbookmarked stream updates", () => {
        appendMessage(ref, { role: "char", chatId: "second", data: "Second body" });
        appendMessage(ref, { role: "char", chatId: "third", data: "Third body" });
        const liveMessages = findChat(ref)!.message as unknown as unknown[];

        const bodyReads = new Map<string, number>();
        for (let i = 0; i < liveMessages.length; i++) {
            const entry = liveMessages[i] as { role: "user" | "char"; chatId: string; data: string };
            bodyReads.set(entry.chatId, 0);
            liveMessages[i] = new TrackedBookmarkMessage(entry.role, entry.chatId, entry.data, (chatId) => {
                bodyReads.set(chatId, (bodyReads.get(chatId) ?? 0) + 1);
            });
        }

        // Zero bookmarks: mounting BookmarkList reads zero message bodies.
        const element = renderBookmarks();
        expect(element.textContent).toContain(language.noBookmarks);
        expect([...bodyReads.values()]).toEqual([0, 0, 0]);

        // Bookmarking specific messages in reverse order reads only bookmarked bodies and preserves
        // the first occurrence of each known id, even with a repeated id in an imported list.
        setChatMeta(ref, { bookmarks: ["missing-id", "third", "message", "third"] });
        flushSync();
        expect(bodyReads.get("second")).toBe(0);
        expect(bodyReads.get("third")).toBeGreaterThan(0);
        expect(bodyReads.get("message")).toBeGreaterThan(0);

        const rowLabels = [...element.querySelectorAll("div.grow.line-clamp-2")].map((node) =>
            node.textContent?.trim(),
        );
        expect(rowLabels).toEqual([expect.stringMatching(/^#0/), "#2Third body"]);

        // Streaming updates to an unbookmarked message do not trigger BookmarkList reads or rebuild bookmarked rows.
        const readsBeforeUnbookmarkedStream = new Map(bodyReads);
        setMessageText(ref, "second", "Streaming unbookmarked chunk");
        const readsAfterStoreWrite = new Map(bodyReads);
        flushSync();
        expect(bodyReads.get("second")).toBe(readsAfterStoreWrite.get("second"));
        expect(bodyReads.get("third")).toBe(readsBeforeUnbookmarkedStream.get("third"));
        expect(bodyReads.get("message")).toBe(readsBeforeUnbookmarkedStream.get("message"));

        // Streaming updates to a bookmarked message still update live.
        setMessageText(ref, "third", "Updated bookmarked chunk");
        flushSync();
        expect(element.querySelectorAll("div.grow.line-clamp-2")[1]?.textContent?.trim()).toBe(
            "#2Updated bookmarked chunk",
        );

        // Switching to added order puts the first-bookmarked message ("third") back at the top.
        click(element, `button[title="${language.sortByAddedOrder}"]`);
        flushSync();
        expect(element.querySelector("div.grow.line-clamp-2")?.textContent?.trim()).toBe("#2Updated bookmarked chunk");

        // The bookmark targets its message by id in the selected chat.
        click(element, `button[title="${language.goToChat}"]`);
        const jump = pendingMessageJump();
        expect(jump).toMatchObject({ ref, messageId: "third", state: "pending" });
        cancelMessageJump(jump!.token);
    });
});

describe("actions from a historical message window", () => {
    beforeEach(() => {
        vi.mocked(alertSelect).mockReset();
        vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(0);
        answerTransforms();
    });

    async function windowedChat(bookmarks: string[] = [], startIndex = 1, limit = 1) {
        const chat = await import("src/ts/storage/chatStore.svelte");
        const client = await import("src/ts/storage/resourceClient");
        const reply = (chatId: string) => ({
            role: "char" as const,
            chatId,
            data: "second reply",
            selected: 1,
            candidates: [
                { id: "first", data: "first reply" },
                { id: "second", data: "second reply" },
            ],
        });
        const full = {
            ...JSON.parse(JSON.stringify(findChat(ref))),
            bookmarks,
            message: [
                { role: "user", chatId: "before", data: "Before" },
                reply("message"),
                { role: "user", chatId: "after", data: "After" },
                reply("tail"),
            ],
        };
        chat.forgetCharacter(ref.chaId);
        chat.assembleChats(
            characterList(),
            [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: "11111111-2222-4333-8444-555555555555:1:1",
                    data: full,
                    trashedAt: null,
                },
            ],
            [{ characterId: ref.chaId, revision: "o1", ids: [ref.chatId] }],
        );
        selectChat(ref.chaId, ref.chatId);
        seedChats(
            [{ characterId: ref.chaId, id: ref.chatId, revision: "11111111-2222-4333-8444-555555555555:1:1" }],
            [],
        );
        const revision = "11111111-2222-4333-8444-555555555555:1:2";
        const page = (startIndex: number, limit: number): ResourceReadRefsResult => ({
            epoch: "epoch",
            items: [],
            chatWindows: [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision,
                    data: { ...full, message: full.message.slice(startIndex, startIndex + limit) },
                    trashedAt: null,
                    totalMessages: 4,
                    startIndex,
                    hasOlder: startIndex > 0,
                    hasNewer: startIndex + limit < full.message.length,
                    omittedMeta: ["memos", "oocLog"],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        });
        const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce(page(startIndex, limit));
        expect(await chat.loadChatWindow(ref, { startIndex, limit })).toBe(true);
        let resolve!: () => void;
        const gate = new Promise<void>((done) => {
            resolve = done;
        });
        read.mockImplementation(async (_refs, options) => {
            await gate;
            if (options?.chatRows)
                return {
                    epoch: "epoch",
                    items: [],
                    chatRows: [{ characterId: ref.chaId, id: ref.chatId, revision, rows: [] }],
                };
            return {
                epoch: "epoch",
                items: [],
                chats: [
                    {
                        characterId: ref.chaId,
                        id: ref.chatId,
                        revision,
                        data: full,
                        trashedAt: null,
                    },
                ],
            };
        });
        return { chat, resolve, read, page };
    }

    it("expands a bookmark and the full list during a local stream without replacing the window", async () => {
        const { chat, resolve, read } = await windowedChat(["message", "tail"]);
        const detached = "A bookmarked reply beyond this window: {{chatindex}}";
        read.mockResolvedValueOnce({
            epoch: "epoch",
            items: [],
            chatRows: [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: chat.heldChatRevision(ref)!,
                    rows: [{ id: "tail", after: "after", message: { chatId: "tail", role: "char", data: detached } }],
                },
            ],
        });
        expect(
            chat.applyServerGeneration(ref, {
                jobId: "bookmark-job",
                generationId: "bookmark-generation",
                messageId: "message",
                seq: 1,
                text: "Saved {{chatindex}}",
            }),
        ).toBe(true);
        const element = renderBookmarks();
        const list = mounted.pop()!;
        try {
            const button = '[role="button"]';
            click(element, button);
            await settle(10);
            expect(element.querySelector(".chattext")?.textContent).toContain("Saved 1");
            click(element, button);
            await settle();
            click(element, `button[title="${language.expandAll}"]`);
            await settle(1000);
            expect(element.querySelector(".chattext")?.textContent).toContain("Saved 1");
            expect(element.textContent).not.toContain("beyond this window: -1");
            expect(element.textContent).toContain(detached);
            expect(read).toHaveBeenCalledTimes(2);
            expect(read.mock.calls[1][1]?.chatRows?.[0].messageIds).toEqual(["tail"]);
        } finally {
            await unmount(list);
            chat.endServerJob("bookmark-job");
            resolve();
        }
    });

    it.each([0, 1])("removes a held suffix without fetching metadata or history from start %i", async (start) => {
        const { chat, resolve, read } = await windowedChat([], start, 4);
        const row = renderChat("After", { messageId: "after", idx: 2 - start });
        await settle(16);
        await row.instance.whenRendered();
        expect(chat.chatWindow(ref)).toMatchObject({ hasNewer: false, omittedMeta: ["memos", "oocLog"] });
        read.mockClear();
        resolve();
        row.element
            .querySelector(".button-icon-remove")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        await settle();
        expect(read).not.toHaveBeenCalled();
        expect(findChat(ref)?.message.map((m) => m.chatId)).toEqual(["before", "message"].slice(start));
    });

    it("keeps the preceding message visible when removing the entire held tail", async () => {
        const { chat, resolve, read, page } = await windowedChat([], 1, 4);
        const row = renderChat("second reply");
        await settle(16);
        await row.instance.whenRendered();
        read.mockClear();
        read.mockResolvedValueOnce(page(0, 1));
        resolve();
        row.element
            .querySelector(".button-icon-remove")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        await settle();
        expect(findChat(ref)?.message.map((m) => m.chatId)).toEqual(["before"]);
        expect(read).toHaveBeenCalledOnce();
        expect(read.mock.calls[0][1]?.chatWindows?.[0]).toMatchObject({ beforeIndex: 1, omitHeavyMeta: true });
        expect(chat.chatWindow(ref)?.omittedMeta).toEqual(["memos", "oocLog"]);
    });

    it.each(["shift", "dialog", "failed read"] as const)(
        "pins the historical chat until suffix removal settles (%s)",
        async (action) => {
            const { chat, resolve, read } = await windowedChat();
            settings.ui.askRemoval = false;
            settings.ui.instantRemove = true;
            let choose!: (value: string) => void;
            vi.mocked(alertSelect).mockImplementationOnce(
                () =>
                    new Promise((done) => {
                        choose = done;
                    }),
            );
            const row = renderChat("second reply");
            await settle(16);
            await row.instance.whenRendered();
            const failure = new Error("History unavailable");
            if (action === "failed read") read.mockRejectedValueOnce(failure);
            expect(chat.hasChatPin(ref)).toBe(false);
            row.element
                .querySelector(".button-icon-remove")!
                .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: action === "shift" }));
            expect(findChat(ref)?.message.map((m) => m.chatId)).toEqual(["message"]);
            expect(alertSelect).not.toHaveBeenCalled();
            expect(chat.hasChatPin(ref)).toBe(true);
            resolve();
            await settle();
            if (action === "dialog") {
                expect(alertSelect).toHaveBeenCalledTimes(1);
                expect(chat.hasChatPin(ref)).toBe(true);
                appendMessage(ref, { role: "char", chatId: "late", data: "Arrived while choosing" });
                choose("2");
                await settle();
            }
            expect(chat.hasChatPin(ref)).toBe(false);
            if (action === "failed read") {
                expect(alertError).toHaveBeenCalledWith(failure);
                expect(alertSelect).not.toHaveBeenCalled();
                expect(findChat(ref)?.message.map((m) => m.chatId)).toEqual(["message"]);
                expect(chat.chatHasUnackedWork(ref)).toBe(false);
            } else {
                expect(findChat(ref)?.message.map((m) => m.chatId)).toEqual(
                    action === "dialog" ? ["before", "late"] : ["before"],
                );
            }
        },
    );

    it("hides reroll and unreroll while newer messages are outside the window and restores them at the tail", async () => {
        const { chat, resolve } = await windowedChat();
        const { element, instance, props } = renderChats();
        await settle(16);
        await instance.whenRendered();
        expect(element.querySelector(".button-icon-reroll")).toBeNull();
        expect(element.querySelector(".button-icon-unreroll")).toBeNull();
        resolve();
        await chat.ensureFullChatLoaded(ref);
        props.messages = findChat(ref)!.message;
        flushSync();
        await settle(16);
        await instance.whenRendered();
        expect(element.querySelector('[data-chat-id="tail"] .button-icon-reroll')).not.toBeNull();
        expect(element.querySelector('[data-chat-id="tail"] .button-icon-unreroll')).not.toBeNull();
    });

    it("reads generationInfo and message from displayedChat rather than selectedChat when opening request info", async () => {
        settings.ui.requestInfoInsideChat = true;
        patchMessage(ref, "message", {
            generationInfo: { model: "selected-model", generationId: "gen-selected" },
        });
        createChat(ref.chaId, {
            id: "non-selected-chat",
            name: "Non-selected",
            note: "",
            localLore: [],
            message: [
                {
                    role: "char",
                    chatId: "other-row",
                    data: "Non-selected reply",
                    generationInfo: { model: "other-model", generationId: "gen-other" },
                },
            ],
        });
        const nonSelectedRef = { chaId: ref.chaId, chatId: "non-selected-chat" };
        // Keep `ref` selected while mounting a row bound to `nonSelectedRef`.
        selectChat(ref.chaId, ref.chatId);

        const rowElement = target();
        const instance = mount(Chat, {
            target: rowElement,
            props: {
                chatRef: nonSelectedRef,
                messageId: "other-row",
                message: "Non-selected reply",
                messageGenerationInfo: { model: "other-model", generationId: "gen-other" },
                idx: 0,
                role: "char",
                name: "Owner",
                character: createSimpleCharacter(characterList().find((c) => c.chaId === ref.chaId)),
                isLastMemory: false,
            },
        });
        mounted.push(instance);
        flushSync();
        await settle(16);

        vi.mocked(alertRequestData).mockClear();
        const infoButton = [...rowElement.querySelectorAll("button")].find((button) =>
            button.textContent?.toLowerCase().includes("other-model"),
        );
        expect(infoButton).toBeDefined();
        infoButton!.click();
        flushSync();

        expect(alertRequestData).toHaveBeenCalledOnce();
        expect(vi.mocked(alertRequestData).mock.calls[0]?.[0]).toMatchObject({
            genInfo: { model: "other-model", generationId: "gen-other" },
            message: { chatId: "other-row", data: "Non-selected reply" },
            chatRef: nonSelectedRef,
        });
    });
});
