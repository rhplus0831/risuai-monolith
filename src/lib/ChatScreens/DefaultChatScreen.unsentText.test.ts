// @vitest-environment happy-dom

import type { Chat } from "../../../shared/database";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import type { DraftJournal } from "src/ts/storage/draftJournal";
import {
    a,
    attachHookAudio,
    drive,
    flushSync,
    loreJobs,
    mount,
    mountComposer,
    mountHookComposer,
    selectChat,
    setupComposerTests,
    unmount,
    until,
} from "./tests/defaultChatScreenHarness";

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: io.selectFiles,
}));
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

setupComposerTests(io, transcript);

// Text typed into the message box and not sent yet, or whose send failed: it must survive the visits that close
// the chat screen (Settings, the character grid), a reload, and what another window does with the same text.

it("keeps unsent text through a Settings visit while the browser stores no drafts", async () => {
    const ui = await mountComposer();
    vi.spyOn(ui.journal, "putComposer").mockResolvedValue("failed");
    ui.type("Only on this page");
    // Settings and the character grid unmount the chat screen.
    await ui.remount();
    expect(ui.input().value).toBe("Only on this page");
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    await ui.remount();
    selectChat("c", "a");
    flushSync();
    expect(ui.input().value).toBe("Only on this page");
});

/** Another window of this browser, at the level of the rows both windows share. */
async function inAnotherWindow(act: (journal: DraftJournal) => Promise<unknown>) {
    const { createDraftJournal } = await import("src/ts/storage/draftJournal");
    const session = new Map<string, string>();
    const journal = createDraftJournal({
        storage: () =>
            ({
                getItem: (key: string) => session.get(key) ?? null,
                setItem: (key: string, value: string) => void session.set(key, value),
            }) as unknown as Storage,
    });
    expect(await drive(journal.start())).toBe(true);
    await act(journal);
    await drive(journal.close());
}

/** The chat gets a message that another window has sent. */
async function receive(data: string) {
    const { chat } = await loreJobs();
    const current = JSON.parse(JSON.stringify(chat.findChat({ chaId: "c", chatId: "a" }))) as Chat;
    current.message.push({ role: "user", data, chatId: "sent-there" });
    chat.acceptRemoteChat({ characterId: "c", id: "a", revision: `${io.server!.epoch}:1:1`, data: current });
    flushSync();
}

it.each([
    ["went on with it", "First sentence. And a second one."],
    ["sent it", ""],
])("shows what is stored after a Settings visit when another window %s", async (action, left) => {
    const ui = await mountComposer();
    ui.type("First sentence.");
    ui.hide();
    const stored = (await drive(ui.journal.readComposer(a)))!;
    expect(stored).toMatchObject({ input: "First sentence." });
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    // Settings and the character grid unmount the chat screen.
    await ui.remount();
    await until(() => ui.input().value === "B from a previous page");
    const { writerId, writerVersion, ...value } = stored;
    await inAnotherWindow(async (journal) => {
        if (action === "went on with it") {
            const longer = { ...value, input: left, writerId: "another-window", writerVersion: 1 };
            await drive(journal.putComposer(a, longer));
            return;
        }
        const send = { ...value, state: "sending" as const, userMessageId: "sent-there" };
        const shown = { writerId: writerId!, writerVersion: writerVersion! };
        await drive(journal.putComposerSend(a, send, undefined, shown));
        await drive(journal.settleComposerSend(a, "sent-there"));
    });
    if (action === "sent it") await receive("First sentence.");
    selectChat("c", "a");
    flushSync();
    // The page's own copy shows until the stored text was read again.
    expect(ui.input().value).toBe("First sentence.");
    await until(() => ui.input().value === left);
    ui.type(`${left} Written here.`);
    ui.hide();
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: `${left} Written here.` });
    expect(await drive(ui.journal.listDrafts())).toEqual([]);
});

