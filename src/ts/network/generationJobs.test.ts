import { get } from "svelte/store";
import { beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { StoreBackedServer } from "../storage/tests/storeBackedServer";
import {
    client,
    deferred,
    EPOCH,
    FakeSocket,
    flush,
    microtasks,
    settled,
    setupGenerationJobsTests,
    startFollow,
    transport,
    type Transport,
} from "./tests/generationJobsHarness";

// The job follow's event dispatch, recovery, liveness, and diagnostics. The retake round trips use
// the real chat store and hydration adapter.

const mocks = await vi.hoisted(async () => {
    const { createGenerationJobsTransportMocks } = await import("./tests/generationJobsTransportMocks");
    return createGenerationJobsTransportMocks(vi);
});
const { stubs } = mocks;

vi.mock("../storage/serverAuth", mocks.serverAuth);
vi.mock("../alert", mocks.alert);
vi.mock("../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../storage/resourceSync.svelte", mocks.resourceSync);
vi.mock("./jobChannel", mocks.jobChannel);
vi.mock("../storage/presets.svelte", mocks.presets);
vi.mock("../diagnostics/collector", mocks.collector);
vi.mock("../diagnostics/trafficMeter", mocks.trafficMeter);

setupGenerationJobsTests(stubs);

describe("the event dispatcher and the resume", () => {
    const ref = { chaId: "c", chatId: "k" };

    const retakeAndStreamCheckpoints = async (loss: "pending takeover" | "follow") => {
        const chat = await vi.importActual<typeof import("../storage/chatStore.svelte")>("../storage/chatStore.svelte");
        const mockedChat = await import("../storage/chatStore.svelte");
        // This round trip needs the real stream buffer and hydration, including their shared locks.
        vi.spyOn(mockedChat, "applyServerGeneration").mockImplementation(chat.applyServerGeneration);
        vi.spyOn(mockedChat, "applyServerGenerationChunk").mockImplementation(chat.applyServerGenerationChunk);
        vi.spyOn(mockedChat, "detachServerJob").mockImplementation(chat.detachServerJob);
        vi.spyOn(mockedChat, "endServerJob").mockImplementation(chat.endServerJob);
        vi.spyOn(mockedChat, "hydrateChat").mockImplementation(chat.hydrateChat);
        vi.spyOn(mockedChat, "hydrateChatPatch").mockImplementation(chat.hydrateChatPatch);
        vi.spyOn(mockedChat, "isChatStale").mockImplementation(chat.isChatStale);
        vi.spyOn(mockedChat, "chatHydrationHold").mockImplementation(chat.chatHydrationHold);
        const sync = await vi.importActual<typeof import("../storage/resourceSync.svelte")>(
            "../storage/resourceSync.svelte",
        );
        stubs.applyHydration.mockImplementation(sync.applyHydration);
        stubs.applyPatchHydration.mockImplementation(sync.applyPatchHydration);
        const server = await StoreBackedServer.create();
        try {
            const epoch = server.store.epoch();
            client.setResourceEpoch(epoch);
            server.store.applyChanges({
                ops: [
                    {
                        kind: server.kind("characters"),
                        id: "c",
                        baseRevision: null,
                        data: { chaId: "c", name: "C" },
                    },
                ],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    id: "k",
                                    name: "K",
                                    note: "",
                                    localLore: [],
                                    message: [{ chatId: "a", role: "char", data: "stored" }],
                                },
                            },
                        ],
                    },
                ],
            });
            const records = await import("../storage/records.svelte");
            const { characterList } = await import("../storage/characterStore.svelte");
            records.initializeRecords(records.takeRecordFields({ characters: [{ chaId: "c", name: "C" }] }));
            const copy = server.chat("c", "k")!;
            const order = server.order("c")!;
            chat.seedChats([copy], [order]);
            chat.assembleChats(characterList(), [copy], [order]);
            chat.initializeChats();
            const streaming = (seq: number) => [{ messageId: "a", generationId: "g", seq }];
            const whole = (seq: number) => ({
                type: "resource" as const,
                epoch,
                kind: "chats" as const,
                ...server.chat("c", "k")!,
                streaming: streaming(seq),
            });
            const accepted = (seq: number, text: string) => ({
                type: "accepted" as const,
                epoch,
                jobId: "j",
                messageId: "a",
                generationId: "g",
                revision: server.chat("c", "k")!.revision,
                seq,
                text,
            });
            const attach = async (ticket: string) => {
                const follow = startFollow("j", (event) => transport.applyGenerationEvent("j", ref, event, follow), {
                    ticket,
                });
                stubs.auth.at(-1)!.resolve("jwt");
                await microtasks();
                const socket = FakeSocket.instances.at(-1)!;
                socket.open();
                return { follow, socket };
            };
            if (loss === "pending takeover") {
                const pending = await attach("lost-ticket");
                pending.socket.message({ type: "handoff", epoch, owner: "other", pending: true });
                pending.socket.message(whole(0));
                pending.socket.message(accepted(1, "pending stream"));
                expect(chat.findChat(ref)!.message[0].data).toBe("pending stream");
                expect(pending.follow.role).toBe("pending");
                pending.follow.close();
                await pending.follow.closed;
                transport.detachGenerationJob("j");
            } else {
                vi.spyOn(mockedChat, "ensureChatLoaded").mockImplementation(chat.ensureChatLoaded);
                vi.spyOn(mockedChat, "ensureChatWindowLoaded").mockImplementation(chat.ensureChatWindowLoaded);
                vi.spyOn(mockedChat, "pinChat").mockImplementation(chat.pinChat);
                vi.spyOn(mockedChat, "markChatStale").mockImplementation(chat.markChatStale);
                const mockedSync = await import("../storage/resourceSync.svelte");
                vi.spyOn(mockedSync, "refreshStaleChat").mockResolvedValue(true);
                const { followJobToEnd } = await import("../process/serverCommands");
                const end = followJobToEnd("j", ref, undefined, { ticket: "lost-ticket" });
                await vi.advanceTimersByTimeAsync(0);
                stubs.auth.at(-1)!.resolve("jwt");
                await vi.advanceTimersByTimeAsync(0);
                const socket = FakeSocket.instances.at(-1)!;
                socket.open();
                socket.message({ type: "handoff", epoch, owner: "self" });
                socket.message(whole(0));
                socket.message(accepted(1, "worker stream"));
                expect(chat.findChat(ref)!.message[0].data).toBe("worker stream");

                // The worker loses the server, then exhausts its reconnects in this page.
                stubs.fetch.mockRejectedValue(new Error("offline"));
                const auth = await import("../storage/serverAuth");
                const authenticate = vi.spyOn(auth, "getNodeServerProxyAuth").mockRejectedValue(new Error("offline"));
                socket.close();
                await vi.runAllTimersAsync();
                expect(await end).toBe("lost");
                authenticate.mockRestore();
            }

            const retaken = await attach("new-ticket");
            retaken.socket.message({ type: "handoff", epoch, owner: "self" });
            retaken.socket.message(whole(0));
            retaken.socket.message(accepted(1, "retaken"));
            expect(chat.findChat(ref)!.message[0].data).toBe("retaken");
            let previous = "retaken";
            for (const [step, suffix] of [" one", " two", " three"].entries()) {
                const seq = step + 2;
                retaken.socket.message({
                    type: "chunk",
                    epoch,
                    messageId: "a",
                    generationId: "g",
                    base: seq - 1,
                    seq,
                    keep: previous.length,
                    text: suffix,
                });
                const text = previous + suffix;
                const baseRevision = server.chat("c", "k")!.revision;
                server.chatBatch([
                    { characterId: "c", chatId: "k", baseRevision, ops: [{ op: "setText", id: "a", text }] },
                ]);
                retaken.socket.message({
                    type: "chatPatch",
                    epoch,
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: server.chat("c", "k")!.revision,
                    count: 1,
                    streaming: streaming(seq),
                    messages: [{ after: null, id: "a", streamed: { generationId: "g", seq } }],
                });
                expect(
                    retaken.socket.sent
                        .map((message) => JSON.parse(message))
                        .filter((message) => message.type === "resync"),
                ).toHaveLength(0);
                expect(chat.findChat(ref)!.message[0].data).toBe(text);
                expect(chat.heldChatRevision(ref)).toBe(server.chat("c", "k")!.revision);
                expect(chat.isChatStale(ref)).toBe(false);
                previous = text;
            }
            expect(chat.findChat(ref)!.message[0].data).toBe("retaken one two three");
        } finally {
            server.store.close();
        }
    };

    it("retakes a lost pending takeover and streams three compact checkpoints without requesting a whole-chat resync", async () => {
        await retakeAndStreamCheckpoints("pending takeover");
    });

    it("retakes a lost follow in the same page and applies accepted and chunk events through three compact checkpoints", async () => {
        await retakeAndStreamCheckpoints("follow");
    });

    it("shows preparing on accepted until the first stage event, preserves that stage on reaccept, and removes it on release", async () => {
        const { jobStages, chatStageOf } = await import("../process/jobStages");
        const accepted = {
            type: "accepted" as const,
            epoch: EPOCH,
            jobId: "accepted-job",
            revision: "r",
            text: "",
        };
        transport.applyGenerationEvent("accepted-job", ref, accepted);
        expect(chatStageOf(get(jobStages), ref)).toBe("preparing");
        transport.applyGenerationEvent("accepted-job", ref, accepted);
        expect(chatStageOf(get(jobStages), ref)).toBe("preparing");
        transport.applyGenerationEvent("accepted-job", ref, { type: "stage", epoch: EPOCH, stage: "generating" });
        expect(chatStageOf(get(jobStages), ref)).toBe("generating");
        transport.applyGenerationEvent("accepted-job", ref, accepted);
        expect(chatStageOf(get(jobStages), ref)).toBe("generating");
        transport.releaseGenerationJob("accepted-job");
        expect(chatStageOf(get(jobStages), ref)).toBeNull();
    });

    it("drops only the released job's presentation stage, including a followed job's", async () => {
        const { jobStages, chatStageOf } = await import("../process/jobStages");
        transport.rememberGenerationJob(ref, "resumed");
        const follow: ReturnType<Transport["followGenerationJob"]> = transport.followGenerationJob("resumed", (event) =>
            transport.applyGenerationEvent("resumed", ref, event, follow),
        );
        try {
            stubs.auth[0].resolve("jwt");
            await vi.advanceTimersByTimeAsync(0);
            const [socket] = FakeSocket.instances;
            socket.open();
            socket.message({ type: "stage", epoch: EPOCH, stage: "generating" });
            const other = { chaId: "other", chatId: "chat" };
            transport.applyGenerationEvent("other-job", other, { type: "stage", epoch: EPOCH, stage: "memory" });
            expect(chatStageOf(get(jobStages), ref)).toBe("generating");

            transport.releaseGenerationJob("resumed");

            expect(chatStageOf(get(jobStages), ref)).toBeNull();
            expect([...get(jobStages)]).toEqual([["other-job", { chatKey: "other\u0000chat", stage: "memory" }]]);
        } finally {
            follow.close();
        }
    });

    it("applies retry counts independently of stages and removes them on clear, release, detach, and end", async () => {
        const { jobRetries } = await import("../process/jobStages");
        const other = { chaId: "other", chatId: "chat" };
        transport.applyGenerationEvent("other-job", other, { type: "retry", epoch: EPOCH, retry: 4 });
        transport.applyGenerationEvent("j1", ref, { type: "retry", epoch: EPOCH, retry: 1 });
        expect(get(jobRetries).get("j1")).toBe(1);
        transport.applyGenerationEvent("j1", ref, { type: "retry", epoch: EPOCH, retry: 3 });
        transport.applyGenerationEvent("j1", ref, { type: "stage", epoch: EPOCH, stage: "generating" });
        expect([...get(jobRetries)]).toEqual([
            ["other-job", 4],
            ["j1", 3],
        ]);
        transport.applyGenerationEvent("j1", ref, { type: "retry", epoch: EPOCH, retry: null });
        expect([...get(jobRetries)]).toEqual([["other-job", 4]]);

        transport.applyGenerationEvent("j1", ref, { type: "retry", epoch: EPOCH, retry: 1 });
        transport.releaseGenerationJob("j1");
        expect([...get(jobRetries)]).toEqual([["other-job", 4]]);
        // Detach must also clear a count received before any presentation stage.
        transport.applyGenerationEvent("j1", ref, { type: "retry", epoch: EPOCH, retry: 2 });
        transport.detachGenerationJob("j1");
        expect([...get(jobRetries)]).toEqual([["other-job", 4]]);
        transport.applyGenerationEvent("other-job", other, { type: "done", epoch: EPOCH, revision: null });
        expect([...get(jobRetries)]).toEqual([]);
    });

    it("clears stale retries on each socket open before replaying a current count or a snapshot without retries", async () => {
        const { jobRetries } = await import("../process/jobStages");
        transport.applyGenerationEvent("resumed", ref, { type: "retry", epoch: EPOCH, retry: 4 });
        const dispatch = (event: Parameters<Transport["applyGenerationEvent"]>[2]) =>
            transport.applyGenerationEvent("resumed", ref, event);
        const first = startFollow("resumed", dispatch);
        stubs.auth[0].resolve("jwt");
        await flush();
        const firstSocket = FakeSocket.instances[0];
        firstSocket.open();
        expect(get(jobRetries).has("resumed")).toBe(false);
        firstSocket.message({ type: "stage", epoch: EPOCH, stage: "generating" });
        expect(get(jobRetries).has("resumed")).toBe(false);
        firstSocket.message({ type: "retry", epoch: EPOCH, retry: 2 });
        expect(get(jobRetries).get("resumed")).toBe(2);
        first.close();
        await first.closed;

        startFollow("resumed", dispatch);
        stubs.auth[1].resolve("jwt");
        await flush();
        const secondSocket = FakeSocket.instances[1];
        secondSocket.open();
        expect(get(jobRetries).has("resumed")).toBe(false);
        secondSocket.message({ type: "stage", epoch: EPOCH, stage: "finishing" });
        expect(get(jobRetries).has("resumed")).toBe(false);
    });

    it("records stage events under their job and chat, replacing the job's previous stage", async () => {
        const { jobStages } = await import("../process/jobStages");
        transport.applyGenerationEvent("j1", ref, { type: "stage", epoch: EPOCH, stage: "preparing" });
        expect([...get(jobStages)]).toEqual([["j1", { chatKey: "c\u0000k", stage: "preparing" }]]);

        transport.applyGenerationEvent("j1", ref, { type: "stage", epoch: EPOCH, stage: "memory" });
        expect([...get(jobStages)]).toEqual([["j1", { chatKey: "c\u0000k", stage: "memory" }]]);
    });

    it("routes accepted and chunk to the chat module, resource to the save adapter (with the job's streaming list), and the terminal to the job's end", () => {
        transport.rememberGenerationJob(ref, "j1");
        transport.applyGenerationEvent("j1", ref, {
            type: "accepted",
            epoch: EPOCH,
            jobId: "j1",
            messageId: "r",
            generationId: "g",
            revision: "x",
            text: "",
        });
        transport.applyGenerationEvent("j1", ref, {
            type: "accepted",
            epoch: EPOCH,
            jobId: "j1",
            revision: "x",
            text: "",
        });
        const chunk = {
            type: "chunk" as const,
            epoch: EPOCH,
            messageId: "r",
            generationId: "g",
            seq: 1,
            base: 0,
            keep: 0,
            text: "one",
        };
        transport.applyGenerationEvent("j1", ref, chunk);
        // `accepted` carries the full text; a chunk is a delta the chat module rebuilds from its held text.
        expect(stubs.applyServerGeneration.mock.calls).toEqual([
            [ref, { jobId: "j1", messageId: "r", generationId: "g", text: "", seq: 0 }],
        ]);
        expect(stubs.applyServerGenerationChunk.mock.calls).toEqual([[ref, "j1", chunk]]);
        const streaming = [{ messageId: "r", generationId: "g", seq: 1 }];
        transport.applyGenerationEvent("j1", ref, {
            type: "resource",
            epoch: EPOCH,
            kind: "chats",
            characterId: "c",
            id: "k",
            revision: "x",
            data: { id: "k" },
            streaming,
        });
        transport.applyGenerationEvent("j1", ref, {
            type: "resource",
            epoch: EPOCH,
            kind: "characters",
            id: "c",
            revision: "y",
            data: { chaId: "c" },
        });
        expect(stubs.applyHydration.mock.calls).toEqual([
            [
                {
                    kind: "chats",
                    id: "k",
                    characterId: "c",
                    revision: "x",
                    data: { id: "k" },
                    job: { jobId: "j1", streaming },
                },
            ],
            [{ kind: "characters", id: "c", characterId: undefined, revision: "y", data: { chaId: "c" } }],
        ]);
        transport.applyGenerationEvent("j1", ref, { type: "progress", epoch: EPOCH, payload: 1 });
        transport.applyGenerationEvent("j1", ref, { type: "preset", epoch: EPOCH, presetId: "p" });
        expect(stubs.endServerJob).not.toHaveBeenCalled();
        transport.applyGenerationEvent("j1", ref, {
            type: "error",
            epoch: EPOCH,
            message: "x",
            status: 499,
            reason: "aborted",
        });
        expect(stubs.endServerJob).toHaveBeenCalledWith("j1");
        expect(transport.savedGenerationJobs()).toEqual({});
    });

    it("asks the follow for the reply only (`resyncReply`) when a chunk's base is missing, once until an `accepted` re-arms it", () => {
        const follow = { send: vi.fn(() => true) };
        const chunk = (seq: number) => ({
            type: "chunk" as const,
            epoch: EPOCH,
            messageId: "r",
            generationId: "g",
            seq,
            base: seq - 1,
            keep: 0,
            text: "x",
        });
        const accepted = {
            type: "accepted" as const,
            epoch: EPOCH,
            jobId: "j1",
            messageId: "r",
            generationId: "g",
            revision: "x",
            text: "full",
            seq: 3,
        };
        // A chunk the chat module rebuilt asks nothing.
        transport.applyGenerationEvent("j1", ref, chunk(1), follow);
        expect(follow.send).not.toHaveBeenCalled();
        // A missing base asks once; a second miss before an `accepted` asks nothing more.
        stubs.applyServerGenerationChunk.mockReturnValue(false);
        transport.applyGenerationEvent("j1", ref, chunk(2), follow);
        expect(follow.send.mock.calls).toEqual([[{ type: "resyncReply" }]]);
        transport.applyGenerationEvent("j1", ref, chunk(3), follow);
        expect(follow.send).toHaveBeenCalledTimes(1);
        // Without a transport nothing can be asked.
        transport.applyGenerationEvent("j1", ref, chunk(3));
        expect(follow.send).toHaveBeenCalledTimes(1);
        // The full-text `accepted` (the answer) applies whole and re-arms the request.
        transport.applyGenerationEvent("j1", ref, accepted, follow);
        expect(stubs.applyServerGeneration).toHaveBeenLastCalledWith(ref, {
            jobId: "j1",
            messageId: "r",
            generationId: "g",
            text: "full",
            seq: 3,
        });
        transport.applyGenerationEvent("j1", ref, chunk(5), follow);
        expect(follow.send.mock.calls).toEqual([[{ type: "resyncReply" }], [{ type: "resyncReply" }]]);
        // A send the follow could not make (no open socket) does not count as asked: the next miss asks again.
        const closed = { send: vi.fn(() => false) };
        transport.applyGenerationEvent("j1", ref, chunk(6), closed);
        transport.applyGenerationEvent("j1", ref, chunk(7), closed);
        expect(closed.send).toHaveBeenCalledTimes(2);
        // After the job's end nothing more is asked through the follow.
        transport.applyGenerationEvent("j1", ref, { type: "done", epoch: EPOCH, revision: null }, closed);
        transport.applyGenerationEvent("j1", ref, chunk(8), closed);
        expect(closed.send).toHaveBeenCalledTimes(2);
    });

    it("applies a `chatPatch` through the save adapter and remembers only its streaming list for the barrier, and asks the follow for the chat whole once per follow on a mismatch, until a whole job chat arrives on that follow", async () => {
        const follow = { send: vi.fn(() => true) };
        const streaming = [{ messageId: "r", generationId: "g", seq: 1 }];
        const patch = {
            type: "chatPatch" as const,
            epoch: EPOCH,
            characterId: "c",
            id: "k",
            baseRevision: "b",
            revision: "x",
            meta: { name: "K" },
            removed: ["z"],
            messages: [{ after: "a", message: { chatId: "r", data: "R" } }],
            count: 2,
            streaming,
        };
        const whole = (id: string) => ({
            type: "resource" as const,
            epoch: EPOCH,
            kind: "chats" as const,
            characterId: "c",
            id,
            revision: "y",
            data: { id },
            streaming: [],
        });
        // The earlier tests' resource events reach the lazily loaded dispatcher after they ended.
        await flush();
        stubs.rememberHydration.mockClear();
        transport.applyGenerationEvent("j1", ref, patch, follow);
        expect(stubs.applyPatchHydration.mock.calls).toEqual([
            [
                {
                    characterId: "c",
                    id: "k",
                    baseRevision: "b",
                    revision: "x",
                    meta: { name: "K" },
                    removed: ["z"],
                    messages: [{ after: "a", message: { chatId: "r", data: "R" } }],
                    count: 2,
                },
                { jobId: "j1", streaming },
            ],
        ]);
        await flush();
        expect(stubs.rememberHydration).not.toHaveBeenCalled();
        expect(stubs.rememberJobStreaming).toHaveBeenCalledWith("j1", {
            characterId: "c",
            id: "k",
            revision: "x",
            streaming,
        });
        expect(follow.send).not.toHaveBeenCalled();
        // Local work kept it out (`busy`) and nothing saves that work (the chat is held): nothing is
        // asked now, and no recovery saves anything (the recovery itself is covered below).
        stubs.applyPatchHydration.mockReturnValue("busy");
        stubs.chatHydrationHold.mockReturnValue("held");
        transport.applyGenerationEvent("j1", ref, patch, follow);
        expect(follow.send).not.toHaveBeenCalled();
        expect(stubs.flushResources).not.toHaveBeenCalled();
        stubs.chatHydrationHold.mockReturnValue("none");
        // A mismatch of a stale chat asks once; a second mismatch on the same follow does not ask again.
        stubs.isChatStale.mockReturnValue(true);
        stubs.applyPatchHydration.mockReturnValue("mismatch");
        transport.applyGenerationEvent("j1", ref, patch, follow);
        transport.applyGenerationEvent("j1", ref, patch, follow);
        expect(follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
        // A whole copy of another chat does not answer the request; the job chat's does, so a later
        // mismatch asks again.
        transport.applyGenerationEvent("j1", ref, whole("j"), follow);
        transport.applyGenerationEvent("j1", ref, patch, follow);
        expect(follow.send).toHaveBeenCalledTimes(1);
        transport.applyGenerationEvent("j1", ref, whole("k"), follow);
        transport.applyGenerationEvent("j1", ref, patch, follow);
        expect(follow.send).toHaveBeenCalledTimes(2);
        // A request the follow could not send (its socket is not open) is not counted as outstanding.
        const broken = { send: vi.fn(() => false) };
        transport.applyGenerationEvent("j1", ref, patch, broken);
        transport.applyGenerationEvent("j1", ref, patch, broken);
        expect(broken.send).toHaveBeenCalledTimes(2);
        // Another follow of the job asks on its own; without a follow there is nothing to ask.
        const other = { send: vi.fn(() => true) };
        transport.applyGenerationEvent("j1", ref, patch, other);
        expect(other.send.mock.calls).toEqual([[{ type: "resync" }]]);
        expect(() => transport.applyGenerationEvent("j1", ref, patch)).not.toThrow();
        expect(follow.send).toHaveBeenCalledTimes(2);
        // A mismatch of a chat that is not stale any more (a copy arrived meanwhile), or one whose
        // local work would refuse the copy, asks nothing.
        stubs.isChatStale.mockReturnValue(false);
        transport.applyGenerationEvent("j1", ref, patch, other);
        stubs.isChatStale.mockReturnValue(true);
        stubs.chatHydrationHold.mockReturnValue("saving");
        transport.applyGenerationEvent("j1", ref, patch, other);
        expect(other.send).toHaveBeenCalledTimes(1);
        // Nothing is asked through a follow whose job ended.
        stubs.chatHydrationHold.mockReturnValue("none");
        transport.applyGenerationEvent("j1", ref, { type: "done", epoch: EPOCH, revision: null }, other);
        transport.applyGenerationEvent("j1", ref, patch, other);
        expect(other.send).toHaveBeenCalledTimes(1);
    });

    // The fix round of the `chatPatch` change: a copy refused for local work (`busy`, or a whole job
    // chat `resource` that did not apply while the chat is stale) starts one recovery per follow,
    // which saves the local work and then asks for the chat whole, since a stalled stream may send no
    // other patch; it retries a failed save or new local work with a growing wait while the follow lasts.
    describe("the recovery after a copy refused for local work", () => {
        const streaming: { messageId: string; generationId: string; seq: number }[] = [];
        const patch = {
            type: "chatPatch" as const,
            epoch: EPOCH,
            characterId: "c",
            id: "k",
            baseRevision: "b",
            revision: "x",
            count: 2,
            streaming,
        };
        const whole = {
            type: "resource" as const,
            epoch: EPOCH,
            kind: "chats" as const,
            characterId: "c",
            id: "k",
            revision: "y",
            data: { id: "k" },
            streaming,
        };
        /** A `flushResources` the test settles. */
        const pendingFlush = () => {
            let settle!: { resolve: () => void; reject: (error: unknown) => void };
            stubs.flushResources.mockImplementationOnce(
                () =>
                    new Promise<Awaited<ReturnType<typeof stubs.flushResources>>>((resolve, reject) => {
                        settle = { resolve: () => resolve({ discarded: [], refused: [] }), reject };
                    }),
            );
            return () => settle;
        };
        const microtasks = async () => {
            for (let round = 0; round < 4; round += 1) {
                await Promise.resolve();
            }
        };

        beforeEach(() => {
            stubs.isChatStale.mockReturnValue(true);
            stubs.applyPatchHydration.mockReturnValue("busy");
        });

        it("saves once for every busy copy of the follow (coalesced), then asks for the chat whole when the chat is still stale and nothing local holds it", async () => {
            const follow = { send: vi.fn(() => true) };
            stubs.chatHydrationHold.mockReturnValue("saving");
            const settle = pendingFlush();
            transport.applyGenerationEvent("j1", ref, patch, follow);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            expect(follow.send).not.toHaveBeenCalled();
            stubs.chatHydrationHold.mockReturnValue("none");
            settle().resolve();
            await microtasks();
            expect(follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
            // One request at a time: the recovery ended, a later busy copy starts a new one, and its
            // request waits for the whole copy of the first one.
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(2);
            expect(follow.send).toHaveBeenCalledTimes(1);
            stubs.applyHydration.mockReturnValue(true);
            transport.applyGenerationEvent("j1", ref, whole, follow);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(follow.send).toHaveBeenCalledTimes(2);
        });

        it("asks nothing and saves nothing for a chat held by work no save settles, or one no longer stale after the save", async () => {
            const follow = { send: vi.fn(() => true) };
            stubs.chatHydrationHold.mockReturnValue("held");
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).not.toHaveBeenCalled();
            expect(follow.send).not.toHaveBeenCalled();
            // Saved, and a copy applied meanwhile (not stale any more): nothing to ask; the recovery
            // ended, so a later busy copy starts a new one.
            stubs.chatHydrationHold.mockReturnValue("none");
            stubs.isChatStale.mockReturnValue(false);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            expect(follow.send).not.toHaveBeenCalled();
            stubs.isChatStale.mockReturnValue(true);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(2);
            expect(follow.send).toHaveBeenCalledTimes(1);
            // The save settled but the chat is held now: the recovery gives way without asking.
            stubs.applyHydration.mockReturnValue(true);
            transport.applyGenerationEvent("j1", ref, whole, follow);
            stubs.chatHydrationHold.mockReturnValue("held");
            stubs.chatHydrationHold.mockReturnValueOnce("saving");
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(3);
            expect(follow.send).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("tries again with a doubling wait, capped at 15 s, while the chat still has work after the save or the save failed, as long as the follow lasts", async () => {
            const follow = { send: vi.fn(() => true) };
            stubs.chatHydrationHold.mockReturnValue("saving");
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            // Still saving after each save: 1 s, 2 s, 4 s, 8 s, 15 s, 15 s.
            for (const [wait, calls] of [
                [999, 1],
                [1, 2],
                [2000, 3],
                [4000, 4],
                [8000, 5],
                [15_000, 6],
                [15_000, 7],
            ] as const) {
                await vi.advanceTimersByTimeAsync(wait);
                expect(stubs.flushResources, `after ${wait} ms`).toHaveBeenCalledTimes(calls);
            }
            expect(follow.send).not.toHaveBeenCalled();
            // A failed save is tried again too; a busy copy meanwhile joins the running recovery.
            stubs.flushResources.mockRejectedValueOnce(new Error("offline"));
            await vi.advanceTimersByTimeAsync(15_000);
            expect(stubs.flushResources).toHaveBeenCalledTimes(8);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(8);
            expect(vi.getTimerCount()).toBe(1);
            // The work settled: the next try asks.
            stubs.chatHydrationHold.mockReturnValue("none");
            await vi.advanceTimersByTimeAsync(15_000);
            expect(stubs.flushResources).toHaveBeenCalledTimes(9);
            expect(follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("ends with the job (`done`, `error`): a pending save asks nothing, a waiting try is dropped, and later copies start nothing", async () => {
            const follow = { send: vi.fn(() => true) };
            const settle = pendingFlush();
            transport.applyGenerationEvent("j1", ref, patch, follow);
            transport.applyGenerationEvent("j1", ref, { type: "done", epoch: EPOCH, revision: null }, follow);
            settle().resolve();
            await microtasks();
            expect(follow.send).not.toHaveBeenCalled();
            transport.applyGenerationEvent("j1", ref, patch, follow);
            stubs.applyPatchHydration.mockReturnValue("mismatch");
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            expect(follow.send).not.toHaveBeenCalled();
            // A waiting try is dropped by the end.
            const other = { send: vi.fn(() => true) };
            stubs.applyPatchHydration.mockReturnValue("busy");
            stubs.flushResources.mockRejectedValueOnce(new Error("offline"));
            transport.applyGenerationEvent("j2", ref, patch, other);
            await microtasks();
            expect(vi.getTimerCount()).toBe(1);
            transport.applyGenerationEvent(
                "j2",
                ref,
                { type: "error", epoch: EPOCH, message: "x", status: 500, reason: "failed" },
                other,
            );
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(stubs.flushResources).toHaveBeenCalledTimes(2);
            expect(other.send).not.toHaveBeenCalled();
        });

        it("ends when the follow closes (a superseded or closed socket): its waiting try is dropped and nothing more is asked through it", async () => {
            const follow = startFollow("j1", () => {});
            stubs.flushResources.mockRejectedValueOnce(new Error("offline"));
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            // The recovery's wait, beside the follow's own connect timeout.
            expect(vi.getTimerCount()).toBe(2);
            follow.close();
            await follow.closed;
            await microtasks();
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            transport.applyGenerationEvent("j1", ref, patch, follow);
            stubs.applyPatchHydration.mockReturnValue("mismatch");
            transport.applyGenerationEvent("j1", ref, patch, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            // A new follow of the same job recovers on its own.
            const next = startFollow("j1", () => {});
            stubs.applyPatchHydration.mockReturnValue("busy");
            transport.applyGenerationEvent("j1", ref, patch, next);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(2);
            next.close();
        });

        it("starts a recovery for a whole job chat copy that did not apply while the chat is stale (local work kept it out), not for one of another chat or an applied one", async () => {
            const follow = { send: vi.fn(() => true) };
            stubs.applyHydration.mockReturnValue(false);
            transport.applyGenerationEvent("j1", ref, { ...whole, id: "j" }, follow);
            stubs.isChatStale.mockReturnValue(false);
            transport.applyGenerationEvent("j1", ref, whole, follow);
            await microtasks();
            expect(stubs.flushResources).not.toHaveBeenCalled();
            stubs.isChatStale.mockReturnValue(true);
            stubs.applyHydration.mockReturnValue(true);
            transport.applyGenerationEvent("j1", ref, whole, follow);
            await microtasks();
            expect(stubs.flushResources).not.toHaveBeenCalled();
            stubs.applyHydration.mockReturnValue(false);
            transport.applyGenerationEvent("j1", ref, whole, follow);
            await microtasks();
            expect(stubs.flushResources).toHaveBeenCalledTimes(1);
            expect(follow.send.mock.calls).toEqual([[{ type: "resync" }]]);
        });
    });

    it("leaves the selection alone on a job's `preset` event: a presetChain pick is the job's own", async () => {
        await flush();
        stubs.changeToPreset.mockClear();
        const preset = { type: "preset" as const, epoch: EPOCH, presetId: "pa" };
        transport.applyGenerationEvent("jp1", ref, preset);
        transport.applyGenerationEvent("jp1", ref, preset);
        transport.applyGenerationEvent("jp2", ref, { ...preset, presetId: "pb" });
        await flush();
        expect(stubs.changeToPreset).not.toHaveBeenCalled();
        expect(stubs.endServerJob).not.toHaveBeenCalled();
    });

    it("hands channel events to the lazily loaded dispatcher with the follow as transport, in socket order with the hydrations, and ends the channel on the terminal", async () => {
        const follow = { send: vi.fn(() => true) };
        const order: string[] = [];
        stubs.rememberHydration.mockImplementation((jobId: string, record: { id: string }) =>
            order.push(`hydration:${jobId}:${record.id}`),
        );
        stubs.handleChannelEvent.mockImplementation((_jobId: string, event: { type: string }) =>
            order.push(event.type),
        );
        const ended = deferred();
        stubs.endJobChannel.mockImplementation(() => {
            order.push("end");
            ended.resolve();
        });
        const resource = {
            type: "resource" as const,
            epoch: EPOCH,
            kind: "characters",
            id: "c",
            revision: "y",
            data: { chaId: "c" },
        };
        const notice = {
            type: "notice" as const,
            epoch: EPOCH,
            kind: "alertToast" as const,
            payload: { message: "m" },
        };
        const callback = {
            type: "callback" as const,
            epoch: EPOCH,
            id: "cb",
            jobId: "j1",
            name: "editoutput" as const,
            targets: { chatRef: ref, presetId: "", modelPresetId: "", personaId: "" },
            revisions: [],
            payload: { text: "t" },
            deadline: 1,
        };
        // Without a transport nothing can be answered, so channel events are not dispatched.
        transport.applyGenerationEvent("j1", ref, notice);
        transport.applyGenerationEvent("j1", ref, resource, follow);
        transport.applyGenerationEvent("j1", ref, notice, follow);
        transport.applyGenerationEvent("j1", ref, callback, follow);
        transport.applyGenerationEvent("j1", ref, { type: "cancel", epoch: EPOCH, id: "cb" }, follow);
        transport.applyGenerationEvent("j1", ref, { type: "done", epoch: EPOCH, revision: null }, follow);
        // The hydration itself is applied at once; the dispatcher's work follows on its chain.
        expect(stubs.applyHydration).toHaveBeenCalledTimes(1);
        expect(order).toEqual([]);
        await ended.promise;
        expect(order).toContain("end");
        // The hydration is kept as the job's own copy (its id first), for that job's callback barriers.
        expect(order).toEqual(["hydration:j1:c", "notice", "callback", "cancel", "end"]);
        expect(stubs.rememberHydration).toHaveBeenCalledWith("j1", {
            kind: "characters",
            id: "c",
            characterId: undefined,
            revision: "y",
            data: { chaId: "c" },
        });
        expect(stubs.handleChannelEvent.mock.calls.map((call) => [call[0], call[2]])).toEqual([
            ["j1", follow],
            ["j1", follow],
            ["j1", follow],
        ]);
        expect(stubs.endJobChannel).toHaveBeenCalledWith("j1");
    });
});

// The follow's liveness (`socketLiveness.ts`, the real module, under fake timers): a socket that does
// not open in time or goes silent is given up as the caller's `close()` would (the job stays live,
// its channel open), the page's return replaces an opened socket (`closed` carries `resumed`), and
// a terminal that arrived stands.
describe("the follow's liveness", () => {
    const ref = { chaId: "c", chatId: "k" };
    const links = () => stubs.record.mock.calls.map(([input]) => input);
    const tick = flush;
    const state = settled;
    /** What a released job would show: its end told to the chat module and the channel. */
    const released = () => stubs.endServerJob.mock.calls.length + stubs.endJobChannel.mock.calls.length;
    let visibility: MockInstance<() => DocumentVisibilityState>;
    const show = (value: "visible" | "hidden") => {
        visibility.mockReturnValue(value);
        document.dispatchEvent(new Event("visibilitychange"));
    };

    beforeEach(() => {
        visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    });

    it("gives up a socket not open within 10 s of the follow's start, authentication included (`connectTimeout`): `closed` settles without a terminal, the job is not released, a late authentication builds no socket, and one that opened in time is left alone", async () => {
        transport.rememberGenerationJob(ref, "j1");
        const unauthenticated = startFollow("j1", () => {});
        await vi.advanceTimersByTimeAsync(9_999);
        expect(await state(unauthenticated.closed)).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        await expect(unauthenticated.closed).resolves.toEqual({ terminal: null });
        await expect(unauthenticated.opened).resolves.toBe(false);
        expect(links()).toEqual([{ kind: "jobLink", phase: "connectTimeout", jobId: "j1" }]);
        stubs.auth[0].resolve("jwt");
        await tick();
        expect(FakeSocket.instances).toHaveLength(0);
        expect(released()).toBe(0);
        expect(transport.savedGenerationJobs()).toEqual({ '["c","k"]': "j1" });

        // Authenticated at 5 s and still connecting at 10 s: closed, and its own close is no `attachFailed`.
        const connecting = startFollow("j2", () => {});
        await vi.advanceTimersByTimeAsync(5_000);
        stubs.auth[1].resolve("jwt");
        await tick();
        const [socket] = FakeSocket.instances;
        await vi.advanceTimersByTimeAsync(4_999);
        expect(socket.closeCalls).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(socket.closeCalls).toBe(1);
        await expect(connecting.closed).resolves.toEqual({ terminal: null });
        await tick();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "connectTimeout", jobId: "j1" },
            { kind: "jobLink", phase: "connectTimeout", jobId: "j2" },
        ]);

        const opened = startFollow("j3", () => {});
        stubs.auth[2].resolve("jwt");
        await tick();
        FakeSocket.instances[1].open();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(await state(opened.closed)).toBe("pending");
        expect(FakeSocket.instances[1].closeCalls).toBe(0);
    });

    it("gives up an opened socket with no frame for 45 s while the page is visible (`stale`): pings keep it alive, a hidden page is not checked, the job is not released", async () => {
        transport.rememberGenerationJob(ref, "j1");
        const follow = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await tick();
        const [socket] = FakeSocket.instances;
        socket.open();
        // The server's pings, every 15 s, for a minute: alive.
        for (let ping = 0; ping < 4; ping += 1) {
            await vi.advanceTimersByTimeAsync(15_000);
            socket.message({ type: "ping", ts: ping });
        }
        // Then silence: 40 s of it visible (the checks at 15 and 30 s pass), 20 s hidden (not checked),
        // shown again after a short absence (no return): the next check sees 75 s and gives it up.
        await vi.advanceTimersByTimeAsync(40_000);
        show("hidden");
        await vi.advanceTimersByTimeAsync(20_000);
        expect(socket.closeCalls).toBe(0);
        show("visible");
        await vi.advanceTimersByTimeAsync(14_999);
        expect(socket.closeCalls).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(socket.closeCalls).toBe(1);
        await expect(follow.closed).resolves.toEqual({ terminal: null, received: true });
        await tick();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "attach", jobId: "j1" },
            { kind: "jobLink", phase: "stale", jobId: "j1" },
        ]);
        expect(released()).toBe(0);
        expect(transport.savedGenerationJobs()).toEqual({ '["c","k"]': "j1" });
    });

    it("gives an opened socket up when the page comes back (`resumeReconnect`), `closed` carrying `resumed`; a socket that had not opened closes without it; a follow started after the trigger is left alone", async () => {
        transport.rememberGenerationJob(ref, "j1");
        const opened = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await tick();
        FakeSocket.instances[0].open();
        show("hidden");
        await vi.advanceTimersByTimeAsync(30_000);
        const connecting = startFollow("j2", () => {});
        stubs.auth[1].resolve("jwt");
        await tick();
        show("visible");
        await vi.advanceTimersByTimeAsync(249);
        expect(await state(opened.closed)).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        await expect(opened.closed).resolves.toEqual({ terminal: null, resumed: true });
        await expect(connecting.closed).resolves.toEqual({ terminal: null });
        expect(FakeSocket.instances.map((socket) => socket.closeCalls)).toEqual([1, 1]);
        await tick();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "attach", jobId: "j1" },
            { kind: "jobLink", phase: "resumeReconnect", jobId: "j1" },
            { kind: "jobLink", phase: "resumeReconnect", jobId: "j2" },
        ]);
        expect(released()).toBe(0);
        expect(transport.savedGenerationJobs()).toEqual({ '["c","k"]': "j1" });

        // The caller's next attach, started inside the return's window, is not given up by it.
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(100);
        const next = startFollow("j1", () => {});
        await vi.advanceTimersByTimeAsync(150);
        expect(await state(next.closed)).toBe("pending");
        expect(links()).toHaveLength(3);
    });

    it("leaves a socket that fell silent while the page was away to the page's return when the stale check runs inside the return's window: `closed` carries `resumed`, no `stale`", async () => {
        const follow = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await tick();
        const [socket] = FakeSocket.instances;
        socket.open();
        socket.message({ type: "ping", ts: 0 });
        await vi.advanceTimersByTimeAsync(5_000);
        show("hidden");
        await vi.advanceTimersByTimeAsync(54_900);
        // Shown again 100 ms before the check that finds 60 s of silence: a thawed page's overdue check.
        show("visible");
        await vi.advanceTimersByTimeAsync(100);
        expect(await state(follow.closed)).toBe("pending");
        expect(socket.closeCalls).toBe(0);
        await vi.advanceTimersByTimeAsync(150);
        await expect(follow.closed).resolves.toEqual({ terminal: null, resumed: true, received: true });
        await tick();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "attach", jobId: "j1" },
            { kind: "jobLink", phase: "resumeReconnect", jobId: "j1" },
        ]);
    });

    for (const terminal of [
        { type: "done", epoch: EPOCH, revision: null },
        { type: "error", epoch: EPOCH, reason: "failed", message: "provider failed", stage: "generate", status: 500 },
    ] as const) {
        it(`applies ${terminal.type} before settlement and releases follow timers while socket close is held`, async () => {
            const order: string[] = [];
            const applied = vi.fn<Parameters<Transport["followGenerationJob"]>[1]>((event) => {
                transport.applyGenerationEvent("j1", { chaId: "c", chatId: "k" }, event);
                order.push("applied");
            });
            const follow = startFollow("j1", applied);
            const settled = follow.closed.then((result) => {
                order.push("settled");
                return result;
            });
            stubs.auth[0].resolve("jwt");
            await tick();
            const socket = FakeSocket.instances[0];
            socket.open();
            socket.close = () => {
                socket.closeCalls += 1;
                socket.readyState = FakeSocket.CLOSING;
            };
            socket.message(terminal);
            await microtasks();
            expect(order).toEqual(["applied", "settled"]);
            await expect(settled).resolves.toEqual({ terminal, received: true });
            expect(stubs.endServerJob).toHaveBeenCalledExactlyOnceWith("j1");
            expect(vi.getTimerCount()).toBe(0);
            // A subscriber attached after the terminal still recovers it without a socket close.
            await expect(follow.closed.then((result) => result.terminal)).resolves.toEqual(terminal);
            const next = startFollow("j1", () => {});
            stubs.auth[1].resolve("jwt");
            await tick();
            const replacement = FakeSocket.instances[1];
            replacement.open();
            socket.onclose!({ code: 1000 });
            expect(applied).toHaveBeenCalledTimes(1);
            expect(stubs.endServerJob).toHaveBeenCalledTimes(1);
            expect(await state(next.closed)).toBe("pending");
            next.close();
            await next.closed;
        });
    }

    it("settles a follow when its terminal arrives even if the close handshake never ends, and ignores later page and silence recovery", async () => {
        const follow = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await tick();
        const [socket] = FakeSocket.instances;
        socket.open();
        // The close handshake after the terminal never ends (a frozen link).
        socket.close = () => {
            socket.closeCalls += 1;
        };
        const done = { type: "done", epoch: EPOCH, revision: null };
        socket.message(done);
        expect(socket.closeCalls).toBe(1);
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(follow.closed).resolves.toEqual({ terminal: done, received: true });
        expect(socket.closeCalls).toBe(1);
        expect(links()).toEqual([{ kind: "jobLink", phase: "attach", jobId: "j1" }]);
        socket.onclose!({ code: 1000 });
        await expect(follow.closed).resolves.toEqual({ terminal: done, received: true });
    });
});

