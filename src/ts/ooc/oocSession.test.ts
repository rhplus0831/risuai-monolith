import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Chat, Message } from "../../../shared/database.ts";
import { MAX_OOC_EXCHANGES, type OocExchange, type OocLog } from "../../../shared/ooc.ts";
import type { requestDataResponse, StreamResponseChunk } from "../process/request/request";
import type { ServerJobResult } from "../process/serverCommands";
import { pluginFixture } from "../plugins/tests/pluginsMock";
import { plain, warmModules } from "../storage/tests/mutationStoresHarness";

const io = vi.hoisted(() => ({
    authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    job: vi.fn<typeof import("../process/serverCommands").runServerJob>(),
    request: vi.fn<typeof import("../process/request/request").requestChatData>(),
    flush: vi.fn<typeof import("../storage/resourceSync.svelte").flushResources>(),
    alertError: vi.fn<typeof import("../alert").alertError>(),
    alertJobError: vi.fn<typeof import("../alert").alertJobError>(),
    alertReloadNotice: vi.fn<typeof import("../alert").alertReloadNotice>(),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: io.authFetch }),
);
vi.mock("../process/serverCommands", async () =>
    (await import("../process/tests/serverCommandsMock")).createServerCommandsMock({ runServerJob: io.job }),
);
vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        flushResources: io.flush,
    }),
);
vi.mock("../process/request/request", async () =>
    (await import("../process/request/tests/requestMock")).createRequestMock({ requestChatData: io.request }),
);
vi.mock("../alert", async () =>
    (await import("../tests/alertMock")).createAlertMock({
        alertError: io.alertError,
        alertJobError: io.alertJobError,
        alertReloadNotice: io.alertReloadNotice,
    }),
);

