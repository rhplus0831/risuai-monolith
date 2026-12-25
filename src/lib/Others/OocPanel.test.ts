// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Chat } from "../../../shared/database";
import type { OocExchange } from "../../../shared/ooc";
import { language } from "src/lang";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { closeServerDialog } from "src/ts/gui/serverDialog";
import { shownServerDialog } from "src/ts/gui/tests/shownServerDialog";
import type { OocSessionState, readOocSegments } from "src/ts/ooc/oocSession.svelte";
import { openOocPanel, closeOocPanel } from "src/ts/ooc/oocPanel.svelte";
import { mediaGate, waitForMedia } from "src/ts/parser/remoteMediaTrust.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { pageDraftJournal } from "src/ts/storage/draftJournal";
import { guardEditorDrafts } from "src/ts/storage/editorDraftGuard.svelte";
import { readPresetFieldOf, writePresetField } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { bookmarkListOpen } from "src/ts/stores.svelte";
import { mountDraftBox } from "src/ts/tests/draftBox";
import { typeWithPendingChange } from "../UI/tests/pendingChange";
import { reactiveProps } from "../UI/tests/reactiveProps.svelte";
import OocPanel from "./OocPanel.svelte";
import OocBookmarkLayers from "./tests/OocBookmarkLayers.svelte";

type Fixture = {
    chat: Partial<Chat>;
    segments: ReturnType<typeof readOocSegments>;
    session: OocSessionState;
    anchorExists: boolean | null;
    messagesAfter: number | null;
    generatingKeys: string[];
    definitionsText: string;
    windowOmitted: ("memos" | "oocLog")[] | null;
};

const mocks = vi.hoisted(() => ({
    fixture: null as Fixture | null,
    askOoc: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").askOoc>(),
    retryOoc: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").retryOoc>(),
    refreshOoc: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").refreshOoc>(),
    toggleOocAttachment: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").toggleOocAttachment>(),
    captureOocRemoval: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").captureOocRemoval>(),
    clearOocLog: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").clearOocLog>(),
    deleteOocExchange: vi.fn<typeof import("src/ts/ooc/oocSession.svelte").deleteOocExchange>(),
    pinChat: vi.fn<typeof import("src/ts/storage/chatStore.svelte").pinChat>(),
    chatWindow: vi.fn<typeof import("src/ts/storage/chatStore.svelte").chatWindow>(),
    ensureChatMetaLoaded: vi.fn<typeof import("src/ts/storage/chatStore.svelte").ensureChatMetaLoaded>(),
    setChatMeta: vi.fn<typeof import("src/ts/storage/chatStore.svelte").setChatMeta>(),
    mergeChatMeta: vi.fn<typeof import("src/ts/storage/chatStore.svelte").mergeChatMeta>(),
    alertConfirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    alertError: vi.fn<typeof import("src/ts/alert").alertError>(),
    doingAlert: vi.fn<typeof import("src/ts/alert").doingAlert>(() => false),
}));

vi.mock(
    "src/ts/ooc/oocSession.svelte",
    () =>
        ({
            askOoc: mocks.askOoc,
            retryOoc: mocks.retryOoc,
            refreshOoc: mocks.refreshOoc,
            toggleOocAttachment: mocks.toggleOocAttachment,
            stopOoc: vi.fn(),
            deleteOocExchange: mocks.deleteOocExchange,
            captureOocRemoval: mocks.captureOocRemoval,
            clearOocLog: mocks.clearOocLog,
            readOocState: () => mocks.fixture!.session,
            readOocSegments: () => mocks.fixture!.segments,
            oocAnchorKnowledge: () => ({ kind: "none" }),
            oocAnchorExists: () => mocks.fixture!.anchorExists,
            oocMessagesAfterAnchor: () => mocks.fixture!.messagesAfter,
        }) satisfies typeof import("src/ts/ooc/oocSession.svelte"),
);
vi.mock("src/ts/storage/chatStore.svelte", async () =>
    (await import("src/ts/storage/tests/chatStoreMock")).createChatStoreMock({
        currentChatRef: () => ({ chaId: "character", chatId: mocks.fixture!.chat.id! }),
        findChat: () => mocks.fixture!.chat,
        chatEntry: () => ({ id: "chat", promptPresetId: mocks.fixture!.chat.promptPresetId }),
        chatWindow: mocks.chatWindow,
        ensureChatMetaLoaded: mocks.ensureChatMetaLoaded,
        pinChat: mocks.pinChat,
        setChatMeta: mocks.setChatMeta,
        mergeChatMeta: mocks.mergeChatMeta,
    }),
);
vi.mock("src/ts/storage/resourceSync.svelte", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("resourceSync"),
);
vi.mock("src/ts/toggles/chatToggles.svelte", () => ({
    chatToggleDefinitions: () => mocks.fixture!.definitionsText,
}));
vi.mock("src/ts/process/chatStatus.svelte", () => ({
    chatStatusKey: (ref: { chaId: string; chatId: string }) => `${ref.chaId}\u0000${ref.chatId}`,
    generatingChatKeys: () => new Set(mocks.fixture!.generatingKeys),
}));
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: mocks.alertConfirm,
        alertError: mocks.alertError,
        doingAlert: mocks.doingAlert,
    }),
);
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/gui/colorscheme", async () => ({
    ColorSchemeTypeStore: (await import("svelte/store")).writable("dark"),
}));
vi.mock("src/ts/gui/dialogLayers", () => ({ dialogLayerZ: { panel: 50 }, topBindingLayer: () => null }));
vi.mock("src/ts/messageSearch.svelte", () => ({ messageSearchPanel: { open: false } }));
vi.mock("../ChatScreens/ChatBody.svelte", async () => ({
    default: (await import("./tests/OocChatBodyStub.svelte")).default,
}));
vi.mock("../ChatScreens/Chat.svelte", () => ({ default: vi.fn() }));

