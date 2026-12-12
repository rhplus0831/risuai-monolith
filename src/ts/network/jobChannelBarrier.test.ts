import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../../../shared/database.ts";
import type { ChannelAnswer, GenerationCallbackEvent, GenerationEvent } from "../../../shared/jobs.ts";
import { compareRevision, parseRevisionToken } from "../../../shared/resources.ts";
import { bootMutations, m, mutationSync, plain, refK, warmMutationGraph } from "../storage/tests/mutationStoresHarness";
import type { StoreBackedServer } from "../storage/tests/storeBackedServer";
import type { ChannelTransport } from "./jobChannel";
import type { ChatWindowHydration } from "../storage/chatStore.svelte";
import type { ResourceReadRequest } from "../../../shared/resources.ts";

// The callback barrier of the job channel over the real stores: the save adapter, the chat module,
// the transport (`generationJobs.ts`, whose chain loads the dispatcher lazily and remembers every
// hydration), and the dispatcher (`jobChannel.ts`) run for real against the server resource store
// in memory. A hook must see the job's changes (hydrated before the callback, also
// when the chat was busy with local work at the time), its own writes must reach the server before
// the answer, a conflict that discards a write fails the callback as a barrier failure, and a
// receipt this client cannot hold fails it before the hook runs. Hydration never becomes an
// outgoing write.

const { server } = vi.hoisted(() => ({
    server: {
        current: null as Pick<StoreBackedServer, "fetch" | "close"> | null,
        releases: [] as (() => void)[],
        requests: [] as Promise<Response>[],
    },
}));

vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => {
            const request = server.current!.fetch(path, init);
            if (server.releases.length) server.requests.push(request);
            return request;
        },
    }),
);
vi.mock("../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lang", () => ({
    language: {
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        resourceSaveTimedOut: "save response timed out",
        chatGenerating: "generating",
    },
    changeLanguage: vi.fn(),
}));
vi.mock("../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../globalApi.svelte", async () => (await import("../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../process/mcp/pluginmcp", () => ({ registeredCustomPluginMCPs: new Map() }));

type Transport = typeof import("./generationJobs");
type Hooks = typeof import("../plugins/pluginHooks");

const serverRef = { characterId: "c", chatId: "k" };
const targets = { chatRef: refK, presetId: "", modelPresetId: "", personaId: "" };

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

/** Register a held read or save before an assertion can interrupt its normal release. */
function requestGate() {
    const gate = deferred();
    server.releases.push(gate.resolve);
    return gate;
}

async function boot() {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    const transport: Transport = await import("./generationJobs");
    // The fake HTTP server can settle a flush within microtasks; load the lazy dispatcher first.
    await import("./jobChannel");
    const hooks: Hooks = await import("../plugins/pluginHooks");
    const { fake } = booted;
    const epoch = fake.store.epoch();
    const answers: ChannelAnswer[] = [];
    const answerReceived = deferred<ChannelAnswer>();
    const pending = new Map<string, (answer: ChannelAnswer) => void>();
    const follow = {
        send: vi.fn<ChannelTransport["send"]>((message) => {
            if (message.type === "answer") {
                answers.push(message);
                answerReceived.resolve(message);
                pending.get(message.id)?.(message);
                pending.delete(message.id);
            }
            return true;
        }),
    };
    const apply = (event: GenerationEvent, connection: ChannelTransport = follow) =>
        transport.applyGenerationEvent("J", refK, event, connection);
    /** The server's copy of `k` as the job's chat `resource` event. */
    const chatEvent = (
        override: { revision?: string; streaming?: { messageId: string; generationId: string; seq: number }[] } = {},
    ): GenerationEvent => {
        const record = fake.chat("c", "k")!;
        return {
            type: "resource",
            epoch,
            kind: "chats",
            characterId: "c",
            id: "k",
            revision: override.revision ?? record.revision,
            data: record.data,
            streaming: override.streaming ?? [],
        };
    };
    /** A callback carrying the receipt of `k` at the server's current revision (or `revision`). */
    const callbackEvent = (id: string, revision = fake.chat("c", "k")!.revision): GenerationCallbackEvent => ({
        type: "callback",
        epoch,
        id,
        jobId: "J",
        name: "editoutput",
        targets,
        revisions: [{ kind: "chats", id: "k", characterId: "c", revision }],
        payload: { text: "t" },
        deadline: Date.now() + 60_000,
    });
    /** The job appends `message` to `k` on the server (its write before the callback). */
    const jobWrites = (message: ReturnType<typeof m>) =>
        fake.chatBatch([
            {
                ...serverRef,
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "append", messages: [message], anchor: { end: true } }],
            },
        ]);
    const mirrorIds = () => (booted.chat.findChat(refK) as Chat).message.map((entry) => entry.chatId);
    /** A subsequent callback needs its own answer, even if the first has already settled. */
    const replyTo = (id: string, revision?: string) => {
        const reply = deferred<ChannelAnswer>();
        pending.set(id, reply.resolve);
        apply(callbackEvent(id, revision));
        return reply.promise;
    };
    return {
        ...booted,
        transport,
        hooks: hooks.pluginHooks,
        epoch,
        answers,
        answerReceived: answerReceived.promise,
        follow,
        apply,
        chatEvent,
        callbackEvent,
        jobWrites,
        mirrorIds,
        replyTo,
    };
}

beforeAll(
    () =>
        warmMutationGraph(() =>
            Promise.all([import("./generationJobs"), import("./jobChannel"), import("../plugins/pluginHooks")]),
        ),
    60_000,
);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({
        toFake: [
            "Date",
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
            "requestAnimationFrame",
            "cancelAnimationFrame",
        ],
    });
    vi.setSystemTime(new Date("2026-10-24T00:00:00Z"));
    vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    try {
        mutationSync.stopAll();
        if (server.releases.length) {
            (await import("./jobChannel")).endJobChannel("J");
            for (const release of server.releases.splice(0)) release();
            await Promise.allSettled(server.requests.splice(0));
            // Deliver cancellation and the drained acknowledgement with the store and fake clock still live.
            await vi.advanceTimersByTimeAsync(0);
        }
    } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        server.current?.close();
        server.current = null;
    }
});

type RecoverySource = "floor" | "busy patch" | "older whole copy" | "replacement socket" | "refused attach copy";

