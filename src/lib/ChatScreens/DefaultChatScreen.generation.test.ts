// @vitest-environment happy-dom

import { loreBudgetStopFixture } from "src/ts/process/tests/loreBudgetStopFixture";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import {
    a,
    createPosts,
    drive,
    flushSync,
    loreJobs,
    mountComposer,
    selectChat,
    setupComposerTests,
    until,
    useHttpCreation,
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

function endedReplay(terminal: Record<string, unknown>) {
    return Response.json({
        jobId: `job-${createPosts().length}`,
        replayed: true,
        owned: true,
        status: {
            jobId: `job-${createPosts().length}`,
            kind: "send",
            characterId: "c",
            chatId: "a",
            epoch: io.server!.epoch,
            state: "ended",
            terminal: { epoch: io.server!.epoch, ...terminal },
        },
    });
}

it("counts each send immediately without a usage-only save before job creation", async () => {
    await mountComposer();
    const sync = await import("src/ts/storage/resourceSync.svelte");
    const { sendChatOnServer } = await import("src/ts/process/serverGeneration");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const server = io.server!;
    sync.startResourceSync();
    onTestFinished(() => sync.stopResourceSync());
    await drive(sync.flushResources());
    server.requests.length = 0;
    io.createJob.mockResolvedValue({ outcome: "cancelled" });
    const send = () => drive(sendChatOnServer({ target: { chaId: "c", chatId: "a" }, input: "hello" }));
    for (let count = 1; count <= 3; count++) {
        await send();
        expect(settings.statics.messages).toBe(count);
    }
    expect(io.createJob).toHaveBeenCalledTimes(3);
    expect(server.batchCount()).toBe(0);
    await until(() => server.data("statics", "main")?.messages === 3);
    expect(server.batchCount()).toBe(1);
    expect(server.data("statics", "main")).toMatchObject({ messages: 3 });

    settings.ui.loreBudgetStop = true;
    await send();
    expect(server.batchCount()).toBe(2);
    expect(server.data("statics", "main")).toMatchObject({ messages: 4 });
    expect(server.data("ui", "main")).toMatchObject({ loreBudgetStop: true });
});

it.each(["send", "continue", "empty continue"])(
    "repeats a stopped %s with its original input and message id under a new request id",
    async (action) => {
        const { target, input, type, click, menu, menuItem } = await mountComposer();
        const jobs = await loreJobs();
        const text = action === "empty continue" ? "" : "Keep this exact input";
        type(text);
        if (action === "send") click(target.querySelector(".button-icon-send"));
        else {
            menu();
            click(menuItem(language.continueResponse));
        }
        await jobs.finish(0);
        const first = jobs.post(0);
        expect(first.context.stopOverLoreBudget).toBe(true);
        expect(first.kind).toBe(action === "send" ? "send" : "continue");
        const dialog = await jobs.dialog();
        expect(dialog.ref).toEqual({ chaId: "c", chatId: "a" });
        expect(dialog.stop).toEqual(loreBudgetStopFixture);
        expect(dialog.messageKept).toBe(text !== "");
        expect(input().value).toBe("");
        expect(io.alertError).not.toHaveBeenCalled();
        // Text entered while the dialog is open must not replace the stopped request's input.
        type("Next message");
        dialog.resolve("warnOffAndSend");
        await until(() => createPosts().length === 2);
        const repeated = jobs.post(1);
        expect(jobs.chat.findChat({ chaId: "c", chatId: "a" })?.loreBudgetWarnOff).toBe(true);
        expect(repeated.kind).toBe(first.kind);
        expect(repeated.context.input).toBe(text);
        if (text) {
            expect(first.context.userMessageId).toEqual(expect.any(String));
            expect(repeated.context.userMessageId).toBe(first.context.userMessageId);
        } else expect(repeated.context).not.toHaveProperty("userMessageId");
        expect(repeated.requestId).toEqual(expect.any(String));
        expect(repeated.requestId).not.toBe(first.requestId);
        expect(repeated.context).not.toHaveProperty("stopOverLoreBudget");
        await jobs.finish(1, { stop: false });
        expect(input().value).toBe("Next message");
    },
);

it("closes a stopped send without another request or a chat opt-out", async () => {
    const { target, type, click } = await mountComposer();
    const jobs = await loreJobs();
    type("Keep the message, close the warning");
    click(target.querySelector(".button-icon-send"));
    await jobs.finish(0);
    (await jobs.dialog()).resolve("close");
    await vi.advanceTimersByTimeAsync(0);
    expect(createPosts()).toHaveLength(1);
    expect(jobs.chat.findChat({ chaId: "c", chatId: "a" })?.loreBudgetWarnOff).not.toBe(true);
    expect(jobs.shown()).toBeNull();
    expect(io.alertError).not.toHaveBeenCalled();
});

it("alerts instead of opening a lore dialog when the unlanded input returns to the composer", async () => {
    const { target, input, type, click } = await mountComposer();
    const jobs = await loreJobs();
    type("This input did not land");
    click(target.querySelector(".button-icon-send"));
    await jobs.finish(0, { landInput: false });
    expect(input().value).toBe("This input did not land");
    expect(jobs.shown()).toBeNull();
    expect(io.alertError).toHaveBeenCalledExactlyOnceWith("Activated lorebook entries exceeded the token limit.");
    expect(createPosts()).toHaveLength(1);
});

it("keeps a multi-reply turn and its variables intact while admission is pending and after refusal", async () => {
    const ref = { chaId: "c", chatId: "a" };
    const replies = [
        { chatId: "reply-a", role: "char" as const, saying: "speaker-a", data: "First reply" },
        {
            chatId: "reply-b",
            role: "char" as const,
            saying: "speaker-b",
            data: "Second reply",
            scriptstateCheckpoint: {
                before: { $counter: "0", $edited: "before" },
                after: { $counter: "2", $edited: "reply" },
            },
        },
    ];
    const ui = await mountComposer({
        configureChat: (chat) => {
            chat.message = [chat.message[0], ...replies];
            chat.scriptstate = { $counter: "2", $edited: "by hand" };
        },
    });
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    // Keep the unload hold until admission settles: an accepted reroll may remove this reply bundle.
    const releaseUnload = vi.fn();
    const holdUnload = vi
        .spyOn(await import("src/ts/storage/resourceSync.svelte"), "holdUnloadWarning")
        .mockReturnValue(releaseUnload);
    let fail!: (error: Error) => void;
    io.createJob.mockImplementation(
        () =>
            new Promise((_resolve, reject) => {
                fail = reject;
            }),
    );
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    await until(() => io.createJob.mock.calls.length === 1);
    expect(io.createJob.mock.calls[0][0].context.rerollMessageId).toBeUndefined();
    expect(io.createJob.mock.calls[0][0]).toMatchObject({ kind: "reroll", requestId: expect.any(String) });
    expect(findChat(ref)!.message.slice(1)).toEqual(replies);
    expect(findChat(ref)!.scriptstate).toEqual({ $counter: "2", $edited: "by hand" });
    expect(holdUnload).toHaveBeenCalledTimes(1);
    expect(releaseUnload).not.toHaveBeenCalled();
    const { GenerationCreateError } = await import("src/ts/network/generationJobs");
    fail(new GenerationCreateError(new Error("refused before dispatch"), false));
    await until(() => findChat(ref)!.message.at(-1)?.chatId === "reply-b");
    expect(findChat(ref)!.message.slice(1)).toEqual(replies);
    expect(findChat(ref)!.scriptstate).toEqual({ $counter: "2", $edited: "by hand" });
    await until(() => releaseUnload.mock.calls.length > 0);
    expect(holdUnload).toHaveBeenCalledTimes(1);
});

it("holds a single reply's reroll for the feed's hello, ignores a second press, and then rerolls in place", async () => {
    const ref = { chaId: "c", chatId: "a" };
    const ui = await mountComposer();
    const feed = await import("src/ts/network/eventFeed");
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    const inPlace = vi.spyOn(feed, "serverRerollsInPlace").mockReturnValue(false);
    let hello!: (inPlace: boolean) => void;
    const wait = vi.spyOn(feed, "awaitServerRerollsInPlace").mockImplementation(
        () =>
            new Promise((resolve) => {
                hello = resolve;
            }),
    );
    const holdUnload = vi.spyOn(await import("src/ts/storage/resourceSync.svelte"), "holdUnloadWarning");
    const sends = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ settled: true, outcome: "refused", requestUncertain: false, blockedChats: [] });
            return false;
        });
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    await drive(Promise.resolve());
    expect(wait).toHaveBeenCalledTimes(1);
    expect(sends).not.toHaveBeenCalled();
    expect(findChat(ref)!.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);
    inPlace.mockReturnValue(true);
    hello(true);
    await until(() => sends.mock.calls.length === 1);
    await drive(Promise.resolve());
    expect(sends.mock.calls[0][1]).toMatchObject({ target: ref, rerollMessageId: "a-answer" });
    expect(holdUnload).not.toHaveBeenCalled();
    expect(findChat(ref)!.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer"]);
});

