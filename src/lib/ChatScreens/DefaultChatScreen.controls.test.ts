// @vitest-environment happy-dom

import type { ChatGroup } from "../../../shared/chats";
import type { Chat } from "../../../shared/database";
import type { ResourceBatchResult } from "../../../shared/resources";
import { get } from "svelte/store";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import {
    a,
    b,
    createPosts,
    drive,
    flushSync,
    loreJobs,
    mountComposer,
    selectChat,
    setupComposerTests,
    tick,
    until,
    useHttpCreation,
} from "./tests/defaultChatScreenHarness";

const turnInput = vi.hoisted(() => vi.fn<typeof import("src/ts/alert").alertInput>());
const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
        alertInput: turnInput,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: io.selectFiles,
}));

setupComposerTests(io, transcript);
vi.doUnmock("./CreatorQuote.svelte");

type Composer = Awaited<ReturnType<typeof mountComposer>>;
const navButton = (ui: Composer, label: string) => ui.target.querySelector(`[data-chat-nav] [aria-label="${label}"]`);
const navRef = { chaId: "c", chatId: "a" };

it.each(["loading", "failed", "missing", "ready"])(
    "keeps creator note dismissal local to a pinned card when its snapshot is %s",
    async (state) => {
        const pending = deferred();
        const ui = await mountComposer({
            configureChat(chat) {
                chat.characterVersionId = "v1";
                chat.message = [];
            },
            configureCharacter(head) {
                head.creatorNotes = "Main notes";
                head.removedQuotes = false;
                head.versions = [{ id: "v1", label: "Earlier", createdAt: 1 }];
                if (state === "missing") return;
                io.server!.set("characterVersions", "v1", {
                    characterId: "c",
                    card: { ...head, creatorNotes: "Earlier notes" },
                });
                const fetch = io.server!.fetch;
                vi.spyOn(io.server!, "fetch").mockImplementation(async (path, init) => {
                    if (path === "/api/resources/read" && String(init?.body).includes("characterVersions")) {
                        if (state === "loading") await pending.promise;
                        if (state === "failed") return Response.json({ error: "offline" }, { status: 503 });
                    }
                    return fetch(path, init);
                });
            },
        });
        const { effectiveCharacterState } = await import("src/ts/storage/characterVersions.svelte");
        const { selectedCharacter } = await import("src/ts/storage/characterStore.svelte");
        const close = () => ui.target.querySelector("h1 button.float-right");
        const notes = state === "ready" ? "Earlier notes" : "Main notes";
        await until(() => effectiveCharacterState().state === state && ui.target.textContent.includes(notes));
        ui.click(close());
        expect(close()).toBeNull();
        pending.resolve();
        expect(selectedCharacter()?.removedQuotes).toBe(false);
        if (state === "loading") {
            await until(
                () => effectiveCharacterState().state === "ready" && ui.target.textContent.includes("Earlier notes"),
            );
            expect(close()).not.toBeNull();
        }

        selectChat("c", "b");
        flushSync();
        expect(effectiveCharacterState().state).toBe("head");
        await until(() => ui.target.textContent.includes("Main notes"));
        expect(close()).not.toBeNull();
    },
);

it("records creator note dismissal on the main card for an unpinned chat", async () => {
    const ui = await mountComposer({
        configureCharacter(head) {
            head.creatorNotes = "Main notes";
        },
    });
    const { selectedCharacter } = await import("src/ts/storage/characterStore.svelte");
    await until(() => ui.target.textContent.includes("Main notes"));
    ui.click(ui.target.querySelector("h1 button.float-right"));
    expect(selectedCharacter()).toMatchObject({ creatorNotes: "Main notes", removedQuotes: true });
    await ui.remount();
    expect(ui.target.querySelector("h1 button.float-right")).toBeNull();
});