it.each([
    ["took its place", "Typed there"],
    ["was sent over it", ""],
])(
    "offers the text typed here once for review when another window's own %s during a Settings visit",
    async (end, left) => {
        const ui = await mountComposer();
        ui.type("Typed here");
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: "Typed here" });
        selectChat("c", "b");
        flushSync();
        await until(() => ui.input().value === "B from a previous page");
        await ui.remount();
        await until(() => ui.input().value === "B from a previous page");
        const stamp = { writerId: "another-window", writerVersion: 1 };
        const theirs = { input: "Typed there", translate: "", files: [] };
        await inAnotherWindow(async (journal) => {
            await drive(journal.putComposer(a, { ...theirs, ...stamp }));
            if (end === "took its place") return;
            const send = { ...theirs, state: "sending" as const, userMessageId: "sent-there" };
            await drive(journal.putComposerSend(a, send, undefined, stamp));
            await drive(journal.settleComposerSend(a, "sent-there"));
        });
        if (end === "was sent over it") await receive("Typed there");
        const { default: ReloadNotice } = await import("../Others/ReloadNotice.svelte");
        const notice = mount(ReloadNotice, { target: ui.target });
        const button = (label: string) =>
            [...ui.target.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
        const backToChat = async () => {
            selectChat("c", "a");
            flushSync();
            await until(() => ui.input().value === left);
            await until(() => button(language.recoveryDrafts.review) !== undefined);
        };
        try {
            await backToChat();
            await ui.remount();
            await backToChat();
            ui.click(button(language.recoveryDrafts.review)!);
            await until(() => button(language.apply)?.disabled === false);
            const listed = [...ui.target.querySelectorAll('[role="dialog"] li')].map((node) => node.textContent);
            expect(listed).toEqual([expect.stringContaining("Typed here")]);
            ui.type("");
            ui.click(button(language.apply)!);
            await until(() => ui.input().value === "Typed here");
            await ui.remount();
            await until(() => ui.input().value === "Typed here");
            expect(button(language.recoveryDrafts.review)).toBeUndefined();
        } finally {
            await unmount(notice);
        }
    },
);

it("offers the saved message for review when something was typed before it came back", async () => {
    const ui = await mountComposer();
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    const saved = { input: "Saved before the reload", translate: "", files: [], userMessageId: "unconfirmed" };
    await drive(ui.journal.putComposer(a, saved));
    const asked = vi
        .spyOn(await import("src/ts/storage/chatStore.svelte"), "loadChatMessageRows")
        .mockImplementation(() => new Promise(() => {}));
    const { recoveryDrafts } = await import("src/ts/storage/recoveryDrafts.svelte");
    const { default: ReloadNotice } = await import("../Others/ReloadNotice.svelte");
    const notice = mount(ReloadNotice, { target: ui.target });
    const button = (label: string) =>
        [...ui.target.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
    try {
        selectChat("c", "a");
        flushSync();
        await until(() => asked.mock.calls.length > 0);
        expect(ui.input().value).toBe("");
        ui.type("Typed before it was back");
        await until(() => button(language.recoveryDrafts.review) !== undefined);
        expect(ui.input().value).toBe("Typed before it was back");
        ui.click(button(language.recoveryDrafts.review)!);
        await until(() => button(language.apply)?.disabled === false);
        expect(ui.target.querySelector('[role="dialog"] li')?.textContent).toContain(saved.input);
        ui.type("");
        ui.click(button(language.apply)!);
        await until(() => !recoveryDrafts.isOpen);
        expect(ui.input().value).toBe(saved.input);
        expect(await drive(ui.journal.readComposer(a))).toMatchObject(saved);
    } finally {
        await unmount(notice);
    }
});

it("keeps a new original through a Settings visit when the failed draft send had arrived after all", async () => {
    const ui = await mountHookComposer();
    const [reviewed, next] = ["Reviewed text", "Original of the next message"];
    ui.enter(ui.input(), "First original");
    ui.enter(ui.draft()!, reviewed);
    io.createJob.mockRejectedValueOnce(new Error("create answer lost"));
    ui.click(ui.sendDraft());
    await until(() => ui.draft()?.value === reviewed && !ui.sendDraft().disabled);
    ui.enter(ui.input(), next);
    const { userMessageId } = io.createJob.mock.calls[0][0].context;
    const jobs = await loreJobs();
    const current = JSON.parse(JSON.stringify(jobs.chat.findChat({ chaId: "c", chatId: "a" }))) as Chat;
    current.message.push({ role: "user", data: reviewed, chatId: userMessageId });
    const revision = `${io.server!.epoch}:1:1`;
    jobs.chat.acceptRemoteChat({ characterId: "c", id: "a", revision, data: current });
    flushSync();
    await ui.remount();
    await until(() => ui.draft()?.value === "");
    expect(ui.input().value).toBe(next);
    const stored = await drive(ui.journal.readComposer(a));
    expect(stored).toMatchObject({ input: next });
    expect(stored).not.toHaveProperty("userMessageId");
});

/** A send from the translation box: the main box holds the translation of what was typed below it. */
async function sendTranslation() {
    const ui = await mountHookComposer({ configureChat: () => {} });
    ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();
    ui.enter(ui.translation()!, "직접 쓴 글");
    ui.enter(ui.input(), "Its translation");
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => io.createJob.mock.calls.length === 1);
    expect(ui.boxes()).toEqual(["", "", ""]);
    const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
    const fail = async () => {
        refuse(new Error("server not reached"));
        await until(() => !isChatBusy({ chaId: "c", chatId: "a" }));
    };
    const { userMessageId } = io.createJob.mock.calls[0][0].context;
    return { ui, fail, sent: { input: "Its translation", translate: "직접 쓴 글", userMessageId } };
}