it("drops a reroll held for the hello when the chat got another message meanwhile", async () => {
    const ref = { chaId: "c", chatId: "a" };
    const ui = await mountComposer();
    const feed = await import("src/ts/network/eventFeed");
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    const { editChatSync } = await import("src/ts/storage/chatEdits");
    const inPlace = vi.spyOn(feed, "serverRerollsInPlace").mockReturnValue(false);
    let hello!: (inPlace: boolean) => void;
    vi.spyOn(feed, "awaitServerRerollsInPlace").mockImplementation(
        () =>
            new Promise((resolve) => {
                hello = resolve;
            }),
    );
    const sends = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat").mockResolvedValue(false);
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    await drive(Promise.resolve());
    editChatSync(ref, (chat) => {
        chat.message.push({ role: "user", data: "Typed while waiting", chatId: "a-later" });
    });
    inPlace.mockReturnValue(true);
    hello(true);
    await drive(Promise.resolve());
    expect(sends).not.toHaveBeenCalled();
    expect(findChat(ref)!.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer", "a-later"]);
});

it("repeats a stopped in-place reroll with the same reply and speaker", async () => {
    const { target, click } = await mountComposer({
        configureChat: (chat) => {
            chat.message[1].saying = "speaker";
        },
    });
    const jobs = await loreJobs();
    vi.spyOn(await import("src/ts/network/eventFeed"), "serverRerollsInPlace").mockReturnValue(true);
    click(target.querySelector(".button-icon-reroll"));
    await jobs.finish(0);
    expect(jobs.post(0)).toMatchObject({
        kind: "reroll",
        context: { stopOverLoreBudget: true, rerollMessageId: "a-answer", speakerChaId: "speaker" },
    });
    (await jobs.dialog()).resolve("warnOffAndSend");
    await until(() => createPosts().length === 2);
    expect(jobs.post(1)).toMatchObject({
        kind: "reroll",
        context: { rerollMessageId: "a-answer", speakerChaId: "speaker" },
    });
    expect(jobs.post(1).context).not.toHaveProperty("stopOverLoreBudget");
    expect(jobs.post(1).requestId).not.toBe(jobs.post(0).requestId);
    expect(jobs.chat.findChat({ chaId: "c", chatId: "a" })?.loreBudgetWarnOff).toBe(true);
    await jobs.finish(1, { stop: false });
});

it.each(["user", "reply"])(
    "offers a removal reroll ending in a %s and repeats only on the stopped chat after switching",
    async (tail) => {
        const { target, click } = await mountComposer({
            configureChat: (chat) => {
                if (tail === "user") chat.message.pop();
            },
        });
        const jobs = await loreJobs();
        // The scripted job fixture has already delivered its authoritative chat frame.
        vi.spyOn(await import("src/ts/storage/resourceSync.svelte"), "refreshStaleChat").mockResolvedValue(true);
        const stopped = { chaId: "c", chatId: "a" };
        const other = { chaId: "c", chatId: "b" };
        const otherBefore = JSON.parse(JSON.stringify(jobs.chat.findChat(other)));
        click(target.querySelector(".button-icon-reroll"));
        await until(() => createPosts().length === 1);
        // Admission now owns the removal. Deliver the server's post-removal snapshot.
        const current = JSON.parse(JSON.stringify(jobs.chat.findChat(stopped)));
        jobs.chat.hydrateChat({
            characterId: "c",
            id: "a",
            revision: `${io.server!.epoch}:1:2`,
            data: { ...current, message: current.message.slice(0, 1) },
        });
        await jobs.finish(0);
        expect(jobs.post(0)).toMatchObject({ kind: "reroll", context: { stopOverLoreBudget: true } });
        const dialog = await jobs.dialog();
        expect(jobs.chat.findChat(stopped)?.message.map((message) => message.chatId)).toEqual(
            tail === "user" ? ["a-user"] : ["a-user", "a-answer"],
        );
        if (tail === "user")
            jobs.chat.appendMessage(stopped, {
                role: "char",
                data: "Reply arrived while deciding",
                chatId: "late-answer",
            });
        selectChat("c", "b");
        flushSync();
        dialog.resolve("warnOffAndSend");
        await until(() => createPosts().length === 2);
        expect(jobs.post(1).context).toMatchObject({ characterId: "c", chatId: "a", input: "" });
        expect(jobs.post(1).context).not.toHaveProperty("stopOverLoreBudget");
        expect(jobs.post(1).requestId).not.toBe(jobs.post(0).requestId);
        expect(jobs.chat.findChat(stopped)?.message.map((message) => message.chatId)).toEqual(
            tail === "user" ? ["a-user", "late-answer"] : ["a-user", "a-answer"],
        );
        expect(jobs.chat.findChat(stopped)?.loreBudgetWarnOff).toBe(true);
        expect(jobs.chat.findChat(other)).toEqual(otherBefore);
        await jobs.finish(1, { stop: false });
    },
);

it.each(["setting off", "chat opted out"])("omits the lore budget request field (%s)", async (reason) => {
    const { target, click } = await mountComposer({
        configureChat: (chat) => {
            if (reason === "chat opted out") chat.loreBudgetWarnOff = true;
        },
    });
    const jobs = await loreJobs();
    if (reason === "setting off") jobs.settings.ui.loreBudgetStop = false;
    click(target.querySelector(".button-icon-send"));
    await until(() => createPosts().length === 1);
    expect(jobs.post(0).context).not.toHaveProperty("stopOverLoreBudget");
    await jobs.finish(0, { stop: false });
    expect(jobs.shown()).toBeNull();
});

it("posts the same request id after an unknown send and fresh ids after error, stopped, abort and refusal without losing the message id", async () => {
    const { target, input, type, click } = await mountComposer();
    await useHttpCreation();
    type("keep this text");
    io.generationFetch.mockRejectedValue(new TypeError("create answer lost"));
    click(target.querySelector(".button-icon-send"));
    await until(() => createPosts().length === 1);
    await vi.advanceTimersByTimeAsync(7000);
    await until(() => input().value === "keep this text" && target.querySelector(".button-icon-send") !== null);
    const original = createPosts()[0];
    expect(original.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(createPosts()).toHaveLength(4);
    expect(createPosts().every((post) => post.requestId === original.requestId)).toBe(true);

    async function retry(terminal: Record<string, unknown>) {
        const before = createPosts().length;
        io.generationFetch.mockImplementation(async () => endedReplay(terminal));
        click(target.querySelector(".button-icon-send"));
        await until(
            () =>
                createPosts().length === before + 1 &&
                input().value === "keep this text" &&
                target.querySelector(".button-icon-send") !== null,
        );
        const post = createPosts().at(-1)!;
        expect(post.context.userMessageId).toBe(original.context.userMessageId);
        expect(post.context.input).toBe(original.context.input);
        return post;
    }
    const error = { type: "error", reason: "failed", stage: "setup", status: 500, message: "before input" };
    const replayedError = await retry(error);
    expect(replayedError.requestId).toBe(original.requestId);
    const stopped = await retry({ type: "done", stopped: true, revision: null });
    expect(stopped.requestId).not.toBe(replayedError.requestId);

    io.generationFetch.mockImplementation(async (path) => {
        if (path === "/api/generations/cancel") return Response.json({ state: "cancelled" });
        throw new TypeError("create answer lost");
    });
    click(target.querySelector(".button-icon-send"));
    await until(() => createPosts().length === 7);
    const aborted = createPosts().at(-1)!;
    expect(aborted.requestId).not.toBe(stopped.requestId);
    click(target.querySelector('button[aria-labelledby="cancel"]'));
    await until(() => input().value === "keep this text" && target.querySelector(".button-icon-send") !== null);
    const cancel = io.generationFetch.mock.calls.find(([path]) => path === "/api/generations/cancel")!;
    expect(JSON.parse(String(cancel[1]!.body)).requestId).toBe(aborted.requestId);

    io.generationFetch.mockResolvedValue(Response.json({ error: "stale" }, { status: 409 }));
    click(target.querySelector(".button-icon-send"));
    await until(
        () =>
            createPosts().length === 8 &&
            input().value === "keep this text" &&
            target.querySelector(".button-icon-send") !== null,
    );
    const refused = createPosts().at(-1)!;
    expect(refused.requestId).not.toBe(aborted.requestId);
    expect(refused.context.userMessageId).toBe(original.context.userMessageId);
    const fresh = await retry(error);
    expect(fresh.requestId).not.toBe(refused.requestId);
});

it("keeps an unanswered create unknown after a rate limit answer and reuses its request id on the next Send", async () => {
    const { target, input, type, click } = await mountComposer();
    await useHttpCreation();
    const sends = vi.spyOn(await import("src/ts/process/serverGeneration"), "sendChatOnServer");
    io.generationFetch
        .mockRejectedValueOnce(new TypeError("answer lost"))
        .mockResolvedValueOnce(Response.json({ error: "Too many requests" }, { status: 429 }));
    type("retry after limiter");
    click(target.querySelector(".button-icon-send"));
    await until(() => createPosts().length === 1);
    await vi.advanceTimersByTimeAsync(1000);
    await until(() => input().value === "retry after limiter" && target.querySelector(".button-icon-send") !== null);
    expect(createPosts()).toHaveLength(2);
    expect(createPosts()[1]).toEqual(createPosts()[0]);
    expect(await sends.mock.results[0].value).toMatchObject({
        outcome: "unknown",
        settled: false,
        requestUncertain: true,
    });
    io.generationFetch.mockImplementation(async () =>
        endedReplay({ type: "error", reason: "failed", status: 500, message: "before input", stage: "setup" }),
    );
    click(target.querySelector(".button-icon-send"));
    await until(() => createPosts().length === 3 && input().value === "retry after limiter");
    expect(createPosts()[2].requestId).toBe(createPosts()[0].requestId);
    expect(createPosts()[2].context.userMessageId).toBe(createPosts()[0].context.userMessageId);
});

it.each(["same", "different"])(
    "restores an uncertain send after reload and posts its message id with the correct request id for the %s epoch",
    async (epoch) => {
        const first = await mountComposer();
        await useHttpCreation();
        const text = "recover this unanswered send";
        first.type(text);
        io.generationFetch.mockRejectedValue(new TypeError("create answer lost"));
        first.click(first.target.querySelector(".button-icon-send"));
        await until(() => createPosts().length === 1);
        const original = createPosts()[0];
        expect(original.requestId).toEqual(expect.any(String));
        expect(original.context.userMessageId).toEqual(expect.any(String));
        expect(await drive(first.journal.readComposerSend(a))).toEqual({
            state: "sending",
            input: text,
            translate: "",
            files: [],
            userMessageId: original.context.userMessageId,
            requestId: original.requestId,
            requestEpoch: io.server!.epoch,
        });
        // Leave A before the unanswered create settles, so its hand-off stays in the journal.
        selectChat("c", "b");
        flushSync();
        const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
        await vi.advanceTimersByTimeAsync(7000);
        await until(() => !isChatBusy({ chaId: "c", chatId: "a" }));
        expect(await drive(first.journal.readComposerSend(a))).toMatchObject({
            input: text,
            userMessageId: original.context.userMessageId,
            requestId: original.requestId,
            requestEpoch: io.server!.epoch,
        });

        if (epoch === "different") io.server!.restore("epoch-after-import");
        const reloaded = await mountComposer({ reload: true });
        await useHttpCreation();
        await until(() => reloaded.input().value === text);
        expect(createPosts()).toHaveLength(0);
        io.generationFetch.mockResolvedValue(Response.json({ error: "stale" }, { status: 409 }));
        reloaded.click(reloaded.target.querySelector(".button-icon-send"));
        await until(() => createPosts().length === 1 && reloaded.input().value === text);
        const retry = createPosts()[0];
        expect(retry.context.input).toBe(text);
        expect(retry.context.userMessageId).toBe(original.context.userMessageId);
        if (epoch === "same") expect(retry.requestId).toBe(original.requestId);
        else {
            expect(retry.requestId).toEqual(expect.any(String));
            expect(retry.requestId).not.toBe(original.requestId);
        }
    },
);

it("clears a refused attempt's stored request id while keeping its text and message id, even in an unselected chat", async () => {
    const { target, input, type, click, journal } = await mountComposer();
    await useHttpCreation();
    const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
    const text = "keep this refused draft";
    type(text);
    for (const selected of [false, true]) {
        let refuse!: (response: Response) => void;
        io.generationFetch.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    refuse = resolve;
                }),
        );
        const before = createPosts().length;
        click(target.querySelector(".button-icon-send"));
        await until(() => createPosts().length === before + 1);
        const post = createPosts().at(-1)!;
        expect(await drive(journal.readComposerSend(a))).toMatchObject({ requestId: post.requestId });
        if (!selected) {
            selectChat("c", "b");
            flushSync();
            await until(() => input().value === "B from a previous page");
        }
        refuse(Response.json({ error: "stale" }, { status: 409 }));
        await until(() => !isChatBusy({ chaId: "c", chatId: "a" }));
        // A hidden chat keeps the hand-off until its text is placed; a shown one takes it over at once.
        const saved = await drive(selected ? journal.readComposer(a) : journal.readComposerSend(a));
        expect(saved).toMatchObject({ input: text, userMessageId: post.context.userMessageId });
        expect(saved).not.toHaveProperty("requestId");
        expect(saved).not.toHaveProperty("requestEpoch");
        if (!selected) {
            expect(input().value).toBe("B from a previous page");
            selectChat("c", "a");
            flushSync();
        }
        await until(() => input().value === text);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect(await drive(journal.readComposer(a))).toMatchObject({ input: text });
    }
});