/** The active stream keeps the save loop from doing an idle read instead of the callback barrier. */
async function prepareChatRecovery(source: RecoverySource = "floor", duringFlush?: "patch" | "resync") {
    const b = await boot();
    const held = b.chat.heldChatRevision(refK)!;
    b.apply({
        type: "accepted",
        epoch: b.epoch,
        jobId: "J",
        messageId: "c",
        generationId: "g",
        revision: held,
        text: "",
        seq: 0,
    });
    const streaming = [{ messageId: "c", generationId: "g", seq: 1 }];
    if (source === "older whole copy" || source === "replacement socket") {
        b.apply(b.chatEvent({ streaming: [{ ...streaming[0], seq: 0 }] }));
    }
    const localEdit = source !== "replacement socket";
    if (localEdit) b.chat.setChatMeta(refK, { note: "user edit" });
    b.fake.chatBatch([
        {
            ...serverRef,
            baseRevision: held,
            ops: [{ op: "setText", id: "c", text: "job checkpoint" }],
        },
    ]);
    const receipt = b.fake.chat("c", "k")!.revision;
    const readStarted = deferred();
    const readReleased = requestGate();
    const drained = deferred();
    const reads: unknown[] = [];
    const signals: AbortSignal[] = [];
    let responseOverride: Response | undefined;
    // Hold the server read before taking its snapshot, so a test can also replace the chat while
    // the request is in flight. All saves still go through the real store-backed server.
    server.current = {
        fetch: async (path, init) => {
            if (path === "/api/resources/read") {
                reads.push(JSON.parse(String(init?.body)));
                signals.push(init!.signal!);
                readStarted.resolve();
                await readReleased.promise;
                if (responseOverride) return responseOverride;
            }
            const response = await b.fake.fetch(path, init);
            if (path.startsWith("/api/generations/J/drained?")) {
                drained.resolve();
            }
            return response;
        },
        close: () => b.fake.close(),
    };
    const patch = (baseRevision = held, metadata = streaming): GenerationEvent => ({
        type: "chatPatch",
        epoch: b.epoch,
        characterId: "c",
        id: "k",
        baseRevision,
        revision: b.fake.chat("c", "k")!.revision,
        messages: [{ after: "b", message: b.fake.chat("c", "k")!.data.message[2] }],
        count: 3,
        streaming: metadata,
    });
    const replacement = { send: vi.fn(b.follow.send) };
    const batchStarted = deferred();
    const releaseBatch = requestGate();
    if (duringFlush) {
        b.fake.beforeNextBatch = () => {
            batchStarted.resolve();
            return releaseBatch.promise;
        };
    }
    if (source === "floor" || source === "refused attach copy") {
        b.apply(b.chatEvent({ streaming }), source === "refused attach copy" ? replacement : b.follow);
    } else {
        b.apply(
            patch(source === "replacement socket" ? receipt : held),
            source === "replacement socket" ? replacement : b.follow,
        );
    }
    expect(b.chat.heldChatRevision(refK)).toBe(held);
    expect(b.chat.findChat(refK)!.note).toBe(localEdit ? "user edit" : "");
    expect(b.chat.findChat(refK)!.message.map((message) => message.data)).toEqual([
        "A",
        "B",
        source === "older whole copy" || source === "replacement socket" ? "C" : "",
    ]);
    expect(b.chat.isMessageLocked(refK, "c")).toBe(true);

    const startRefresh = async () => {
        b.apply(b.callbackEvent("floor", receipt), source === "replacement socket" ? replacement : b.follow);
        if (duringFlush) {
            // Hold the flush until both the store and the socket-ordered dispatcher saw newer metadata.
            expect(await Promise.race([batchStarted.promise.then(() => "saving"), b.answerReceived])).toBe("saving");
            b.fake.chatBatch([
                {
                    ...serverRef,
                    baseRevision: b.fake.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "c", text: "newer checkpoint" }],
                },
            ]);
            const newerStreaming = [{ ...streaming[0], seq: 2 }];
            b.apply(
                duringFlush === "patch" ? patch(receipt, newerStreaming) : b.chatEvent({ streaming: newerStreaming }),
            );
            // The store updates synchronously, while the channel queues the streaming metadata.
            await vi.advanceTimersByTimeAsync(0);
            releaseBatch.resolve();
        }
        // A premature barrier failure is observable immediately, without waiting for a read that
        // will never arrive (and without advancing any production deadline).
        expect(await Promise.race([readStarted.promise.then(() => "reading"), b.answerReceived])).toBe("reading");
        const acknowledged = b.fake.chat("c", "k")!.revision;
        const incarnation = { epoch: b.epoch, seq: parseRevisionToken(held)!.seq };
        expect(parseRevisionToken(receipt)).toMatchObject(incarnation);
        expect(parseRevisionToken(acknowledged)).toMatchObject(incarnation);
        expect(compareRevision(held, receipt)).toBe(-1);
        expect(Math.sign(compareRevision(receipt, acknowledged)!)).toBe(localEdit ? -1 : 0);
        expect(b.fake.chat("c", "k")!.data.note).toBe(localEdit ? "user edit" : "");
        expect(b.fake.texts("c", "k")).toEqual(["A", "B", duringFlush ? "newer checkpoint" : "job checkpoint"]);
        expect(b.fake.batchCount()).toBe(localEdit ? 1 : 0);
        expect(b.chat.heldChatRevision(refK)).toBe(held);
        expect(b.chat.hasUnsavedChatWork()).toBe(false);
        expect(b.chat.chatHydrationHold(refK)).toBe("none");
        if (source !== "replacement socket") expect(b.chat.isChatStale(refK)).toBe(true);
        expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
        expect(reads).toEqual([{ refs: [], chats: [{ characterId: "c", id: "k" }], continue: true }]);
        expect(b.answers).toEqual([]);
        return acknowledged;
    };
    return {
        ...b,
        held,
        receipt,
        reads,
        signals,
        streaming,
        startRefresh,
        releaseRead: (response?: Response) => {
            responseOverride = response;
            readReleased.resolve();
        },
        drained: drained.promise,
    };
}