it.each(["the chat stays open", "another chat is shown", "Settings was opened", "the page was reloaded"])(
    "gives back the typed text with its translation after a failed send when %s",
    async (meanwhile) => {
        const { ui, fail, sent } = await sendTranslation();
        let shown = ui;
        if (meanwhile === "another chat is shown") {
            selectChat("c", "b");
            flushSync();
            await fail();
            selectChat("c", "a");
            flushSync();
        } else if (meanwhile === "Settings was opened") {
            await ui.remount();
            await fail();
            // The screen that sees the send fail is the closed one: the text shows at the next visit.
            await ui.remount();
        } else if (meanwhile === "the page was reloaded") {
            shown = await mountHookComposer({ reload: true, configureChat: () => {} });
            shown.settings.memoryTranslateMedia.useAutoTranslateInput = true;
            flushSync();
        } else await fail();
        await until(() => shown.input().value === sent.input);
        expect(shown.boxes()).toEqual([sent.input, "", sent.translate]);
        shown.hide();
        expect(await drive(shown.journal.readComposer(a))).toMatchObject(sent);
        expect(await drive(shown.journal.readComposerSend(a))).toBeNull();
    },
);

it.each(["main", "translation"])(
    "leaves what was typed into the %s box during a send alone when that fails, and gives the send back later",
    async (typedInto) => {
        const { ui, fail, sent } = await sendTranslation();
        const box = () => (typedInto === "main" ? ui.input() : ui.translation()!);
        ui.enter(box(), "The next message");
        const next = ui.boxes();
        await fail();
        expect(ui.boxes()).toEqual(next);
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: next[0], translate: next[2] });
        expect(await drive(ui.journal.readComposerSend(a))).toMatchObject(sent);
        ui.enter(box(), "");
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toBeNull();
        selectChat("c", "b");
        flushSync();
        selectChat("c", "a");
        flushSync();
        await until(() => ui.input().value === sent.input);
        expect(ui.boxes()).toEqual([sent.input, "", sent.translate]);
    },
);