async function stickerPicker() {
    const ui = await mountComposer({
        configureCharacter: (character) => {
            character.additionalAssets = [["Latest", "latest.mp3", "mp3"]];
            character.versions = [{ id: "v1", label: "Earlier", createdAt: 1 }];
        },
    });
    io.server!.set("characterVersions", "v1", {
        id: "v1",
        characterId: "c",
        label: "Earlier",
        createdAt: 1,
        card: {
            name: "Earlier",
            creatorNotes: "",
            alternateGreetings: [],
            additionalAssets: [["Archived", "archived.mp3", "mp3"]],
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
    const { selectedCharacter } = await import("src/ts/storage/characterStore.svelte");
    const pick = vi.spyOn(await import("src/ts/util"), "selectMultipleFileHandles");
    const save = vi.spyOn(await import("src/ts/storage/assetQueue"), "savePickedFiles");
    settings.ui.useChatSticker = true;
    flushSync();
    ui.click(ui.target.querySelector("svg.lucide-laugh")!.parentElement);
    const add = () =>
        ui.target
            .querySelector(`input[placeholder="${language.search}"]`)!
            .parentElement!.querySelector("button:has(.lucide-plus)");
    const pin = (id?: string) => {
        if (id) setChatMeta(navRef, { characterVersionId: id });
        else setChatMeta(navRef, {}, ["characterVersionId"]);
        flushSync();
    };
    const head = selectedCharacter();
    if (head?.type !== "character") throw new Error("Expected a character for the sticker picker");
    return { ...ui, add, pin, pick, save, head };
}

it("offers uploads only for the head and still inserts stickers from a pinned version", async () => {
    const ui = await stickerPicker();
    const { loadCharacterVersion } = await import("src/ts/storage/characterVersions.svelte");
    expect(ui.add()).not.toBeNull();
    ui.pin("missing");
    expect.soft(ui.add()).toBeNull();
    await drive(loadCharacterVersion("v1"));
    ui.pin("v1");
    expect.soft(ui.add()).toBeNull();
    const sticker = [...ui.target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Archived",
    );
    ui.click(sticker ?? null);
    expect(ui.input().value).toContain("{{audio::Archived}}");
    ui.pin();
    ui.pick.mockResolvedValueOnce([new File(["file"], "new.mp3")]);
    ui.save.mockResolvedValueOnce(["uploaded"]);
    ui.click(ui.add());
    await until(() => ui.head.additionalAssets?.length === 2);
    expect(ui.head.additionalAssets).toEqual([
        ["Latest", "latest.mp3", "mp3"],
        ["new.mp3", "uploaded", "mp3"],
    ]);
});

it.each(["pick", "save"])("cancels a sticker addition when the chat is pinned during %s", async (phase) => {
    const ui = await stickerPicker();
    const pending = deferred();
    ui.pick.mockImplementationOnce(async () => {
        if (phase === "pick") await pending.promise;
        return [new File(["file"], "new.mp3")];
    });
    ui.save.mockImplementationOnce(async () => {
        if (phase === "save") await pending.promise;
        return ["uploaded"];
    });
    ui.click(ui.add());
    await until(() => ui[phase].mock.calls.length === 1);
    ui.pin("missing");
    pending.resolve();
    await tick();
    await tick();
    if (phase === "pick") expect(ui.save).not.toHaveBeenCalled();
    expect(ui.head.additionalAssets).toEqual([["Latest", "latest.mp3", "mp3"]]);
});

function navViewport(ui: Composer) {
    const scroller = ui.target.querySelector<HTMLElement>(".default-chat-screen")!;
    scroller.getBoundingClientRect = () => new DOMRect(0, 100, 100, 100);
    const visible = (index: number) => {
        const rows = [...scroller.querySelectorAll<HTMLElement>("[data-chat-index]")];
        expect(rows.some((row) => row.dataset.chatIndex === String(index))).toBe(true);
        for (const row of rows) {
            row.getBoundingClientRect = () =>
                new DOMRect(0, row.dataset.chatIndex === String(index) ? 100 : 300, 100, 20);
        }
    };
    const scrolled: string[] = [];
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
        scrolled.push(this.dataset.chatIndex === "-1" ? "greeting" : (this.dataset.chatId ?? ""));
    });
    const jump = async (label: string, id: string) => {
        scrolled.length = 0;
        ui.click(navButton(ui, label));
        await until(() => scrolled.at(-1) === id && !transcript.readProps!().suspendTrim);
    };
    return { visible, scrolled, jump };
}

async function partialNavComposer(renderGreeting = false, start = 4, total = 10, initial = 2) {
    const ui = await mountComposer({
        renderGreeting,
        renderTranscript: true,
        chatLoadInitialPages: initial,
        configureCharacter: (character) => {
            character.firstMessage = "Welcome";
        },
        configureChat: (chat) => {
            chat.message = Array.from({ length: total }, (_, i) => ({
                role: "user",
                chatId: `turn-${i + 1}`,
                data: `Turn ${i + 1}`,
            }));
        },
    });
    const chat = await import("src/ts/storage/chatStore.svelte");
    const client = await import("src/ts/storage/resourceClient");
    const epoch = io.server!.epoch;
    const revision = `${epoch}:1:1`;
    const full: Chat = JSON.parse(JSON.stringify(chat.findChat(navRef)));
    chat.seedChats([{ characterId: "c", id: "a", revision }], [{ characterId: "c", ids: ["a", "b"], revision }]);
    const read = vi.spyOn(client, "readRefs");
    const windowAnswer = (startIndex: number, limit = initial) => ({
        epoch,
        items: [],
        chatWindows: [
            {
                characterId: "c",
                id: "a",
                revision,
                data: { ...full, message: full.message.slice(startIndex, startIndex + limit) },
                trashedAt: null,
                totalMessages: total,
                startIndex,
                hasOlder: startIndex > 0,
                hasNewer: startIndex + limit < total,
                omittedMeta: [],
                memoCount: 0,
                oocCount: 0,
            },
        ],
    });
    read.mockResolvedValueOnce(windowAnswer(start));
    expect(await drive(chat.loadChatWindow(navRef, { startIndex: start, limit: initial }))).toBe(true);
    read.mockClear();
    return { ui, chat, read, windowAnswer, full, revision, epoch };
}

it.each(["rejected", "refused", "missing"])("reports a %s message jump from a partial window", async (outcome) => {
    const { chat, read, windowAnswer } = await partialNavComposer();
    const { requestMessageJump, messageJumpStopped } = await import("src/ts/messageSearch.svelte");
    const { alertNormal } = await import("src/ts/alert");
    vi.mocked(alertNormal).mockClear();
    if (outcome === "rejected") read.mockRejectedValueOnce(new Error("offline"));
    else if (outcome === "refused") read.mockResolvedValueOnce({ ...windowAnswer(0), chatWindows: [] });
    else read.mockResolvedValueOnce(windowAnswer(8));

    const token = requestMessageJump(navRef, "absent");
    await drive(messageJumpStopped(token));
    expect(read).toHaveBeenCalledTimes(1);
    if (outcome === "missing") {
        expect(alertNormal).toHaveBeenCalledExactlyOnceWith(language.messageSearch.messageGone);
        expect(io.alertError).not.toHaveBeenCalled();
    } else {
        expect(alertNormal).not.toHaveBeenCalled();
        expect(io.alertError).toHaveBeenCalledExactlyOnceWith(language.messageSearch.jumpLoadFailed);
        expect(chat.chatWindow(navRef)?.startIndex).toBe(4);
    }
});

it.each(["older", "newer"])("batches %s reads without changing the 15-row scroll step", async (direction) => {
    const older = direction === "older";
    const { ui, read, windowAnswer } = await partialNavComposer(false, older ? 150 : 0, 180, 30);
    read.mockImplementation(async (_, options) => {
        const { beforeIndex, startIndex, limit } = options!.chatWindows![0];
        return windowAnswer(startIndex ?? Math.max(0, beforeIndex! - limit!), limit);
    });
    const scroller = ui.target.querySelector<HTMLElement>(".default-chat-screen")!;
    Object.defineProperties(scroller, {
        scrollHeight: { value: 1000 },
        clientHeight: { value: 400 },
    });
    scroller.scrollTop = older ? -600 : 0;
    for (let step = 1; step <= 10; step++) {
        scroller.dispatchEvent(new Event("scroll"));
        await drive(Promise.resolve());
        const { messages, windowEnd, loadPages } = transcript.readProps!();
        const end = windowEnd ?? messages.length - 1;
        expect(messages[end]?.chatId).toBe(`turn-${older ? 180 : 30 + step * 15}`);
        expect(messages[end + 1 - loadPages]?.chatId).toBe(`turn-${older ? 151 - step * 15 : 1 + step * 15}`);
    }
    expect(read).toHaveBeenCalledTimes(2);
});

it("pages newer messages from the end of a detached window after remount", async () => {
    const { ui, read, windowAnswer } = await partialNavComposer();
    await ui.remount();
    expect(transcript.readProps!().windowEnd).toBeNull();
    const scroller = ui.target.querySelector<HTMLElement>(".default-chat-screen")!;
    Object.defineProperties(scroller, {
        scrollHeight: { value: 1000 },
        clientHeight: { value: 400 },
    });
    read.mockResolvedValueOnce(windowAnswer(6));
    scroller.dispatchEvent(new Event("scroll"));
    expect(read.mock.calls[0]?.[1]?.chatWindows?.[0]).toMatchObject({ startIndex: 6 });
    await until(() => transcript.readProps!().messages.at(-1)?.chatId === "turn-8");
});

it("labels the floating jump button and renders the right-center label vertically", async () => {
    const { ui } = await partialNavComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.newMessageButtonStyle = "floating-circle";
    flushSync();
    expect.soft(ui.target.querySelector(`button[title="${language.latestMessages}"]`)).not.toBeNull();
    settings.ui.newMessageButtonStyle = "right-center";
    flushSync();
    const label = [...ui.target.querySelectorAll("button span")].find(
        (node) => node.textContent?.trim() === language.latestMessages,
    );
    expect((label as HTMLElement)?.style.getPropertyValue("writing-mode")).toBe("vertical-rl");
});

it("keeps the historical end mounted when full hydration reveals an existing tail, then follows a new append", async () => {
    const { ui, chat, read, full, revision, epoch } = await partialNavComposer();
    const { jump, visible } = navViewport(ui);
    visible(0);
    await jump(language.chatNav.next, "turn-6");
    const visibleEnd = () => {
        const props = transcript.readProps!();
        return props.messages[props.windowEnd ?? props.messages.length - 1]?.chatId;
    };
    expect(visibleEnd()).toBe("turn-6");
    read.mockResolvedValueOnce({
        epoch,
        items: [],
        chats: [{ characterId: "c", id: "a", revision, data: full, trashedAt: null }],
    });
    // Remove subsequent hydrates before asking. Revealing the already-stored tail must not
    // unmount the historical row and cancel its pending action.
    expect(await drive(chat.ensureFullChatLoaded(navRef))).toBeTruthy();
    expect(chat.chatWindow(navRef)).toBeUndefined();
    expect(chat.findChat(navRef)?.message).toHaveLength(10);
    expect(visibleEnd()).toBe("turn-6");

    chat.appendMessage(navRef, { role: "char", chatId: "new-reply", data: "A new reply" });
    flushSync();
    expect(visibleEnd()).toBe("new-reply");
});

it("drops delayed automatic history paging after a reader jumps to a loaded message", async () => {
    const { ui, chat, read, windowAnswer } = await partialNavComposer();
    const { visible, jump } = navViewport(ui);
    const scroller = ui.target.querySelector<HTMLElement>(".default-chat-screen")!;
    Object.defineProperties(scroller, {
        scrollHeight: { value: 1000 },
        clientHeight: { value: 400 },
    });
    scroller.scrollTop = -550;
    const load = vi.spyOn(chat, "loadChatWindow");
    let finishPaging!: (answer: ReturnType<typeof windowAnswer>) => void;
    read.mockReturnValueOnce(new Promise((resolve) => (finishPaging = resolve)));
    scroller.dispatchEvent(new Event("scroll"));
    expect(read.mock.calls[0][1]?.chatWindows?.[0]).toMatchObject({ beforeIndex: 4 });

    visible(0);
    await jump(language.chatNav.next, "turn-6");
    expect(read).toHaveBeenCalledOnce();
    finishPaging(windowAnswer(2));
    await drive(load.mock.results[0].value);

    expect(chat.chatWindow(navRef)?.startIndex).toBe(4);
    expect(transcript.readProps!().messages.map(({ chatId }) => chatId)).toEqual(["turn-5", "turn-6"]);
});

it("releases the historical end and navigation anchor when hydration removes its message", async () => {
    const { ui, chat, read, full, revision, epoch } = await partialNavComposer(false, 0);
    const { jump, visible } = navViewport(ui);
    visible(0);
    await jump(language.chatNav.next, "turn-2");
    expect(transcript.readProps!().windowEnd).toBe(1);

    read.mockResolvedValueOnce({
        epoch,
        items: [],
        chats: [
            {
                characterId: "c",
                id: "a",
                revision,
                data: { ...full, message: [full.message[0], full.message[2]] },
                trashedAt: null,
            },
        ],
    });
    expect(await drive(chat.ensureFullChatLoaded(navRef))).toBeTruthy();
    expect(chat.chatWindow(navRef)).toBeUndefined();
    expect.soft(transcript.readProps!().windowEnd).toBeNull();
    visible(0);
    await jump(language.chatNav.next, "turn-3");
});

it("toggles the first message for the open chat and renders the disabled indicator", async () => {
    const { target, click } = await mountComposer({
        renderGreeting: true,
        configureCharacter: (character) => {
            character.firstMessage = "Welcome";
        },
    });
    const chat = await import("src/ts/storage/chatStore.svelte");
    const setMeta = vi.spyOn(chat, "setChatMeta");
    const toggle = () => target.querySelector<HTMLButtonElement>("[data-toggle-first-message]")!;
    const disabled = language.chatFirstMessageToggle.disabled;
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(target.textContent).not.toContain(disabled);

    click(toggle());
    expect(setMeta).toHaveBeenCalledExactlyOnceWith(navRef, { firstMessageDisabled: true });
    expect(chat.findChat(navRef)?.firstMessageDisabled).toBe(true);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(target.textContent).toContain(disabled);

    click(toggle());
    expect(setMeta).toHaveBeenLastCalledWith(navRef, { firstMessageDisabled: false });
    expect(chat.findChat(navRef)?.firstMessageDisabled).toBe(false);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(target.textContent).not.toContain(disabled);
});

it("navigates loaded messages and hides navigation during screenshot selection", async () => {
    const ui = await mountComposer({
        renderGreeting: true,
        renderTranscript: true,
        configureCharacter: (character) => {
            character.firstMessage = "Welcome";
        },
    });
    const chat = await import("src/ts/storage/chatStore.svelte");
    const load = vi.spyOn(chat, "loadChatWindow");
    const { jump, visible } = navViewport(ui);
    await jump(language.chatNav.top, "greeting");
    visible(-1);
    await jump(language.chatNav.next, "a-user");
    visible(1);
    await jump(language.chatNav.prev, "a-user");
    turnInput.mockReset().mockResolvedValueOnce("99");
    await jump(language.chatNav.turn, "a-answer");
    expect(turnInput).toHaveBeenCalledExactlyOnceWith(language.chatNav.prompt.replace("{total}", "2"));
    ui.click(navButton(ui, language.chatNav.bottom));
    await until(() => transcript.scrollToLatestMessage.mock.calls.length === 1);
    expect(transcript.scrollToLatestMessage.mock.calls[0][0].messages.at(-1)?.chatId).toBe("a-answer");
    expect(load).not.toHaveBeenCalled();

    ui.menu();
    ui.click(ui.menuItem(language.screenshot));
    expect(ui.target.querySelector("[data-chat-nav]")).toBeNull();
    const toolbar = ui.target.querySelector("[data-screenshot-selection-bar]")!;
    ui.click([...toolbar.querySelectorAll("button")].find((button) => button.textContent?.trim() === language.cancel)!);
    const navBar = ui.target.querySelector<HTMLElement>("[data-chat-nav]")!;
    expect(navBar).not.toBeNull();
    expect(navBar.dataset.chatNavStyle).toBe("top-right");
    expect(navBar.className).toContain("top-3");
    expect(navBar.className).toContain("flex-row");

    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.chatNavStyle = "right-middle";
    flushSync();
    expect(navBar.dataset.chatNavStyle).toBe("right-middle");
    expect(navBar.className).toContain("top-1/2");
    expect(navBar.className).toContain("-translate-y-1/2");
    expect(navBar.className).toContain("flex-col");
});

it("loads the neighboring, numbered, oldest, and latest windows from chat navigation", async () => {
    const { ui, read, windowAnswer } = await partialNavComposer(true);
    const { jump, visible } = navViewport(ui);
    const nav = language.chatNav;
    const expectWindow = (startIndex?: number, limit = 2) =>
        expect(read.mock.calls.at(-1)?.[1]?.chatWindows).toEqual([
            expect.objectContaining({
                characterId: "c",
                id: "a",
                limit,
                ...(startIndex === undefined ? {} : { startIndex }),
            }),
        ]);

    read.mockResolvedValueOnce(windowAnswer(2));
    visible(0);
    await jump(nav.prev, "turn-4");
    expectWindow(2);
    read.mockResolvedValueOnce(windowAnswer(3));
    visible(1);
    await jump(nav.next, "turn-5");
    expectWindow(3);

    turnInput.mockReset().mockResolvedValueOnce("9");
    read.mockResolvedValueOnce(windowAnswer(7));
    await jump(nav.turn, "turn-9");
    expectWindow(7);
    expect(turnInput).toHaveBeenCalledExactlyOnceWith(nav.prompt.replace("{total}", "10"));

    read.mockResolvedValueOnce(windowAnswer(8));
    ui.click(navButton(ui, nav.bottom));
    await until(() => transcript.scrollToLatestMessage.mock.calls.length === 1);
    expectWindow(undefined, 80);
    expect(read.mock.calls.at(-1)?.[1]?.chatWindows?.[0]).not.toHaveProperty("startIndex");
    expect(transcript.scrollToLatestMessage.mock.calls[0][0].messages.at(-1)?.chatId).toBe("turn-10");
    await until(() => !transcript.readProps!().suspendTrim);

    read.mockResolvedValueOnce(windowAnswer(0));
    await jump(nav.top, "greeting");
    expectWindow(0);
    expect(read).toHaveBeenCalledTimes(5);
});

it("cancels a pending navigation window when the reader switches chats", async () => {
    const { ui, chat, read, windowAnswer } = await partialNavComposer();
    const { visible, scrolled } = navViewport(ui);
    const load = vi.spyOn(chat, "loadChatWindow");
    let resolve!: (answer: ReturnType<typeof windowAnswer>) => void;
    read.mockReturnValueOnce(
        new Promise((done) => {
            resolve = done;
        }),
    );
    visible(0);
    ui.click(navButton(ui, language.chatNav.prev));
    const isCurrent = load.mock.calls[0][3]!;
    expect(isCurrent()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);

    selectChat("c", "b");
    flushSync();
    expect(isCurrent()).toBe(false);
    resolve(windowAnswer(2));
    expect(await drive(load.mock.results[0].value)).toBe(false);
    expect(chat.chatWindow(navRef)?.startIndex).toBe(4);
    expect(transcript.readProps!().messages.map((row) => row.chatId)).toEqual(["b-user", "b-answer"]);
    expect(scrolled).toEqual([]);
});

it("advances repeatedly on Next in a short non-scrollable partial window without geometry changes", async () => {
    const { ui, read, windowAnswer } = await partialNavComposer();
    const { visible, scrolled } = navViewport(ui);
    const nav = language.chatNav;
    visible(0);

    ui.click(navButton(ui, nav.next));
    await until(() => scrolled.at(-1) === "turn-6" && !transcript.readProps!().suspendTrim);
    expect(read).not.toHaveBeenCalled();

    read.mockResolvedValueOnce(windowAnswer(5));
    ui.click(navButton(ui, nav.next));
    await until(() => scrolled.at(-1) === "turn-7" && !transcript.readProps!().suspendTrim);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][1]?.chatWindows?.[0]).toMatchObject({ startIndex: 5, limit: 2 });
});