vi.mock("../plugins/plugins.svelte", async () =>
    (await import("../plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

const ref = { chaId: "character", chatId: "story" };
const other = { chaId: "character", chatId: "other" };
const sharedId = { chaId: "another-character", chatId: ref.chatId };
const chatEpoch = "11111111-2222-4333-8444-555555555555";
const messages: Message[] = [
    { chatId: "first", role: "user", data: "The door opens." },
    { chatId: "newest", role: "char", data: "Someone enters." },
];
const prompt = [{ role: "user" as const, content: "Server-assembled OOC context" }];
const preview = (): ServerJobResult => ({
    outcome: "started",
    terminal: { type: "done", epoch: "epoch", revision: "epoch:1:2", result: { ooc: true, messages: prompt } },
});
const exchange = (id: string, segment = "current", time = 1): OocExchange => ({
    id,
    segment,
    anchorMessageId: "newest",
    question: `Question ${id}`,
    time,
});
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

async function load() {
    return {
        ooc: await import("./oocSession.svelte"),
        binding: await import("../storage/chatBinding.svelte"),
        chat: await import("../storage/chatStore.svelte"),
        selection: await import("../storage/selection.svelte"),
        sends: await import("../process/localSends"),
        jobs: await import("../process/serverCommands"),
        fixtures: await import("../storage/tests/installFlatDatabase"),
    };
}
let m: Awaited<ReturnType<typeof load>>;
beforeAll(() => warmModules(load), 60_000);
beforeEach(async () => {
    localStorage.clear();
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    io.authFetch.mockReset().mockRejectedValue(new Error("Unexpected signed request"));
    io.job.mockReset().mockImplementation(async () => preview());
    io.request.mockReset().mockResolvedValue({ type: "success", result: "Buffered answer" });
    io.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
    io.alertError.mockClear();
    io.alertJobError.mockClear();
    io.alertReloadNotice.mockClear();
    m = await load();
    m.jobs.followedJobs.set(new Map());
    seed();
});
afterEach(() => {
    m.ooc.stopOoc(ref);
    m.ooc.stopOoc(other);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** Real store and binding records; no save loop or provider transport runs in this tab fixture. */
function seed(patch: Partial<Chat> = {}, type = "character", extraChats = 0, secondOwner = false, modelId?: string) {
    const chats = [ref.chatId, other.chatId, ...Array.from({ length: extraChats }, (_, i) => `idle-${i}`)].map(
        (id) => ({
            id,
            name: id,
            note: "",
            localLore: [],
            message: structuredClone(messages),
            modelPresetId: "preset",
            promptPresetId: "preset",
            bindedPersona: "persona",
            ...(id === ref.chatId ? patch : {}),
        }),
    );
    const characters = [{ chaId: ref.chaId, name: "Character", type, globalLore: [], chats }];
    if (secondOwner) {
        characters.push({
            chaId: sharedId.chaId,
            name: "Another",
            type,
            globalLore: [],
            chats: structuredClone(chats),
        });
    }
    m.fixtures.installFlatDatabaseWithChats({
        botPresets: [{ id: "preset", name: "Preset", ...(modelId ? { aiModel: modelId } : {}) }],
        personas: [{ id: "persona", name: "Persona", personaPrompt: "", icon: "", note: "" }],
        characters: characters.map((character) => ({ ...character })),
    });
    m.chat.seedChats(
        characters.flatMap(({ chaId, chats }) =>
            chats.map(({ id }) => ({ characterId: chaId, id, revision: `${chatEpoch}:1:1` })),
        ),
        characters.map(({ chaId, chats }) => ({
            characterId: chaId,
            ids: chats.map(({ id }) => id),
            revision: `${chatEpoch}:1:1`,
        })),
    );
    m.selection.selectCharacter(ref.chaId);
    m.chat.selectChat(ref.chaId, ref.chatId);
}
const stored = () => m.chat.findChat(ref)!;
const log = () => stored().oocLog ?? {};
const onlyExchange = () => {
    expect(Object.keys(log())).toHaveLength(1);
    return Object.values(log())[0];
};
// Drain ready stream/request continuations without advancing a production deadline.
const settle = () => vi.advanceTimersByTimeAsync(0);
function streamAnswer() {
    let controller!: ReadableStreamDefaultController<StreamResponseChunk>;
    const cancel = vi.fn();
    const result = new ReadableStream<StreamResponseChunk>({
        start(value) {
            controller = value;
        },
        cancel,
    });
    io.request.mockResolvedValueOnce({ type: "streaming", result });
    return { controller, cancel };
}
/** Acknowledge the real outgoing queue, so a later take sees only subsequent writes. */
function acknowledge() {
    const work = m.chat.takeChatWork(new Set());
    m.chat.ackChatWork(
        work,
        work.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: `${chatEpoch}:1:2` })),
        work.orders.map(({ characterId, ids }) => ({ characterId, ids, revision: `${chatEpoch}:1:2` })),
    );
    return work.groups.flatMap(({ ops }) => ops);
}

describe("OOC questions", () => {
    it("stores the question before preview and saves a buffered answer from the isolated model request", async () => {
        const end = deferred<ServerJobResult>();
        io.job.mockImplementationOnce(async (target, request) => {
            expect(target).toEqual(ref);
            expect(onlyExchange()).toEqual({
                id: request.context!.oocExchangeId,
                segment: stored().oocSegment!.id,
                anchorMessageId: "newest",
                question: "Why did they enter?",
                time: Date.now(),
            });
            return end.promise;
        });
        const run = m.ooc.askOoc(ref, "Why did they enter?");
        await settle();
        expect(io.job).toHaveBeenCalledTimes(1);
        const id = onlyExchange().id;
        expect(stored().oocSegment).toEqual({ id: expect.any(String), anchorMessageId: "newest" });
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: true, streamingText: "", error: null });
        expect(io.job.mock.calls[0][1]).toEqual({
            kind: "preview",
            label: "send",
            context: { oocExchangeId: id },
            callerErrorCodes: ["oocExchangeGone", "oocAnchorGone", "oocMemoryAhead", "dynamicSlotPreferenceMismatch"],
        });
        expect(io.request).not.toHaveBeenCalled();
        const writes = acknowledge();
        expect(writes).toContainEqual(expect.objectContaining({ merge: { oocLog: { [id]: onlyExchange() } } }));
        end.resolve(preview());
        expect(await run).toEqual({ status: "done", exchangeId: id });
        expect(io.request).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                formated: prompt,
                chatRef: ref,
                bias: {},
                tools: [],
                noMultiGen: true,
                useStreaming: true,
            }),
            "model",
            io.job.mock.calls[0][2]!.signal,
        );
        expect(io.request.mock.calls[0][2]).toBeInstanceOf(AbortSignal);
        expect(onlyExchange().answer).toBe("Buffered answer");
        expect(stored().message).toEqual(messages);
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: null });
    });

    it("streams snapshots and stores one final answer on the pinned chat after selection changes", async () => {
        seed({}, "character", m.chat.MAX_LOADED_CHATS + 2);
        const { controller } = streamAnswer();
        const captured = { ...ref };
        const run = m.ooc.askOoc(captured, "Explain the scene");
        m.chat.selectChat(other.chaId, other.chatId);
        await settle();
        expect(io.request).toHaveBeenCalledTimes(1);
        const id = onlyExchange().id;
        acknowledge();
        captured.chatId = other.chatId;
        // Make the answering chat the oldest clean eviction candidate; only its OOC pin protects it.
        for (const { id } of m.chat.chatList(ref.chaId)) {
            const idle = { chaId: ref.chaId, chatId: id };
            if (id.startsWith("idle-") && m.chat.findChat(idle)) await m.chat.ensureChatLoaded(idle);
        }
        m.chat.trimLoadedChats();
        expect(m.chat.findChat(ref)).toBeDefined();
        expect(m.ooc.readOocState(other)).toMatchObject({ busy: false, streamingText: "", error: null, picks: [] });
        controller.enqueue({ "0": "First draft" });
        await settle();
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: true, streamingText: "First draft" });
        expect(onlyExchange()).not.toHaveProperty("answer");
        // Some providers emit legacy string snapshots despite the declared chunk type.
        controller.enqueue("Revised full answer" as unknown as StreamResponseChunk);
        await settle();
        expect(m.ooc.readOocState(ref).streamingText).toBe("Revised full answer");
        expect(acknowledge()).toEqual([]);
        controller.close();
        expect(await run).toEqual({ status: "done", exchangeId: id });
        expect(onlyExchange().answer).toBe("Revised full answer");
        expect(m.chat.findChat(other)!.oocLog).toBeUndefined();
        expect(acknowledge()).toEqual([
            {
                op: "meta",
                ifOocUnanswered: id,
                merge: { oocLog: { [id]: { ...onlyExchange(), answer: "Revised full answer" } } },
            },
        ]);
        expect(m.ooc.readOocState(ref).busy).toBe(false);
        await settle();
        expect(acknowledge()).toEqual([]);
    });

    it.each(["group", "local send", "followed job", "binding", "orphaned lore"] as const)(
        "refuses questions and retries with %s before changing chat metadata",
        async (blocker) => {
            seed(
                {
                    oocSegment: { id: "current", anchorMessageId: "newest" },
                    oocLog: { retry: exchange("retry") },
                    ...(blocker === "binding" ? { bindedPersona: "missing-persona" } : {}),
                    ...(blocker === "orphaned lore"
                        ? {
                              loreOverrides: [
                                  {
                                      off: false,
                                      entry: {
                                          id: "missing-lore",
                                          key: "door",
                                          secondkey: "",
                                          content: "Closed",
                                          comment: "Door",
                                          insertorder: 0,
                                          mode: "normal",
                                          alwaysActive: false,
                                          selective: false,
                                      },
                                  },
                              ],
                          }
                        : {}),
                },
                blocker === "group" ? "group" : "character",
            );
            const release = blocker === "local send" ? m.sends.beginLocalSend(ref) : null;
            if (blocker === "followed job") m.jobs.followedJobs.set(new Map([["job", "character\u0000story"]]));
            const before = plain(stored());
            const kind = {
                group: "group",
                "local send": "busy",
                "followed job": "busy",
                binding: "binding",
                "orphaned lore": "loreOrphans",
            }[blocker];
            try {
                expect(await m.ooc.askOoc(ref, "Blocked question")).toMatchObject({
                    status: "refused",
                    error: { kind },
                });
                expect(await m.ooc.retryOoc(ref, "retry")).toMatchObject({ status: "refused", error: { kind } });
                expect(stored()).toEqual(before);
                expect(io.job).not.toHaveBeenCalled();
                expect(io.request).not.toHaveBeenCalled();
                expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind } });
            } finally {
                release?.();
            }
        },
    );

    it("surfaces the memoryMode problem when OOC is blocked only by an unset memory mode", async () => {
        seed({
            oocSegment: { id: "current", anchorMessageId: "newest" },
            oocLog: { retry: exchange("retry") },
            memoryEnabled: true,
        });
        const expected = m.binding.chatBindingRefusalText([{ field: "memoryMode", reason: "unset" }]);
        expect(expected).toContain("Memory mode: not set");
        expect(expected).not.toMatch(/model preset|prompt preset|persona/i);
        expect(await m.ooc.askOoc(ref, "Blocked question")).toMatchObject({
            status: "refused",
            error: { kind: "binding", message: expected },
        });
        expect(await m.ooc.retryOoc(ref, "retry")).toMatchObject({
            status: "refused",
            error: { kind: "binding", message: expected },
        });
        expect(io.job).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
        m.chat.setChatMeta(ref, { memoryMode: "hypaV3" });
        expect(await m.ooc.askOoc(ref, "Unblocked question")).toMatchObject({ status: "done" });
    });

    it("reserves each chat during an answer while allowing an independent chat to ask", async () => {
        const answer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(answer.promise);
        const run = m.ooc.askOoc(ref, "First question");
        await settle();
        const id = onlyExchange().id;
        expect(await m.ooc.askOoc(ref, "Duplicate")).toMatchObject({ status: "refused", error: { kind: "inFlight" } });
        expect(await m.ooc.retryOoc(ref, id)).toMatchObject({ status: "refused", error: { kind: "inFlight" } });
        expect(Object.keys(log())).toEqual([id]);
        expect(await m.ooc.askOoc(other, "Independent question")).toMatchObject({ status: "done" });
        expect(m.ooc.readOocState(ref).busy).toBe(true);
        expect(m.ooc.readOocState(other).busy).toBe(false);
        answer.resolve({ type: "success", result: "First answer" });
        await run;
        expect(onlyExchange().answer).toBe("First answer");
    });

    it.each([
        {
            name: "older server",
            result: {
                outcome: "started",
                terminal: { type: "done", epoch: "epoch", revision: "epoch:1:2", result: { messages: prompt } },
            },
            kind: "olderServer",
        },
        {
            name: "chatBusy refusal",
            result: { outcome: "refused", terminal: null, blockedChats: [ref] },
            kind: "previewFailed",
        },
        { name: "followed job", result: { ...preview(), outcome: "followed" }, kind: "previewFailed" },
        {
            name: "missing result",
            result: { outcome: "replayed", terminal: { type: "done", epoch: "epoch", revision: "epoch:1:2" } },
            kind: "previewFailed",
        },
        { name: "lost end", result: { outcome: "started", terminal: "lost" }, kind: "previewFailed" },
    ] satisfies { name: string; result: ServerJobResult; kind: string }[])(
        "keeps an unanswered exchange and makes no reply request after $name",
        async ({ result, kind }) => {
            io.job.mockResolvedValueOnce(result);
            expect(await m.ooc.askOoc(ref, "Question")).toMatchObject({ status: "failed", error: { kind } });
            expect(io.request).not.toHaveBeenCalled();
            expect(onlyExchange()).toMatchObject({ question: "Question" });
            expect(onlyExchange()).not.toHaveProperty("answer");
            expect(m.ooc.readOocState(ref)).toMatchObject({
                busy: false,
                error: { kind, exchangeId: onlyExchange().id },
            });
        },
    );

    it.each(["oocExchangeGone", "oocAnchorGone", "oocMemoryAhead"] as const)(
        "reports %s as the question error without a reply request or global alert",
        async (code) => {
            io.job.mockResolvedValueOnce({
                outcome: "started",
                terminal: {
                    type: "error",
                    epoch: "epoch",
                    message: "OOC context unavailable",
                    status: 500,
                    reason: "failed",
                    code,
                },
            });
            expect(await m.ooc.askOoc(ref, "Question")).toMatchObject({ status: "failed", error: { kind: code } });
            expect(m.ooc.readOocState(ref)).toMatchObject({
                busy: false,
                error: { kind: code, exchangeId: onlyExchange().id },
            });
            expect(onlyExchange()).not.toHaveProperty("answer");
            expect(io.request).not.toHaveBeenCalled();
            expect(io.alertError).not.toHaveBeenCalled();
            expect(io.alertJobError).not.toHaveBeenCalled();
        },
    );

    it.each(["returned failure", "thrown error", "broken stream"] as const)(
        "keeps the question unanswered and reports a %s",
        async (failure) => {
            const stream = failure === "broken stream" ? streamAnswer() : undefined;
            if (failure === "returned failure")
                io.request.mockResolvedValueOnce({ type: "fail", result: "Provider failed" });
            if (failure === "thrown error") io.request.mockRejectedValueOnce(new Error("Provider failed"));
            const run = m.ooc.askOoc(ref, "Question");
            if (stream) {
                await settle();
                stream.controller.enqueue({ "0": "Unfinished" });
                await settle();
                expect(m.ooc.readOocState(ref).streamingText).toBe("Unfinished");
                stream.controller.error(new Error("Provider failed"));
            }
            expect(await run).toMatchObject({
                status: "failed",
                error: { kind: "requestFailed", message: "Provider failed" },
            });
            expect(onlyExchange()).not.toHaveProperty("answer");
            expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind: "requestFailed" } });
        },
    );

    it("stops a preview through its abort signal without requesting an answer", async () => {
        const end = deferred<ServerJobResult>();
        io.job.mockReturnValueOnce(end.promise);
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        const signal = io.job.mock.calls[0][2]!.signal!;
        expect(signal.aborted).toBe(false);
        m.ooc.stopOoc(ref);
        expect(signal.aborted).toBe(true);
        end.resolve(preview());
        expect(await run).toMatchObject({ status: "failed", error: { kind: "stopped" } });
        expect(io.request).not.toHaveBeenCalled();
        expect(onlyExchange()).not.toHaveProperty("answer");
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind: "stopped" } });
    });

    it.each([
        { cause: "a failed chat read", kind: "previewFailed" },
        { cause: "Stop during the chat read", kind: "stopped" },
    ] as const)("names no exchange after $cause, since the question was not stored", async ({ kind }) => {
        const read = deferred<undefined>();
        const load = vi.spyOn(m.chat, "ensureChatLoaded");
        if (kind === "previewFailed") load.mockRejectedValueOnce(new Error("offline"));
        else load.mockReturnValueOnce(read.promise);
        const run = m.ooc.askOoc(ref, "Question");
        if (kind === "stopped") {
            m.ooc.stopOoc(ref);
            read.resolve(undefined);
        }
        const result = await run;
        expect(result).toMatchObject({ status: "failed", error: { kind } });
        expect(result).not.toHaveProperty("error.exchangeId");
        expect(log()).toEqual({});
        expect(io.job).not.toHaveBeenCalled();
    });

    it.each(["trash and restore", "permanent removal"] as const)(
        "aborts an OOC reply on %s after leaving its chat open in the background",
        async (action) => {
            const answer = deferred<requestDataResponse>();
            io.request.mockReturnValueOnce(answer.promise);
            const run = m.ooc.askOoc(ref, "Question");
            await settle();
            const signal = io.request.mock.calls[0][2]!;
            m.chat.selectChat(other.chaId, other.chatId);
            expect(signal.aborted).toBe(false);
            expect(m.ooc.readOocState(ref).busy).toBe(true);

            if (action === "trash and restore") {
                m.chat.installChatTrashState(ref, `${chatEpoch}:1:2`, Date.now());
                expect(m.chat.isActiveChat(ref)).toBe(false);
                m.chat.installChatTrashState(ref, `${chatEpoch}:1:3`, null);
                expect(m.chat.isActiveChat(ref)).toBe(true);
            } else {
                m.chat.settleDeletedChat(ref, `${chatEpoch}:1:1`);
                expect(m.chat.findChat(ref)).toBeUndefined();
                expect
                    .soft(m.ooc.readOocState(ref))
                    .toMatchObject({ busy: false, error: null, streamingExchangeId: null });
            }
            expect.soft(signal.aborted).toBe(true);
            answer.resolve({ type: "success", result: "Late answer" });

            expect(await run).toMatchObject({ status: "failed", error: { kind: "stopped" } });
            if (action === "trash and restore") expect(onlyExchange()).not.toHaveProperty("answer");
            else expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: null, streamingExchangeId: null });
        },
    );

    it("aborts the reply without saving a completed answer and keeps the partial draft for recovery", async () => {
        const stream = streamAnswer();
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        stream.controller.enqueue({ "0": "Partial" });
        await settle();
        m.ooc.stopOoc(ref);
        expect(io.request.mock.calls[0][2]!.aborted).toBe(true);
        expect(await run).toMatchObject({ status: "failed", error: { kind: "stopped" } });
        expect(stream.cancel).toHaveBeenCalledTimes(1);
        expect(onlyExchange()).not.toHaveProperty("answer");
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind: "stopped" } });
    });

    it("keeps the other character's reply reserved when only the first character's chat is removed", async () => {
        seed({}, "character", 0, true);
        const firstAnswer = deferred<requestDataResponse>();
        const secondAnswer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(firstAnswer.promise).mockReturnValueOnce(secondAnswer.promise);
        const first = m.ooc.askOoc(ref, "First question");
        await settle();
        const second = m.ooc.askOoc(sharedId, "Second question");
        await settle();
        expect(io.request).toHaveBeenCalledTimes(2);
        acknowledge();

        m.chat.settleDeletedChat(ref, m.chat.chatTrashRevision(ref)!);
        const secondBusy = m.ooc.readOocState(sharedId).busy;
        const duplicate = await m.ooc.askOoc(sharedId, "Duplicate");
        firstAnswer.resolve({ type: "success", result: "Removed reply" });
        secondAnswer.resolve({ type: "success", result: "Second reply" });

        expect(await first).toMatchObject({ status: "failed", error: { kind: "stopped" } });
        expect(secondBusy).toBe(true);
        expect(duplicate).toMatchObject({ status: "refused", error: { kind: "inFlight" } });
        expect(await second).toMatchObject({ status: "done" });
        expect(Object.values(m.chat.findChat(sharedId)!.oocLog!)).toMatchObject([{ answer: "Second reply" }]);
    });

    it("keeps a recreated chat's reply reserved when the removed chat's reply settles", async () => {
        const replacement = plain(stored());
        const oldAnswer = deferred<requestDataResponse>();
        const newAnswer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(oldAnswer.promise).mockReturnValueOnce(newAnswer.promise);
        const oldRun = m.ooc.askOoc(ref, "Old question");
        await settle();
        acknowledge();
        m.chat.settleDeletedChat(ref, m.chat.chatTrashRevision(ref)!);
        expect(m.chat.createChat(ref.chaId, replacement).id).toBe(ref.chatId);
        const newRun = m.ooc.askOoc(ref, "New question");
        await settle();
        expect(io.request).toHaveBeenCalledTimes(2);

        oldAnswer.resolve({ type: "success", result: "Old reply" });
        expect(await oldRun).toMatchObject({ status: "failed", error: { kind: "stopped" } });
        const duplicate = await m.ooc.askOoc(ref, "Third question");
        newAnswer.resolve({ type: "success", result: "New reply" });
        expect(duplicate).toMatchObject({ status: "refused", error: { kind: "inFlight" } });
        expect(await newRun).toMatchObject({ status: "done" });
        expect(onlyExchange()).toMatchObject({ question: "New question", answer: "New reply" });
    });

    it("cancels a stream returned after the chat was purged without saving an answer", async () => {
        const answer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(answer.promise);
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        expect(io.request).toHaveBeenCalledTimes(1);
        acknowledge();
        m.chat.settleDeletedChat(ref, m.chat.chatTrashRevision(ref)!);
        const cancel = vi.fn();
        answer.resolve({ type: "streaming", result: new ReadableStream<StreamResponseChunk>({ cancel }) });

        expect(await run).toMatchObject({ status: "failed", error: { kind: "stopped" } });
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(m.chat.findChat(ref)).toBeUndefined();
        expect(acknowledge()).toEqual([]);
    });

    it("deletes an in-flight exchange before a late answer can recreate it", async () => {
        const answer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(answer.promise);
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        const id = onlyExchange().id;
        expect(await m.ooc.deleteOocExchange(ref, id)).toEqual({ status: "done", exchangeId: id });
        expect(io.request.mock.calls[0][2]!.aborted).toBe(true);
        expect(log()).toEqual({});
        answer.resolve({ type: "success", result: "Too late" });
        await run;
        expect(log()).toEqual({});
        expect(m.ooc.readOocState(ref).busy).toBe(false);
    });

    it("keeps the answer visible and reports a save failure when the chat write is refused", async () => {
        io.flush.mockResolvedValueOnce({ discarded: [], refused: [`chats/${ref.chaId}/${ref.chatId}`] });

        const result = await m.ooc.askOoc(ref, "Question");

        expect(result).toMatchObject({ status: "failed", error: { kind: "saveFailed" } });
        expect(m.ooc.readOocState(ref)).toMatchObject({
            busy: false,
            streamingText: "Buffered answer",
            error: { kind: "saveFailed" },
        });
    });

    it("does not recreate an exchange removed from the store while its answer is pending", async () => {
        const answer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(answer.promise);
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        const id = onlyExchange().id;
        m.chat.mergeChatMeta(ref, "oocLog", {}, [id]);
        answer.resolve({ type: "success", result: "Too late" });
        await run;
        expect(log()).toEqual({});
        expect(m.ooc.readOocState(ref).busy).toBe(false);
    });

    it("clears the losing stream when a retry learns that its exchange already has an answer", async () => {
        const question = exchange("retry");
        seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: { retry: question } });
        const { controller } = streamAnswer();
        const run = m.ooc.retryOoc(ref, question.id);
        await settle();
        controller.enqueue({ "0": "Local draft answer" });
        await settle();
        expect(m.ooc.readOocState(ref).streamingText).toBe("Local draft answer");
        const winner = { ...question, answer: "First stored answer" };
        expect(
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:2`,
                data: { ...plain(stored()), oocLog: { retry: winner } },
            }),
        ).toBe(true);
        controller.close();

        expect(await run).toMatchObject({ status: "refused", error: { kind: "alreadyAnswered" } });
        expect(log().retry).toEqual(winner);
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, streamingText: "" });
        expect(acknowledge()).toEqual([]);
        const { language } = await import("src/lang");
        expect(io.alertReloadNotice).toHaveBeenCalledExactlyOnceWith(language.ooc.alreadyAnswered);
    });

    it("saves the answer in its original exchange when the current segment moves during a retry", async () => {
        const question = exchange("retry");
        seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: { retry: question } });
        const answer = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(answer.promise);
        const run = m.ooc.retryOoc(ref, question.id);
        await settle();
        const next = { id: "next", anchorMessageId: "newest" };
        expect(
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:2`,
                data: { ...plain(stored()), oocSegment: next },
            }),
        ).toBe(true);
        answer.resolve({ type: "success", result: "Answer in the original segment" });

        expect(await run).toEqual({ status: "done", exchangeId: question.id });
        expect(stored().oocSegment).toEqual(next);
        expect(log().retry).toEqual({ ...question, answer: "Answer in the original segment" });
    });

    it("retries the same unanswered exchange and joins multiline answers in order", async () => {
        seed({
            oocSegment: { id: "current", anchorMessageId: "newest" },
            oocLog: { retry: exchange("retry"), old: exchange("old", "earlier") },
        });
        io.request.mockResolvedValueOnce({ type: "fail", result: "Try again" }).mockResolvedValueOnce({
            type: "multiline",
            result: [
                ["char", "First"],
                ["user", "Second"],
                ["char", "Third"],
            ],
        });
        expect(await m.ooc.retryOoc(ref, "retry")).toMatchObject({ status: "failed" });
        expect(await m.ooc.retryOoc(ref, "retry")).toEqual({ status: "done", exchangeId: "retry" });
        expect(io.job.mock.calls.map(([, request]) => request.context)).toEqual([
            { oocExchangeId: "retry" },
            { oocExchangeId: "retry" },
        ]);
        expect(io.request).toHaveBeenCalledTimes(2);
        expect(log().retry).toEqual({ ...exchange("retry"), answer: "First\nSecond\nThird" });
        expect(Object.keys(log())).toEqual(["retry", "old"]);
        expect(await m.ooc.retryOoc(ref, "old")).toMatchObject({
            status: "refused",
            error: { kind: "retryUnavailable" },
        });
        expect(await m.ooc.retryOoc(ref, "retry")).toMatchObject({
            status: "refused",
            error: { kind: "retryUnavailable" },
        });
        expect(io.job).toHaveBeenCalledTimes(2);
    });
});