const branchMarker = {
    role: "char",
    data: "{{specialcomment::branchedfrom::source::Source chat::a-answer::}}",
    chatId: "branch-marker",
    isComment: true,
    disabled: true,
} as const;

it.each([true, false])("continues the reply before a branch marker with useSayNothing=%s", async (useSayNothing) => {
    const ui = await mountComposer({ configureChat: (chat) => chat.message.push({ ...branchMarker }) });
    const jobs = await loreJobs();
    jobs.settings.ui.useSayNothing = useSayNothing;
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await jobs.finish(0, { stop: false });
    expect(jobs.post(0)).toMatchObject({
        kind: "continue",
        requestId: expect.any(String),
        context: { input: "", continueMessageId: "a-answer" },
    });
    expect(io.confirm).not.toHaveBeenCalled();
    expect(jobs.chat.findChat({ chaId: "c", chatId: "a" })?.message.map((row) => row.chatId)).toEqual([
        "a-user",
        "a-answer",
        "branch-marker",
    ]);
});

it.each(["only a user", "a later user", "only comments", "a history reset"])(
    "disables empty Continue on a branch with %s at the end",
    async (tail) => {
        const ui = await mountComposer({
            configureChat(chat) {
                if (tail === "only a user") chat.message.pop();
                if (tail === "a later user") chat.message.push({ role: "user", chatId: "next", data: "Question." });
                if (tail === "only comments")
                    chat.message = [{ role: "char", chatId: "comment", data: "Note", isComment: true }];
                if (tail === "a history reset")
                    chat.message.push({ role: "char", chatId: "reset", data: "Reset", disabled: "allBefore" });
                chat.message.push({ ...branchMarker });
            },
        });
        ui.menu();
        const button = ui.menuItem(language.continueResponse) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        ui.click(button);
        await drive(Promise.resolve());
        expect(io.createJob).not.toHaveBeenCalled();
    },
);