it("keeps desktop sendKeyDesktop across viewport resizes unless the device pointer is coarse", async () => {
    const ui = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { DynamicGUI } = await import("src/ts/stores.svelte");
    const send = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat").mockResolvedValue(true);
    let coarse = false;
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string) =>
            ({
                matches: query === "(pointer: coarse)" && coarse,
                media: query,
                onchange: null,
                addListener: () => {},
                removeListener: () => {},
                addEventListener: () => {},
                removeEventListener: () => {},
                dispatchEvent: () => false,
            }) as MediaQueryList,
    );
    const prevDesktop = settings.ui.sendKeyDesktop;
    const prevMobile = settings.ui.sendKeyMobile;
    const prevMobileGui = get(DynamicGUI);
    try {
        settings.ui.sendKeyDesktop = "buttonOnly";
        settings.ui.sendKeyMobile = "enter";
        DynamicGUI.set(true);
        flushSync();

        ui.type("Narrow desktop");
        ui.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        expect(send).not.toHaveBeenCalled();

        coarse = true;
        ui.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        expect(send).toHaveBeenCalledTimes(1);
    } finally {
        matchMedia.mockRestore();
        settings.ui.sendKeyDesktop = prevDesktop;
        settings.ui.sendKeyMobile = prevMobile;
        DynamicGUI.set(prevMobileGui);
    }
});

it.each([
    { mobile: "Enter", desktopMode: "ctrlEnter", legacyFlag: true, shiftKey: false },
    { mobile: "Enter", desktopMode: "buttonOnly", legacyFlag: true, shiftKey: false },
    { mobile: "Shift+Enter", desktopMode: "enter", legacyFlag: false, shiftKey: true },
])(
    "keeps inherited mobile $mobile after choosing desktop $desktopMode",
    async ({ desktopMode, legacyFlag, shiftKey }) => {
        const ui = await mountComposer();
        const jobs = await loreJobs();
        const { interactionSettingsItems } = await import("src/ts/setting/interactionSettingsData");
        const { getModelInfoForMode } = await import("src/ts/model/modellist");
        const { settingContext, updateSettingValue } = await import("src/ts/setting/utils");
        const matchMedia = window.matchMedia.bind(window);
        vi.spyOn(window, "matchMedia").mockImplementation((query) => {
            const result = matchMedia(query);
            if (query === "(pointer: coarse)") Object.defineProperty(result, "matches", { value: true });
            return result;
        });
        jobs.settings.ui.sendWithEnter = legacyFlag;
        expect(jobs.settings.ui.sendKeyMobile).toBeUndefined();
        const desktop = interactionSettingsItems.find((item) => item.id === "acc.sendWithEnter")!;
        updateSettingValue(desktop, desktopMode, settingContext({ modelInfo: getModelInfoForMode("model") }));

        ui.type("mobile draft");
        const pressEnter = (shiftKey: boolean) => {
            const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true });
            ui.input().dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect.soft(pressEnter(!shiftKey)).toBe(false);
        expect(pressEnter(shiftKey)).toBe(true);
        await jobs.finish(0, { stop: false });
        expect(jobs.post(0)).toMatchObject({ kind: "send", context: { input: "mobile draft" } });
    },
);

it("keeps plugin panel classes and attributes on the HTML wrapper inside the section", async () => {
    const { target } = await mountComposer();
    const { chatPanelStore } = await import("src/ts/stores.svelte");
    const className = "fixed inset-0 z-50 contain-none";
    chatPanelStore.push({
        id: "positioned-panel",
        pluginName: "UnprivilegedPanel",
        className,
        html: "<p>Plugin panel content</p>",
    });
    flushSync();
    try {
        const wrapper = target.querySelector<HTMLElement>('[data-plugin-chat-panel="positioned-panel"]')!;
        expect(wrapper).not.toBeNull();
        const section = wrapper.closest("section")!;
        expect(section).not.toBeNull();
        expect(wrapper.parentElement).toBe(section);
        expect(wrapper.querySelector("p")?.textContent).toBe("Plugin panel content");
        expect(section.hasAttribute("data-plugin-chat-panel")).toBe(false);
        for (const token of className.split(" ")) {
            expect(wrapper.classList.contains(token)).toBe(true);
            expect(section.classList.contains(token)).toBe(false);
        }
    } finally {
        chatPanelStore.splice(0);
        flushSync();
    }
});

it("reveals the latest message once after a notification request and clears the request before the tick", async () => {
    await mountComposer();
    const { ShowLatestMessageStore } = await import("src/ts/stores.svelte");
    expect(transcript.readProps!().messages.at(-1)?.chatId).toBe("a-answer");
    expect(transcript.scrollToLatestMessage).not.toHaveBeenCalled();

    ShowLatestMessageStore.value = true;
    flushSync();
    expect(ShowLatestMessageStore.value).toBe(false);
    expect(transcript.scrollToLatestMessage).not.toHaveBeenCalled();

    await tick();
    expect(transcript.scrollToLatestMessage).toHaveBeenCalledTimes(1);
    expect(transcript.scrollToLatestMessage.mock.calls[0][0].messages.at(-1)?.chatId).toBe("a-answer");
    await drive(Promise.resolve());
    expect(ShowLatestMessageStore.value).toBe(false);
    expect(transcript.scrollToLatestMessage).toHaveBeenCalledTimes(1);
});