describe("OOC segments and attachments", () => {
    it.each(["delete", "clear", "refresh", "refresh detached"])(
        "%s keeps a windowed chat bounded and uses the true newest anchor",
        async (action) => {
            const { chatWindowFixture } = await import("../storage/tests/chatWindowFixture");
            seed({
                oocSegment: { id: "current", anchorMessageId: "first" },
                oocLog: { old: exchange("old", "earlier") },
            });
            const fixture = chatWindowFixture(ref);
            fixture.stored.message.splice(
                1,
                0,
                ...Array.from({ length: 150 }, (_, i) => ({ ...messages[0], chatId: `row-${i}` })),
            );
            await fixture.page(action === "refresh detached" ? 0 : fixture.stored.message.length - 1, 1);
            expect(m.chat.chatCoordinates(ref)?.partial).toBe(true);
            if (action === "delete") {
                expect(await m.ooc.deleteOocExchange(ref, "old")).toMatchObject({ status: "done" });
                expect(log()).toEqual({});
            } else if (action === "clear") {
                expect(await m.ooc.clearOocLog(m.ooc.captureOocRemoval(ref))).toEqual({ status: "done" });
                expect(log()).toEqual({});
            } else {
                expect(await m.ooc.refreshOoc(ref)).toEqual({ status: "done" });
                expect(stored().oocSegment?.anchorMessageId).toBe("newest");
            }
            expect(fixture.fullReads()).toBe(0);
            expect(m.chat.chatCoordinates(ref)?.partial).toBe(true);
        },
    );

    it("refuses a gone anchor until refresh, then starts a separate segment at the newest message", async () => {
        const old = { ...exchange("old", "earlier", 1), anchorMessageId: "first", answer: "Old answer" };
        const recent = { ...exchange("recent", "current", 2), answer: "Recent answer" };
        seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: { recent, old } });
        m.chat.appendMessage(ref, { chatId: "latest", role: "user", data: "Next scene" });
        expect(m.ooc.oocAnchorExists(ref)).toBe(true);
        expect(m.ooc.oocMessagesAfterAnchor(ref)).toBe(1);
        m.chat.removeMessages(ref, ["newest"]);
        expect(m.ooc.oocAnchorExists(ref)).toBe(false);
        // A gone anchor has no position to count from.
        expect(m.ooc.oocMessagesAfterAnchor(ref)).toBeNull();
        expect(await m.ooc.askOoc(ref, "Blocked")).toMatchObject({ status: "refused", error: { kind: "anchorGone" } });
        expect(await m.ooc.retryOoc(ref, "recent")).toMatchObject({ status: "refused", error: { kind: "anchorGone" } });
        expect(stored().oocSegment).toEqual({ id: "current", anchorMessageId: "newest" });
        expect(io.job).not.toHaveBeenCalled();
        expect(await m.ooc.refreshOoc(ref)).toEqual({ status: "done" });
        const segment = stored().oocSegment!;
        expect(segment.id).not.toBe("current");
        expect(segment.anchorMessageId).toBe("latest");
        expect(m.ooc.oocAnchorExists(ref)).toBe(true);
        expect(m.ooc.oocMessagesAfterAnchor(ref)).toBe(0);
        await m.ooc.askOoc(ref, "Fresh question");
        const fresh = Object.values(log()).find(({ id }) => id !== "old" && id !== "recent")!;
        expect(fresh).toMatchObject({ segment: segment.id, anchorMessageId: "latest", question: "Fresh question" });
        expect(fresh.attached ?? []).toEqual([]);
        expect(m.ooc.readOocSegments(ref)).toEqual([
            { id: "earlier", current: false, exchanges: [old] },
            { id: "current", current: false, exchanges: [recent] },
            { id: segment.id, current: true, exchanges: [fresh] },
        ]);
        expect(await m.ooc.clearOocLog(m.ooc.captureOocRemoval(ref))).toEqual({ status: "done" });
        expect(log()).toEqual({ [fresh.id]: fresh });
    });

    it("uses a valid null anchor in an empty chat and counts messages added after it", async () => {
        seed({ message: [] });
        await m.ooc.askOoc(ref, "Before the story");
        expect(stored().oocSegment).toEqual({ id: expect.any(String), anchorMessageId: null });
        expect(onlyExchange().anchorMessageId).toBeNull();
        m.chat.appendMessage(ref, messages[0]);
        expect(m.ooc.oocAnchorExists(ref)).toBe(true);
        expect(m.ooc.oocMessagesAfterAnchor(ref)).toBe(1);
        await m.ooc.askOoc(ref, "Still this segment");
        expect(Object.values(log()).map(({ anchorMessageId }) => anchorMessageId)).toEqual([null, null]);
    });

    it("records picked attachments and prunes the oldest unpicked earlier exchange", async () => {
        const entries = Array.from({ length: MAX_OOC_EXCHANGES }, (_, i) => ({
            ...exchange(`old-${i}`, "earlier", i),
            answer: `Answer ${i}`,
        }));
        seed({
            oocSegment: { id: "current", anchorMessageId: "newest" },
            oocLog: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
        });
        expect(m.ooc.toggleOocAttachment(ref, "old-0").status).toBe("done");
        expect(m.ooc.readOocState(ref).picks).toEqual(["old-0"]);
        expect(m.ooc.readOocState(other).picks).toEqual([]);
        m.ooc.toggleOocAttachment(ref, "old-0");
        expect(m.ooc.readOocState(ref).picks).toEqual([]);
        m.ooc.toggleOocAttachment(ref, "old-0");
        await m.ooc.askOoc(ref, "With attachment");
        const fresh = Object.values(log()).find(({ segment }) => segment === "current")!;
        expect(fresh.attached).toEqual(["old-0"]);
        expect(log()["old-0"]).toEqual(entries[0]);
        expect(log()).not.toHaveProperty("old-1");
        expect(log()["old-2"]).toEqual(entries[2]);
        expect(Object.keys(log())).toHaveLength(MAX_OOC_EXCHANGES);
        expect(m.ooc.readOocState(ref).picks).toEqual([]);
        m.ooc.toggleOocAttachment(ref, "old-2");
        await m.ooc.deleteOocExchange(ref, "old-2");
        expect(log()).not.toHaveProperty("old-2");
        expect(m.ooc.readOocState(ref).picks).toEqual([]);
        m.ooc.toggleOocAttachment(ref, "old-0");
        await m.ooc.clearOocLog(m.ooc.captureOocRemoval(ref));
        expect(log()).toEqual({ [fresh.id]: fresh });
        expect(m.ooc.readOocState(ref).picks).toEqual([]);
    });

    it("removes only the captured earlier exchanges when a refresh demotes the current segment during confirmation", async () => {
        const old = { ...exchange("old", "earlier", 1), anchorMessageId: "first", answer: "Old answer" };
        const recent = { ...exchange("recent", "current", 2), answer: "Recent answer" };
        seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: { old, recent } });

        const plan = m.ooc.captureOocRemoval(ref);
        expect(plan.ids).toEqual(["old"]);

        // While confirmation waits, OOC refreshes into a new segment so `recent` becomes an "earlier" segment.
        expect(await m.ooc.refreshOoc(ref)).toEqual({ status: "done" });
        m.ooc.toggleOocAttachment(ref, "old");
        m.ooc.toggleOocAttachment(ref, "recent");
        expect(m.ooc.readOocState(ref).picks).toEqual(["old", "recent"]);

        expect(await m.ooc.clearOocLog(plan)).toEqual({ status: "done" });
        expect(log()).toEqual({ recent });
        expect(m.ooc.readOocState(ref).picks).toEqual(["recent"]);
        expect(await m.ooc.clearOocLog({ ...plan, owner: "stale-owner" })).toMatchObject({
            status: "refused",
            error: { kind: "chatGone" },
        });
    });

    it("prunes a stored log above 200 for a new question and refuses it when no entries are removable", async () => {
        const entries: OocLog = Object.fromEntries(
            Array.from({ length: MAX_OOC_EXCHANGES + 1 }, (_, i) => {
                const entry = exchange(`old-${i}`, "earlier", i);
                return [entry.id, entry];
            }),
        );
        const segment = { id: "current", anchorMessageId: "newest" };
        seed({ oocSegment: segment, oocLog: entries });
        const key = saveDraft("old-0", 1);
        const result = await m.ooc.askOoc(ref, "Next question");
        expect(localStorage.getItem(key)).toBeNull();
        expect(result).toMatchObject({ status: "done" });
        if (result.status !== "done") throw new Error("Question did not finish");
        expect(log()).toEqual({
            ...Object.fromEntries(Object.entries(entries).slice(2)),
            [result.exchangeId!]: expect.objectContaining({
                question: "Next question",
                answer: "Buffered answer",
                segment: "current",
            }),
        });
        expect(Object.keys(log())).toHaveLength(MAX_OOC_EXCHANGES);
        expect(io.job).toHaveBeenCalledTimes(1);
        expect(io.request).toHaveBeenCalledTimes(1);
        acknowledge();

        const protectedEntries = Object.fromEntries(
            Object.entries(entries).map(([id, entry]) => [id, { ...entry, segment: "current" }]),
        );
        seed({ oocSegment: segment, oocLog: protectedEntries });
        io.job.mockClear();
        io.request.mockClear();
        expect(await m.ooc.askOoc(ref, "No room")).toMatchObject({ status: "refused", error: { kind: "pruneFull" } });
        expect(log()).toEqual(protectedEntries);
        expect(m.chat.takeChatWork(new Set()).groups).toEqual([]);
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind: "pruneFull" } });
        expect(io.job).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
    });

    it("refuses a full log when every earlier exchange is picked and the rest are current", async () => {
        const entries: OocLog = Object.fromEntries(
            Array.from({ length: MAX_OOC_EXCHANGES - 1 }, (_, i) => {
                const entry = exchange(`current-${i}`);
                return [entry.id, entry];
            }),
        );
        entries.picked = exchange("picked", "earlier");
        seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: entries });
        m.ooc.toggleOocAttachment(ref, "picked");
        expect(await m.ooc.askOoc(ref, "No room")).toMatchObject({ status: "refused", error: { kind: "pruneFull" } });
        expect(log()).toEqual(entries);
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, picks: ["picked"], error: { kind: "pruneFull" } });
        expect(io.job).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
    });
});