it("cancels an empty Continue retry if the latest eligible turn became a user message", async () => {
    const ui = await mountComposer();
    const jobs = await loreJobs();
    const ref = { chaId: "c", chatId: "a" };
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await jobs.finish(0);
    const dialog = await jobs.dialog();
    jobs.chat.appendMessage(ref, { role: "user", chatId: "next", data: "Another question." });
    jobs.chat.appendMessage(ref, { ...branchMarker });
    const retry = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat").mockResolvedValue(false);
    dialog.resolve("warnOffAndSend");
    await until(() => jobs.chat.findChat(ref)?.loreBudgetWarnOff === true);
    expect(retry).not.toHaveBeenCalled();
});

it("continues typed input on a branch without naming the marker or an earlier reply", async () => {
    const ui = await mountComposer({
        configureChat(chat) {
            chat.message.pop();
            chat.message.push({ ...branchMarker });
        },
    });
    const jobs = await loreJobs();
    ui.type("Continue this.");
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await jobs.finish(0, { stop: false });
    expect(jobs.post(0)).toMatchObject({
        kind: "continue",
        context: { input: "Continue this.", userMessageId: expect.any(String) },
    });
    expect(jobs.post(0).context).not.toHaveProperty("continueMessageId");
});

it("gives each empty-input Continue a fresh request and the current last message, while text Continue carries draft ids without a target", async () => {
    const ui = await mountComposer();
    const sends = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ settled: false, outcome: "unknown", requestUncertain: true, blockedChats: [] });
            return false;
        });
    const chat = await import("src/ts/storage/chatStore.svelte");
    for (const [index, messageId] of ["a-answer", "a-answer", "new-answer"].entries()) {
        if (messageId === "new-answer") {
            chat.appendMessage({ chaId: "c", chatId: "a" }, { role: "char", data: "Later reply", chatId: messageId });
            flushSync();
        }
        ui.menu();
        ui.click(ui.menuItem(language.continueResponse));
        await until(() => sends.mock.calls.length === index + 1);
        await drive(Promise.resolve());
        const arg = sends.mock.calls[index][1]!;
        expect(arg).toMatchObject({
            target: { chaId: "c", chatId: "a" },
            continue: true,
            continueMessageId: messageId,
        });
        expect(arg.requestId).toEqual(expect.any(String));
        expect(arg.requestId).not.toBe("");
        expect(arg.userMessageId).toBeUndefined();
        expect(arg.input ?? "").toBe("");
        ui.menu();
    }
    expect(new Set(sends.mock.calls.map(([, arg]) => arg!.requestId)).size).toBe(3);

    ui.type("Continue this draft");
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await until(() => sends.mock.calls.length === 4);
    await drive(Promise.resolve());
    const withText = sends.mock.calls[3][1]!;
    expect(withText).toMatchObject({
        continue: true,
        input: "Continue this draft",
        userMessageId: expect.any(String),
        requestId: expect.any(String),
    });
    expect(withText.continueMessageId).toBeUndefined();
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({
        input: "Continue this draft",
        userMessageId: withText.userMessageId,
    });
});