const ref = { chaId: "character", chatId: "chat" };
let fixture: Fixture;
let instance: ReturnType<typeof mount> | undefined;
const releases: (() => void)[] = [];

function installPanelDatabase(type: "character" | "group" = "character") {
    installFlatDatabase({
        botPresets: [
            { id: "tab-preset", name: "Tab preset", oocToggles: { wrong: "1" } },
            { id: "display-preset", name: "Display preset" },
            { id: "other-preset", name: "Other preset" },
        ],
        characters: [{ chaId: ref.chaId, type, name: "Mira" }],
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    installPanelDatabase();
    // Installing the first fixture can persist the default preset selection.
    localStorage.clear();
    mocks.setChatMeta.mockImplementation((_ref, set, unset = []) => {
        Object.assign(fixture.chat, set);
        for (const key of unset) delete fixture.chat[key as keyof Chat];
    });
    mocks.mergeChatMeta.mockImplementation((_ref, key, entries, removals = []) => {
        const map = { ...(fixture.chat as Record<string, Record<string, unknown>>)[key], ...entries };
        for (const id of removals) delete map[id];
        Object.assign(fixture.chat, { [key]: map });
    });
    mocks.askOoc.mockResolvedValue({ status: "done" });
    mocks.retryOoc.mockResolvedValue({ status: "done" });
    mocks.refreshOoc.mockResolvedValue({ status: "done" });
    mocks.toggleOocAttachment.mockReturnValue({ status: "done" });
    mocks.clearOocLog.mockResolvedValue({ status: "done" });
    mocks.deleteOocExchange.mockResolvedValue({ status: "done" });
    mocks.captureOocRemoval.mockImplementation((target) => ({
        ref: { ...target },
        owner: "owner-1",
        ids: ["earlier-answered", "earlier-unanswered"],
    }));
    mocks.pinChat.mockReturnValue(() => {});
    mocks.chatWindow.mockImplementation(() =>
        mocks.fixture?.windowOmitted
            ? {
                  startIndex: 0,
                  totalMessages: 10,
                  hasOlder: false,
                  hasNewer: false,
                  omittedMeta: mocks.fixture.windowOmitted,
                  memoCount: 0,
                  oocCount: 2,
              }
            : undefined,
    );
    mocks.ensureChatMetaLoaded.mockResolvedValue(undefined);
    mocks.alertConfirm.mockResolvedValue(false);
    const exchanges: OocExchange[] = [
        {
            id: "earlier-answered",
            segment: "earlier",
            anchorMessageId: "message-1",
            time: 1,
            question: "Why did Mira leave the city?",
            answer: "She was looking for her sister.",
        },
        {
            id: "earlier-unanswered",
            segment: "earlier",
            anchorMessageId: "message-1",
            time: 2,
            question: "Who gave her the map?",
        },
        {
            id: "current-answered",
            segment: "current",
            anchorMessageId: "message-8",
            time: 3,
            question: "Does she trust the guide?",
            answer: "She is still uncertain.",
        },
        {
            id: "current-unanswered",
            segment: "current",
            anchorMessageId: "message-8",
            time: 4,
            question: "What is she hiding?",
        },
    ];
    fixture = reactiveProps<Fixture>({
        chat: {
            id: "chat",
            promptPresetId: "display-preset",
            oocSegment: { id: "current", anchorMessageId: "message-8" },
            oocLog: Object.fromEntries(exchanges.map((exchange) => [exchange.id, exchange])),
        },
        segments: [
            { id: "earlier", current: false, exchanges: exchanges.slice(0, 2) },
            { id: "current", current: true, exchanges: exchanges.slice(2) },
        ],
        session: {
            busy: false,
            streamingExchangeId: null,
            streamingText: "",
            error: {
                kind: "requestFailed",
                exchangeId: "current-unanswered",
                message: "The model connection closed. Try this question again.",
            },
            picks: [],
        },
        anchorExists: true,
        messagesAfter: 12,
        generatingKeys: [],
        definitionsText: "",
        windowOmitted: null,
    });
    mocks.fixture = fixture;
    closeOocPanel();
});

afterEach(async () => {
    for (const release of releases.splice(0)) release();
    closeOocPanel();
    bookmarkListOpen.set(false);
    if (instance) await unmount(instance);
    instance = undefined;
    for (const { id } of [...editorDrafts.records]) discardEditorDraft(id);
    document.body.replaceChildren();
    localStorage.clear();
});

function render(component: Parameters<typeof mount>[0] = OocPanel) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    instance = mount(component, { target });
    openOocPanel();
    flushSync();
}

function element<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
    const found = root.querySelector<T>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
}

const segment = (id: string) => element(`[data-ooc-segment="${id}"]`);
const exchange = (id: string) => element(`[data-ooc-exchange="${id}"]`);

it("dismisses the bookmark list before OOC on Escape from the page body", () => {
    render(OocBookmarkLayers);
    bookmarkListOpen.set(true);
    flushSync();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    const bookmarks = () =>
        [...document.querySelectorAll("h2")].find((heading) => heading.textContent === language.bookmarks);
    const ooc = () => document.querySelector("[data-ooc-panel]");
    const escape = () => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        flushSync();
    };

    expect(bookmarks()).toBeDefined();
    expect(ooc()).not.toBeNull();
    escape();
    expect(bookmarks()).toBeUndefined();
    expect(ooc()).not.toBeNull();

    escape();
    expect(ooc()).toBeNull();
});