describe("the job link's diagnostics", () => {
    const links = () => stubs.record.mock.calls.map(([input]) => input);

    it("records `attach` once when the socket opens, and `detach` with the close code when it closes before the job's end", async () => {
        const follow = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await flush();
        const [socket] = FakeSocket.instances;
        expect(links()).toEqual([]);
        socket.open();
        expect(links()).toEqual([{ kind: "jobLink", phase: "attach", jobId: "j1" }]);
        socket.onclose!({ code: 1006 });
        await expect(follow.closed).resolves.toEqual({ terminal: null });
        expect(links()).toEqual([
            { kind: "jobLink", phase: "attach", jobId: "j1" },
            { kind: "jobLink", phase: "detach", jobId: "j1", code: 1006 },
        ]);
    });

    it("records no detach for the close after the terminal, the caller's close, or a superseding follow", async () => {
        const first = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await flush();
        const a = FakeSocket.instances[0];
        a.open();
        a.message({ type: "done", epoch: EPOCH, revision: null });
        await first.closed;
        await flush();
        expect(links()).toEqual([{ kind: "jobLink", phase: "attach", jobId: "j1" }]);

        const second = startFollow("j1", () => {});
        stubs.auth[1].resolve("jwt");
        await flush();
        FakeSocket.instances[1].open();
        second.close();
        await second.closed;
        await flush();
        expect(links()).toHaveLength(2);
        expect(links()[1]).toEqual({ kind: "jobLink", phase: "attach", jobId: "j1" });

        const third = startFollow("j1", () => {});
        stubs.auth[2].resolve("jwt");
        await flush();
        FakeSocket.instances[2].open();
        const fourth = startFollow("j1", () => {});
        await third.closed;
        await flush();
        expect(links()).toHaveLength(3);
        fourth.close();
        stubs.auth[3].resolve("jwt");
        await flush();
        expect(links()).toHaveLength(3);
    });

    it("records `attachFailed` for a close before the socket opened (with the code) and for a failed authentication (without), never after a cancel", async () => {
        const first = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await flush();
        FakeSocket.instances[0].onclose!({ code: 1006 });
        await first.closed;
        expect(links()).toEqual([{ kind: "jobLink", phase: "attachFailed", jobId: "j1", code: 1006 }]);
        const second = startFollow("j2", () => {});
        stubs.auth[1].reject(new Error("no auth"));
        await second.closed;
        await flush();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "attachFailed", jobId: "j1", code: 1006 },
            { kind: "jobLink", phase: "attachFailed", jobId: "j2" },
        ]);
        const third = startFollow("j3", () => {});
        third.close();
        stubs.auth[2].reject(new Error("no auth"));
        await flush();
        expect(links()).toHaveLength(2);
    });
});