it("gives each in-place Reroll a fresh request with its reply and speaker, and gives removal rerolls their own admitted request", async () => {
    const ui = await mountComposer({
        configureChat: (chat) => {
            chat.message[1].saying = "speaker";
        },
    });
    const inPlace = vi.spyOn(await import("src/ts/network/eventFeed"), "serverRerollsInPlace").mockReturnValue(true);
    const sends = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ settled: true, outcome: "refused", requestUncertain: false, blockedChats: [] });
            return false;
        });
    for (let index = 0; index < 2; index++) {
        ui.click(ui.target.querySelector(".button-icon-reroll"));
        await until(() => sends.mock.calls.length === index + 1);
        await drive(Promise.resolve());
        expect(sends.mock.calls[index][1]).toMatchObject({
            target: { chaId: "c", chatId: "a" },
            rerollMessageId: "a-answer",
            speakerChaId: "speaker",
            requestId: expect.any(String),
        });
    }
    expect(sends.mock.calls[0][1]!.requestId).not.toBe(sends.mock.calls[1][1]!.requestId);
    inPlace.mockReturnValue(false);
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    await until(() => sends.mock.calls.length === 3);
    await drive(Promise.resolve());
    expect(sends.mock.calls[2][1]).toMatchObject({
        requestId: expect.any(String),
        rerollByRemoval: true,
        localOnly: true,
        beforeCreate: expect.any(Function),
    });
    expect(sends.mock.calls[2][1]!.rerollMessageId).toBeUndefined();
});