function expandEarlier() {
    element<HTMLButtonElement>("h3 button", segment("earlier")).click();
    flushSync();
}

function typeQuestion(text: string) {
    const input = element<HTMLTextAreaElement>("textarea");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

function expectBody(row: Element, text: string, role: "user" | "char") {
    const body = element("[data-chat-body]", row);
    expect(body.textContent).toBe(text);
    expect(body.getAttribute("data-msg-display")).toBe(text);
    expect(body.getAttribute("data-role")).toBe(role);
    expect(body.getAttribute("data-idx")).toBe("-1");
}

it.each([
    { label: "clears the submitted question", typedWhileWaiting: "", expected: "" },
    { label: "keeps replacement text", typedWhileWaiting: "A different question", expected: "A different question" },
])("$label when the submitted exchange already has an answer", async ({ typedWhileWaiting, expected }) => {
    let complete!: (result: Awaited<ReturnType<typeof mocks.askOoc>>) => void;
    const response = new Promise<Awaited<ReturnType<typeof mocks.askOoc>>>((resolve) => {
        complete = resolve;
    });
    mocks.askOoc.mockReturnValueOnce(response);
    render();
    typeQuestion("Which road did she take?");
    element<HTMLButtonElement>("[data-ooc-send]").click();
    expect(mocks.askOoc).toHaveBeenCalledExactlyOnceWith(ref, "Which road did she take?");
    if (typedWhileWaiting) typeQuestion(typedWhileWaiting);
    await tick();
    complete({
        status: "refused",
        error: { kind: "alreadyAnswered", exchangeId: "current-unanswered", message: "An answer already exists." },
    });
    await response;
    await tick();
    flushSync();
    expect(element<HTMLTextAreaElement>("textarea").value).toBe(expected);
});

it.each([
    {
        label: "keeps the question when the chat could not be read before it was stored",
        error: { kind: "previewFailed", message: "The chat could not be read." },
        expected: "Which road did she take?",
    },
    {
        label: "keeps the question when Stop came before it was stored",
        error: { kind: "stopped", message: "Stopped." },
        expected: "Which road did she take?",
    },
    {
        label: "clears the question when its answer failed after it was stored",
        error: { kind: "requestFailed", exchangeId: "current-unanswered", message: "The model connection closed." },
        expected: "",
    },
] as const)("$label", async ({ error, expected }) => {
    mocks.askOoc.mockResolvedValueOnce({ status: "failed", error });
    render();
    typeQuestion("Which road did she take?");
    element<HTMLButtonElement>("[data-ooc-send]").click();
    expect(mocks.askOoc).toHaveBeenCalledExactlyOnceWith(ref, "Which road did she take?");
    await mocks.askOoc.mock.results[0].value;
    await tick();
    flushSync();
    expect(element<HTMLTextAreaElement>("textarea").value).toBe(expected);
});

describe("closing the page over the question box", () => {
    /** Whether the browser asks before the page closes. */
    function watchClose() {
        const release = vi.fn();
        const hold = vi.fn(() => release);
        onTestFinished(guardEditorDrafts(hold));
        return () => {
            flushSync();
            return hold.mock.calls.length > release.mock.calls.length;
        };
    }

    it("asks while the box holds a question, also behind the closed panel, until the box is cleared", () => {
        const asks = watchClose();
        render();
        typeQuestion("  ");
        expect(asks()).toBe(false);
        typeQuestion("Which road did she take?");
        expect(asks()).toBe(true);
        closeOocPanel();
        expect(asks()).toBe(true);
        openOocPanel();
        flushSync();
        typeQuestion("");
        expect(asks()).toBe(false);
    });

    it("stores the question when the page is hidden, and asks no more", async () => {
        const store = vi.spyOn(pageDraftJournal(), "putEditorText").mockResolvedValue("written");
        onTestFinished(() => store.mockRestore());
        const asks = watchClose();
        render();
        typeQuestion("Which road did she take?");
        window.dispatchEvent(new Event("pagehide"));
        expect(store).toHaveBeenCalledExactlyOnceWith(
            expect.any(String),
            language.oocPanel.title,
            "Which road did she take?",
        );
        await store.mock.results[0].value;
        await tick();
        expect(asks()).toBe(false);
    });

    it("does not ask for a question the chat holds while its answer is on the way", async () => {
        let complete!: (result: Awaited<ReturnType<typeof mocks.askOoc>>) => void;
        const first = new Promise<Awaited<ReturnType<typeof mocks.askOoc>>>((resolve) => (complete = resolve));
        mocks.askOoc.mockReturnValueOnce(first).mockReturnValueOnce(new Promise(() => {}));
        const send = () => element<HTMLButtonElement>("[data-ooc-send]").click();
        const asks = watchClose();
        render();
        typeQuestion("Which road did she take?");
        send();
        expect(asks()).toBe(true);
        fixture.session.streamingExchangeId = "current-unanswered";
        expect(asks()).toBe(false);
        typeQuestion("Who gave her the map?");
        expect(asks()).toBe(true);
        // Another chat can be asked before the first answer ends.
        send();
        expect(asks()).toBe(false);
        complete({ status: "done" });
        await first;
        await tick();
        expect(asks()).toBe(false);
    });
});

it("opens the current segment and expands earlier exchanges in their supplied order", () => {
    render();
    expect(
        [...document.querySelectorAll("[data-ooc-segment]")].map((node) => node.getAttribute("data-ooc-segment")),
    ).toEqual(["earlier", "current"]);
    const heading = element<HTMLButtonElement>("h3 button", segment("earlier"));
    expect(heading.textContent).toMatch(/2 exchanges/);
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(segment("earlier").querySelectorAll("[data-ooc-exchange]")).toHaveLength(0);
    expect(segment("current").querySelectorAll("[data-ooc-exchange]")).toHaveLength(2);
    expectBody(element("[data-ooc-question]", exchange("current-answered")), "Does she trust the guide?", "user");
    expectBody(element("[data-ooc-answer]", exchange("current-answered")), "She is still uncertain.", "char");

    expandEarlier();
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    expect(
        [...segment("earlier").querySelectorAll("[data-ooc-exchange]")].map((node) =>
            node.getAttribute("data-ooc-exchange"),
        ),
    ).toEqual(["earlier-answered", "earlier-unanswered"]);
    expectBody(element("[data-ooc-question]", exchange("earlier-answered")), "Why did Mira leave the city?", "user");
    expectBody(element("[data-ooc-answer]", exchange("earlier-answered")), "She was looking for her sister.", "char");
});

it("opens media in its rows, and asks about their servers where the panel covers the chat", () => {
    render();
    const bodies = [...document.querySelectorAll<HTMLElement>("[data-chat-body]")];
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.every((body) => body.dataset.opensMedia === "true")).toBe(true);
    const question = () => document.querySelector(`[data-ooc-panel] [aria-label="${language.remoteMedia.askInChat}"]`);
    expect(question()).toBeNull();
    releases.push(waitForMedia(mediaGate(ref.chaId), new Map([["a.example", "https://a.example/a.png"]])));
    flushSync();
    question()!.querySelector("button")!.click();
    expect(shownServerDialog()?.textContent).toContain("a.example");
    closeServerDialog();
    expect(question()?.parentElement?.classList.contains("lg:hidden")).toBe(true);
});