describe("server OOC transport", () => {
    beforeEach(async () => {
        const { setResourceEpoch } = await import("../storage/resourceClient");
        setResourceEpoch(chatEpoch);
        onTestFinished(() => setResourceEpoch(""));
    });

    it("posts the exchange ID and saves the streamed answer without asking for the prompt", async () => {
        seed({}, "character", 0, false, "gpt-4o");
        const frames = [
            { type: "accepted", id: "request" },
            { type: "streaming" },
            { type: "chunk", append: { "0": "The brass " } },
            { type: "chunk", append: { "0": "key was missing." } },
            { type: "end" },
        ];
        io.authFetch.mockImplementationOnce(async (url, init, options) => {
            expect(url).toBe("/api/ooc/answer");
            expect(init?.method).toBe("POST");
            expect(new Headers(init?.headers).get("x-resource-epoch")).toBe(chatEpoch);
            expect(JSON.parse(init!.body as string)).toMatchObject({
                characterId: ref.chaId,
                chatId: ref.chatId,
                oocExchangeId: onlyExchange().id,
                mode: "model",
            });
            expect(init!.body).not.toContain("Why was the door locked?");
            expect(init!.body).not.toContain("Someone enters.");
            expect(io.flush).toHaveBeenCalled();
            options?.beforeDispatch?.();
            return new Response(
                frames
                    .map(
                        (frame) => `data: ${JSON.stringify(frame)}

`,
                    )
                    .join(""),
                {
                    headers: { "content-type": "text/event-stream" },
                },
            );
        });

        expect(await m.ooc.askOoc(ref, "Why was the door locked?")).toEqual({
            status: "done",
            exchangeId: onlyExchange().id,
        });
        expect(onlyExchange().answer).toBe("The brass key was missing.");
        expect(io.authFetch).toHaveBeenCalledTimes(1);
        expect(io.job).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
    });

    it("keeps a partial OOC draft and leaves the exchange unanswered after an SSE error", async () => {
        seed({}, "character", 0, false, "gpt-4o");
        const partial = "The lock was";
        const message = '{"message":"Provider interrupted the answer"}';
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start: (value) => {
                controller = value;
            },
        });
        const send = (event: object) =>
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        io.authFetch.mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }));

        const run = m.ooc.askOoc(ref, "Why was the door locked?");
        send({ type: "accepted", id: "request" });
        send({ type: "streaming" });
        send({ type: "chunk", set: { "0": "The" } });
        send({ type: "chunk", set: { "0": partial } });
        await settle();
        const id = onlyExchange().id;
        expect(m.ooc.readOocState(ref).streamingText).toBe(partial);
        send({ type: "error", message });
        controller.close();

        expect(await run).toMatchObject({
            status: "failed",
            error: { kind: "requestFailed", message, exchangeId: id },
        });
        expect(onlyExchange()).not.toHaveProperty("answer");
        expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, streamingText: partial });
        expect(partialDrafts()).toHaveLength(1);
        expect(JSON.parse(localStorage.getItem(partialDrafts()[0])!)).toMatchObject({ exchangeId: id, text: partial });
        expect(io.job).not.toHaveBeenCalled();
    });

    it.each(["oocExchangeGone", "oocAnchorGone"] as const)(
        "keeps a direct 404 with %s on the unanswered question without falling back to preview",
        async (code) => {
            seed({}, "character", 0, false, "gpt-4o");
            // Even a generic message identifies a failed assembly when the server supplies a code.
            io.authFetch.mockImplementationOnce(async (_path, _init, options) => {
                options?.beforeDispatch?.();
                return Response.json({ error: "Not Found", code }, { status: 404 });
            });

            const result = await m.ooc.askOoc(ref, "What happened?");
            const entry = onlyExchange();
            const { language } = await import("src/lang");
            const error = { kind: code, message: language.ooc[code], exchangeId: entry.id };
            expect(result).toEqual({ status: "failed", error });
            expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error });
            expect(entry.question).toBe("What happened?");
            expect(entry).not.toHaveProperty("answer");
            expect(io.authFetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
                ["/api/ooc/answer", "POST"],
            ]);
            expect(io.job).not.toHaveBeenCalled();
            expect(io.request).not.toHaveBeenCalled();
        },
    );

    it.each(["Plugin", "WebLLM", "a registered client hook", "a route-missing 404"] as const)(
        "uses a preview and the tab request for %s",
        async (reason) => {
            const { getModelInfo, LLMFormat } = await import("../model/modellist");
            let modelId = "gpt-4o";
            if (reason === "WebLLM") modelId = "hf:::Xenova/opt-350m";
            if (reason === "Plugin") {
                const { customV3ProviderMetaStore } = await import("../plugins/apiV3/providerMeta");
                modelId = "pluginmodel:::test";
                customV3ProviderMetaStore.push({ ...getModelInfo("gpt-4o"), id: modelId, format: LLMFormat.Plugin });
                onTestFinished(() => {
                    customV3ProviderMetaStore.pop();
                });
            }
            if (reason === "a registered client hook") {
                const { pluginHooks } = await import("../plugins/pluginHooks");
                const hook: import("../plugins/pluginHooks").ReplacerFunction = (messages) => messages;
                // A replacer can read or change the messages, so the prompt must go through the tab.
                pluginHooks.replacerbeforeRequest.add(hook);
                onTestFinished(() => {
                    pluginHooks.replacerbeforeRequest.delete(hook);
                });
            }
            if (reason === "a route-missing 404") {
                io.authFetch.mockResolvedValueOnce(new Response("404 Not Found", { status: 404 }));
            }
            seed({}, "character", 0, false, modelId);

            expect(await m.ooc.askOoc(ref, "What happened?")).toEqual({
                status: "done",
                exchangeId: onlyExchange().id,
            });
            expect(io.authFetch.mock.calls.map(([url]) => url)).toEqual(
                reason === "a route-missing 404" ? ["/api/ooc/answer"] : [],
            );
            expect(io.job).toHaveBeenCalledExactlyOnceWith(
                ref,
                expect.objectContaining({ kind: "preview", context: { oocExchangeId: onlyExchange().id } }),
                expect.anything(),
            );
            expect(io.request.mock.calls).toHaveLength(1);
            expect(io.request.mock.calls[0][0]).toMatchObject({ formated: prompt, chatRef: ref });
            expect(onlyExchange().answer).toBe("Buffered answer");
        },
    );
});