it("gives an empty Send a fresh request id but keeps an unanchored Continue id-less behind a branch marker", async () => {
    const ui = await mountComposer({
        configureChat: (chat) => {
            delete chat.message[1].chatId;
            chat.message.push({ ...branchMarker });
        },
    });
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.useSayNothing = false;
    const sends = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ settled: true, outcome: "refused", requestUncertain: false, blockedChats: [] });
            return false;
        });
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => sends.mock.calls.length === 1);
    await drive(Promise.resolve());
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => sends.mock.calls.length === 2);
    await drive(Promise.resolve());
    const [, first] = sends.mock.calls[0];
    const [, second] = sends.mock.calls[1];
    expect(first!.continue).toBe(false);
    expect(first!.requestId).toEqual(expect.any(String));
    expect(first!.userMessageId).toBeUndefined();
    expect(first!.continueMessageId).toBeUndefined();
    expect(second!.continue).toBe(false);
    expect(second!.requestId).toEqual(expect.any(String));
    expect(second!.requestId).not.toBe(first!.requestId);

    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await until(() => sends.mock.calls.length === 3);
    await drive(Promise.resolve());
    const [, continued] = sends.mock.calls[2];
    expect(continued!.continue).toBe(true);
    expect(continued!.requestId).toBeUndefined();
    expect(continued!.userMessageId).toBeUndefined();
    expect(continued!.continueMessageId).toBeUndefined();
});