it("keeps the box of unsaved editor drafts off the question box and its button", async () => {
    render();
    const box = await mountDraftBox({ "[data-ooc-panel] form": [640, 800] });
    expect(box()).toBe(160);
});

it("renders live text through ChatBody in the newest answer row", () => {
    render();
    fixture.session.busy = true;
    fixture.session.streamingExchangeId = "current-unanswered";
    fixture.session.streamingText = "She is protecting **her sister**";
    flushSync();
    const answer = element("[data-ooc-answer]", exchange("current-unanswered"));
    expectBody(answer, "She is protecting **her sister**", "char");
    expectBody(element("[data-ooc-answer]", exchange("current-answered")), "She is still uncertain.", "char");
    expect(exchange("current-unanswered").querySelector("[data-ooc-retry]")).toBeNull();

    fixture.session.streamingText = "She is protecting **her sister** from the guide.";
    flushSync();
    expectBody(answer, "She is protecting **her sister** from the guide.", "char");
});

it("shows the saved answer over lingering partial text once the exchange is idle", () => {
    render();
    fixture.session.busy = true;
    fixture.session.streamingExchangeId = "current-answered";
    fixture.session.streamingText = "A partial answer";
    flushSync();
    const answer = element("[data-ooc-answer]", exchange("current-answered"));
    expectBody(answer, "A partial answer", "char");

    fixture.session.busy = false;
    flushSync();

    expectBody(answer, "She is still uncertain.", "char");
});

it.each(["closing and reopening the panel", "switching chats"])(
    "collapses earlier exchanges but preserves the draft after %s",
    (change) => {
        render();
        expandEarlier();
        typeQuestion("An unfinished question");
        if (change === "closing and reopening the panel") {
            closeOocPanel();
            flushSync();
            openOocPanel();
        } else {
            fixture.chat.id = "other";
        }
        flushSync();
        expect(element("h3 button", segment("earlier")).getAttribute("aria-expanded")).toBe("false");
        expect(element<HTMLTextAreaElement>("textarea").value).toBe("An unfinished question");
    },
);

it("starts a restored segment collapsed and discards translation flags for removed exchanges", () => {
    render();
    expandEarlier();
    const earlier = fixture.segments[0];
    const restored = earlier.exchanges[0];
    const translate = () =>
        element<HTMLButtonElement>("[data-test-translate]", element("[data-ooc-question]", exchange(restored.id)));
    translate().click();
    flushSync();
    expect(translate().getAttribute("aria-pressed")).toBe("true");

    earlier.exchanges = earlier.exchanges.slice(1);
    flushSync();
    expect(document.querySelector(`[data-ooc-exchange="${restored.id}"]`)).toBeNull();
    earlier.exchanges = [restored, ...earlier.exchanges];
    flushSync();
    expect(translate().getAttribute("aria-pressed")).toBe("false");

    fixture.segments.shift();
    flushSync();
    expect(document.querySelector('[data-ooc-segment="earlier"]')).toBeNull();
    fixture.segments.unshift(earlier);
    flushSync();
    expect(element("h3 button", segment("earlier")).getAttribute("aria-expanded")).toBe("false");
});