describe("job chat windows", () => {
    const ref = { chaId: "c", chatId: "k" };
    const window = {
        characterId: "c",
        id: "k",
        revision: `${EPOCH}:1:8`,
        data: {
            id: "k",
            name: "Window",
            note: "",
            localLore: [],
            message: [{ chatId: "reply", role: "char" as const, data: "checkpoint" }],
        },
        startIndex: 149,
        totalMessages: 150,
        hasOlder: true,
        hasNewer: false,
        omittedMeta: ["memos", "oocLog"] as ("memos" | "oocLog")[],
        memoCount: 3,
        oocCount: 2,
    };
    const streaming = [{ messageId: "reply", generationId: "g", seq: 4 }];
    const event = { type: "chatWindow" as const, epoch: EPOCH, ...window, streaming };

    it("installs and remembers a window with its streaming list for callback replay", async () => {
        transport.applyGenerationEvent("window-job", ref, event);
        expect(stubs.applyWindowHydration).toHaveBeenCalledExactlyOnceWith(window, { jobId: "window-job", streaming });
        expect(stubs.applyHydration).not.toHaveBeenCalled();
        await flush();
        expect(stubs.rememberHydration).toHaveBeenCalledExactlyOnceWith("window-job", {
            kind: "chats",
            id: "k",
            characterId: "c",
            revision: window.revision,
            window,
            job: { jobId: "window-job", streaming },
        });
        expect(stubs.rememberJobStreaming).toHaveBeenCalledExactlyOnceWith("window-job", {
            characterId: "c",
            id: "k",
            revision: window.revision,
            streaming,
        });
    });

    it("resyncs mismatched windows with newly hydrated metadata and then a completed mirror's full view", async () => {
        let view: import("./generationJobs").JobChatView = {
            chatView: "tail",
            tailFromMessageId: "reply",
            omitMeta: ["memos", "oocLog"],
        };
        const follow = startFollow(
            "window-job",
            (event) => transport.applyGenerationEvent("window-job", ref, event, follow),
            { chatView: () => view },
        );
        stubs.auth[0].resolve("jwt");
        await microtasks();
        const socket = FakeSocket.instances[0];
        socket.open();
        stubs.isChatStale.mockReturnValue(true);
        stubs.applyWindowHydration.mockReturnValue("mismatch");
        view = { chatView: "tail", tailFromMessageId: "reply", omitMeta: ["oocLog"] };
        socket.message(event);
        expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
            { type: "resync", chatView: "tail", tailFromMessageId: "reply", omitMeta: ["oocLog"] },
        ]);
        view = { chatView: "full" };
        socket.message(event);
        expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
            { type: "resync", chatView: "tail", tailFromMessageId: "reply", omitMeta: ["oocLog"] },
            { type: "resync", chatView: "full" },
        ]);
    });

    it("flushes busy windows before resyncing the still-stale chat with the current view", async () => {
        let view: import("./generationJobs").JobChatView = { chatView: "tail", omitMeta: ["memos", "oocLog"] };
        const follow = startFollow(
            "window-job",
            (event) => transport.applyGenerationEvent("window-job", ref, event, follow),
            { chatView: () => view },
        );
        stubs.auth[0].resolve("jwt");
        await microtasks();
        const socket = FakeSocket.instances[0];
        socket.open();
        const save = deferred<Awaited<ReturnType<typeof stubs.flushResources>>>();
        stubs.flushResources.mockReturnValueOnce(save.promise);
        stubs.applyWindowHydration.mockReturnValue("busy");
        stubs.isChatStale.mockReturnValue(true);
        socket.message(event);
        expect(stubs.flushResources).toHaveBeenCalledTimes(1);
        await microtasks();
        expect(socket.sent).toEqual([]);
        view = { chatView: "tail", tailFromMessageId: "reply", omitMeta: [] };
        save.resolve({ discarded: [], refused: [] });
        await flush();
        expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
            { type: "resync", chatView: "tail", tailFromMessageId: "reply", omitMeta: [] },
        ]);
    });
});