it("refuses a removal reroll whose target changes during preflight, leaving replies and variables intact", async () => {
    const ref = { chaId: "c", chatId: "a" };
    const ui = await mountComposer({
        configureChat(chat) {
            chat.message.push({ role: "char", chatId: "second", data: "Second reply" });
            chat.scriptstate = { $counter: "2" };
        },
    });
    const chat = await import("src/ts/storage/chatStore.svelte");
    let admitted: boolean | undefined;
    const send = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, options) => {
            chat.patchMessage(ref, "second", { data: "Edited during preflight" });
            admitted = options!.beforeCreate!();
            options!.onServerRefused?.(false);
            options!.onEnd?.({ settled: true, outcome: "refused", requestUncertain: false, blockedChats: [] });
            return false;
        });
    ui.click(ui.target.querySelector(".button-icon-reroll"));
    await until(() => send.mock.calls.length === 1);
    await drive(Promise.resolve());
    expect(admitted).toBe(false);
    expect(chat.findChat(ref)!.message.map((message) => message.chatId)).toEqual(["a-user", "a-answer", "second"]);
    expect(chat.findChat(ref)!.message.at(-1)!.data).toBe("Edited during preflight");
    expect(chat.findChat(ref)!.scriptstate).toEqual({ $counter: "2" });
    expect(io.createJob).not.toHaveBeenCalled();
    expect(JSON.stringify(io.server!.requests)).not.toContain('"op":"remove"');
});