it("offers attachments only for answered earlier exchanges and renders removable chips from picks", () => {
    render();
    expandEarlier();
    const attach = element<HTMLButtonElement>("[data-ooc-attach]", exchange("earlier-answered"));
    expect(document.querySelectorAll("[data-ooc-attach]")).toHaveLength(1);
    expect(exchange("earlier-unanswered").querySelector("[data-ooc-attach]")).toBeNull();
    expect(segment("current").querySelector("[data-ooc-attach]")).toBeNull();
    expect(attach.getAttribute("aria-pressed")).toBe("false");
    attach.click();
    flushSync();
    expect(mocks.toggleOocAttachment).toHaveBeenCalledExactlyOnceWith(ref, "earlier-answered");
    expect(document.querySelector("[data-ooc-chips]")).toBeNull();

    // The session owns picks; clicking alone must not fabricate a local attachment.
    fixture.session.picks = ["earlier-answered"];
    flushSync();
    const chip = element('[data-ooc-chip="earlier-answered"]');
    expect(document.querySelectorAll("[data-ooc-chip]")).toHaveLength(1);
    expect(chip.textContent?.trim()).toBe("Why did Mira leave the city?");
    expect(chip.compareDocumentPosition(element("textarea")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attach.getAttribute("aria-pressed")).toBe("true");
    element<HTMLButtonElement>("button", chip).click();
    expect(mocks.toggleOocAttachment).toHaveBeenCalledTimes(2);
    expect(mocks.toggleOocAttachment).toHaveBeenLastCalledWith(ref, "earlier-answered");

    fixture.session.picks = [];
    flushSync();
    expect(document.querySelector("[data-ooc-chips]")).toBeNull();
    expect(attach.getAttribute("aria-pressed")).toBe("false");
});

it("disables send with a visible reason during a local send or followed job and enables it afterward", () => {
    render();
    const send = element<HTMLButtonElement>("[data-ooc-send]");
    expect(send.disabled).toBe(true);
    typeQuestion("What will Mira do next?");
    expect(send.disabled).toBe(false);

    const release = beginLocalSend(ref)!;
    releases.push(release);
    flushSync();
    expect(send.disabled).toBe(true);
    expect(element("[data-ooc-busy-reason]").textContent).toMatch(/chat.*generat/i);
    send.click();
    expect(mocks.askOoc).not.toHaveBeenCalled();
    release();
    flushSync();
    expect(send.disabled).toBe(false);

    fixture.generatingKeys = ["character\u0000chat"];
    flushSync();
    expect(send.disabled).toBe(true);
    expect(element("[data-ooc-busy-reason]").textContent).toMatch(/chat.*generat/i);
    send.click();
    expect(mocks.askOoc).not.toHaveBeenCalled();

    fixture.generatingKeys = [];
    flushSync();
    expect(send.disabled).toBe(false);
    expect(document.querySelector("[data-ooc-busy-reason]")).toBeNull();
    send.click();
    expect(mocks.askOoc).toHaveBeenCalledExactlyOnceWith(ref, "What will Mira do next?");
});

it("shows the refresh count and replaces it with an anchor notice when the anchor is gone", () => {
    render();
    expect(element("[data-ooc-refresh-count]").textContent?.trim()).toBe("12 new messages since this segment began");
    expect(document.querySelector("[data-ooc-notice]")).toBeNull();
    element<HTMLButtonElement>("[data-ooc-refresh]").click();
    expect(mocks.refreshOoc).toHaveBeenCalledExactlyOnceWith(ref);

    fixture.anchorExists = false;
    flushSync();
    expect(document.querySelector("[data-ooc-refresh-count]")).toBeNull();
    const notice = element("[data-ooc-notice]");
    expect(notice.textContent).toMatch(/anchor.*gone/i);
    expect(notice.textContent).toMatch(/refresh/i);
});

it("shows an error and retry only for an unanswered exchange in the current segment", () => {
    render();
    expandEarlier();
    const earlier = exchange("earlier-unanswered");
    expect(element("[data-ooc-answer]", earlier).textContent).toMatch(/no answer/i);
    expect(earlier.textContent).not.toContain("The model connection closed.");
    expect(earlier.querySelector("[data-ooc-retry]")).toBeNull();
    expect(exchange("earlier-answered").querySelector("[data-ooc-retry]")).toBeNull();
    expect(exchange("current-answered").querySelector("[data-ooc-retry]")).toBeNull();
    const current = exchange("current-unanswered");
    expect(element("[data-ooc-answer]", current).textContent).toContain(
        "The model connection closed. Try this question again.",
    );
    expect(document.querySelectorAll("[data-ooc-retry]")).toHaveLength(1);
    element<HTMLButtonElement>("[data-ooc-retry]", current).click();
    expect(mocks.retryOoc).toHaveBeenCalledExactlyOnceWith(ref, "current-unanswered");
});

const displayScope = { presetId: "display-preset", modelPresetId: "tab-preset" };
const presetMap = () => readPresetFieldOf(displayScope, "oocToggles");
const settingsButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="OOC session settings"]');
const suggestion = () => document.querySelector("[data-ooc-toggle-suggestion]");