describe("the callback barrier over the real stores", () => {
    it("fails a refused chat receipt before the hook even when its revision equals the held revision", async () => {
        const b = await boot();
        b.chat.setChatMeta(refK, { fmIndex: "invalid" as any });
        await b.sync.flushResources();
        expect(b.sync.refusedItems()).toEqual([expect.objectContaining({ kind: "chat", chaId: "c", chatId: "k" })]);
        // The refusal alert has settled; the callback's flush has no new discard to report.
        const hook = vi.fn((text: string) => `${text}!`);
        b.hooks.editoutput.add(hook);
        const callback = b.callbackEvent("refused-receipt");
        expect(b.chat.heldChatRevision(refK)).toBe(callback.revisions[0].revision);
        b.apply(callback);

        expect(await b.answerReceived).toMatchObject({
            id: "refused-receipt",
            outcome: "failed",
            failure: "barrier",
        });
        expect(hook).not.toHaveBeenCalled();
    });

    it("refreshes past an acknowledged floor so the hook sees the job checkpoint and the user's edit with its stream intact", async () => {
        const b = await prepareChatRecovery();
        const hook = vi.fn((text: string) => {
            const chat = b.chat.findChat(refK)!;
            expect(chat.note).toBe("user edit");
            expect(chat.message.map((message) => message.data)).toEqual(["A", "B", "job checkpoint"]);
            expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
            expect(b.chat.streamingEntry(refK)).toMatchObject({ messageId: "c" });
            return `${text}!`;
        });
        b.hooks.editoutput.add(hook);
        const acknowledged = await b.startRefresh();
        expect(hook).not.toHaveBeenCalled();
        b.releaseRead();
        expect(await b.answerReceived).toEqual({ type: "answer", id: "floor", outcome: "answered", value: "t!" });
        expect(hook).toHaveBeenCalledTimes(1);
        expect(b.chat.heldChatRevision(refK)).toBe(acknowledged);
        expect(b.chat.isChatStale(refK)).toBe(false);
        expect(b.chat.hasUnsavedChatWork()).toBe(false);
        expect(b.reads).toHaveLength(1);
        expect(b.fake.batchCount()).toBe(1);
    });

    it("does not adopt the whole read or run the hook when the callback is cancelled during the read", async () => {
        const b = await prepareChatRecovery("busy patch");
        const hook = vi.fn((text: string) => text);
        b.hooks.editoutput.add(hook);
        await b.startRefresh();
        const before = plain(b.chat.findChat(refK));
        const channel = await import("./jobChannel");
        const cancelled = deferred();
        const unsubscribe = b.transport.onGenerationPluginWork(() => {
            if (channel.liveChannelCallTargets({ jobId: "J", callbackId: "floor" }) === null) {
                cancelled.resolve();
            }
        });
        b.apply({ type: "cancel", epoch: b.epoch, id: "floor" });
        await cancelled.promise;
        unsubscribe();
        b.releaseRead();
        // A cancelled callback drains its lane instead of sending an answer. Wait for that public
        // HTTP acknowledgement before checking that the completed read changed nothing.
        await b.drained;
        expect(b.transport.channelCallbacksRunning()).toBe(false);
        expect(b.fake.requests).toContainEqual({
            method: "POST",
            path: "/api/generations/J/drained",
            body: { callbackId: "floor" },
        });
        expect(b.answers).toEqual([]);
        expect(hook).not.toHaveBeenCalled();
        expect(plain(b.chat.findChat(refK))).toEqual(before);
        expect(b.chat.heldChatRevision(refK)).toBe(b.held);
        expect(b.chat.isChatStale(refK)).toBe(true);
        expect(b.reads).toHaveLength(1);
        expect(b.fake.batchCount()).toBe(1);
    });

    it("fails the barrier without adopting a chat recreated under the same id during the read", async () => {
        const b = await prepareChatRecovery("busy patch");
        const hook = vi.fn((text: string) => text);
        b.hooks.editoutput.add(hook);
        const acknowledged = await b.startRefresh();
        const before = plain(b.chat.findChat(refK));
        expect(b.fake.chat("c", "k")!.revision).toBe(acknowledged);
        b.fake.deleteChatForever("c", "k");
        b.fake.chatBatch([
            {
                ...serverRef,
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "k", name: "Replacement", note: "", localLore: [], message: [] } }],
            },
        ]);
        const replacement = b.fake.chat("c", "k")!;
        expect(parseRevisionToken(replacement.revision)!.epoch).toBe(b.epoch);
        expect(parseRevisionToken(replacement.revision)!.seq).not.toBe(parseRevisionToken(b.held)!.seq);
        b.releaseRead();
        expect(await b.answerReceived).toMatchObject({ id: "floor", outcome: "failed", failure: "barrier" });
        expect(hook).not.toHaveBeenCalled();
        expect(plain(b.chat.findChat(refK))).toEqual(before);
        expect(b.chat.heldChatRevision(refK)).toBe(b.held);
        expect(b.chat.isChatStale(refK)).toBe(true);
        expect(b.reads).toHaveLength(1);
        expect(b.fake.batchCount()).toBe(1);
    });

    it.each(["busy patch", "older whole copy", "replacement socket", "refused attach copy"] as const)(
        "reads the job chat once for an unheld receipt after %s",
        async (source) => {
            const b = await prepareChatRecovery(source);
            const hook = vi.fn((text: string) => {
                expect(b.chat.findChat(refK)!.message[2].data).toBe("job checkpoint");
                expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
                return text;
            });
            b.hooks.editoutput.add(hook);
            const revision = await b.startRefresh();
            expect(hook).not.toHaveBeenCalled();
            b.releaseRead();
            expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
            expect(hook).toHaveBeenCalledTimes(1);
            expect(b.chat.heldChatRevision(refK)).toBe(revision);
            expect(b.reads).toHaveLength(1);
            expect(b.fake.batchCount()).toBe(source === "replacement socket" ? 0 : 1);
        },
    );

    it.each(["patch", "resync"] as const)(
        "recovers with job metadata newer than the receipt when a busy %s arrives during the flush",
        async (duringFlush) => {
            const b = await prepareChatRecovery("busy patch", duringFlush);
            const hook = vi.fn((text: string) => {
                expect(b.chat.findChat(refK)!.message[2].data).toBe("newer checkpoint");
                expect(b.chat.findChat(refK)!.note).toBe("user edit");
                expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
                return text;
            });
            b.hooks.editoutput.add(hook);
            const revision = await b.startRefresh();
            // The newer event's watermark covers both raw chunks, even though that event was busy.
            b.apply({
                type: "chunk",
                epoch: b.epoch,
                messageId: "c",
                generationId: "g",
                base: 0,
                seq: 1,
                keep: 0,
                text: "raw one",
            });
            b.apply({
                type: "chunk",
                epoch: b.epoch,
                messageId: "c",
                generationId: "g",
                base: 1,
                seq: 2,
                keep: 0,
                text: "raw two",
            });
            b.releaseRead();
            expect(await b.answerReceived).toMatchObject({ outcome: "answered" });
            expect(hook).toHaveBeenCalledTimes(1);
            expect(b.chat.heldChatRevision(refK)).toBe(revision);
            expect(b.reads).toHaveLength(1);
            expect(b.fake.batchCount()).toBe(1);
        },
    );

    it("passes an applied patch receipt and a newer own revision without an HTTP read", async () => {
        const b = await boot();
        const baseRevision = b.chat.heldChatRevision(refK)!;
        b.jobWrites(m("d", "D", "char"));
        const revision = b.fake.chat("c", "k")!.revision;
        b.apply({
            type: "chatPatch",
            epoch: b.epoch,
            characterId: "c",
            id: "k",
            baseRevision,
            revision,
            messages: [{ after: "c", message: m("d", "D", "char") }],
            count: 4,
            streaming: [],
        });
        expect(b.chat.heldChatRevision(refK)).toBe(revision);
        const hook = vi.fn((text: string) => text);
        b.hooks.editoutput.add(hook);
        b.apply(b.callbackEvent("patch", revision));
        expect(await b.answerReceived).toMatchObject({ id: "patch", outcome: "answered" });
        b.chat.setChatMeta(refK, { note: "own newer revision" });
        await b.sync.flushResources();
        expect(compareRevision(b.chat.heldChatRevision(refK)!, revision)).toBe(1);
        expect(await b.replyTo("own", revision)).toMatchObject({ id: "own", outcome: "answered" });
        expect(b.answers).toHaveLength(2);
        expect(hook).toHaveBeenCalledTimes(2);
        expect(b.fake.requests.filter((request) => request.path === "/api/resources/read")).toEqual([]);
        expect(b.fake.batchCount()).toBe(1);
    });

    it("fails the barrier at the chat read deadline and ignores a late response", async () => {
        const b = await prepareChatRecovery("busy patch");
        const hook = vi.fn((text: string) => text);
        b.hooks.editoutput.add(hook);
        await b.startRefresh();
        const before = plain(b.chat.findChat(refK));
        await vi.advanceTimersByTimeAsync(29_999);
        expect(b.answers).toEqual([]);
        expect(b.signals[0].aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(b.answers).toEqual([
            expect.objectContaining({
                outcome: "failed",
                failure: "barrier",
                error: "The callback's chat read timed out",
            }),
        ]);
        expect(b.signals[0].aborted).toBe(true);
        b.releaseRead();
        await vi.advanceTimersByTimeAsync(0);
        expect(hook).not.toHaveBeenCalled();
        expect(plain(b.chat.findChat(refK))).toEqual(before);
        expect(b.chat.heldChatRevision(refK)).toBe(b.held);
        expect(b.reads).toHaveLength(1);
    });

    it("keeps a resync that satisfies the receipt while the HTTP read is in flight", async () => {
        const b = await prepareChatRecovery("busy patch");
        const hook = vi.fn((text: string) => {
            expect(b.chat.findChat(refK)!.message[2].data).toBe("resynced checkpoint");
            return text;
        });
        b.hooks.editoutput.add(hook);
        await b.startRefresh();
        const olderResponse = Response.json(b.fake.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }));
        b.fake.chatBatch([
            {
                ...serverRef,
                baseRevision: b.fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "c", text: "resynced checkpoint" }],
            },
        ]);
        b.apply(b.chatEvent({ streaming: [{ ...b.streaming[0], seq: 2 }] }));
        const resynced = b.chat.heldChatRevision(refK);
        b.releaseRead(olderResponse);
        expect(await b.answerReceived).toMatchObject({ outcome: "answered" });
        expect(hook).toHaveBeenCalledTimes(1);
        expect(b.chat.heldChatRevision(refK)).toBe(resynced);
        expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
        expect(b.reads).toHaveLength(1);
        expect(b.fake.batchCount()).toBe(1);
    });

    it.each(["covered checkpoint", "newer live chunk"] as const)(
        "preserves the stream and its watermarks when recovering a %s",
        async (streamState) => {
            const b = await prepareChatRecovery("busy patch");
            const hook = vi.fn((text: string) => text);
            b.hooks.editoutput.add(hook);
            await b.startRefresh();
            const chunk = (base: number, seq: number, text: string) =>
                b.apply({
                    type: "chunk",
                    epoch: b.epoch,
                    messageId: "c",
                    generationId: "g",
                    base,
                    seq,
                    keep: 0,
                    text,
                });
            chunk(0, 1, "raw checkpoint");
            const newest = streamState === "newer live chunk" ? 2 : 1;
            if (newest === 2) chunk(1, 2, "live beyond checkpoint");
            b.releaseRead();
            expect(await b.answerReceived).toEqual({ type: "answer", id: "floor", outcome: "answered", value: "t" });
            await vi.advanceTimersToNextFrame();
            expect(b.chat.findChat(refK)!.message[2].data).toBe(
                newest === 2 ? "live beyond checkpoint" : "job checkpoint",
            );
            expect(b.chat.isMessageLocked(refK, "c")).toBe(true);
            expect(b.chat.streamingEntry(refK)).toMatchObject({ messageId: "c" });
            chunk(newest, newest + 1, "next live chunk");
            await vi.advanceTimersToNextFrame();
            expect(b.chat.findChat(refK)!.message[2].data).toBe("next live chunk");
            expect(hook).toHaveBeenCalledTimes(1);
            expect(b.reads).toHaveLength(1);
            expect(b.fake.batchCount()).toBe(1);
        },
    );

    it("runs the hook on the job's hydrated chat, in socket order despite the lazy dispatcher, without echoing the hydration back", async () => {
        const b = await boot();
        const seen: string[][] = [];
        b.hooks.editoutput.add((text) => {
            seen.push(b.mirrorIds());
            return `${text}!`;
        });
        b.jobWrites(m("d", "D", "char"));
        const receipt = b.fake.chat("c", "k")!.revision;
        b.apply(b.chatEvent());
        b.apply(b.callbackEvent("cb"));
        await b.answerReceived;
        expect(seen).toEqual([["a", "b", "c", "d"]]);
        expect(b.answers).toEqual([{ type: "answer", id: "cb", outcome: "answered", value: "t!" }]);
        expect(b.chat.heldChatRevision(refK)).toBe(receipt);
        // Nothing went out for the hydration or the callback.
        expect(b.fake.batchCount()).toBe(0);
    });

    it("settles local work that kept the hydration out, so the hook sees the job's message and the local change together", async () => {
        const b = await boot();
        const seen: { ids: string[]; note: string | undefined }[] = [];
        b.hooks.editoutput.add((text) => {
            const chat = b.chat.findChat(refK) as Chat;
            seen.push({ ids: chat.message.map((entry) => entry.chatId), note: chat.note });
            return text;
        });
        // A local metadata edit is pending when the job's copy arrives: the copy waits (busy).
        b.chat.setChatMeta(refK, { note: "local note" });
        b.jobWrites(m("d", "D", "char"));
        b.apply(b.chatEvent());
        expect(b.mirrorIds()).toEqual(["a", "b", "c"]);
        b.apply(b.callbackEvent("cb"));
        expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
        expect(seen).toEqual([{ ids: ["a", "b", "c", "d"], note: "local note" }]);
        expect(b.fake.chat("c", "k")!.data.note).toBe("local note");
        expect(b.fake.texts("c", "k")).toEqual(["A", "B", "C", "D"]);
    });

    it("sends the hook's own writes before answering, and fails the callback as a barrier failure when a conflict discards one", async () => {
        const b = await boot();
        let mode: "chat" | "settings" = "chat";
        b.hooks.editoutput.add((text) => {
            if (mode === "chat") {
                b.chat.appendMessage(refK, m("e", "E"));
            } else {
                b.collectionStore.updateSettings({ theme: "from the hook" });
            }
            return text;
        });
        b.apply(b.chatEvent());
        b.apply(b.callbackEvent("writes"));
        expect(await b.answerReceived).toMatchObject({ id: "writes", outcome: "answered" });
        expect(b.fake.texts("c", "k")).toEqual(["A", "B", "C", "E"]);
        // The scoped flush after the hook conflicts on the settings record another tab changed.
        mode = "settings";
        b.fake.beforeNextBatch = () => {
            b.fake.set("ui", "main", { ...b.record("ui").data, theme: "remote" });
        };
        expect(await b.replyTo("conflict")).toEqual({
            type: "answer",
            id: "conflict",
            outcome: "failed",
            failure: "barrier",
            error: "A conflict discarded changes the callback made",
            discarded: ["ui/main"],
        });
        expect(b.answers).toHaveLength(2);
        expect(b.record("ui").theme).toBe("remote");
    });

    it.each([
        { stage: "before the hook", beforeHook: true, error: "Local changes could not be saved" },
        { stage: "after the hook", beforeHook: false, error: "The callback's changes could not be saved" },
    ])("fails the callback barrier at the save deadline $stage", async ({ beforeHook, error }) => {
        const b = await boot();
        const hook = vi.fn((text: string) => {
            b.chat.appendMessage(refK, m("e", "From the hook"));
            return `${text}!`;
        });
        b.hooks.editoutput.add(hook);
        b.fake.holdNextBatchResponse = true;
        if (beforeHook) b.settings.ui.theme = "Before the hook";
        b.apply(b.callbackEvent("held-save"));
        const expectedAnswer = {
            type: "answer",
            id: "held-save",
            outcome: "failed",
            failure: "barrier",
            error: `${error}: save response timed out`,
        };
        const messages = beforeHook ? ["A", "B", "C"] : ["A", "B", "C", "From the hook"];
        try {
            await vi.advanceTimersByTimeAsync(29_999);
            expect(b.fake.releaseBatchResponse).not.toBeNull();
            expect(b.fake.texts("c", "k")).toEqual(messages);
            expect(hook).toHaveBeenCalledTimes(beforeHook ? 0 : 1);
            expect(b.answers).toEqual([]);

            await vi.advanceTimersByTimeAsync(1);
            expect(b.answers).toEqual([expectedAnswer]);
            expect(b.fake.releaseBatchResponse).not.toBeNull();
        } finally {
            b.fake.releaseBatchResponse?.();
            await b.sync.flushResources();
            await vi.advanceTimersByTimeAsync(0);
        }
        expect(b.answers).toEqual([expectedAnswer]);
        expect(hook).toHaveBeenCalledTimes(beforeHook ? 0 : 1);
        expect(b.fake.texts("c", "k")).toEqual(messages);
    });

    it("fails before the hook runs when the client cannot hold a listed record at the receipt's revision, or holds it from another epoch", async () => {
        const b = await boot();
        const hook = vi.fn((text: string) => text);
        b.hooks.editoutput.add(hook);
        const held = b.fake.chat("c", "k")!.revision;
        const newer = held.replace(/:(\d+)$/, (_, revision: string) => `:${Number(revision) + 1}`);
        b.apply(b.callbackEvent("ahead", newer));
        expect(await b.answerReceived).toMatchObject({
            id: "ahead",
            outcome: "failed",
            failure: "barrier",
            error: expect.stringContaining("not applied on this client"),
        });
        const foreign = held.replace(/^[^:]+/, "22222222-2222-4333-8444-555555555555");
        expect(await b.replyTo("foreign", foreign)).toMatchObject({
            id: "foreign",
            outcome: "failed",
            failure: "barrier",
        });
        expect(b.answers).toHaveLength(2);
        expect(hook).not.toHaveBeenCalled();
        // The held copy is fine: the same receipt passes.
        expect(await b.replyTo("held", held)).toMatchObject({ id: "held", outcome: "answered" });
        expect(b.answers).toHaveLength(3);
        expect(hook).toHaveBeenCalledTimes(1);
        expect(b.fake.batchCount()).toBe(0);
    });
});