const partialDrafts = () => Object.keys(localStorage).filter((key) => key.startsWith("risu:ooc-partial:"));

function saveDraft(id: string, time: number, revision?: string) {
    const key = `risu:ooc-partial::${JSON.stringify([ref.chaId, ref.chatId])}:${id}`;
    localStorage.setItem(key, JSON.stringify({ exchangeId: id, text: `Draft ${id}`, time, revision }));
    return key;
}

describe("OOC answer recovery", () => {
    it.each([true, false])(
        "keeps a stopped answer while another tab's loaded log is behind (log present: %s)",
        async (hasLog) => {
            const stream = streamAnswer();
            const run = m.ooc.askOoc(ref, "Recover in the other tab");
            await settle();
            acknowledge();
            const question = plain(stored());
            const id = onlyExchange().id;
            stream.controller.enqueue({ "0": "Stopped answer" });
            await settle();
            m.ooc.stopOoc(ref);
            await run;
            const [key] = partialDrafts();
            const saved = localStorage.getItem(key);
            expect(JSON.parse(saved!)).toMatchObject({ revision: `${chatEpoch}:1:2` });

            // Another tab shares the journal but has yet to receive the question through the feed.
            vi.resetModules();
            m = await load();
            seed(hasLog ? { oocLog: {} } : {});
            const state = m.ooc.readOocState(ref);
            await settle();
            expect(localStorage.getItem(key)).toBe(saved);
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:2`,
                data: question,
            });
            await settle();
            expect(state).toMatchObject({ streamingText: "Stopped answer", streamingExchangeId: id });
            expect(localStorage.getItem(key)).toBe(saved);
        },
    );

    it("preserves a legacy draft until the log shows its question and then confirms removal", async () => {
        seed({ oocLog: {} });
        const key = saveDraft("legacy", 1);
        const state = m.ooc.readOocState(ref);
        await settle();
        expect(localStorage.getItem(key)).not.toBeNull();
        const hydrate = (revision: number, oocLog: OocLog) =>
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:${revision}`,
                data: { ...plain(stored()), oocLog },
            });
        hydrate(2, { legacy: exchange("legacy") });
        await settle();
        expect(state.streamingText).toBe("Draft legacy");
        hydrate(3, {});
        await settle();
        expect(localStorage.getItem(key)).toBeNull();
        expect(state.streamingText).toBe("");
    });

    it("waits for an acknowledgement before clearing an optimistically answered draft", async () => {
        seed({ oocLog: { live: exchange("live") } });
        const key = saveDraft("live", 1, `${chatEpoch}:1:1`);
        m.ooc.readOocState(ref);
        m.chat.mergeChatMeta(ref, "oocLog", { live: { ...exchange("live"), answer: "Winner" } });
        await settle();
        expect(localStorage.getItem(key)).not.toBeNull();
        acknowledge();
        await settle();
        expect(localStorage.getItem(key)).toBeNull();
    });

    it("does not erase a newer draft under the same key when an older answer arrives", async () => {
        seed({ oocLog: { live: exchange("live") } });
        saveDraft("live", 1, `${chatEpoch}:1:1`);
        m.ooc.readOocState(ref);
        await settle();
        const key = saveDraft("live", 2, `${chatEpoch}:1:3`);
        m.chat.hydrateChat({
            characterId: ref.chaId,
            id: ref.chatId,
            revision: `${chatEpoch}:1:2`,
            data: { ...plain(stored()), oocLog: { live: { ...exchange("live"), answer: "Earlier" } } },
        });
        await settle();
        expect(localStorage.getItem(key)).not.toBeNull();
    });

    it("skips deleted exchanges on recovery and clears a draft when another writer deletes its question", async () => {
        seed({ oocLog: { live: exchange("live") } });
        const live = saveDraft("live", 1);
        saveDraft("gone", 2, `${chatEpoch}:1:0`);
        const state = m.ooc.readOocState(ref);
        await settle();
        expect.soft(partialDrafts()).toEqual([live]);
        expect.soft(state.streamingText).toBe("Draft live");
        expect(
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:2`,
                data: { ...plain(stored()), oocLog: {} },
            }),
        ).toBe(true);
        await settle();
        expect(partialDrafts()).toEqual([]);
        expect(state).toMatchObject({ streamingText: "", error: null });
    });

    it("clears the recovered partial and its stopped error when the saved OOC answer hydrates", async () => {
        const { setResourceEpoch } = await import("../storage/resourceClient");
        setResourceEpoch(chatEpoch);
        const id = "recovering";
        const key = `risu:ooc-partial:${chatEpoch}:${JSON.stringify([ref.chaId, ref.chatId])}:${id}`;
        localStorage.setItem(key, JSON.stringify({ exchangeId: id, text: "Partial answer", time: Date.now() }));

        expect(m.ooc.readOocState(ref)).toMatchObject({
            busy: false,
            streamingText: "Partial answer",
            streamingExchangeId: id,
            error: { kind: "stopped", exchangeId: id },
        });
        expect(stored().oocLog).toBeUndefined();
        expect(
            m.chat.hydrateChat({
                characterId: ref.chaId,
                id: ref.chatId,
                revision: `${chatEpoch}:1:2`,
                data: { ...plain(stored()), oocLog: { [id]: { ...exchange(id), answer: "Saved answer" } } },
            }),
        ).toBe(true);
        await settle();

        expect(log()[id].answer).toBe("Saved answer");
        expect.soft(m.ooc.readOocState(ref)).toMatchObject({
            busy: false,
            streamingText: "",
            streamingExchangeId: null,
            error: null,
        });
        expect(localStorage.getItem(key)).toBeNull();
    });

    it.each(["preview", "request"] as const)(
        "keeps all 200 saved exchanges on %s failure and prunes only with the retry answer",
        async (stage) => {
            const entries = Object.fromEntries(
                Array.from({ length: MAX_OOC_EXCHANGES }, (_, i) => {
                    const entry = { ...exchange(`old-${i}`, "earlier", i), answer: `Saved ${i}` };
                    return [entry.id, entry];
                }),
            );
            seed({ oocSegment: { id: "current", anchorMessageId: "newest" }, oocLog: entries });
            if (stage === "preview") io.job.mockRejectedValueOnce(new Error("Preview failed"));
            else io.request.mockResolvedValueOnce({ type: "fail", result: "Request failed" });
            expect(await m.ooc.askOoc(ref, "New question")).toMatchObject({ status: "failed" });
            for (const [id, entry] of Object.entries(entries)) expect(log()[id]).toEqual(entry);
            const id = Object.keys(log()).find((id) => !(id in entries))!;
            expect(id).toBeDefined();
            expect(acknowledge().some((op) => op.op === "meta" && op.mergeUnset?.oocLog?.length)).toBe(false);
            expect(await m.ooc.retryOoc(ref, id)).toMatchObject({ status: "done" });
            expect(Object.keys(log())).toHaveLength(MAX_OOC_EXCHANGES);
            expect(log()[id].answer).toBe("Buffered answer");
            expect(log()["old-0"]).toBeUndefined();
            expect(acknowledge()).toContainEqual(
                expect.objectContaining({ ifOocUnanswered: id, mergeUnset: { oocLog: ["old-0"] } }),
            );
        },
    );

    it.each(["retry", "delete", "removal", "winning answer"] as const)(
        "recovers streamed text and its exchange across reload, then clears it on %s",
        async (ending) => {
            const stream = streamAnswer();
            const run = m.ooc.askOoc(ref, "Recover this answer");
            await settle();
            const id = onlyExchange().id;
            stream.controller.enqueue({ "0": "Partial answer" });
            await settle();
            expect(partialDrafts()).toHaveLength(1);
            expect(JSON.parse(localStorage.getItem(partialDrafts()[0])!)).toMatchObject({
                exchangeId: id,
                text: "Partial answer",
            });
            m.ooc.stopOoc(ref);
            await run;
            const saved = plain(stored());
            acknowledge();
            vi.resetModules();
            m = await load();
            seed(saved);
            expect(m.ooc.readOocState(ref)).toMatchObject({
                streamingExchangeId: id,
                streamingText: "Partial answer",
                error: { kind: "stopped" },
            });
            if (ending === "retry") {
                const gate = deferred<ServerJobResult>();
                io.job.mockReturnValueOnce(gate.promise);
                const retry = m.ooc.retryOoc(ref, id);
                await settle();
                expect(partialDrafts()).toEqual([]);
                gate.resolve(preview());
                expect(await retry).toMatchObject({ status: "done" });
            } else if (ending === "delete") {
                await m.ooc.deleteOocExchange(ref, id);
            } else if (ending === "removal") {
                m.chat.settleDeletedChat(ref, m.chat.chatReadRevision(ref)!);
                expect(m.chat.findChat(ref)).toBeUndefined();
            } else {
                const winner = { ...saved.oocLog![id], answer: "Winner" };
                m.chat.hydrateChat({
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: `${chatEpoch}:1:2`,
                    data: { ...saved, oocLog: { [id]: winner } },
                });
                await m.ooc.retryOoc(ref, id);
            }
            expect(partialDrafts()).toEqual([]);
            expect(m.ooc.readOocState(ref).streamingText).toBe("");
        },
    );

    it("coalesces burst writes while showing every update and flushes on pagehide and stop", async () => {
        const stream = streamAnswer();
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        const storage = vi.spyOn(localStorage, "setItem");
        const writes = () => storage.mock.calls.filter(([key]) => key.startsWith("risu:ooc-partial:"));
        const savedText = () => JSON.parse(localStorage.getItem(partialDrafts()[0])!).text;
        for (let length = 1; length <= 100; length++) stream.controller.enqueue({ "0": "x".repeat(length) });
        await settle();
        expect(m.ooc.readOocState(ref).streamingText).toBe("x".repeat(100));
        await vi.advanceTimersByTimeAsync(250);
        expect(savedText()).toBe("x".repeat(100));
        expect(writes().length).toBeLessThanOrEqual(3);

        stream.controller.enqueue({ "0": "Before reload" });
        await settle();
        window.dispatchEvent(new Event("pagehide"));
        expect(savedText()).toBe("Before reload");
        stream.controller.enqueue({ "0": "Before stop" });
        await settle();
        m.ooc.stopOoc(ref);
        await run;
        expect(savedText()).toBe("Before stop");
        const afterStop = writes().length;
        await vi.advanceTimersByTimeAsync(500);
        expect(writes().length).toBe(afterStop);
    });

    it("clears the streaming journal when the complete answer commits", async () => {
        const stream = streamAnswer();
        const run = m.ooc.askOoc(ref, "Question");
        await settle();
        stream.controller.enqueue({ "0": "Complete" });
        stream.controller.enqueue({ "0": "Complete answer" });
        await settle();
        expect(partialDrafts()).toHaveLength(1);
        stream.controller.close();
        expect(await run).toMatchObject({ status: "done" });
        expect(onlyExchange().answer).toBe("Complete answer");
        await vi.advanceTimersByTimeAsync(500);
        expect(partialDrafts()).toEqual([]);
    });
});

describe("OOC auxiliary plugin admission", () => {
    function serverAnswer(text: string) {
        return new Response(
            [
                { type: "accepted", id: "ooc-request" },
                { type: "streaming" },
                { type: "chunk", append: { "0": text } },
                { type: "end" },
            ]
                .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
                .join(""),
            {
                headers: { "content-type": "text/event-stream" },
            },
        );
    }

    async function prepareRoute(route: "direct server" | "preview job") {
        const { setResourceEpoch } = await import("../storage/resourceClient");
        setResourceEpoch(chatEpoch);
        onTestFinished(() => setResourceEpoch(""));
        seed({}, "character", 0, false, route === "direct server" ? "gpt-4o" : "hf:::Xenova/opt-350m");
        io.authFetch.mockImplementation(async () => serverAnswer("Allowed answer"));
        io.request.mockResolvedValue({ type: "success", result: "Allowed answer" });
        const { settings } = await import("../storage/settingsViews.svelte");
        settings.plugins = [pluginFixture("notes", { displayName: "Reading Notes", neededForAuxRequests: true })];
        return { settings, device: await import("../plugins/devicePlugins") };
    }

    it.each(["direct server", "preview job"] as const)(
        "explains a deleted character version from the %s OOC route",
        async (route) => {
            await prepareRoute(route);
            const { language } = await import("src/lang");
            io.authFetch.mockResolvedValue(
                Response.json(
                    { error: "characterVersionGone", versionId: "v1", code: "characterVersionGone" },
                    { status: 409 },
                ),
            );
            io.job.mockResolvedValue({
                outcome: "started",
                terminal: {
                    type: "error",
                    epoch: chatEpoch,
                    reason: "failed",
                    status: 409,
                    code: "characterVersionGone",
                    message: "characterVersionGone",
                },
            });
            expect(await m.ooc.askOoc(ref, "Question")).toMatchObject({
                status: "refused",
                error: { kind: "characterVersionGone", message: language.ooc.characterVersionGone },
            });
            expect(m.ooc.readOocState(ref)).toMatchObject({
                busy: false,
                error: { kind: "characterVersionGone", message: language.ooc.characterVersionGone },
            });
            expect(io.request).not.toHaveBeenCalled();
        },
    );

    it.each(["direct server", "preview job"] as const)(
        "refuses the %s question without writes, then allows each nonblocking device state",
        async (route) => {
            const { settings, device } = await prepareRoute(route);
            await device.setPluginOffHere("notes", true);
            const message = device.auxRequestRefusal();
            expect(message).toContain("Reading Notes");
            const before = plain(stored());
            acknowledge();
            expect(await m.ooc.askOoc(ref, "Why did they enter?")).toEqual({
                status: "refused",
                error: { kind: "pluginsWithheld", message },
            });
            expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: { kind: "pluginsWithheld", message } });
            expect(plain(stored())).toEqual(before);
            expect(stored().oocSegment).toBeUndefined();
            expect(stored().oocLog).toBeUndefined();
            expect(acknowledge()).toEqual([]);
            expect(io.job).not.toHaveBeenCalled();
            expect(io.request).not.toHaveBeenCalled();
            expect(io.authFetch).not.toHaveBeenCalled();

            for (const allowed of ["empty list", "switch off", "ready", "disabled"]) {
                await device.setPluginOffHere("notes", false);
                settings.plugins[0].enabled = true;
                settings.plugins[0].neededForAuxRequests = true;
                if (allowed !== "empty list") await device.setPluginOffHere("notes", true);
                if (allowed === "switch off") settings.plugins[0].neededForAuxRequests = false;
                if (allowed === "ready") await device.loadPluginForNow("notes");
                if (allowed === "disabled") settings.plugins[0].enabled = false;
                io.job.mockClear();
                io.request.mockClear();
                io.authFetch.mockClear();
                const result = await m.ooc.askOoc(ref, allowed);
                expect(result, allowed).toMatchObject({ status: "done" });
                if (result.status !== "done") throw new Error("Allowed question was refused");
                expect(log()[result.exchangeId!]).toMatchObject({ question: allowed, answer: "Allowed answer" });
                expect(m.ooc.readOocState(ref)).toMatchObject({ busy: false, error: null });
                if (route === "direct server") {
                    expect(io.authFetch).toHaveBeenCalledOnce();
                    expect(io.authFetch.mock.calls[0][0]).toBe("/api/ooc/answer");
                    expect(io.job).not.toHaveBeenCalled();
                    expect(io.request).not.toHaveBeenCalled();
                } else {
                    expect(io.job).toHaveBeenCalledOnce();
                    expect(io.job.mock.calls[0][1].kind).toBe("preview");
                    expect(io.request).toHaveBeenCalledOnce();
                    expect(io.authFetch).not.toHaveBeenCalled();
                }
            }
        },
    );

    // The refusal comes before the route is chosen, so one route shows a retry keeps its partial answer.
    it("keeps a saved partial answer when a needed plugin refuses a retry", async () => {
        const { device } = await prepareRoute("preview job");
        const stream = streamAnswer();
        const run = m.ooc.askOoc(ref, "Explain the scene");
        await settle();
        stream.controller.enqueue({ "0": "Saved partial answer" });
        await settle();
        m.ooc.stopOoc(ref);
        await run;
        const id = onlyExchange().id;
        expect(partialDrafts()).toHaveLength(1);
        expect(m.ooc.readOocState(ref).streamingText).toBe("Saved partial answer");
        const partials = partialDrafts().map((key) => [key, localStorage.getItem(key)]);
        const before = plain(stored());
        acknowledge();
        await device.setPluginOffHere("notes", true);
        const message = device.auxRequestRefusal();
        expect(message).toContain("Reading Notes");
        io.job.mockClear();
        io.request.mockClear();
        io.authFetch.mockClear();

        expect(await m.ooc.retryOoc(ref, id)).toEqual({
            status: "refused",
            error: { kind: "pluginsWithheld", message, exchangeId: id },
        });
        expect(m.ooc.readOocState(ref)).toMatchObject({
            busy: false,
            streamingExchangeId: id,
            streamingText: "Saved partial answer",
            error: { kind: "pluginsWithheld", message, exchangeId: id },
        });
        expect(partialDrafts().map((key) => [key, localStorage.getItem(key)])).toEqual(partials);
        expect(plain(stored())).toEqual(before);
        expect(acknowledge()).toEqual([]);
        expect(io.job).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
        expect(io.authFetch).not.toHaveBeenCalled();
    });

    it("keeps a saved partial answer when dynamicSlotPreferenceMismatch refuses a retry", async () => {
        await prepareRoute("preview job");
        const stream = streamAnswer();
        const run = m.ooc.askOoc(ref, "Explain the scene");
        await settle();
        stream.controller.enqueue({ "0": "Partial OOC answer" });
        await settle();
        m.ooc.stopOoc(ref);
        await run;
        const id = onlyExchange().id;
        expect(partialDrafts()).toHaveLength(1);
        expect(m.ooc.readOocState(ref).streamingText).toBe("Partial OOC answer");
        const partials = partialDrafts().map((key) => [key, localStorage.getItem(key)]);
        const before = plain(stored());
        acknowledge();

        // Server preview refusal with dynamicSlotPreferenceMismatch must preserve the recoverable partial.
        io.job.mockResolvedValueOnce({
            outcome: "started",
            terminal: {
                type: "error",
                epoch: "epoch",
                status: 400,
                reason: "failed",
                message: "Dynamic slot mismatch",
                code: "dynamicSlotPreferenceMismatch",
            },
        });
        io.request.mockClear();
        const { language } = await import("src/lang");
        expect(await m.ooc.retryOoc(ref, id)).toEqual({
            status: "failed",
            error: {
                kind: "dynamicSlotPreferenceMismatch",
                message: language.ooc.dynamicSlotPreferenceMismatch,
                exchangeId: id,
            },
        });
        expect(m.ooc.readOocState(ref)).toMatchObject({
            busy: false,
            streamingExchangeId: id,
            streamingText: "Partial OOC answer",
            error: { kind: "dynamicSlotPreferenceMismatch" },
        });
        expect(partialDrafts().map((key) => [key, localStorage.getItem(key)])).toEqual(partials);
        expect(plain(stored())).toEqual(before);
        expect(io.request).not.toHaveBeenCalled();
    });

    it("ignores stale held oocLog in readOocSegments, captureOocRemoval, and toggleOocAttachment while omittedMeta includes oocLog", () => {
        const earlier = { ...exchange("old-1", "seg-old", 1), answer: "Old answer" };
        const current = { ...exchange("cur-1", "seg-cur", 2), answer: "Current answer" };
        seed({
            oocSegment: { id: "seg-cur", anchorMessageId: "newest" },
            oocLog: { "old-1": earlier, "cur-1": current },
        });
        const windowSpy = vi.spyOn(m.chat, "chatWindow").mockReturnValue({
            startIndex: 0,
            totalMessages: 2,
            hasOlder: false,
            hasNewer: false,
            omittedMeta: ["oocLog"],
            memoCount: 0,
            oocCount: 2,
        });

        expect(m.ooc.readOocSegments(ref)).toEqual([]);
        expect(m.ooc.captureOocRemoval(ref).ids).toEqual([]);
        expect(m.ooc.toggleOocAttachment(ref, "old-1")).toMatchObject({
            status: "refused",
            error: { kind: "attachmentUnavailable", exchangeId: "old-1" },
        });

        windowSpy.mockReturnValue({
            startIndex: 0,
            totalMessages: 2,
            hasOlder: false,
            hasNewer: false,
            omittedMeta: [],
            memoCount: 0,
            oocCount: 2,
        });
        expect(m.ooc.readOocSegments(ref).map((segment) => segment.id)).toEqual(["seg-old", "seg-cur"]);
        expect(m.ooc.captureOocRemoval(ref).ids).toEqual(["old-1"]);
        expect(m.ooc.toggleOocAttachment(ref, "old-1")).toEqual({ status: "done", exchangeId: "old-1" });
    });
});