it("aligns swapped replies from the reader's follow state before the swap and only in the same chat", async () => {
    const { target, click, menu, menuItem } = await mountComposer({
        configureChat: (chat) => {
            Object.assign(chat.message[1], {
                candidates: [
                    { id: "first", data: "earlier answer" },
                    { id: "second", data: "another answer" },
                ],
                selected: 0,
            });
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { flushResources } = await import("src/ts/storage/resourceSync.svelte");
    // This screen harness's resource fake handles records; acknowledge its candidate writes too.
    const fetch = io.server!.fetch;
    let revision = 1;
    vi.spyOn(io.server!, "fetch").mockImplementation(async (path, init) => {
        const response = await fetch(path, init);
        if (path !== "/api/resources/batch" || !response.ok) return response;
        const body = JSON.parse(String(init?.body)) as { chats?: ChatGroup[] };
        const result = (await response.json()) as ResourceBatchResult;
        return Response.json({
            ...result,
            chats: (body.chats ?? []).map(({ characterId, chatId }) => ({
                characterId,
                id: chatId,
                revision: `r${++revision}`,
                selections: ["applied"],
            })),
        });
    });
    settings.ui.autoScrollToNewMessage = true;
    settings.ui.alwaysScrollToNewMessage = false;
    settings.ui.sideMenuRerollButton = true;
    // Swapping replies changes the transcript's follow answer. Both directions must
    // use the old answer, even though the new reply has rendered before the save settles.
    transcript.followsLatest.mockImplementation((props) => props.messages.at(-1)?.selected === 0);
    flushSync();
    menu();
    click(menuItem(language.reroll));
    expect(transcript.readProps!().messages.at(-1)?.data).toBe("another answer");
    expect(transcript.scrollToLatestMessage).not.toHaveBeenCalled();
    await drive(flushResources());
    await tick();
    expect(transcript.scrollToLatestMessage).toHaveBeenCalledTimes(1);
    expect(transcript.scrollToLatestMessage.mock.calls[0][0].messages.at(-1)?.data).toBe("another answer");

    transcript.scrollToLatestMessage.mockClear();
    click(target.querySelector(".button-icon-unreroll"));
    expect(transcript.readProps!().messages.at(-1)?.data).toBe("earlier answer");
    await drive(flushResources());
    await tick();
    expect(transcript.scrollToLatestMessage).not.toHaveBeenCalled();

    // A follow that was requested in A must not align B when A's candidate save finishes.
    click(target.querySelector(".button-icon-reroll"));
    selectChat("c", "b");
    flushSync();
    await drive(flushResources());
    await tick();
    expect(transcript.readProps!().messages.at(-1)?.chatId).toBe("b-answer");
    expect(transcript.scrollToLatestMessage).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
    expect(io.createJob).not.toHaveBeenCalled();
});

it("blocks older paging during reveal and while rows are held, then resumes within 100px", async () => {
    const { target } = await mountComposer({
        chatLoadInitialPages: 2,
        configureChat: (chat) => {
            for (let index = 2; index < 8; index++) {
                chat.message.push({ role: "char", data: `reply ${index}`, chatId: `a-answer-${index}` });
            }
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.chatLoadAdditionalPages = 3;
    const scroller = target.querySelector<HTMLElement>(".default-chat-screen")!;
    Object.defineProperties(scroller, {
        scrollHeight: { value: 1000, configurable: true },
        clientHeight: { value: 400, configurable: true },
    });
    const scroll = (distanceFromOldest: number) => {
        scroller.scrollTop = distanceFromOldest - 600;
        scroller.dispatchEvent(new Event("scroll"));
        flushSync();
    };
    expect(transcript.readProps!().loadPages).toBe(2);
    expect(transcript.readProps!().messages).toHaveLength(8);

    transcript.setRevealing!(true);
    flushSync();
    scroll(99);
    expect(transcript.readProps!().loadPages).toBe(2);

    transcript.setRevealing!(false);
    transcript.setHolding!(true);
    flushSync();
    scroll(99);
    expect(transcript.readProps!().loadPages).toBe(2);

    transcript.setHolding!(false);
    flushSync();
    scroll(100);
    expect(transcript.readProps!().loadPages).toBe(2);
    scroll(99);
    expect(transcript.readProps!().loadPages).toBe(5);
});

it("shows delayed loading feedback during reveal and holds the greeting until older rows show", async () => {
    const { target } = await mountComposer({
        renderGreeting: true,
        chatLoadInitialPages: 2,
        configureCharacter: (character) => {
            character.firstMessage = "Welcome";
        },
        configureChat: (chat) => {
            chat.message = [{ role: "user", data: "hello", chatId: "u-1" }];
        },
    });
    const greeting = () => target.querySelector<HTMLElement>('[data-chat-index="-1"]')!;
    const loadingBadge = () => target.querySelector<HTMLElement>('[role="status"]');

    expect(greeting().classList.contains("chat-row-held")).toBe(false);
    expect(loadingBadge()).toBeNull();

    transcript.setRevealing!(true);
    flushSync();
    expect(greeting().classList.contains("chat-row-held")).toBe(true);
    await vi.advanceTimersByTimeAsync(179);
    flushSync();
    expect(loadingBadge()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    flushSync();
    expect(loadingBadge()?.textContent?.trim()).toBe(language.loading);

    // Holding older rows keeps the greeting held after reveal finishes, until held rows release.
    transcript.setHolding!(true);
    transcript.setRevealing!(false);
    flushSync();
    expect(loadingBadge()).toBeNull();
    expect(greeting().classList.contains("chat-row-held")).toBe(true);
    transcript.setHolding!(false);
    flushSync();
    expect(greeting().classList.contains("chat-row-held")).toBe(false);
});

it("does not hold the greeting on an empty chat during reveal", async () => {
    const { target } = await mountComposer({
        renderGreeting: true,
        configureCharacter: (character) => {
            character.firstMessage = "Welcome";
        },
        configureChat: (chat) => {
            chat.message = [];
        },
    });
    const greeting = target.querySelector<HTMLElement>('[data-chat-index="-1"]')!;
    transcript.setRevealing!(true);
    flushSync();
    expect(greeting.classList.contains("chat-row-held")).toBe(false);
});

it("names the shown persona and character in the placeholder and asks for the setup of an incomplete chat", async () => {
    const { input } = await mountComposer();
    const { chatBindingPatch } = await import("src/ts/storage/chatBinding.svelte");
    expect(input().placeholder).toBe("User → C");

    chatBindingPatch({ chaId: "c", chatId: "b" }, { personaId: null });
    selectChat("c", "b");
    flushSync();
    expect(input().placeholder).toBe(language.chatBinding.setupNeeded);

    selectChat("c", "a");
    flushSync();
    expect(input().placeholder).toBe("User → C");
});

it("locks both composers of an incomplete chat, keeps their text, and still opens the setup with Enter", async () => {
    const { input, target, type } = await mountComposer();
    const { chatBindingPatch } = await import("src/ts/storage/chatBinding.svelte");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { chatBindingDialog } = await import("src/ts/stores.svelte");
    const { get } = await import("svelte/store");
    const ref = { chaId: "c", chatId: "a" };
    type("kept draft");
    settings.ui.sendWithEnter = true;
    settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();
    const translation = () => target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
    expect(input().readOnly).toBe(false);
    expect(translation().readOnly).toBe(false);

    chatBindingPatch(ref, { personaId: null });
    flushSync();
    expect(input().readOnly).toBe(true);
    expect(translation().readOnly).toBe(true);
    expect(input().disabled).toBe(false);
    expect(input().value).toBe("kept draft");

    const getAsFile = vi.fn(() => null);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
        value: { items: [{ kind: "file", type: "image/png", getAsFile }] },
    });
    input().dispatchEvent(paste);
    expect(getAsFile).not.toHaveBeenCalled();

    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await until(() => get(chatBindingDialog) !== null);
    expect(get(chatBindingDialog)).toEqual(ref);
    expect(input().value).toBe("kept draft");
    expect(io.createJob).not.toHaveBeenCalled();

    chatBindingPatch(ref, { personaId: "persona" });
    flushSync();
    expect(input().readOnly).toBe(false);
    expect(translation().readOnly).toBe(false);
});

for (const type of ["done", "error"] as const) {
    it(`removes the mounted Stop after ${type} while the WebSocket close handshake stays open`, async () => {
        const { target, type: enter, click } = await mountComposer();
        const sockets: HeldSocket[] = [];
        class HeldSocket {
            static OPEN = 1;
            readyState = 0;
            onopen: (() => void) | null = null;
            onmessage: ((event: { data: string }) => void) | null = null;
            onclose: ((event: { code: number }) => void) | null = null;
            close = vi.fn<() => void>(() => {
                this.readyState = 2;
            });
            send = vi.fn<(data: string) => void>();
            constructor() {
                sockets.push(this);
            }
        }
        vi.stubGlobal("WebSocket", HeldSocket);
        io.createJob.mockResolvedValue({ outcome: "created", jobId: "held-close" });
        enter("send through the real follow");
        click(target.querySelector(".button-icon-send"));
        await until(() => sockets.length === 1);
        const socket = sockets[0];
        socket.readyState = 1;
        socket.onopen!();
        flushSync();
        expect(target.querySelector('[aria-labelledby="cancel"]')).not.toBeNull();
        const terminal =
            type === "done"
                ? { type, epoch: io.server!.epoch, revision: null }
                : {
                      type,
                      epoch: io.server!.epoch,
                      reason: "failed",
                      stage: "generate",
                      status: 500,
                      message: "provider failed",
                  };
        socket.onmessage!({ data: JSON.stringify(terminal) });
        await until(() => target.querySelector('[aria-labelledby="cancel"]') === null);
        expect(target.querySelector(".button-icon-send")).not.toBeNull();
        expect(socket.close).toHaveBeenCalled();
        const { followedJobs } = await import("src/ts/process/serverCommands");
        const { get } = await import("svelte/store");
        expect(get(followedJobs).size).toBe(0);
        socket.onclose!({ code: 1000 });
        await tick();
        flushSync();
        expect(target.querySelector('[aria-labelledby="cancel"]')).toBeNull();
        expect(target.querySelector(".button-icon-send")).not.toBeNull();
    });
}

it.each([
    { locale: "en", role: "participant", label: "Loading chat…" },
    { locale: "ko", role: "foreign", label: "채팅 불러오는 중…" },
    { locale: "de", role: "participant", label: "Loading chat…" },
])(
    "shows $locale loading text on the selected chat's $role Stop and keeps cancellation usable",
    async ({ locale, role, label }) => {
        const { target, click } = await mountComposer();
        const { changeLanguage } = await import("src/lang");
        await changeLanguage(locale);
        const { language: strings } = await import("src/lang");
        const chat = await import("src/ts/storage/chatStore.svelte");
        const commands = await import("src/ts/process/serverCommands");
        const transport = await import("src/ts/network/generationJobs");
        const sync = await import("src/ts/storage/resourceSync.svelte");
        vi.spyOn(sync, "refreshStaleChat").mockResolvedValue(true);
        const abort = vi.spyOn(transport, "abortGenerationJob").mockResolvedValue();
        let finish!: (value: undefined) => void;
        const answer = new Promise<undefined>((resolve) => {
            finish = resolve;
        });
        vi.spyOn(chat, "ensureChatWindowLoaded").mockReturnValueOnce(answer);
        const ref = { chaId: "c", chatId: "a" };
        const following = commands.followJobToEnd(
            "loading",
            ref,
            undefined,
            role === "foreign" ? { ticket: "takeover" } : {},
        );
        flushSync();
        const stop = () =>
            target.querySelector<HTMLButtonElement>(
                role === "participant"
                    ? '[aria-labelledby="cancel"]'
                    : `button[aria-label="${strings.serverJob.stopOther.label}"]`,
            );
        expect(stop()?.querySelector('[role="status"]')?.textContent).toBe(label);
        expect(stop()?.disabled).toBe(false);
        selectChat("c", "b");
        flushSync();
        expect(target.querySelector('[role="status"]')).toBeNull();
        selectChat("c", "a");
        flushSync();
        expect(stop()?.querySelector('[role="status"]')?.textContent).toBe(label);
        if (role === "participant") {
            click(stop());
            expect(abort).toHaveBeenCalledExactlyOnceWith("loading");
            expect(io.confirm).not.toHaveBeenCalled();
        } else {
            io.confirm.mockResolvedValueOnce(true);
            io.generationFetch
                .mockResolvedValueOnce(
                    Response.json({ jobId: "loading", kind: "send", owned: false, stage: "generating" }),
                )
                .mockResolvedValueOnce(Response.json({ aborted: true }));
            click(stop());
            await until(() => io.generationFetch.mock.calls.length === 2);
            expect(io.confirm).toHaveBeenCalledTimes(1);
            expect(io.generationFetch.mock.calls[1][0]).toBe("/api/generations/stop");
            expect(JSON.parse(String(io.generationFetch.mock.calls[1][1]?.body)).jobId).toBe("loading");
            expect(abort).not.toHaveBeenCalled();
        }
        finish(undefined);
        await drive(following);
        expect(target.querySelector('[role="status"]')).toBeNull();
    },
);

it("shows the selected participant job's retry label beside the Stop spinner in English and Korean", async () => {
    const { target } = await mountComposer();
    const { changeLanguage } = await import("src/lang");
    const { followedJobs } = await import("src/ts/process/serverCommands");
    const { applyGenerationEvent } = await import("src/ts/network/generationJobs");
    const ref = { chaId: "c", chatId: "a" };
    const epoch = io.server!.epoch;
    const stop = () => target.querySelector('[aria-labelledby="cancel"]');
    try {
        await changeLanguage("en");
        followedJobs.set(
            new Map([
                ["retry-job", a],
                ["other-job", b],
            ]),
        );
        applyGenerationEvent("other-job", { chaId: "c", chatId: "b" }, { type: "retry", epoch, retry: 9 });
        applyGenerationEvent("retry-job", ref, { type: "stage", epoch, stage: "generating" });
        flushSync();
        expect(stop()?.querySelector(".loadmove")).not.toBeNull();
        expect(stop()?.querySelector('[role="status"]')).toBeNull();

        applyGenerationEvent("retry-job", ref, { type: "retry", epoch, retry: 1 });
        flushSync();
        expect(stop()?.querySelector(".loadmove")?.nextElementSibling?.textContent).toBe("Retry 1");
        await changeLanguage("ko");
        applyGenerationEvent("retry-job", ref, { type: "retry", epoch, retry: 2 });
        flushSync();
        expect(stop()?.querySelector(".loadmove")?.nextElementSibling?.textContent).toBe("재시도 2회");
        applyGenerationEvent("retry-job", ref, { type: "stage", epoch, stage: "finishing" });
        applyGenerationEvent("retry-job", ref, { type: "retry", epoch, retry: null });
        flushSync();
        expect(stop()?.querySelector(".loadmove")).not.toBeNull();
        expect(stop()?.querySelector('[role="status"]')).toBeNull();
    } finally {
        followedJobs.set(new Map());
        await changeLanguage("en");
    }
});

it("offers Stop beside Send for an unfollowed lock, busy refusal, or replay, and confirms the looked-up job", async () => {
    const { target, click } = await mountComposer();
    const chat = await import("src/ts/storage/chatStore.svelte");
    const status = await import("src/ts/process/chatStatus.svelte");
    const commands = await import("src/ts/process/serverCommands");
    const transport = await import("src/ts/network/generationJobs");
    const { selectedCharacter } = await import("src/ts/storage/characterStore.svelte");
    const { get } = await import("svelte/store");
    const ref = { chaId: "c", chatId: "a" };
    const stopButton = () => target.querySelector(`[aria-label="${language.serverJob.stopOther.label}"]`);
    const dispose = status.watchChatVisibility();
    try {
        expect(stopButton()).toBeNull();
        for (const source of ["lock", "chatBusy", "replay"] as const) {
            const advisoryId = `${source}-advisory`;
            const currentId = `${source}-current`;
            io.generationFetch
                .mockReset()
                .mockResolvedValue(Response.json({ error: "Generation not found" }, { status: 404 }));
            if (source === "lock") {
                chat.noteRemoteStreaming([
                    {
                        characterId: "c",
                        id: "a",
                        streaming: [{ messageId: "a-answer", generationId: advisoryId, seq: 0 }],
                    },
                ]);
            } else {
                if (source === "chatBusy")
                    io.createJob.mockRejectedValueOnce(new transport.GenerationBusyError(advisoryId));
                else
                    io.createJob.mockResolvedValueOnce({
                        outcome: "replayed",
                        jobId: advisoryId,
                        owned: false,
                        status: {
                            jobId: advisoryId,
                            kind: "command",
                            characterId: "c",
                            chatId: "a",
                            epoch: io.server!.epoch,
                            state: "running",
                        },
                    });
                await drive(commands.runServerButton(selectedCharacter()!, "go", ref));
                expect(get(status.foreignJobs).get(a)).toBe(advisoryId);
            }
            flushSync();
            expect(stopButton()).not.toBeNull();
            expect(target.querySelector(".button-icon-send")).not.toBeNull();
            expect(get(commands.followedJobs).size).toBe(0);
            let confirm!: (yes: boolean) => void;
            io.confirm.mockReset().mockImplementation(
                () =>
                    new Promise((resolve) => {
                        confirm = resolve;
                    }),
            );
            io.generationFetch
                .mockReset()
                .mockResolvedValueOnce(
                    Response.json({ jobId: currentId, kind: "command", owned: false, stage: "memory" }),
                )
                .mockResolvedValueOnce(Response.json({ aborted: true }));
            click(stopButton());
            await until(() => io.confirm.mock.calls.length === 1);
            expect(io.generationFetch).toHaveBeenCalledTimes(1);
            const lookup = new URL(io.generationFetch.mock.calls[0][0], "https://test.invalid");
            expect(lookup.pathname).toBe("/api/generations/current");
            expect(Object.fromEntries(lookup.searchParams)).toEqual({
                characterId: "c",
                chatId: "a",
                clientId: transport.generationClientId(),
            });
            expect(io.confirm.mock.calls[0][0]).toContain(language.serverJob.stopOther.kinds.command);
            expect(io.confirm.mock.calls[0][0]).toContain(language.serverJob.stopOther.stages.memory);
            expect(transport.savedGenerationJobIds()).toEqual([]);
            expect(transport.generationPluginWorkActive()).toBe(false);
            confirm(true);
            await until(() => io.generationFetch.mock.calls.length === 2);
            const [path, request] = io.generationFetch.mock.calls[1];
            expect(path).toBe("/api/generations/stop");
            expect(request?.method).toBe("POST");
            expect(new Headers(request?.headers).get("x-resource-epoch")).toBe(io.server!.epoch);
            expect(JSON.parse(String(request?.body))).toEqual({
                characterId: "c",
                chatId: "a",
                jobId: currentId,
                clientId: transport.generationClientId(),
            });
            // A followed chat uses its ordinary owner Stop, even if an advisory mark remains.
            commands.followedJobs.set(new Map([[currentId, a]]));
            flushSync();
            expect(stopButton()).toBeNull();
            commands.followedJobs.set(new Map());
            chat.releaseFeedLocks();
            status.clearForeignJob(ref);
            flushSync();
            expect(stopButton()).toBeNull();
        }
    } finally {
        dispose();
    }
});

it("confirms a replacement after jobChanged and clears Stop when that job ends during confirmation", async () => {
    const { target, click } = await mountComposer();
    const status = await import("src/ts/process/chatStatus.svelte");
    const { get } = await import("svelte/store");
    const ref = { chaId: "c", chatId: "a" };
    status.noteForeignJob(ref, "advisory");
    flushSync();
    const confirms: ((yes: boolean) => void)[] = [];
    io.confirm.mockImplementation(() => new Promise((resolve) => confirms.push(resolve)));
    io.generationFetch
        .mockResolvedValueOnce(Response.json({ jobId: "first", kind: "send", owned: false, stage: "generating" }))
        .mockResolvedValueOnce(Response.json({ error: "jobChanged" }, { status: 409 }))
        .mockResolvedValueOnce(
            Response.json({ jobId: "replacement", kind: "command", owned: false, stage: "finishing" }),
        )
        .mockResolvedValueOnce(Response.json({ error: "idle" }, { status: 404 }));
    const stopButton = () => target.querySelector(`[aria-label="${language.serverJob.stopOther.label}"]`);
    click(stopButton());
    await until(() => confirms.length === 1);
    expect(io.generationFetch).toHaveBeenCalledTimes(1);
    confirms[0](true);
    await until(() => confirms.length === 2);
    expect(io.generationFetch).toHaveBeenCalledTimes(3);
    expect(io.confirm.mock.calls[1][0]).toContain(language.serverJob.stopOther.kinds.command);
    expect(io.confirm.mock.calls[1][0]).toContain(language.serverJob.stopOther.stages.finishing);
    expect(new URL(io.generationFetch.mock.calls[2][0], "https://test.invalid").pathname).toBe(
        "/api/generations/current",
    );
    // The server now answers idle: confirming must not issue a wider stop or retry a different id.
    confirms[1](true);
    await until(() => !get(status.foreignJobs).has(a));
    expect(io.generationFetch).toHaveBeenCalledTimes(4);
    expect([1, 3].map((i) => JSON.parse(String(io.generationFetch.mock.calls[i][1]?.body)).jobId)).toEqual([
        "first",
        "replacement",
    ]);
    expect(stopButton()).toBeNull();
    expect(target.querySelector(".button-icon-send")).not.toBeNull();
    expect(io.alertError).not.toHaveBeenCalled();
});

it("opens structured memory from the menu ahead of older flags and preserves the other algorithms", async () => {
    const { target, menu, click } = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { hypaV3ModalOpen } = await import("src/ts/stores.svelte");
    const { get } = await import("svelte/store");
    settings.ui.showMenuHypaMemoryModal = true;
    for (const [algorithm, v2, v3, label] of [
        ["structuredMemory", true, true, language.structuredMemory.panel.title],
        ["structuredMemory", false, false, language.structuredMemory.panel.title],
        ["hypaV2", true, true, language.hypaMemoryV2Modal],
        ["hypaV3", false, true, language.hypaMemoryV3Modal],
    ] as const) {
        settings.ui.memoryAlgorithmType = algorithm;
        settings.memoryTranslateMedia.supaModelType = "subModel";
        settings.memoryTranslateMedia.hypav2 = v2;
        settings.memoryTranslateMedia.hypaV3 = v3;
        hypaV3ModalOpen.set(false);
        flushSync();
        menu();
        expect(target.textContent).toContain(label);
        if (algorithm === "structuredMemory") {
            expect(target.textContent).not.toContain(language.hypaMemoryV2Modal);
            expect(target.textContent).not.toContain(language.hypaMemoryV3Modal);
        } else expect(target.textContent).not.toContain(language.structuredMemory.panel.title);
        click([...target.querySelectorAll("span")].find((node) => node.textContent.trim() === label)!.parentElement);
        expect(get(hypaV3ModalOpen)).toBe(algorithm !== "hypaV2");
    }
    hypaV3ModalOpen.set(false);
});

it("shows the structured memory and HypaV3 menu rows without the menu toggle, and HypaV2 only with it", async () => {
    const { target, menu, click } = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { hypaV3ModalOpen } = await import("src/ts/stores.svelte");
    const { get } = await import("svelte/store");
    settings.ui.showMenuHypaMemoryModal = false;
    settings.memoryTranslateMedia.supaModelType = "subModel";
    for (const [algorithm, v2, v3, label] of [
        ["structuredMemory", false, false, language.structuredMemory.panel.title],
        ["hypaV3", false, true, language.hypaMemoryV3Modal],
    ] as const) {
        settings.ui.memoryAlgorithmType = algorithm;
        settings.memoryTranslateMedia.hypav2 = v2;
        settings.memoryTranslateMedia.hypaV3 = v3;
        hypaV3ModalOpen.set(false);
        flushSync();
        menu();
        click([...target.querySelectorAll("span")].find((node) => node.textContent.trim() === label)!.parentElement);
        expect(get(hypaV3ModalOpen)).toBe(true);
    }
    settings.ui.memoryAlgorithmType = "hypaV2";
    settings.memoryTranslateMedia.hypav2 = true;
    settings.memoryTranslateMedia.hypaV3 = false;
    flushSync();
    menu();
    expect(target.textContent).not.toContain(language.hypaMemoryV2Modal);
    hypaV3ModalOpen.set(false);
});

it.each(["a foreign generation", "a pending chat read"] as const)(
    "opens HypaV2 from the chat menu without initializing memory during %s",
    async (reason) => {
        const { menu, menuItem, click } = await mountComposer();
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const { captureChatBaseline, findChat, finishIdleChatRefresh, markChatStale } =
            await import("src/ts/storage/chatStore.svelte");
        const { noteGenerationFrame } = await import("src/ts/process/generationProgress.svelte");
        const { showHypaV2Alert } = await import("src/ts/alert");
        const show = vi.mocked(showHypaV2Alert);
        settings.ui.showMenuHypaMemoryModal = true;
        settings.ui.memoryAlgorithmType = "hypaV2";
        settings.memoryTranslateMedia.hypav2 = true;
        const ref = { chaId: "c", chatId: "a" };
        const job = { jobId: "foreign-job", characterId: ref.chaId, chatId: ref.chatId };
        const generating = reason === "a foreign generation";
        if (generating) {
            noteGenerationFrame({ ...job, state: "running", kind: "send", clientId: "other-tab", startedAt: 1, at: 1 });
        } else {
            expect(markChatStale(ref)).toBe(true);
        }
        flushSync();
        menu();
        click(menuItem(language.hypaMemoryV2Modal));
        expect(show).toHaveBeenCalledTimes(1);
        expect(findChat(ref)?.hypaV2Data).toBeUndefined();

        if (generating) {
            noteGenerationFrame({ ...job, state: "ended" });
        } else {
            const data = captureChatBaseline(ref).chat;
            expect(finishIdleChatRefresh({ characterId: ref.chaId, id: ref.chatId, revision: "r1", data })).toBe(true);
        }
        flushSync();
        menu();
        click(menuItem(language.hypaMemoryV2Modal));
        expect(show).toHaveBeenCalledTimes(2);
        expect(findChat(ref)?.hypaV2Data).toEqual({ lastMainChunkID: 0, mainChunks: [], chunks: [] });
    },
);

it("renders a memory health badge with the context meter off and opens the panel on press", async () => {
    const { target, click } = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { findCharacter } = await import("src/ts/storage/characterStore.svelte");
    const { createHypaV3Preset } = await import("../../../shared/hypaV3Presets.ts");
    const { hypaV3ModalOpen } = await import("src/ts/screenVisibility");
    const { currentChatRef } = await import("src/ts/storage/chatStore.svelte");
    const { noteJobDone } = await import("src/ts/process/chatStatus.svelte");
    const { get } = await import("svelte/store");
    settings.ui.memoryAlgorithmType = "structuredMemory";
    settings.ui.contextMeter = false;
    settings.hypaV3Presets.items = [createHypaV3Preset("Memory", { structured: { fineTuning: true } }, "memory")];
    settings.hypaV3Presets.selectedId = "memory";
    Object.assign(findCharacter("c")!, { supaMemory: true });
    hypaV3ModalOpen.set(false);
    flushSync();
    // A custom writer prompt alone is not a health state.
    expect(target.querySelector("[data-memory-health-badge]")).toBeNull();
    noteJobDone(currentChatRef()!, {
        type: "error",
        epoch: "e",
        message: "over",
        status: 500,
        reason: "failed",
        code: "memoryRequiredOverCap",
    });
    flushSync();
    const badge = target.querySelector('[data-memory-health-badge="requiredOverCap"]');
    expect(badge).not.toBeNull();
    click(badge);
    expect(get(hypaV3ModalOpen)).toBe(true);
    settings.ui.memoryAlgorithmType = "none";
    flushSync();
    expect(target.querySelector("[data-memory-health-badge]")).toBeNull();
    hypaV3ModalOpen.set(false);
});

it("requests Pages' overBudget filter when pressing the pageOverBudget health badge", async () => {
    const { target, click } = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { findCharacter } = await import("src/ts/storage/characterStore.svelte");
    const { hypaV3ModalOpen } = await import("src/ts/screenVisibility");
    const { currentChatRef } = await import("src/ts/storage/chatStore.svelte");
    const { noteMemoryHealth } = await import("src/ts/process/chatStatus.svelte");
    const { takeMemoryPanelTarget } = await import("src/ts/process/structuredMemory.svelte");
    const { get } = await import("svelte/store");
    settings.ui.memoryAlgorithmType = "structuredMemory";
    settings.ui.contextMeter = false;
    Object.assign(findCharacter("c")!, { supaMemory: true });
    hypaV3ModalOpen.set(false);
    const ref = currentChatRef()!;
    noteMemoryHealth(ref, {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 0,
        unsupportedSections: 0,
        overBudgetSections: 1,
    });
    flushSync();
    const badge = target.querySelector('[data-memory-health-badge="pageOverBudget"]');
    expect(badge).not.toBeNull();
    click(badge);
    expect(get(hypaV3ModalOpen)).toBe(true);
    expect(takeMemoryPanelTarget(ref)).toEqual({ tab: "pages", filter: "overBudget" });
    settings.ui.memoryAlgorithmType = "none";
    hypaV3ModalOpen.set(false);
});

it("shows quiet threads with the meter off and no health badge until chat memory is switched off", async () => {
    const { target } = await mountComposer({
        configureChat(chat) {
            chat.memoryMode = "structuredMemory";
            chat.memoryEnabled = true;
            chat.message[1].generationInfo = {
                context: {
                    v: 1,
                    maxContext: 1000,
                    maxResponse: 100,
                    input: 250,
                    sections: [],
                    adjustment: 250,
                    attributionExact: true,
                    history: { total: 1, kept: 1, totalUser: 1, keptUser: 1, droppedTokens: 0 },
                    lore: { budgetUsed: 0, budget: 0, rejectedCount: 0, rejectedTokens: 0, active: 0 },
                    tokenScope: "scope",
                    historyDigest: "digest",
                    memory: {
                        kind: "structuredMemory",
                        tokens: 0,
                        coverage: "covered",
                        quietThreads: [{ id: "key", turns: 16 }],
                        quietTotal: 1,
                    },
                },
            };
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
    settings.ui.contextMeter = false;
    flushSync();
    const chip = () => target.querySelector<HTMLButtonElement>(".memory-thread-reminder-chip");
    expect(target.querySelector("[data-memory-health-badge]")).toBeNull();
    expect(chip()?.textContent.trim()).toBe("1");

    setChatMeta({ chaId: "c", chatId: "a" }, { memoryEnabled: false });
    flushSync();
    expect(chip()).toBeNull();
});

/** A historical two-row window whose authoritative tail is held at the read boundary. */
async function historicalComposer(
    existing?: Awaited<ReturnType<typeof mountComposer>>,
    tailRole: "user" | "char" = "user",
) {
    const ui = existing ?? (await mountComposer());
    const chat = await import("src/ts/storage/chatStore.svelte");
    const client = await import("src/ts/storage/resourceClient");
    const ref = { chaId: "c", chatId: "a" };
    const epoch = io.server!.epoch;
    const revision = `${epoch}:1:1`;
    const visible = JSON.parse(JSON.stringify(chat.findChat(ref)));
    const full = {
        ...visible,
        message: [...visible.message, { chatId: "authoritative-tail", role: tailRole, data: "Latest question" }],
    };
    chat.seedChats([{ characterId: "c", id: "a", revision }], [{ characterId: "c", ids: ["a", "b"], revision }]);
    const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce({
        epoch,
        items: [],
        chatWindows: [
            {
                characterId: "c",
                id: "a",
                revision,
                data: visible,
                trashedAt: null,
                totalMessages: 3,
                startIndex: 0,
                hasOlder: false,
                hasNewer: true,
                omittedMeta: [],
                memoCount: 0,
                oocCount: 0,
            },
        ],
    });
    expect(await drive(chat.loadChatWindow(ref, { startIndex: 0, limit: 2 }))).toBe(true);
    let resolve!: (ok: boolean) => void;
    const gate = new Promise<boolean>((done) => {
        resolve = done;
    });
    // A send from the detached window reads only windows of the live tail (its last row, then its bounded
    // tail); a whole-chat read is refused.
    read.mockImplementation(async (_refs, options) => {
        if (!(await gate)) throw new Error("Tail unavailable");
        const request = options?.chatWindows?.[0];
        if (!request || options?.chats?.length) throw new Error("Whole chat read");
        const message = full.message.slice(-Math.min(request.limit ?? full.message.length, full.message.length));
        const startIndex = full.message.length - message.length;
        return {
            epoch,
            items: [],
            chatWindows: [
                {
                    characterId: "c",
                    id: "a",
                    revision,
                    data: { ...full, message },
                    trashedAt: null,
                    totalMessages: full.message.length,
                    startIndex,
                    hasOlder: startIndex > 0,
                    hasNewer: false,
                    omittedMeta: [],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        };
    });
    return { ui, chat, ref, resolve };
}

it("disables Continue and starts no send while the displayed window has newer messages", async () => {
    const { ui, resolve } = await historicalComposer();
    const send = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat").mockResolvedValue(true);
    ui.menu();
    const button = ui.menuItem(language.continueResponse) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    ui.click(button);
    resolve(true);
    await drive(Promise.resolve());
    expect(send).not.toHaveBeenCalled();
});

it("reads the authoritative last row before an empty send checks useSayNothing", async () => {
    const { ui, chat, ref, resolve } = await historicalComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.useSayNothing = true;
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, options) => {
            options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
    ui.click(ui.target.querySelector(".button-icon-send"));
    expect(send).not.toHaveBeenCalled();
    expect(chat.findChat(ref)?.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);
    resolve(true);
    await until(() => send.mock.calls.length === 1);
    expect(chat.findChat(ref)?.message.map((message) => [message.chatId, message.data])).toEqual([
        ["a-user", "earlier question"],
        ["a-answer", "earlier answer"],
        ["authoritative-tail", "Latest question"],
    ]);
    expect(send.mock.calls[0][1]).toMatchObject({ target: ref });
    expect(io.alertError).not.toHaveBeenCalled();
});

it("asks before an empty Send posts *says nothing* and sends it only on yes", async () => {
    const ui = await mountComposer();
    const chat = await import("src/ts/storage/chatStore.svelte");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.useSayNothing = true;
    const ref = { chaId: "c", chatId: "a" };
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, options) => {
            options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
    const sendButton = ui.target.querySelector(".button-icon-send");
    ui.click(sendButton);
    await until(() => io.confirm.mock.calls.length === 1);
    expect(io.confirm).toHaveBeenCalledWith(language.sayNothingConfirm);
    await drive(Promise.resolve());
    expect(send).not.toHaveBeenCalled();
    expect(chat.findChat(ref)?.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);

    io.confirm.mockResolvedValueOnce(true);
    ui.click(sendButton);
    await until(() => send.mock.calls.length === 1);
    // The yes starts the send over without asking again.
    expect(io.confirm).toHaveBeenCalledTimes(2);
    expect(chat.findChat(ref)?.message.map((message) => [message.role, message.data])).toEqual([
        ["user", "earlier question"],
        ["char", "earlier answer"],
        ["user", "*says nothing*"],
    ]);
    expect(send.mock.calls[0][1]).toMatchObject({ target: ref });
    expect(io.alertError).not.toHaveBeenCalled();
});

it("continues the character reply and sends after a user message without asking about *says nothing*", async () => {
    const ui = await mountComposer();
    const chat = await import("src/ts/storage/chatStore.svelte");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.useSayNothing = true;
    const ref = { chaId: "c", chatId: "a" };
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, options) => {
            options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await until(() => send.mock.calls.length === 1);
    expect(send.mock.calls[0][1]).toMatchObject({ target: ref, continue: true, continueMessageId: "a-answer" });
    expect(chat.findChat(ref)?.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);

    chat.appendMessage(ref, { role: "user", data: "Next question", chatId: "next-question" });
    await until(() => ui.target.querySelector(".button-icon-send") !== null);
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => send.mock.calls.length === 2);
    expect(chat.findChat(ref)?.message.map((message) => message.chatId)).toEqual([
        "a-user",
        "a-answer",
        "next-question",
    ]);
    expect(io.confirm).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
});

it("submits an empty Continue for the existing reply with *says nothing* enabled", async () => {
    const ui = await mountComposer();
    const jobs = await loreJobs();
    const ref = { chaId: "c", chatId: "a" };
    jobs.settings.ui.useSayNothing = true;
    expect(ui.input().value).toBe("");

    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await jobs.finish(0, { stop: false });

    expect.soft(jobs.post(0)).toMatchObject({
        kind: "continue",
        context: { characterId: ref.chaId, chatId: ref.chatId, input: "", continueMessageId: "a-answer" },
    });
    expect(jobs.chat.findChat(ref)?.message.map(({ chatId, role, data }) => [chatId, role, data])).toEqual([
        ["a-user", "user", "earlier question"],
        ["a-answer", "char", "earlier answer"],
    ]);
    expect(io.confirm).not.toHaveBeenCalled();
});

it("leaves the composer untouched and sends nothing when the historical tail cannot load", async () => {
    const { ui, chat, ref, resolve } = await historicalComposer();
    const send = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat").mockResolvedValue(true);
    ui.type("Kept draft");
    ui.click(ui.target.querySelector(".button-icon-send"));
    expect(ui.input().value).toBe("Kept draft");
    resolve(false);
    await until(() => io.alertError.mock.calls.length > 0);
    expect(ui.input().value).toBe("Kept draft");
    expect(chat.findChat(ref)?.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);
    expect(send).not.toHaveBeenCalled();
});

it("sends the historical composer's submitted text and journals edits made during hydration", async () => {
    const { ui, resolve } = await historicalComposer();
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, options) => {
            options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
    ui.type("Submitted from history");
    ui.click(ui.target.querySelector(".button-icon-send"));
    expect(send).not.toHaveBeenCalled();
    ui.type("Next message while loading");
    resolve(true);
    await until(() => send.mock.calls.length === 1);

    expect.soft(send.mock.calls[0][1]?.input).toBe("Submitted from history");
    expect.soft(ui.input().value).toBe("Next message while loading");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: "Next message while loading" });
});

it("recaptures Continue's anchor from the authoritative tail after a lore-stop dialog", async () => {
    const ui = await mountComposer();
    const chat = await import("src/ts/storage/chatStore.svelte");
    const { get } = await import("svelte/store");
    const { loreBudgetStopDialog } = await import("src/ts/stores.svelte");
    const { loreBudgetStopFixture } = await import("src/ts/process/tests/loreBudgetStopFixture");
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementationOnce(async (_index, options) => {
            options?.onEnd?.({
                settled: true,
                outcome: "started",
                requestUncertain: false,
                blockedChats: [],
                loreStop: { message: "Lore budget exceeded", lore: loreBudgetStopFixture },
            });
            return false;
        })
        .mockImplementation(async (_index, options) => {
            options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await until(() => get(loreBudgetStopDialog) !== null);
    expect(send.mock.calls[0][1]?.continueMessageId).toBe("a-answer");
    // Another tab has already disabled the warning. Repeating the choice queues no metadata write.
    const ref = { chaId: "c", chatId: "a" };
    const revision = `${io.server!.epoch}:1:1`;
    chat.seedChats([{ characterId: "c", id: "a", revision }], []);
    expect(
        chat.hydrateChat({
            characterId: "c",
            id: "a",
            revision,
            data: { ...JSON.parse(JSON.stringify(chat.findChat(ref))), loreBudgetWarnOff: true },
        }),
    ).toBe(true);
    const { resolve } = await historicalComposer(ui, "char");
    get(loreBudgetStopDialog)!.resolve("warnOffAndSend");
    await drive(Promise.resolve());
    expect(send).toHaveBeenCalledTimes(1);
    resolve(true);
    await until(() => send.mock.calls.length === 2);
    expect(send.mock.calls[1][1]).toMatchObject({
        target: ref,
        continue: true,
        continueMessageId: "authoritative-tail",
    });
    expect(io.alertError).not.toHaveBeenCalled();
});

async function detachedSendComposer() {
    const h = await partialNavComposer();
    const viewport = navViewport(h.ui);
    viewport.visible(0);
    await viewport.jump(language.chatNav.next, "turn-6");
    const fullLoad = vi.spyOn(h.chat, "ensureFullChatLoaded");
    h.read.mockImplementation(async (_refs, options) => {
        if (options?.chats?.length)
            return {
                epoch: h.epoch,
                items: [],
                chats: [{ characterId: "c", id: "a", revision: h.revision, data: h.full, trashedAt: null }],
            };
        const answer = h.windowAnswer(4);
        answer.chatWindows[0].hasNewer = false;
        answer.chatWindows[0].data.message = h.full.message.slice(4);
        answer.chatWindows[0].data.message[5] = { role: "char", chatId: "turn-10", data: "Tail reply" };
        if (options?.chatWindows?.[0]?.limit === 1) {
            answer.chatWindows[0].startIndex = 9;
            answer.chatWindows[0].data.message = answer.chatWindows[0].data.message.slice(-1);
        }
        return answer;
    });
    const assertBounded = () => {
        expect(fullLoad).not.toHaveBeenCalled();
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
    };
    return { ...h, assertBounded };
}

it("keeps the reader's end on the same message after a detached refresh shifts its index", async () => {
    const { ui, chat, windowAnswer } = await partialNavComposer();
    const { visible, jump } = navViewport(ui);
    visible(0);
    await jump(language.chatNav.next, "turn-6");
    expect(transcript.readProps!().windowEnd).toBe(1);
    const answer = windowAnswer(4).chatWindows[0];
    answer.data.message = [
        { role: "user", chatId: "inserted", data: "Inserted before the end" },
        ...answer.data.message,
    ];
    answer.totalMessages = 11;
    chat.markChatStale(navRef);
    expect(chat.finishIdleChatWindowRefresh(answer, chat.issueChatReadStamp())).toBe(true);
    flushSync();
    const props = transcript.readProps!();
    expect(chat.chatWindow(navRef)?.hasNewer).toBe(true);
    expect(props.windowEnd).toBe(2);
    expect(props.messages[props.windowEnd!].chatId).toBe("turn-6");
});

it.each(["cancel", "confirm", "failed peek", "refused"] as const)(
    "handles detached empty Send with a %s without completing the history",
    async (outcome) => {
        const { ui, chat, read, assertBounded } = await detachedSendComposer();
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        settings.ui.useSayNothing = true;
        const send = vi
            .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
            .mockImplementation(async (_index, options) => {
                options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
                return true;
            });
        if (outcome === "refused") chat.setChatMeta(navRef, { modelPresetId: "missing-preset" });
        const before = JSON.parse(JSON.stringify({ chat: chat.findChat(navRef), window: chat.chatWindow(navRef) }));
        if (outcome === "failed peek") read.mockRejectedValueOnce(new Error("Tail peek unavailable"));
        io.confirm.mockResolvedValueOnce(outcome === "confirm");
        ui.click(ui.target.querySelector(".button-icon-send"));
        if (outcome === "refused") {
            const { chatBindingDialog } = await import("src/ts/stores.svelte");
            await until(() => get(chatBindingDialog) !== null);
        } else if (outcome === "failed peek") await until(() => io.alertError.mock.calls.length > 0);
        else
            await until(() =>
                outcome === "confirm" ? send.mock.calls.length === 1 : io.confirm.mock.calls.length === 1,
            );
        await drive(Promise.resolve());
        assertBounded();
        if (outcome === "confirm") {
            expect(chat.chatWindow(navRef)).toMatchObject({ startIndex: 4, hasOlder: true, hasNewer: false });
            expect(chat.findChat(navRef)?.message.map((row) => row.data)).toEqual([
                "Turn 5",
                "Turn 6",
                "Turn 7",
                "Turn 8",
                "Turn 9",
                "Tail reply",
                "*says nothing*",
            ]);
            expect(transcript.readProps!().windowEnd).toBeNull();
            expect(read.mock.calls.some(([, options]) => options?.chatWindows?.[0]?.limit === 80)).toBe(true);
        } else {
            expect({ chat: chat.findChat(navRef), window: chat.chatWindow(navRef) }).toEqual(before);
            expect(transcript.readProps!().windowEnd).toBe(1);
            expect(transcript.readProps!().messages[1].chatId).toBe("turn-6");
            expect(send).not.toHaveBeenCalled();
        }
        if (outcome === "cancel" || outcome === "confirm")
            expect(io.confirm).toHaveBeenCalledExactlyOnceWith(language.sayNothingConfirm);
        else expect(io.confirm).not.toHaveBeenCalled();
    },
);

it("sends captured text from a detached window on a bounded tail and retains newer typing", async () => {
    const { ui, chat, read, assertBounded, revision } = await detachedSendComposer();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const original = read.getMockImplementation()!;
    read.mockImplementation(async (...args) => {
        await gate;
        return original(...args);
    });
    io.createJob.mockImplementation(() => new Promise(() => {}));
    ui.type("Submitted from history");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => read.mock.calls.length > 0);
    ui.type("Typed while the tail loads");
    release();
    await until(() => io.createJob.mock.calls.length === 1);
    assertBounded();
    expect(io.createJob.mock.calls[0][0].context.input).toBe("Submitted from history");
    expect(ui.input().value).toBe("Typed while the tail loads");
    expect(chat.chatWindow(navRef)).toMatchObject({ startIndex: 4, hasNewer: false });
    expect(transcript.readProps!().windowEnd).toBeNull();
    // The tail read names the held body revision, so an unchanged chat answers without its metadata.
    expect(read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toEqual([
        { characterId: "c", id: "a", limit: 80, omitMeta: [], metaIfNotRevision: revision },
    ]);
    ui.hide();
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: "Typed while the tail loads" });
});

it.each(["Continue", "Send"] as const)(
    "repeats %s after a lore stop on a bounded tail when the reader detached",
    async (action) => {
        const ui = await mountComposer({
            configureChat: (chat) => {
                chat.loreBudgetWarnOff = true;
            },
        });
        const chat = await import("src/ts/storage/chatStore.svelte");
        const client = await import("src/ts/storage/resourceClient");
        const { loreBudgetStopDialog } = await import("src/ts/stores.svelte");
        const { loreBudgetStopFixture } = await import("src/ts/process/tests/loreBudgetStopFixture");
        const initialRevision = `${io.server!.epoch}:1:1`;
        chat.seedChats([{ characterId: "c", id: "a", revision: initialRevision }], []);
        const send = vi
            .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
            .mockImplementationOnce(async (_index, options) => {
                if (action === "Send") {
                    const held = JSON.parse(JSON.stringify(chat.findChat(navRef))) as Chat;
                    expect(
                        chat.hydrateChat({
                            characterId: "c",
                            id: "a",
                            revision: initialRevision,
                            data: {
                                ...held,
                                message: [
                                    ...held.message,
                                    { role: "user", chatId: options!.userMessageId!, data: options!.input! },
                                ],
                            },
                        }),
                    ).toBe(true);
                }
                options?.onEnd?.({
                    settled: true,
                    outcome: "started",
                    requestUncertain: false,
                    blockedChats: [],
                    loreStop: { message: "Lore budget exceeded", lore: loreBudgetStopFixture },
                });
                return false;
            })
            .mockImplementation(async (_index, options) => {
                options?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
                return true;
            });
        if (action === "Continue") {
            ui.menu();
            ui.click(ui.menuItem(language.continueResponse));
        } else {
            ui.type("Repeat this send");
            ui.click(ui.target.querySelector(".button-icon-send"));
        }
        await until(() => get(loreBudgetStopDialog) !== null);
        const full = JSON.parse(JSON.stringify(chat.findChat(navRef))) as Chat;
        const epoch = io.server!.epoch;
        const revision = `${epoch}:1:1`;
        chat.seedChats([{ characterId: "c", id: "a", revision }], []);
        const answer = (tail: boolean) => ({
            epoch,
            items: [],
            chatWindows: [
                {
                    characterId: "c",
                    id: "a",
                    revision,
                    data: {
                        ...full,
                        message: tail
                            ? [{ role: "char" as const, chatId: "latest-reply", data: "Latest reply" }]
                            : full.message,
                    },
                    trashedAt: null,
                    totalMessages: 100,
                    startIndex: tail ? 99 : 0,
                    hasOlder: tail,
                    hasNewer: !tail,
                    omittedMeta: [],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        });
        const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce(answer(false));
        await drive(chat.loadChatWindow(navRef, { startIndex: 0, limit: 2 }));
        read.mockClear().mockResolvedValue(answer(true));
        const fullLoad = vi.spyOn(chat, "ensureFullChatLoaded");
        get(loreBudgetStopDialog)!.resolve("warnOffAndSend");
        await until(() => send.mock.calls.length === 2);
        expect(fullLoad).not.toHaveBeenCalled();
        expect(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
        expect(read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toEqual([
            { characterId: "c", id: "a", limit: 80, omitMeta: [], metaIfNotRevision: revision },
        ]);
        expect(chat.chatWindow(navRef)?.hasNewer).toBe(false);
        expect(transcript.readProps!().windowEnd).toBeNull();
        expect(send.mock.calls[1][1]).toMatchObject(
            action === "Continue"
                ? { continue: true, continueMessageId: "latest-reply" }
                : { input: "Repeat this send" },
        );
    },
);

it.each(["confirm", "decline", "reply arrived during install"] as const)(
    "keeps typing and attachments added after empty Enter when the placeholder decision is %s",
    async (outcome) => {
        const { ui, chat, read, windowAnswer, assertBounded } = await detachedSendComposer();
        await useHttpCreation();
        io.generationFetch.mockImplementation(() => new Promise<Response>(() => {}));
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        settings.ui.useSayNothing = true;
        settings.ui.sendKeyDesktop = "enter";
        vi.spyOn(await import("src/ts/process/files/multisend"), "postChatFile").mockResolvedValue([
            { type: "asset", data: "next-file" },
        ]);
        vi.spyOn(await import("src/ts/process/files/inlays"), "getInlayMedia").mockResolvedValue(null);
        const peek = deferred();
        const answer = deferred<boolean>();
        io.confirm.mockReturnValueOnce(answer.promise);
        const getRows = read.getMockImplementation()!;
        read.mockClear().mockImplementationOnce(async (...args) => {
            await peek.promise;
            // A user tail needs no confirmation until the install reveals a new character reply.
            return outcome === "reply arrived during install" ? windowAnswer(9, 1) : getRows(...args);
        });

        const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
        ui.input().dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(true);
        await until(() => read.mock.calls.length === 1);
        expect(read.mock.calls[0][1]?.chatWindows?.[0]?.limit).toBe(1);
        expect(ui.input().readOnly).toBe(false);
        ui.type("I was");
        ui.menu();
        ui.click(ui.menuItem(language.postFile));
        const remove = () => ui.target.querySelector(`button[aria-label="${language.removeAttachment}"]`);
        await until(() => remove() !== null);
        expect(io.confirm).not.toHaveBeenCalled();
        peek.resolve();
        await until(() => io.confirm.mock.calls.length > 0 || createPosts().length > 0);
        expect(io.confirm).toHaveBeenCalledExactlyOnceWith(language.sayNothingConfirm);
        expect(createPosts()).toEqual([]);
        const accepted = outcome !== "decline";
        answer.resolve(accepted);
        if (accepted) await until(() => createPosts().length === 1);
        await drive(Promise.resolve());

        assertBounded();
        expect(io.alertError).not.toHaveBeenCalled();
        expect(createPosts().map((post) => post.context.input)).toEqual(accepted ? [""] : []);
        expect(chat.findChat(navRef)?.message.at(-1)?.data).toBe(accepted ? "*says nothing*" : "Turn 6");
        expect(ui.input().value).toBe("I was");
        expect(remove()).not.toBeNull();
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: "I was", files: ["next-file"] });
    },
);

it("rechecks the binding after confirmation without running a later slash command", async () => {
    const { ui, chat, ref, resolve } = await historicalComposer(undefined, "char");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { chatBindingDialog } = await import("src/ts/stores.svelte");
    const command = vi.spyOn(await import("src/ts/process/command"), "processMultiCommand");
    settings.ui.useSayNothing = true;
    const answer = deferred<boolean>();
    io.confirm.mockReturnValueOnce(answer.promise);
    ui.click(ui.target.querySelector(".button-icon-send"));
    ui.type("/send still typing");
    resolve(true);
    await until(() => io.confirm.mock.calls.length === 1);
    chat.setChatMeta(ref, { modelPresetId: "missing-preset" });
    answer.resolve(true);
    await drive(answer.promise);
    expect(command).not.toHaveBeenCalled();
    expect(get(chatBindingDialog)).toEqual(ref);
    expect(io.createJob).not.toHaveBeenCalled();
    expect(chat.chatWindow(ref)?.hasNewer).toBe(true);
    expect(ui.input().value).toBe("/send still typing");
});