describe("stream references through the job transport and real chat store", () => {
    async function streamedChat() {
        const b = await boot();
        const accepted = (seq: number, text: string, generationId = "g"): GenerationEvent => ({
            type: "accepted",
            epoch: b.epoch,
            jobId: "J",
            messageId: "c",
            generationId,
            revision: b.chat.heldChatRevision(refK)!,
            seq,
            text,
        });
        const checkpoint = () => {
            const baseRevision = b.chat.heldChatRevision(refK)!;
            b.fake.chatBatch([
                {
                    ...serverRef,
                    baseRevision,
                    ops: [
                        { op: "setText", id: "a", text: "User changed" },
                        { op: "setText", id: "c", text: "Raw two" },
                    ],
                },
            ]);
            const revision = b.fake.chat("c", "k")!.revision;
            const patch: GenerationEvent = {
                type: "chatPatch",
                epoch: b.epoch,
                characterId: "c",
                id: "k",
                baseRevision,
                revision,
                messages: [
                    { after: null, message: m("a", "User changed") },
                    { after: "b", id: "c", streamed: { generationId: "g", seq: 2 } },
                ],
                count: 3,
                streaming: [{ messageId: "c", generationId: "g", seq: 2 }],
            };
            return { patch, baseRevision, revision };
        };
        const texts = () => b.chat.findChat(refK)!.message.map((message) => message.data);
        return { ...b, accepted, checkpoint, texts };
    }

    it.each(["above the checkpoint", "at the checkpoint", "at the checkpoint with an older displayed row"] as const)(
        "installs a buffer %s and passes its callback receipt without a read",
        async (position) => {
            const b = await streamedChat();
            if (position === "at the checkpoint with an older displayed row") {
                b.apply(b.chatEvent({ streaming: [{ messageId: "c", generationId: "g", seq: 2 }] }));
                b.apply(b.accepted(2, "Raw two"));
                // A covering stored copy can hide the raw buffer; equality must still install it.
                expect(b.texts()).toEqual(["A", "B", "C"]);
            } else {
                b.apply(b.accepted(0, "C"));
                b.apply({
                    type: "chunk",
                    epoch: b.epoch,
                    messageId: "c",
                    generationId: "g",
                    seq: 2,
                    base: 0,
                    keep: 0,
                    text: "Raw two",
                });
                if (position === "above the checkpoint") {
                    b.apply({
                        type: "chunk",
                        epoch: b.epoch,
                        messageId: "c",
                        generationId: "g",
                        seq: 3,
                        base: 2,
                        keep: 7,
                        text: " plus three",
                    });
                }
            }
            const { patch, revision } = b.checkpoint();
            b.apply(patch);
            const expected = [
                "User changed",
                "B",
                position === "above the checkpoint" ? "Raw two plus three" : "Raw two",
            ];
            expect(b.texts()).toEqual(expected);
            expect(b.chat.heldChatRevision(refK)).toBe(revision);
            expect(b.follow.send).not.toHaveBeenCalled();
            const observed: string[][] = [];
            b.hooks.editoutput.add((text) => {
                observed.push(b.texts());
                return text;
            });
            b.apply(b.callbackEvent("streamed", revision));
            expect(await b.answerReceived).toMatchObject({ id: "streamed", outcome: "answered" });
            expect(observed).toEqual([expected]);
            expect(b.fake.requests.filter((request) => request.path === "/api/resources/read")).toEqual([]);
            expect(b.fake.batchCount()).toBe(0);
        },
    );

    it("requests one resync for a buffer below the checkpoint, preserving every row, revision and watermark until accepted catches up", async () => {
        const b = await streamedChat();
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
        b.apply(b.accepted(1, "Raw one"));
        const { patch, baseRevision } = b.checkpoint();
        const before = plain(b.chat.findChat(refK));
        b.apply(patch);
        b.apply(patch);
        expect(b.follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
        expect(plain(b.chat.findChat(refK))).toEqual(before);
        expect(b.chat.heldChatRevision(refK)).toBe(baseRevision);
        expect(b.chat.isChatStale(refK)).toBe(true);
        // If the refused patch claimed seq 2, this accepted would be hidden by its watermark.
        b.apply(b.accepted(2, "Raw two"));
        frames.splice(0).forEach((run) => run(0));
        expect(b.texts()).toEqual(["A", "B", "Raw two"]);
        expect(b.chat.heldChatRevision(refK)).toBe(baseRevision);
        expect(b.follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
    });

    it.each(["absent", "a placeholder", "retired", "held by another job"] as const)(
        "requests one resync and refuses the entire patch when the stream buffer is %s",
        async (state) => {
            const b = await streamedChat();
            if (state === "a placeholder") {
                b.apply(b.chatEvent({ streaming: [{ messageId: "c", generationId: "g", seq: 0 }] }));
            } else if (state === "retired") {
                b.apply(b.accepted(2, "Raw two"));
                b.apply(b.chatEvent({ streaming: [] }));
            } else if (state === "held by another job") {
                b.transport.applyGenerationEvent("other-job", refK, b.accepted(2, "Other job text"), b.follow);
            }
            const { patch, baseRevision } = b.checkpoint();
            const before = plain(b.chat.findChat(refK));
            b.apply(patch);
            b.apply(patch);
            expect(b.follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
            expect(plain(b.chat.findChat(refK))).toEqual(before);
            expect(b.chat.heldChatRevision(refK)).toBe(baseRevision);
        },
    );
});

/** A large target with an unheld job receipt; all HTTP answers still come from the real resource store. */
async function windowBarrier(
    view: "tail" | "detached" | "unloaded" | "complete" = "tail",
    generating = "m149",
    hydrateMemos = false,
) {
    const b = await boot();
    b.settings.ui.chatLoadInitialPages = 30;
    const original = b.fake.chat("c", "k")!;
    b.fake.chatBatch([
        {
            ...serverRef,
            baseRevision: original.revision,
            ops: [
                {
                    op: "replace",
                    chat: {
                        ...original.data,
                        message: Array.from({ length: 150 }, (_, index) => m(`m${index}`, `row ${index}`, "char")),
                        memos: { memo: { text: "kept memo", createdAt: 1, updatedAt: 1 } },
                        oocLog: {
                            ooc: {
                                id: "ooc",
                                segment: "s",
                                anchorMessageId: null,
                                question: "Q",
                                answer: "A",
                                time: 1,
                            },
                        },
                    },
                },
            ],
        },
    ]);
    const snapshot = b.fake.store.readKinds([], { chatSummaries: true });
    b.chat.seedChats(snapshot.chatSummaries!, snapshot.chatOrders!);
    b.chat.assembleChats([{ chaId: "c" }], snapshot.chatSummaries!, snapshot.chatOrders!);
    const release = b.chat.pinChat(refK);
    if (view === "complete") await b.chat.ensureChatLoaded(refK);
    else if (view !== "unloaded") {
        await b.chat.ensureChatWindowLoaded(refK);
        if (view === "detached") expect(await b.chat.loadChatWindow(refK, { startIndex: 10, limit: 20 })).toBe(true);
    }
    if (hydrateMemos) await b.chat.ensureChatMetaLoaded(refK, ["memos"]);
    const held = b.chat.heldChatRevision(refK)!;
    b.fake.chatBatch([
        { ...serverRef, baseRevision: held, ops: [{ op: "setText", id: generating, text: "job checkpoint" }] },
    ]);
    const revision = b.fake.chat("c", "k")!.revision;
    const streaming = [{ messageId: generating, generationId: "g-window", seq: 1 }];
    const channel = await import("./jobChannel");
    channel.rememberJobStreaming("J", { characterId: "c", id: "k", revision, streaming });
    const reads: ResourceReadRequest[] = [];
    server.current = {
        fetch: async (path, init) => {
            if (path === "/api/resources/read") reads.push(JSON.parse(String(init?.body)));
            return b.fake.fetch(path, init);
        },
        close: () => b.fake.close(),
    };
    return { ...b, channel, release, held, revision, streaming, reads };
}

describe("windowed callback receipts", () => {
    it("replays a remembered chat window as a window with its stream and no whole read", async () => {
        const b = await windowBarrier();
        const answer = b.fake.store.readRefs([], {
            chatWindows: [{ characterId: "c", id: "k", limit: 30, omitMeta: ["memos", "oocLog"] }],
        }).chatWindows![0] as ChatWindowHydration;
        b.channel.rememberHydration("J", {
            kind: "chats",
            characterId: "c",
            id: "k",
            revision: b.revision,
            window: answer,
            job: { jobId: "J", streaming: b.streaming },
        });
        const seen: unknown[] = [];
        b.hooks.editoutput.add((text) => {
            seen.push({
                ids: b.mirrorIds(),
                window: b.chat.chatWindow(refK),
                locked: b.chat.isMessageLocked(refK, "m149"),
            });
            return text;
        });
        b.apply(b.callbackEvent("window-replay"));
        expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
        expect(seen).toEqual([
            {
                ids: Array.from({ length: 30 }, (_, i) => `m${120 + i}`),
                window: expect.objectContaining({
                    startIndex: 120,
                    totalMessages: 150,
                    omittedMeta: ["memos", "oocLog"],
                }),
                locked: true,
            },
        ]);
        expect(b.chat.findChat(refK)!.message.at(-1)!.data).toBe("job checkpoint");
        expect(b.reads).toEqual([]);
        b.release();
    });

    it.each(["tail", "detached", "unloaded"] as const)(
        "recovers a %s job target with one bounded read and the remembered stream",
        async (view) => {
            const b = await windowBarrier(view, "m149", view === "tail");
            const omittedMeta = view === "tail" ? ["oocLog"] : ["memos", "oocLog"];
            b.hooks.editoutput.add((text) => `${text}:${b.chat.findChat(refK)!.message.at(-1)!.data}`);
            b.apply(b.callbackEvent("window-read"));
            expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t:job checkpoint" });
            expect(b.reads).toHaveLength(1);
            expect(b.reads[0]).not.toHaveProperty("chats");
            expect(b.reads[0].chatWindows).toHaveLength(1);
            const request = b.reads[0].chatWindows![0];
            expect(request).toMatchObject({ characterId: "c", id: "k", omitMeta: omittedMeta });
            // Preserve a held tail. An unanchored request uses the 80-row minimum despite the 30-row preference.
            const rows = view === "tail" ? 30 : 80;
            if (view === "tail") {
                expect(request.tailFromMessageId).toBe("m120");
                expect(request.limit).toBeGreaterThanOrEqual(rows);
            } else {
                expect(request).not.toHaveProperty("tailFromMessageId");
                expect(request.limit).toBe(rows);
            }
            expect(b.chat.chatWindow(refK)).toMatchObject({
                startIndex: 150 - rows,
                totalMessages: 150,
                hasOlder: true,
                hasNewer: false,
                omittedMeta,
            });
            expect(b.mirrorIds()).toEqual(Array.from({ length: rows }, (_, i) => `m${150 - rows + i}`));
            if (view === "tail") expect(b.chat.findChat(refK)!.memos?.memo.text).toBe("kept memo");
            else expect(b.chat.findChat(refK)).not.toHaveProperty("memos");
            expect(b.chat.findChat(refK)).not.toHaveProperty("oocLog");
            expect(b.chat.isMessageLocked(refK, "m149")).toBe(true);
            b.apply({
                type: "accepted",
                epoch: b.epoch,
                jobId: "J",
                messageId: "m149",
                generationId: "g-window",
                revision: b.revision,
                text: "job checkpoint",
                seq: 1,
            });
            b.apply({
                type: "chunk",
                epoch: b.epoch,
                messageId: "m149",
                generationId: "g-window",
                base: 1,
                keep: 14,
                text: " + live",
                seq: 2,
            });
            await vi.advanceTimersByTimeAsync(16);
            expect(b.chat.findChat(refK)!.message.at(-1)!.data).toBe("job checkpoint + live");
            expect(b.chat.heldChatRevision(refK)).toBe(b.revision);
            b.release();
        },
    );

    it("recovers a missing generating row with one forward window and no whole read", async () => {
        const b = await windowBarrier("tail", "m20");
        expect(b.mirrorIds()).toEqual(Array.from({ length: 30 }, (_, index) => `m${120 + index}`));
        b.hooks.editoutput.add((text) => text);
        b.apply(b.callbackEvent("forward-window"));
        expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
        expect(b.reads).toHaveLength(2);
        expect(b.reads[0]).toMatchObject({
            chatWindows: [{ characterId: "c", id: "k", tailFromMessageId: "m120", omitMeta: ["memos", "oocLog"] }],
        });
        expect(b.reads[1].chatWindows).toEqual([
            { characterId: "c", id: "k", fromMessageId: "m20", limit: 2000, omitMeta: ["memos", "oocLog"] },
        ]);
        for (const read of b.reads) expect(read).not.toHaveProperty("chats");
        expect(b.chat.chatWindow(refK)).toMatchObject({
            startIndex: 20,
            totalMessages: 150,
            hasOlder: true,
            hasNewer: false,
            omittedMeta: ["memos", "oocLog"],
        });
        expect(b.chat.findChat(refK)!.message.find((row) => row.chatId === "m20")?.data).toBe("job checkpoint");
        expect(b.chat.isMessageLocked(refK, "m20")).toBe(true);
        expect(b.chat.heldChatRevision(refK)).toBe(b.revision);
        b.release();
    });

    it("falls back to a whole receipt read when the forward window still lacks a gone generating row", async () => {
        const b = await windowBarrier("tail", "m20");
        // The channel's last streaming list still names a row removed since that checkpoint.
        b.fake.chatBatch([{ ...serverRef, baseRevision: b.revision, ops: [{ op: "remove", ids: ["m20"] }] }]);
        const revision = b.fake.chat("c", "k")!.revision;
        b.hooks.editoutput.add((text) => text);
        b.apply(b.callbackEvent("gone-generating-row", revision));
        expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
        expect(b.reads).toHaveLength(3);
        expect(b.reads[0]).toMatchObject({
            chatWindows: [{ characterId: "c", id: "k", tailFromMessageId: "m120", omitMeta: ["memos", "oocLog"] }],
        });
        expect(b.reads[1].chatWindows).toEqual([
            { characterId: "c", id: "k", fromMessageId: "m20", limit: 2000, omitMeta: ["memos", "oocLog"] },
        ]);
        for (const read of b.reads.slice(0, 2)) expect(read).not.toHaveProperty("chats");
        expect(b.reads[2]).toEqual({ refs: [], chats: [{ characterId: "c", id: "k" }], continue: true });
        expect(b.mirrorIds()).not.toContain("m20");
        expect(b.chat.heldChatRevision(refK)).toBe(revision);
        b.release();
    });

    it("falls back from a bounded receipt to a whole read only for mismatch", async () => {
        const b = await windowBarrier();
        // The installer contract is already tested by the store suite; force its refusal here to
        // exercise the channel's fallback independently of how the mirror became incompatible.
        vi.spyOn(b.sync, "applyWindowHydration").mockReturnValueOnce("mismatch");
        b.hooks.editoutput.add((text) => text);
        b.apply(b.callbackEvent("window-fallback"));
        expect(await b.answerReceived).toMatchObject({ outcome: "answered", value: "t" });
        expect(b.reads).toHaveLength(2);
        expect(b.reads[0]).toMatchObject({
            chatWindows: [{ characterId: "c", id: "k", omitMeta: ["memos", "oocLog"] }],
        });
        expect(b.reads[0]).not.toHaveProperty("chats");
        expect(b.reads[1]).toEqual({ refs: [], chats: [{ characterId: "c", id: "k" }], continue: true });
        expect(b.chat.findChat(refK)!.message.find((row) => row.chatId === b.streaming[0].messageId)?.data).toBe(
            "job checkpoint",
        );
        expect(b.chat.isMessageLocked(refK, b.streaming[0].messageId)).toBe(true);
        expect(b.chat.heldChatRevision(refK)).toBe(b.revision);
        b.release();
    });

    it.each(["cancelled callback", "changed epoch", "new local work"] as const)(
        "rejects a bounded receipt after %s while its read is in flight",
        async (fence) => {
            const b = await windowBarrier();
            const readStarted = deferred();
            const releaseRead = requestGate();
            const drained = deferred();
            server.current = {
                fetch: async (path, init) => {
                    if (path === "/api/resources/read") {
                        b.reads.push(JSON.parse(String(init?.body)));
                        const response = await b.fake.fetch(path, init);
                        readStarted.resolve();
                        await releaseRead.promise;
                        return response;
                    }
                    const response = await b.fake.fetch(path, init);
                    if (path.startsWith("/api/generations/J/drained?")) drained.resolve();
                    return response;
                },
                close: () => b.fake.close(),
            };
            const hook = vi.fn((text: string) => text);
            b.hooks.editoutput.add(hook);
            b.apply(b.callbackEvent("fenced-window"));
            expect(await Promise.race([readStarted.promise.then(() => "reading"), b.answerReceived])).toBe("reading");
            expect(b.reads[0]).toHaveProperty("chatWindows");
            if (fence === "cancelled callback") {
                const cancelled = deferred();
                const unsubscribe = b.transport.onGenerationPluginWork(() => {
                    if (b.channel.liveChannelCallTargets({ jobId: "J", callbackId: "fenced-window" }) === null)
                        cancelled.resolve();
                });
                b.apply({ type: "cancel", epoch: b.epoch, id: "fenced-window" });
                await cancelled.promise;
                unsubscribe();
            } else if (fence === "changed epoch") {
                (await import("../storage/resourceClient")).setResourceEpoch("99999999-2222-4333-8444-555555555555");
            } else b.chat.setChatMeta(refK, { note: "local work during read" });
            releaseRead.resolve();
            if (fence === "cancelled callback") {
                await drained.promise;
                expect(b.answers).toEqual([]);
            } else expect(await b.answerReceived).toMatchObject({ outcome: "failed", failure: "barrier" });
            expect(hook).not.toHaveBeenCalled();
            expect(b.chat.heldChatRevision(refK)).toBe(b.held);
            expect(b.chat.findChat(refK)!.message.at(-1)!.data).toBe("row 149");
            expect(b.reads).toHaveLength(1);
            b.release();
        },
    );

    it("keeps whole receipt reads for a complete mirror and for another chat the job sent", async () => {
        const b = await windowBarrier("complete");
        b.hooks.editoutput.add((text) => text);
        // Another chat is also in the receipt, but its job snapshot predates the receipt.
        const other = b.fake.chat("c", "j")!;
        b.channel.rememberHydration("J", {
            kind: "chats",
            characterId: "c",
            id: "j",
            revision: other.revision,
            data: other.data,
            job: { jobId: "J", otherChat: true, streaming: [] },
        });
        b.fake.chatBatch([
            {
                characterId: "c",
                chatId: "j",
                baseRevision: other.revision,
                ops: [{ op: "append", anchor: { end: true }, messages: [m("other", "other checkpoint")] }],
            },
        ]);
        const callback = b.callbackEvent("whole-receipts");
        callback.revisions.push({
            kind: "chats",
            characterId: "c",
            id: "j",
            revision: b.fake.chat("c", "j")!.revision,
        });
        b.apply(callback);
        expect(await b.answerReceived).toMatchObject({ outcome: "answered" });
        expect(b.reads.flatMap((read) => read.chats ?? [])).toEqual([
            { characterId: "c", id: "j" },
            { characterId: "c", id: "k" },
        ]);
        expect(b.reads.every((read) => !read.chatWindows)).toBe(true);
        expect(b.chat.chatWindow(refK)).toBeUndefined();
        expect(b.chat.heldChatRevision({ chaId: "c", chatId: "j" })).toBe(b.fake.chat("c", "j")!.revision);
        expect(b.chat.isMessageLocked(refK, "m149")).toBe(true);
        b.release();
    });
});