it("repeats a failed send with its typed text, and keeps its attachment when that text is corrected", async () => {
    const ui = await mountComposer({
        configureChat: (chat) => {
            chat.autoTranslate = true;
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    vi.spyOn(await import("src/ts/process/request/request"), "requestChatData")
        .mockResolvedValueOnce({ type: "success", result: "hi you" })
        .mockResolvedValueOnce({ type: "success", result: "good evening" });
    Object.assign(settings.memoryTranslateMedia, {
        useAutoTranslateInput: true,
        translatorType: "llm",
        translator: "ko",
        llmTranslationTarget: "message",
    });
    flushSync();
    const box = () => ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
    const translated = async (typed: string, result: string) => {
        box().value = typed;
        box().dispatchEvent(new Event("input", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(1500);
        await until(() => ui.input().value === result);
    };
    await translated("안녕", "hi you");
    const tag = `{{inlayed::${(await attachHookAudio(ui))[0]}}}`;
    io.createJob.mockRejectedValue(new Error("server not reached"));
    for (const attempt of [1, 2]) {
        ui.click(ui.target.querySelector(".button-icon-send"));
        await until(() => io.createJob.mock.calls.length === attempt && ui.input().value !== "");
        expect([ui.input().value, box().value]).toEqual(["hi you" + tag, "안녕"]);
    }
    const [first, second] = io.createJob.mock.calls.map(([job]) => job.context);
    const { input, inputOriginal, userMessageId } = first;
    expect(inputOriginal).toBe("안녕" + tag);
    expect(second).toMatchObject({ input, inputOriginal, userMessageId });
    await translated("좋은 저녁", "good evening" + tag);
});

/** The screen with Auto Translate Input on and the LLM as translator, whose requests go to `translate`. */
async function mountTranslating(options: Parameters<typeof mountHookComposer>[0] = {}) {
    const ui = await mountHookComposer({
        ...options,
        configureChat: (chat) => {
            chat.autoTranslate = true;
            options.configureChat?.(chat);
        },
    });
    const translate = vi.spyOn(await import("src/ts/process/request/request"), "requestChatData");
    if (!options.reload) await drive((await import("src/ts/translator/translator")).clearLLMCache());
    Object.assign(ui.settings.memoryTranslateMedia, {
        useAutoTranslateInput: true,
        translatorType: "llm",
        translator: "ko",
        llmTranslationTarget: "message",
    });
    // The page opens with these settings.
    await ui.remount();
    const typeOriginal = (text: string) => {
        ui.translation()!.value = text;
        ui.translation()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const send = () => ui.click(ui.target.querySelector(".button-icon-send"));
    return { ...ui, translate, typeOriginal, send };
}
const translation = (result: string) => ({ type: "success" as const, result });

it.each([
    ["before its translation came", ""],
    ["after its translation failed", ""],
    ["while more of it was typed than translated", "hi"],
])("sends typed text whole that a reload had caught %s, and translates nothing before Send", async (state, shown) => {
    const lost = await mountTranslating();
    if (shown) {
        lost.translate.mockResolvedValueOnce(translation(shown));
        lost.typeOriginal("안녕");
        await until(() => lost.input().value === shown);
    }
    if (state === "after its translation failed") lost.translate.mockResolvedValueOnce({ type: "fail", result: "no" });
    else lost.translate.mockReturnValueOnce(new Promise(() => {}));
    lost.typeOriginal("안녕하세요");
    await until(() => lost.translate.mock.calls.length === (shown ? 2 : 1));
    lost.hide();
    const ui = await mountTranslating({ reload: true });
    ui.translate.mockResolvedValue(translation("hello"));
    await until(() => ui.translation()!.value === "안녕하세요");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ui.boxes()).toEqual([shown, "", "안녕하세요"]);
    expect(ui.translate).not.toHaveBeenCalled();
    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    ui.send();
    await until(() => io.createJob.mock.calls.length === 1);
    expect(io.createJob.mock.calls[0][0].context).toMatchObject({ input: "hello", inputOriginal: "안녕하세요" });
    expect(ui.translate).toHaveBeenCalledTimes(1);
    expect(io.confirm).not.toHaveBeenCalled();
});

it("sends typed text whole that Apply has brought back without its translation", async () => {
    const ui = await mountTranslating();
    const value = { input: "", translate: "안녕하세요", files: [], pair: { fileTagsLength: 0 } };
    await drive(ui.journal.fileComposer(a, value, Date.now()));
    const [entry] = await drive(ui.journal.listDrafts());
    const { applyRecoveryDraft } = await import("src/ts/storage/journalRecovery");
    await drive(applyRecoveryDraft(entry));
    expect(ui.boxes()).toEqual(["", "", "안녕하세요"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ui.translate).not.toHaveBeenCalled();
    ui.translate.mockResolvedValueOnce(translation("hello"));
    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    ui.send();
    await until(() => io.createJob.mock.calls.length === 1);
    expect(io.createJob.mock.calls[0][0].context).toMatchObject({ input: "hello", inputOriginal: "안녕하세요" });
});

it.each([
    ["안녕하세요", "hello"],
    ["안녕하세요 여러분", "hello everyone"],
])("sends the original again that a failed Send Draft has given back: %j as %j", async (inputOriginal, input) => {
    const ui = await mountTranslating({ configureChat: (chat) => (chat.draftHookId = "draft-hook") });
    ui.translate.mockResolvedValueOnce(translation("hello")).mockResolvedValueOnce(translation(input));
    ui.typeOriginal("안녕하세요");
    await until(() => ui.input().value === "hello");
    ui.enter(ui.draft()!, "Reviewed");
    // Send Draft does not wait for the translation of what was typed since.
    if (input !== "hello") ui.typeOriginal(inputOriginal);
    io.createJob.mockRejectedValueOnce(new Error("server not reached"));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 1 && ui.draft()?.value === "Reviewed");
    expect(ui.boxes()).toEqual(["hello", "Reviewed", inputOriginal]);
    // Without the hook, Send takes the main box.
    ui.settings.inputHooks = [];
    flushSync();
    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    ui.send();
    await until(() => io.createJob.mock.calls.length === 2);
    expect(io.createJob.mock.calls[1][0].context).toMatchObject({ input, inputOriginal });
});