it.each([
    {
        description: "string entries only",
        source: { ooc: "0", keep: "saved", invalid: 1 },
        expected: { ooc: "0", keep: "saved" },
    },
    { description: "an empty map when absent", source: undefined, expected: {} },
])(
    "copies $description from the display preset, sends only the toggle that changes, and unsets the map when switched off",
    ({ source, expected }) => {
        writePresetField(displayScope, "oocToggles", source);
        fixture.definitionsText = "ooc=OOC mode";
        render();
        expect(document.querySelector("#ooc-toggle-settings")).toBeNull();
        settingsButton()!.click();
        flushSync();
        const popover = element("#ooc-toggle-settings");
        const own = element<HTMLInputElement>('input[type="checkbox"]', popover);
        expect(own.closest("label")!.textContent).toContain("Use this chat's own OOC toggles");
        expect(own.checked).toBe(false);
        expect(popover.querySelector("[data-ooc-toggle-editor]")).toBeNull();
        expect(mocks.setChatMeta).not.toHaveBeenCalled();

        own.click();
        flushSync();
        expect(mocks.setChatMeta).toHaveBeenCalledExactlyOnceWith(ref, { oocToggles: expected });
        expect(fixture.chat.oocToggles).toEqual(expected);
        expect(fixture.chat.oocToggles).not.toBe(presetMap());
        expect(own.checked).toBe(true);
        const choice = element<HTMLSelectElement>('[data-ooc-toggle="ooc"] select', popover);
        expect(choice.selectedOptions[0].textContent).toBe(source ? "Off" : "As in the chat");
        const choose = (option: number) => {
            choice.value = choice.options[option].value;
            choice.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        };
        // Another device can have changed the toggles this one does not name.
        choose(1);
        expect(mocks.mergeChatMeta).toHaveBeenCalledExactlyOnceWith(ref, "oocToggles", { ooc: "1" });
        choose(0);
        expect(mocks.mergeChatMeta).toHaveBeenLastCalledWith(ref, "oocToggles", {}, ["ooc"]);
        expect(choice.options[choice.selectedIndex].textContent).toBe("As in the chat");
        expect(mocks.setChatMeta).toHaveBeenCalledOnce();
        if (source) expect(presetMap()).toEqual(source);

        own.click();
        flushSync();
        expect(mocks.setChatMeta).toHaveBeenLastCalledWith(ref, {}, ["oocToggles"]);
        expect(Object.hasOwn(fixture.chat, "oocToggles")).toBe(false);
        expect(own.checked).toBe(false);
        expect(popover.querySelector("[data-ooc-toggle-editor]")).toBeNull();
    },
);

/** Opens the settings of a chat with these toggles of its own and answers the questions, each after `then`. */
async function untickOwnToggles(oocToggles: Record<string, string>, answers: boolean[], then = () => {}) {
    fixture.definitionsText =
        "mood=Mood=text\nscene=Scene=textarea\nage=Age=text\nstyle=Style=select=Brief,Long\nooc=OOC mode\n" +
        "notes=Notes=text\nmoreNotes=Notes=text";
    fixture.chat.oocToggles = oocToggles;
    if (!instance) render();
    if (!document.querySelector("#ooc-toggle-settings")) settingsButton()!.click();
    flushSync();
    mocks.alertConfirm.mockImplementation(async () => {
        mocks.doingAlert.mockReturnValue(true);
        then();
        await tick();
        mocks.doingAlert.mockReturnValue(false);
        return answers.shift()!;
    });
    const own = element<HTMLInputElement>('#ooc-toggle-settings input[type="checkbox"]');
    expect(own.checked).toBe(true);
    own.click();
    await vi.waitFor(() => expect(mocks.doingAlert()).toBe(false));
    await tick();
    flushSync();
    return own;
}