it.each(["empty Send", "text Send", "removal reroll"] as const)(
    "refuses %s with plugins off here without changing chat, history or the leave question",
    async (action) => {
        const ui = await mountComposer({
            configureChat: (chat) => {
                chat.message[1].saying = "speaker-a";
                chat.message.push({
                    role: "char",
                    saying: "speaker-b",
                    chatId: "second-answer",
                    data: "second answer",
                });
            },
        });
        const ref = { chaId: "c", chatId: "a" };
        const chatStore = await import("src/ts/storage/chatStore.svelte");
        const oldMessages = JSON.parse(JSON.stringify(chatStore.findChat(ref)!.message));
        const process = await import("src/ts/process/index.svelte");
        const send = vi.spyOn(process, "sendChat").mockImplementation(async (_index, arg) => {
            const chat = chatStore.findChat(ref)!;
            chatStore.replaceChat(ref, {
                ...chat,
                message: [
                    chat.message[0],
                    { role: "char", saying: "speaker-a", chatId: "new-first", data: "rerolled first" },
                    { role: "char", saying: "speaker-b", chatId: "new-second", data: "rerolled second" },
                ],
            });
            arg?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
        await drive(Promise.resolve(transcript.readProps()!.onReroll()));
        expect(send).toHaveBeenCalledOnce();
        const latest = JSON.parse(JSON.stringify(chatStore.findChat(ref)!));
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
        const device = await import("src/ts/plugins/devicePlugins");
        const { remoteSend } = await import("src/ts/network/remoteSend");
        const { hostMode } = await import("src/ts/network/remoteHost");
        settings.plugins = [pluginFixture("notes")];
        settings.ui.useSayNothing = true;
        await device.setPluginOffHere("notes", true);
        // Local-only paths: empty Send when remote send is off, text Send in host mode, and removal reroll even when relay is on.
        remoteSend.set(action !== "empty Send");
        hostMode.set(action === "text Send");
        onTestFinished(async () => {
            await device.setPluginOffHere("notes", false);
            remoteSend.set(false);
            hostMode.set(false);
        });
        if (action === "text Send") ui.type("keep this text");
        const journalWrite = vi.spyOn(ui.journal, "putComposerSend");
        const sync = await import("src/ts/storage/resourceSync.svelte");
        sync.startResourceSync();
        onTestFinished(() => sync.stopResourceSync());
        await drive(sync.flushResources());
        const asksToLeave = () => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        if (action === "removal reroll") expect(asksToLeave()).toBe(false);
        let askedDuringRefusal = false;
        io.alertError.mockImplementation(() => {
            askedDuringRefusal = asksToLeave();
        });
        send.mockClear();
        try {
            ui.click(
                ui.target.querySelector(action === "removal reroll" ? ".button-icon-reroll" : ".button-icon-send"),
            );
            await until(() => io.alertError.mock.calls.length === 1);
            expect(chatStore.findChat(ref)).toEqual(latest);
            expect(ui.input().value).toBe(action === "text Send" ? "keep this text" : "");
            expect(io.confirm).not.toHaveBeenCalled();
            expect(journalWrite).not.toHaveBeenCalled();
            expect(send).not.toHaveBeenCalled();
            expect(io.createJob).not.toHaveBeenCalled();
            if (action === "removal reroll") expect(askedDuringRefusal).toBe(false);
            if (action === "removal reroll") expect(asksToLeave()).toBe(false);
            await drive(Promise.resolve(transcript.readProps()!.unReroll()));
            expect(chatStore.findChat(ref)!.message).toEqual(oldMessages);
            await drive(Promise.resolve(transcript.readProps()!.onReroll()));
            expect(chatStore.findChat(ref)!.message).toEqual(latest.message);
            expect(send).not.toHaveBeenCalled();
        } finally {
            sync.stopResourceSync();
        }
    },
);