it("asks before the texts typed in the chat's own toggles go, names their toggles and changes nothing on No", async () => {
    const own = {
        mood: "calm",
        scene: "A long\nscene",
        age: "17",
        style: "1",
        ooc: "1",
        retired: "1",
        oldNotes: "saved",
    };
    writePresetField(displayScope, "oocToggles", { mood: "calm", scene: "Another scene" });
    const release = vi.fn();
    mocks.pinChat.mockReturnValue(release);
    let pinned = false;
    const box = await untickOwnToggles({ ...own }, [false], () => {
        pinned = mocks.pinChat.mock.calls.length === 1 && release.mock.calls.length === 0;
        // The press on No lands outside the settings.
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(
        language.oocToggles.ownOffConfirm(["Scene", "Age", "oldNotes"]),
    );
    expect(pinned).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(box.isConnected && box.checked).toBe(true);
    expect(fixture.chat.oocToggles).toEqual(own);
    expect(mocks.setChatMeta).not.toHaveBeenCalled();

    expect((await untickOwnToggles({ ...own }, [true])).checked).toBe(false);
    expect(mocks.setChatMeta).toHaveBeenCalledExactlyOnceWith(ref, {}, ["oocToggles"]);
    expect(Object.hasOwn(fixture.chat, "oocToggles")).toBe(false);
});

it.each([true, false])(
    "asks again about texts that another device adds during the question (then answered: %s)",
    async (deleteThem) => {
        // Scene was named already, Style is a choice, and the second Notes is a toggle of its own.
        const later = { scene: "Longer", notes: "mine", age: "17", style: "1", moreNotes: "theirs" };
        const box = await untickOwnToggles({ scene: "Long", notes: "mine" }, [true, deleteThem], () => {
            fixture.chat.oocToggles = { ...later };
            fixture.definitionsText = "";
        });
        const questions = [
            ["Scene", "Notes"],
            ["Age", "Notes"],
        ].map((names) => [language.oocToggles.ownOffConfirm(names)]);
        expect(mocks.alertConfirm.mock.calls).toEqual(questions);
        expect(box.checked).toBe(!deleteThem);
        expect(fixture.chat.oocToggles).toEqual(deleteThem ? undefined : later);
        expect(mocks.setChatMeta).toHaveBeenCalledTimes(deleteThem ? 1 : 0);
    },
);

it.each([
    ["only choices", { style: "1", ooc: "0", retired: "1" }],
    ["blank texts", { mood: "", scene: " \n", retired: "" }],
    ["the preset's own texts", { mood: "calm", oldNotes: "saved" }],
    ["nothing", {}],
])("switches the chat's own toggles off without a question when they hold %s", async (_, own) => {
    writePresetField(displayScope, "oocToggles", { mood: "calm", oldNotes: "saved" });
    expect((await untickOwnToggles(own, [])).checked).toBe(false);
    expect(mocks.alertConfirm).not.toHaveBeenCalled();
    expect(mocks.setChatMeta).toHaveBeenCalledExactlyOnceWith(ref, {}, ["oocToggles"]);
});

it.each(["input[type=text]", "textarea"])(
    "saves the text typed into %s when a press outside closes the settings",
    (field) => {
        fixture.definitionsText = "mood=Mood=text\nscene=Scene=textarea";
        fixture.chat.oocToggles = { mood: "calm", scene: "calm" };
        render();
        settingsButton()!.click();
        flushSync();
        const input = element<HTMLInputElement | HTMLTextAreaElement>(`#ooc-toggle-settings ${field}`);
        // A browser reports the change when the field loses focus, but Safari and Firefox not when it is removed.
        input.addEventListener("blur", () => input.dispatchEvent(new Event("change", { bubbles: true })));
        input.focus();
        input.value = "stormy";
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        flushSync();
        expect(document.querySelector("#ooc-toggle-settings")).toBeNull();
        expect(fixture.chat.oocToggles).toEqual({
            mood: "calm",
            scene: "calm",
            [field === "textarea" ? "scene" : "mood"]: "stormy",
        });
    },
);

it.each(["input[type=text]", "textarea"])(
    "saves the text typed into %s in its own chat when Back shows another chat",
    (field) => {
        fixture.definitionsText = "mood=Mood=text\nscene=Scene=textarea";
        fixture.chat.oocToggles = { mood: "calm", scene: "calm" };
        render();
        settingsButton()!.click();
        flushSync();
        const input = element<HTMLInputElement | HTMLTextAreaElement>(`#ooc-toggle-settings ${field}`);
        const change = typeWithPendingChange(input, "stormy");
        fixture.chat = { ...fixture.chat, id: "next-chat" };
        flushSync();
        expect(change).toHaveBeenCalledOnce();
        expect(mocks.mergeChatMeta).toHaveBeenCalledExactlyOnceWith(ref, "oocToggles", {
            [field === "textarea" ? "scene" : "mood"]: "stormy",
        });
    },
);

it("hides toggle settings and suggestions for group chats", () => {
    installPanelDatabase("group");
    fixture.definitionsText = "ooc=OOC mode";
    render();
    expect(settingsButton()).toBeNull();
    expect(suggestion()).toBeNull();
});

it("offers only a matching checkbox when nothing is forced and the chat has no own map", () => {
    fixture.definitionsText = "mood=Mood";
    render();
    expect(suggestion()).toBeNull();

    fixture.definitionsText = "ooc=OOC text=text\nmeta=OOC notes=textarea\nmode=OOC mode=select=Off,On\n=OOC=caption";
    flushSync();
    expect(suggestion()).toBeNull();

    fixture.definitionsText = "OoC_mode=Session mode";
    flushSync();
    expect(suggestion()?.textContent).toContain("Session mode");
    fixture.definitionsText = "meta=Talk OoC";
    flushSync();
    expect(suggestion()?.textContent).toContain("Talk OoC");
    for (const map of [{ other: "0" }, { other: "" }]) {
        writePresetField(displayScope, "oocToggles", map);
        flushSync();
        expect(suggestion()).toBeNull();
    }
    writePresetField(displayScope, "oocToggles", {});
    fixture.chat.oocToggles = { meta: "0" };
    flushSync();
    expect(suggestion()).toBeNull();

    // A chat with its own map, even an empty one, ignores the preset's map, so the offer would change nothing.
    fixture.chat.oocToggles = {};
    flushSync();
    expect(suggestion()).toBeNull();
    delete fixture.chat.oocToggles;
    flushSync();
    expect(suggestion()?.textContent).toContain("Talk OoC");
    expect(presetMap()).toEqual({});
    expect(mocks.setChatMeta).not.toHaveBeenCalled();
});

it.each(["Force it on", "Not now"] as const)(
    "%s remembers the answer locally for that preset and only acceptance writes its map",
    async (answer) => {
        writePresetField(displayScope, "oocToggles", {});
        fixture.definitionsText = "meta=OOC mode";
        render();
        expect(suggestion()).not.toBeNull();
        expect(presetMap()).toEqual({});
        expect(localStorage.length).toBe(0);
        expect(mocks.setChatMeta).not.toHaveBeenCalled();
        const button = [...suggestion()!.querySelectorAll("button")].find(
            (node) => node.textContent?.trim() === answer,
        )!;
        button.click();
        flushSync();
        expect(presetMap()).toEqual(answer === "Force it on" ? { meta: "1" } : {});
        expect(fixture.chat.oocToggles).toBeUndefined();
        expect(suggestion()).toBeNull();

        // Reopening with no forced values must still remember this preset's answer.
        writePresetField(displayScope, "oocToggles", {});
        await unmount(instance!);
        instance = undefined;
        document.body.replaceChildren();
        render();
        expect(suggestion()).toBeNull();
        fixture.chat.promptPresetId = "other-preset";
        flushSync();
        expect(suggestion()).not.toBeNull();
        fixture.chat.promptPresetId = "display-preset";
        flushSync();
        expect(suggestion()).toBeNull();

        // A fresh module has no in-memory decision state; storage must carry the answer.
        vi.resetModules();
        const fresh = await import("src/ts/ooc/oocToggleSettings.svelte");
        expect(fresh.oocToggleOfferHandled("display-preset")).toBe(true);
        expect(fresh.oocToggleOfferHandled("other-preset")).toBe(false);
    },
);

it("pins the chat and captures the earlier removal plan before confirmation, releasing afterward", async () => {
    const release = vi.fn();
    mocks.pinChat.mockReturnValue(release);
    const plan = { ref, owner: "owner-1", ids: ["earlier-answered"] };
    mocks.captureOocRemoval.mockReturnValue(plan);
    let resolveConfirm!: (value: boolean) => void;
    mocks.alertConfirm.mockImplementationOnce(
        () =>
            new Promise<boolean>((resolve) => {
                resolveConfirm = resolve;
            }),
    );

    render();
    const clearButton = [...document.querySelectorAll("button")].find(
        (node) => node.textContent?.trim() === language.oocPanel.clearEarlier,
    )!;
    clearButton.click();
    expect(mocks.pinChat).toHaveBeenCalledExactlyOnceWith(ref);
    await tick();

    expect(mocks.ensureChatMetaLoaded).toHaveBeenCalledExactlyOnceWith(ref, ["oocLog"]);
    expect(mocks.captureOocRemoval).toHaveBeenCalledExactlyOnceWith(ref);
    expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(language.oocPanel.clearConfirm);
    expect(release).not.toHaveBeenCalled();
    expect(mocks.clearOocLog).not.toHaveBeenCalled();

    resolveConfirm(true);
    await vi.waitFor(() => expect(mocks.clearOocLog).toHaveBeenCalledExactlyOnceWith(plan));
    expect(release).toHaveBeenCalledOnce();

    // Empty captured plan skips confirmation and releases immediately.
    vi.clearAllMocks();
    mocks.pinChat.mockReturnValue(release);
    mocks.ensureChatMetaLoaded.mockResolvedValue(undefined);
    mocks.captureOocRemoval.mockReturnValue({ ref, owner: "owner-1", ids: [] });
    clearButton.click();
    await tick();
    expect(mocks.alertConfirm).not.toHaveBeenCalled();
    expect(mocks.clearOocLog).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
});

it.each([{ answer: false }, { answer: true }])(
    "asks with the start of the question before Delete, with the chat pinned (answer: $answer)",
    async ({ answer }) => {
        const release = vi.fn();
        mocks.pinChat.mockReturnValue(release);
        let resolveConfirm!: (value: boolean) => void;
        mocks.alertConfirm.mockReturnValue(new Promise((resolve) => (resolveConfirm = resolve)));
        render();
        [...exchange("current-answered").querySelectorAll("button")]
            .find((node) => node.textContent?.trim() === language.oocPanel.delete)!
            .click();
        await tick();
        expect(mocks.deleteOocExchange).not.toHaveBeenCalled();
        expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("Does she trust the guide?"),
        );
        expect(mocks.pinChat).toHaveBeenCalledExactlyOnceWith(ref);
        expect(release).not.toHaveBeenCalled();

        // The answer is about the chat the question was asked in, also when another one is open by then.
        fixture.chat.id = "other";
        flushSync();
        resolveConfirm(answer);
        await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
        expect(mocks.deleteOocExchange.mock.calls).toEqual(answer ? [[ref, "current-answered"]] : []);
    },
);

it("hides stale picked chips, disables Clear earlier while oocLog is omitted, and hydrates oocLog before capturing removal ids", async () => {
    fixture.windowOmitted = ["oocLog"];
    let resolveHydrate!: () => void;
    mocks.ensureChatMetaLoaded.mockImplementation(
        () =>
            new Promise<undefined>((resolve) => {
                resolveHydrate = () => {
                    fixture.windowOmitted = [];
                    resolve(undefined);
                };
            }),
    );

    render();
    fixture.session.picks = ["earlier-answered"];
    flushSync();
    expect(document.body.textContent).not.toContain("Why did Mira leave the city?");

    const clearButton = [...document.querySelectorAll("button")].find(
        (node) => node.textContent?.trim() === language.oocPanel.clearEarlier,
    )!;
    expect(clearButton.disabled).toBe(true);

    resolveHydrate();
    await tick();
    flushSync();
    expect(clearButton.disabled).toBe(false);
    expect(document.body.textContent).toContain("Why did Mira leave the city?");

    const callOrder: string[] = [];
    mocks.ensureChatMetaLoaded.mockImplementationOnce(async () => {
        callOrder.push("hydrate");
        return undefined;
    });
    mocks.captureOocRemoval.mockImplementationOnce((target) => {
        callOrder.push("capture");
        return { ref: { ...target }, owner: "owner-1", ids: ["fresh-id"] };
    });
    mocks.alertConfirm.mockResolvedValueOnce(true);
    clearButton.click();
    await vi.waitFor(() => expect(mocks.clearOocLog).toHaveBeenCalledOnce());
    expect(callOrder).toEqual(["hydrate", "capture"]);
});

it("uses the not-loaded notice and hides the count when an anchor or its position is outside the loaded window", () => {
    render();
    for (const exists of [null, true]) {
        fixture.anchorExists = exists;
        fixture.messagesAfter = null;
        flushSync();
        expect(element("[data-ooc-notice]").textContent).toBe(language.oocPanel.anchorNotLoaded);
        expect(document.querySelector("[data-ooc-refresh-count]")).toBeNull();
        expect(document.body.textContent).not.toContain(language.oocPanel.anchorGone);
    }
    fixture.messagesAfter = 127;
    flushSync();
    expect(document.querySelector("[data-ooc-notice]")).toBeNull();
    expect(element("[data-ooc-refresh-count]").textContent?.trim()).toBe(language.oocPanel.newMessages(127));
});
