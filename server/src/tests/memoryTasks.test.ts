// @vitest-environment node
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { MemoryTaskInput } from "../../../shared/jobs.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { stageSnapshot } from "./stagedRestore.ts";
import {
    PROXY_KEY,
    GREETING,
    REQUEST_TRIGGER,
    CHATS,
    turns,
    m,
    ref,
    harness,
    type Harness,
    handOff,
    bindMemoryConnection,
} from "./memoryTasksHarness.ts";

// The detached HypaV3 memory task service (`server/src/prompt/memory/memoryTasks.ts`) over a real
// resource store on a temp dir, the real request layer with a scripted upstream (each summary
// request is answered by the test), real embeddings over a vector cache with a scripted provider, a
// deterministic tokenizer, and an injected clock. Pinned:
// - a hand-off runs after the current turn and only without a writer lease, saves one summary per
//   commit, warms the new summaries' vectors, and a later selection with the same settings embeds no
//   summary document;
// - the queue: one running and one queued input per chat (a newer hand-off replaces the queued one
//   and reruns once), the running cap, the pending-chat limit, and the retained-size cap (idle inputs
//   evicted least recently used first, running and queued ones never);
// - persistence: edits saved between and after the task's writes survive, a reset refuses the next
//   write (`writeSkipped`), and a deleted chat, a deleted, edited, inserted, or re-enabled message, a
//   whole-chat replace, an epoch change, maintenance, and shutdown each end the task with nothing
//   written past the valid prefix;
// - the writer lease closes the running task's fence (a late provider result writes nothing) and
//   makes a manual start queue; the start checks end a task `skipped` with the reason; a stale
//   retained input is not reused by a manual start (`pendingManual`); a late completion never
//   overwrites a newer task's status; a warming failure keeps the summaries; every terminal carries
//   `terminalRevision`; the deadline fails the task;
// - re-entrant callers: nested publications are delivered in order, a listener that resets the epoch
//   stops the old epoch's terminals, a hand-off from an abort callback survives the epoch reset, an
//   abort callback never sees an ended task as running, and a listener re-registering itself is
//   called once per event.

const sizeOf = (input: MemoryTaskInput) => Buffer.byteLength(JSON.stringify(input));

/** Keep the task and drain deadlines from expiring while the test controls the provider. */
function holdTaskDeadlines() {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
        vi.useRealTimers();
    });
}

/** Answers the next `count` summary requests in arrival order with `Summary <n>`. */
async function answerAll(t: Harness, count: number, from = 0) {
    for (let i = from; i < from + count; i++) {
        (await t.provider.request(i)).answer(`Summary ${i + 1}`);
    }
}

describe("a task's chat memory connection", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    it("sends HypaV3 summaries through the named connection", async () => {
        const t = harness();
        bindMemoryConnection(t);
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        const request = await Promise.race([
            t.provider.request(0),
            terminal.then(({ status }) => {
                throw new Error(JSON.stringify(status));
            }),
        ]);
        expect(request.body.model).toBe("chat-memory-model");
        request.answer("The named connection's summary");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1 });
        expect(t.summaries("k1")).toEqual(["The named connection's summary"]);
    });

    it("fails an admitted task on the named-profile refusal when its connection is gone", async () => {
        const t = harness();
        t.write("k1", [{ op: "meta", set: { memoryProfileId: "deleted" } }]);
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        const end = await Promise.race([
            terminal,
            t.provider.request(0).then(() => {
                throw new Error("A gone named connection fell back to the provider");
            }),
        ]);
        expect(end.status).toMatchObject({
            state: "failed",
            done: 0,
            error: expect.stringContaining("Cannot send the request: the connection it names no longer exists."),
        });
        expect(t.provider.requests).toEqual([]);
        expect(t.summaries("k1")).toEqual([]);
    });

    it("stales a queued task when only its chat's connection changes", async () => {
        const t = harness();
        bindMemoryConnection(t);
        t.replace("modelProfiles", (profiles) => [
            ...profiles,
            { ...profiles.find((profile: { id: string }) => profile.id === "chat-memory"), id: "other-memory" },
        ]);
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "send");
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        t.write("k1", [{ op: "meta", set: { memoryProfileId: "other-memory" } }]);
        lease.release();
        const end = await Promise.race([
            terminal,
            t.provider.request(0).then(() => {
                throw new Error("A stale task called the provider");
            }),
        ]);
        expect(end.status).toMatchObject({ state: "skipped", reason: "staleInput", done: 0 });
        expect(t.provider.requests).toEqual([]);
        expect(t.summaries("k1")).toEqual([]);
    });

    it("skips a Plugin-format named connection with pluginModel even when the memory slot runs on the server", async () => {
        const t = harness();
        bindMemoryConnection(t, "reverse_proxy", { customAPIFormat: LLMFormat.Plugin, currentPluginProvider: "prov" });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        const end = await Promise.race([
            terminal,
            t.provider.request(0).then(() => {
                throw new Error("The Plugin connection fell back to the provider");
            }),
        ]);
        expect(end.status).toMatchObject({ state: "skipped", reason: "pluginModel", done: 0 });
        expect(t.provider.requests).toEqual([]);
    });
});

describe("a hand-off's run", () => {
    it("keeps a separate history for callers that retain their input", async () => {
        const t = harness();
        const terminal = t.nextTerminal("k1");
        const input = handOff(t, "k1", { entries: 2 });
        input.history[0].content = "Edited after hand-off";
        const request = await t.provider.request(0);
        expect(t.provider.asked(request)).toContain(GREETING);
        request.answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1 });
    });

    it.each([false, true])(
        "stops saving and requesting summaries when the chat turns memory off (experimental=%s)",
        async (useExperimentalImpl) => {
            const t = harness({ hypaSettings: { useExperimentalImpl, summarizationMaxConcurrent: 1 } });
            const terminal = t.nextTerminal("k1");
            handOff(t, "k1", { entries: 4 });
            const request = await t.provider.request(0);
            t.write("k1", [{ op: "meta", set: { memoryEnabled: false } }]);
            request.answer("Obsolete summary");
            const status = await Promise.race([
                terminal.then((event) => event.status),
                t.provider.request(1).then(() => ({ state: "unexpectedProviderRequest" })),
            ]);
            expect(status).toMatchObject({ state: "skipped", reason: "memoryOff", done: 0 });
            expect(t.summaries("k1")).toEqual([]);
            expect(t.provider.requests).toHaveLength(1);
        },
    );

    it.each([false, true])(
        "detects prefix invalidation between summary windows (early edit: %s)",
        async (editFirst) => {
            const t = harness();
            const terminal = t.nextTerminal("k1");
            handOff(t, "k1");
            await t.provider.request(0);
            await answerAll(t, 3);
            const fourth = await t.provider.request(3);
            const committed = t.revision("k1");
            if (editFirst) {
                t.write("k1", [{ op: "setText", id: "m1", text: "Edited after the third summary" }]);
            }
            fourth.answer("Summary 4");
            const { status } = await terminal;
            expect(status).toMatchObject({
                ...(editFirst
                    ? { state: "skipped", reason: "sourceInvalid", done: 3, lastCommittedRevision: committed }
                    : { state: "done", done: 4 }),
                total: 4,
                terminalRevision: t.revision("k1"),
            });
            expect(t.summaries("k1")).toEqual(
                ["Summary 1", "Summary 2", "Summary 3", "Summary 4"].slice(0, status.done),
            );
        },
    );

    it("defaults invalid imported concurrency so experimental summaries, warming and selection can start", async () => {
        const t = harness({
            hypaSettings: {
                useExperimentalImpl: true,
                summarizationMaxConcurrent: 0,
                embeddingMaxConcurrent: -1,
                recentMemoryRatio: 0,
                similarMemoryRatio: 1,
            },
        });
        expect(t.jobScope("k1").db.hypaV3Presets[0].settings).toMatchObject({
            summarizationMaxConcurrent: 1,
            embeddingMaxConcurrent: 1,
        });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        await answerAll(t, 2);
        expect((await terminal).status).toMatchObject({ state: "done", done: 2 });
        expect(t.embeddings.bodies.flatMap((body) => body.input)).toContain("Summary 1");
        const selection = await t.selectAgain("k1");
        expect(selection.error).toBeUndefined();
        expect(selection.memory!.metrics!.lastSimilarSummaries.length).toBeGreaterThan(0);
    });

    it("starts after the writer lease is released, saves one summary per commit before the next request, warms the summaries' vectors, and a later selection embeds no summary document", async () => {
        const t = harness();
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        const queued = t.nextEvent((e) => e.status.state === "queued");
        handOff(t, "k1", { entries: 4 });
        const queuedEvent = await queued;
        expect(queuedEvent.status).toMatchObject({ state: "queued", done: 0, total: 0 });
        await turns();
        // The lease holds the queued input back: no request, no task.
        expect(t.provider.requests).toHaveLength(0);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "queued" });
        expect(t.service.aliveCount()).toBe(0);

        const terminal = t.nextTerminal("k1");
        lease.release();
        const first = await t.provider.request(0);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "running", done: 0, total: 2 });
        expect(t.provider.asked(first)).toContain(GREETING);
        expect(t.provider.asked(first)).toContain("User line 1");
        const writesBefore = t.store.writeCount();
        const revisionBefore = t.revision("k1")!;
        expect(t.summaries("k1")).toEqual([]);
        first.answer("Summary 1");
        const second = await t.provider.request(1);
        // The first summary is stored (one commit) before the second request is made.
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
        expect(t.store.writeCount()).toBe(writesBefore + 1);
        expect(t.memory("k1")!.summaries[0]).toMatchObject({ chatMemos: [null, "m1"], isImportant: false });
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "running", done: 1, total: 2 });
        expect(t.provider.asked(second)).toContain("Char line 2");
        expect(t.embeddings.bodies).toHaveLength(0);
        second.answer("Summary 2 first part.\n\nSummary 2 second part.");
        const done = await terminal;
        expect(t.summaries("k1")).toEqual(["Summary 1", "Summary 2 first part.\n\nSummary 2 second part."]);
        // The last entry is the protected tail: the second window scans `m2` alone.
        expect(t.memory("k1")!.summaries[1].chatMemos).toEqual(["m2"]);
        expect(done.status).toEqual({
            taskId: queuedEvent.status.taskId,
            state: "done",
            done: 2,
            total: 2,
            terminalRevision: t.revision("k1"),
            lastCommittedRevision: t.revision("k1"),
        });
        expect(t.revision("k1")).not.toBe(revisionBefore);
        expect(t.store.writeCount()).toBe(writesBefore + 2);
        // Running at the start, with the plan's total, and after each saved summary.
        expect(t.states("k1")).toEqual(["queued", "running", "running", "running", "running", "done"]);
        // Warming embedded every chunk of the new summaries as documents.
        const chunks = ["Summary 1", "Summary 2 first part.", "Summary 2 second part."];
        expect(t.embeddings.bodies.flatMap((body) => body.input).sort()).toEqual([...chunks].sort());
        const warmed = t.embeddings.bodies.length;

        const selection = await t.selectAgain("k1");
        expect(selection.error).toBeUndefined();
        expect(selection.memory!.metrics!.lastSimilarSummaries.length).toBeGreaterThan(0);
        const later = t.embeddings.bodies.slice(warmed);
        expect(later.length).toBeGreaterThan(0);
        expect(later.flatMap((body) => body.input).some((text) => chunks.includes(text))).toBe(false);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "done" });
    });

    it("starts after the current turn of the hand-off (the handing-off job's terminal goes first) without a lease", async () => {
        const t = harness();
        handOff(t, "k1", { entries: 2 });
        expect(t.service.aliveCount()).toBe(0);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "queued" });
        await Promise.resolve();
        expect(t.service.aliveCount()).toBe(1);
        const terminal = t.nextTerminal("k1");
        (await t.provider.request(0)).answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
    });

    it("plans with the response budget reserved: a count due only with `maxResponse` kept is summarized", async () => {
        const t = harness();
        // 700 + the full budget 200 = 900 is over the lookahead's 850; without `maxResponse` (100)
        // it would be 800, and nothing would be due.
        handOff(t, "k1", { entries: 2, currentTokens: 700 });
        const terminal = t.nextTerminal("k1");
        (await t.provider.request(0)).answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
    });
});

describe("the queue", () => {
    it("a hand-off during a run replaces the queued input (same task id) and reruns once with the latest input", async () => {
        const t = harness();
        const firstInput = handOff(t, "k1", { entries: 4 });
        const first = await t.provider.request(0);
        const running = t.service.status(ref("k1"))!;
        expect(running).toMatchObject({ state: "running", total: 2 });
        // Two newer hand-offs while it runs: the second replaces the first as the queued input. The
        // running status stays the chat's effective one: no queued status is published yet.
        const eventsBefore = t.events.length;
        handOff(t, "k1", { entries: 6 });
        const latest = handOff(t, "k1");
        expect(latest.history).toHaveLength(8);
        expect(t.events).toHaveLength(eventsBefore);
        expect(t.service.queuedCount()).toBe(1);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "running", taskId: running.taskId });
        // The running task's input is kept with the queued one and the latest; the replaced one is freed.
        expect(t.service.retainedBytes()).toBe(sizeOf(firstInput) + sizeOf(latest));

        const firstDone = t.nextTerminal("k1");
        first.answer("Summary 1");
        (await t.provider.request(1)).answer("Summary 2");
        expect((await firstDone).status).toMatchObject({ taskId: running.taskId, state: "done", done: 2, total: 2 });
        // The queued status is republished right after the terminal, then the rerun starts under its id.
        const queued = t.events.at(-1)!;
        expect(queued.status).toMatchObject({ state: "queued" });
        const queuedId = queued.status.taskId;
        expect(queuedId).not.toBe(running.taskId);
        const rerun = t.nextEvent((e) => e.status.state === "running");
        expect((await rerun).status).toMatchObject({ taskId: queuedId, state: "running" });
        const third = await t.provider.request(2);
        // Two summaries cover the first three entries: the latest (eight-entry) input plans two more
        // windows; the replaced six-entry one would have planned one.
        expect(t.service.status(ref("k1"))).toMatchObject({ taskId: queuedId, state: "running", done: 0, total: 2 });
        expect(t.provider.asked(third)).toContain("Char line 4");
        const rerunDone = t.nextTerminal("k1");
        third.answer("Summary 3");
        (await t.provider.request(3)).answer("Summary 4");
        expect((await rerunDone).status).toMatchObject({ taskId: queuedId, state: "done", done: 2, total: 2 });
        await turns();
        expect(t.provider.requests).toHaveLength(4);
        expect(t.service.queuedCount()).toBe(0);
        expect(t.summaries("k1")).toEqual(["Summary 1", "Summary 2", "Summary 3", "Summary 4"]);
        expect(t.events.filter((e) => e.status.state === "running").map((e) => e.status.taskId)).toEqual([
            ...new Array<string>(4).fill(running.taskId),
            ...new Array<string>(4).fill(queuedId),
        ]);
    });

    it("runs the chats in parallel up to the running cap, counting a task until its work settles", async () => {
        const t = harness({ limits: { maxRunning: 2 } });
        handOff(t, "k1", { entries: 2 });
        handOff(t, "k2", { entries: 2 });
        handOff(t, "k3", { entries: 2 });
        const first = await t.provider.request(0);
        const second = await t.provider.request(1);
        await turns();
        expect(t.provider.requests).toHaveLength(2);
        expect(t.service.aliveCount()).toBe(2);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "running" });
        expect(t.service.status(ref("k2"))).toMatchObject({ state: "running" });
        expect(t.service.status(ref("k3"))).toMatchObject({ state: "queued" });
        const k1Done = t.nextTerminal("k1");
        first.answer("Summary 1");
        await k1Done;
        const third = await t.provider.request(2);
        expect(t.service.status(ref("k3"))).toMatchObject({ state: "running" });
        expect(t.service.aliveCount()).toBe(2);
        const k2Done = t.nextTerminal("k2");
        const k3Done = t.nextTerminal("k3");
        second.answer("Summary 2");
        third.answer("Summary 3");
        await Promise.all([k2Done, k3Done]);
        await turns();
        expect(t.service.aliveCount()).toBe(0);
        expect(t.summaries("k2")).toEqual(["Summary 2"]);
        expect(t.summaries("k3")).toEqual(["Summary 3"]);
    });

    it("drops a hand-off past the pending-chat limit (a hand-off of a queued chat still replaces its input)", async () => {
        const t = harness({ limits: { maxPendingChats: 1 } });
        const lease1 = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        const lease2 = await t.service.acquireSummaryWriter(ref("k2"), "job-2");
        handOff(t, "k1", { entries: 6 });
        handOff(t, "k2", { entries: 2 });
        expect(t.service.queuedCount()).toBe(1);
        expect(t.service.status(ref("k2"))).toBeNull();
        expect(t.states("k2")).toEqual([]);
        const replaced = handOff(t, "k1", { entries: 2 });
        expect(t.service.queuedCount()).toBe(1);
        expect(t.service.retainedBytes()).toBe(sizeOf(replaced));
        lease2.release();
        lease1.release();
        const terminal = t.nextTerminal("k1");
        (await t.provider.request(0)).answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        await turns();
        expect(t.provider.requests).toHaveLength(1);
        expect(t.summaries("k2")).toEqual([]);
    });

    function twoInputHarness() {
        const size = sizeOf(harness().input("k1", { entries: 2 }));
        return { size, t: harness({ limits: { maxRetainedBytes: size * 2 + 16 } }) };
    }

    it("evicts the least recently used idle input after a manual start refreshes the older chat", async () => {
        holdTaskDeadlines();
        const { t } = twoInputHarness();
        for (const chatId of ["k1", "k2"]) {
            const done = t.nextTerminal(chatId);
            const index = t.provider.requests.length;
            handOff(t, chatId, { entries: 2 });
            (await t.provider.request(index)).answer(`Summary of ${chatId}`);
            expect((await done).status).toMatchObject({ state: "done", done: 1 });
        }

        // The retained input is already covered. Starting it again makes k1 the more recent chat.
        const again = t.nextTerminal("k1");
        expect(t.service.start(ref("k1")).outcome).toBe("queued");
        expect((await again).status).toMatchObject({ state: "done", done: 0, total: 0 });
        await t.service.drain();

        handOff(t, "k3", { entries: 2 });
        expect(t.service.status(ref("k3"))).toMatchObject({ state: "queued" });
        expect(t.service.start(ref("k1")).outcome).toBe("queued");
        expect(t.service.start(ref("k2"))).toEqual({ outcome: "pendingManual" });
    });

    it("evicts idle inputs for the retained-size cap, protects running and queued ones and drops a hand-off that cannot fit", async () => {
        const { t, size } = twoInputHarness();
        for (const chatId of CHATS) {
            expect(sizeOf(t.input(chatId, { entries: 2 }))).toBe(size);
        }
        // k1 runs to its end: its input stays as the chat's idle latest one.
        const k1Done = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(0)).answer("Summary 1");
        await k1Done;
        expect(t.service.retainedBytes()).toBe(size);
        // k2 runs (its input is held by the task), k3 queues: k1's idle input is evicted for it.
        handOff(t, "k2", { entries: 2 });
        const second = await t.provider.request(1);
        const k3Lease = await t.service.acquireSummaryWriter(ref("k3"), "job-3");
        handOff(t, "k3", { entries: 2 });
        expect(t.service.retainedBytes()).toBe(size * 2);
        expect(t.service.status(ref("k3"))).toMatchObject({ state: "queued" });
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "done" });
        // Nothing idle is left: a fourth chat's hand-off is dropped.
        handOff(t, "k4", { entries: 2 });
        expect(t.service.status(ref("k4"))).toBeNull();
        expect(t.service.retainedBytes()).toBe(size * 2);
        expect(t.service.queuedCount()).toBe(1);
        // A manual start of k1 finds no retained input: its next send hands off.
        expect(t.service.start(ref("k1"))).toEqual({ outcome: "pendingManual" });
        expect(t.service.pendingManual(ref("k1"))).toBe(true);
        const k2Done = t.nextTerminal("k2");
        second.answer("Summary 2");
        await k2Done;
        await turns();
        // k2's input is idle now; k3 is still queued behind the lease.
        expect(t.service.retainedBytes()).toBe(size * 2);
        k3Lease.release();
        const k3Done = t.nextTerminal("k3");
        (await t.provider.request(2)).answer("Summary 3");
        await k3Done;
        expect(t.summaries("k3")).toEqual(["Summary 3"]);
        expect(t.summaries("k4")).toEqual([]);
    });
});

describe("persistence", () => {
    it("skips a checkpoint when the committed metadata leaves memory unchanged", async () => {
        const t = harness();
        const memory = { summaries: [] };
        t.write("k1", [{ op: "meta", set: { hypaV3Data: memory } }]);
        const revision = t.revision("k1")!;
        const applyChanges = t.store.applyChanges.bind(t.store);
        vi.spyOn(t.store, "applyChanges").mockImplementationOnce((batch, options) =>
            applyChanges(
                {
                    ...batch,
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k1",
                            baseRevision: revision,
                            ops: [{ op: "meta", set: { name: "Renamed chat" } }],
                        },
                    ],
                },
                options,
            ),
        );
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(0)).answer("Summary 1");

        const { status } = await terminal;
        expect(t.revision("k1")).not.toBe(revision);
        expect(t.memory("k1")).toEqual(memory);
        expect(status).toMatchObject({ state: "skipped", reason: "writeSkipped", done: 0 });
        expect(status).not.toHaveProperty("lastCommittedRevision");
    });

    it("a summary edited between two task writes and one edited after the last write both survive", async () => {
        const t = harness();
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        (await t.provider.request(0)).answer("Summary 1");
        const second = await t.provider.request(1);
        const stored = t.memory("k1")!;
        t.write("k1", [
            {
                op: "meta",
                set: {
                    hypaV3Data: {
                        ...stored,
                        summaries: [{ ...stored.summaries[0], text: "Summary 1 (edited)", isImportant: true }],
                    },
                },
            },
        ]);
        second.answer("Summary 2");
        const done = await terminal;
        expect(done.status).toMatchObject({ state: "done", done: 2, total: 2 });
        expect(t.memory("k1")!.summaries.map((s) => [s.text, s.isImportant])).toEqual([
            ["Summary 1 (edited)", true],
            ["Summary 2", false],
        ]);
        // An edit after the task's last write: the task writes nothing more.
        const after = t.memory("k1")!;
        t.write("k1", [
            {
                op: "meta",
                set: {
                    hypaV3Data: {
                        ...after,
                        summaries: [after.summaries[0], { ...after.summaries[1], text: "Summary 2 (edited)" }],
                    },
                },
            },
        ]);
        await turns();
        expect(t.summaries("k1")).toEqual(["Summary 1 (edited)", "Summary 2 (edited)"]);
    });

    it("a reset saved meanwhile makes the next write skip: the task ends `skipped` (`writeSkipped`) with the summaries before it", async () => {
        const t = harness();
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 6 });
        (await t.provider.request(0)).answer("Summary 1");
        const second = await t.provider.request(1);
        const committed = t.revision("k1");
        t.write("k1", [{ op: "meta", set: { hypaV3Data: { summaries: [] } } }]);
        second.answer("Summary 2");
        const end = await terminal;
        expect(end.status).toEqual({
            taskId: end.status.taskId,
            state: "skipped",
            reason: "writeSkipped",
            done: 1,
            total: 3,
            terminalRevision: t.revision("k1"),
            lastCommittedRevision: committed,
        });
        await turns();
        expect(t.provider.requests).toHaveLength(2);
        expect(t.summaries("k1")).toEqual([]);
    });
});

describe("a changed source", () => {
    /** Runs k1 (six entries, three windows), saves the first summary, and returns the second request pending. */
    async function afterFirstSummary(t: Harness) {
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 6 });
        (await t.provider.request(0)).answer("Summary 1");
        const second = await t.provider.request(1);
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
        return { terminal, second, committed: t.revision("k1")! };
    }

    it("trashing the chat cancels the task and preserves its first summary when a late answer arrives", async () => {
        holdTaskDeadlines();
        const t = harness({ ignoreAbort: true });
        const { terminal, second, committed } = await afterFirstSummary(t);
        const memory = t.memory("k1");
        const changeTrash = (action: "trash" | "delete", revision: string) => {
            const result = t.store.changeChatTrash(
                action,
                { characterId: "c", chatId: "k1", revision },
                t.store.epoch(),
                () => false,
            );
            if ("error" in result) throw new Error(result.error);
            return result;
        };
        const trashed = changeTrash("trash", committed);
        const cancelled = structuredClone((await terminal).status);
        expect(cancelled).toMatchObject({
            state: "cancelled",
            reason: "sourceChanged",
            done: 1,
            terminalRevision: trashed.revision,
            lastCommittedRevision: committed,
        });
        expect(second.signal.aborted).toBe(true);
        // Let the abort reach the transport. The provider still holds the second request.
        await vi.advanceTimersByTimeAsync(0);
        expect(t.service.aliveCount()).toBe(1);
        second.answer("Summary 2");
        await t.service.drain();
        expect(t.service.aliveCount()).toBe(0);
        expect(t.service.status(ref("k1"))).toEqual(cancelled);
        expect(t.provider.requests).toHaveLength(2);
        expect(t.store.chatTrashState("c", "k1")).toEqual({ revision: trashed.revision, trashedAt: trashed.trashedAt });
        expect(t.memory("k1")).toEqual(memory);

        changeTrash("delete", trashed.revision);
        expect(t.chat("k1")).toBeNull();
        expect(t.service.status(ref("k1"))).toEqual(cancelled);
    });

    for (const [name, change] of [
        ["deleted", (t: Harness) => t.write("k1", [{ op: "remove", ids: ["m3"] }])],
        ["edited", (t: Harness) => t.write("k1", [{ op: "setText", id: "m2", text: "Char line 2, rewritten." }])],
        [
            "inserted",
            (t: Harness) =>
                t.write("k1", [
                    { op: "append", messages: [m("x1", "An inserted line.", "user")], anchor: { after: "m2" } },
                ]),
        ],
        ["re-enabled", (t: Harness) => t.write("k1", [{ op: "patchMessage", id: "d1", set: { disabled: false } }])],
    ] as const) {
        it(`a message ${name} in the second window after the first summary: the task ends \`skipped\` (\`sourceInvalid\`) with the first summary kept and no third request`, async () => {
            const t = harness();
            // A disabled message between the first and second windows, absent from the history.
            t.write("k1", [
                {
                    op: "append",
                    messages: [{ ...m("d1", "A hidden line.", "user"), disabled: true }],
                    anchor: { after: "m2" },
                },
            ]);
            const { terminal, second, committed } = await afterFirstSummary(t);
            change(t);
            second.answer("Summary 2");
            const end = await terminal;
            expect(end.status).toEqual({
                taskId: end.status.taskId,
                state: "skipped",
                reason: "sourceInvalid",
                done: 1,
                total: 3,
                terminalRevision: t.revision("k1"),
                lastCommittedRevision: committed,
            });
            await turns();
            expect(t.provider.requests).toHaveLength(2);
            expect(t.summaries("k1")).toEqual(["Summary 1"]);
        });
    }

    it("a whole-chat replace keeping ids and texts cancels the task (`sourceChanged`); the pending answer writes nothing", async () => {
        const t = harness();
        const { terminal, second } = await afterFirstSummary(t);
        const chat = t.chat("k1")!;
        t.write("k1", [{ op: "replace", chat: { ...chat, scriptstate: { replaced: "yes" } } }]);
        const end = await terminal;
        expect(end.status).toMatchObject({
            state: "cancelled",
            reason: "sourceChanged",
            done: 1,
            terminalRevision: t.revision("k1"),
        });
        second.answer("Summary 2");
        await turns();
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
        expect(t.provider.requests).toHaveLength(2);
        // The replaced chat's retained input is gone: a manual start waits for the next send.
        expect(t.service.start(ref("k1"))).toEqual({ outcome: "pendingManual" });
    });

    it("an invalidation notice at or below the task's source generation (a listener seeing newer state) leaves the task, the retained input, and the manual start alone", async () => {
        const t = harness();
        const { terminal, second } = await afterFirstSummary(t);
        const input = t.input("k1");
        const notice = { epoch: t.store.epoch(), characterId: "c", id: "k1", sourceGeneration: input.sourceGeneration };
        t.service.invalidate(notice);
        t.service.invalidate({ ...notice, sourceGeneration: input.sourceGeneration - 1 });
        t.service.invalidate({ ...notice, epoch: "another-epoch", sourceGeneration: input.sourceGeneration + 1 });
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "running", done: 1 });
        expect(second.signal.aborted).toBe(false);
        // A newer generation ends it.
        t.service.invalidate({ ...notice, sourceGeneration: input.sourceGeneration + 1 });
        expect((await terminal).status).toMatchObject({ state: "cancelled", reason: "sourceChanged", done: 1 });
        expect(t.service.start(ref("k1"))).toEqual({ outcome: "pendingManual" });
        t.service.invalidate(notice);
        expect(t.service.pendingManual(ref("k1"))).toBe(true);
    });

    it("an epoch change (a restore) ends every task without a status, keeps its work counted until it settles, and frees its input then", async () => {
        const t = harness({ ignoreAbort: true });
        const { second } = await afterFirstSummary(t);
        const file = path.join(t.dir, "snapshot.sqlite");
        await t.store.backupTo(file);
        const staged = await stageSnapshot(file, t.kinds);
        const before = t.events.length;
        t.store.replaceAll(staged.file, staged.report);
        t.service.resetEpoch();
        expect(t.events).toHaveLength(before);
        expect(t.service.status(ref("k1"))).toBeNull();
        expect(t.service.snapshot()).toEqual([]);
        expect(t.service.aliveCount()).toBe(1);
        expect(second.signal.aborted).toBe(true);
        second.answer("Summary 2");
        await turns();
        expect(t.service.aliveCount()).toBe(0);
        expect(t.service.retainedBytes()).toBe(0);
        expect(t.events).toHaveLength(before);
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
        // The new epoch admits a fresh hand-off.
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 6 });
        (await t.provider.request(2)).answer("Summary 2");
        (await t.provider.request(3)).answer("Summary 3");
        expect((await terminal).status).toMatchObject({ state: "done", done: 2, total: 2 });
        expect(t.summaries("k1")).toEqual(["Summary 1", "Summary 2", "Summary 3"]);
    });

    it("maintenance cancels the running and queued tasks (`maintenance`) and refuses hand-offs until `resume`, which restarts nothing", async () => {
        const t = harness();
        const { terminal, second } = await afterFirstSummary(t);
        const lease = await t.service.acquireSummaryWriter(ref("k2"), "job-2");
        handOff(t, "k2", { entries: 2 });
        const k2Terminal = t.nextTerminal("k2");
        t.gate.active = true;
        t.service.pause();
        expect((await terminal).status).toMatchObject({ state: "cancelled", reason: "maintenance", done: 1 });
        expect((await k2Terminal).status).toMatchObject({
            state: "cancelled",
            reason: "maintenance",
            done: 0,
            total: 0,
        });
        expect(t.service.queuedCount()).toBe(0);
        handOff(t, "k3", { entries: 2 });
        expect(t.service.status(ref("k3"))).toBeNull();
        expect(t.service.start(ref("k3"))).toEqual({ outcome: "refused", reason: "maintenance" });
        second.answer("Summary 2");
        await turns();
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
        t.gate.active = false;
        t.service.resume();
        lease.release();
        await turns();
        expect(t.provider.requests).toHaveLength(2);
        expect(t.service.snapshot().map((e) => [e.chatRef.chatId, e.status.state])).toEqual([
            ["k1", "cancelled"],
            ["k2", "cancelled"],
        ]);
        const k3Terminal = t.nextTerminal("k3");
        handOff(t, "k3", { entries: 2 });
        (await t.provider.request(2)).answer("Summary 3");
        expect((await k3Terminal).status).toMatchObject({ state: "done" });
    });

    it("shutdown cancels the tasks (`shutdown`), refuses hand-offs and starts, and `drain` resolves once the aborted work settles", async () => {
        const t = harness({ ignoreAbort: true });
        const { terminal, second } = await afterFirstSummary(t);
        t.service.beginShutdown();
        expect((await terminal).status).toMatchObject({ state: "cancelled", reason: "shutdown", done: 1 });
        handOff(t, "k2", { entries: 2 });
        expect(t.service.status(ref("k2"))).toBeNull();
        expect(t.service.start(ref("k2"))).toEqual({ outcome: "refused", reason: "shuttingDown" });
        expect(t.service.aliveCount()).toBe(1);
        let drained = false;
        const drain = t.service.drain().then(() => {
            drained = true;
        });
        await turns();
        expect(drained).toBe(false);
        second.answer("Summary 2");
        await drain;
        expect(t.service.aliveCount()).toBe(0);
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
    });
});

describe("the writer lease", () => {
    it("closes the running task's fence at acquisition: a late provider result writes nothing, and a manual start meanwhile only queues", async () => {
        const t = harness({ ignoreAbort: true });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        const first = await t.provider.request(0);
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        expect((await terminal).status).toMatchObject({
            state: "cancelled",
            reason: "writerLease",
            done: 0,
            total: 2,
            terminalRevision: t.revision("k1"),
        });
        expect(first.signal.aborted).toBe(true);
        // The provider still answers: the task is ended, so nothing is saved.
        first.answer("Summary 1");
        await turns();
        expect(t.summaries("k1")).toEqual([]);
        expect(t.service.aliveCount()).toBe(0);
        const started = t.service.start(ref("k1"));
        expect(started).toMatchObject({ outcome: "queued", status: { state: "queued" } });
        await turns();
        expect(t.provider.requests).toHaveLength(1);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "queued" });
        // The lease holder (the job) saves its own summary meanwhile; the task runs after the release.
        t.write("k1", [
            {
                op: "meta",
                set: {
                    hypaV3Data: { summaries: [{ text: "Job summary", chatMemos: [null, "m1"], isImportant: false }] },
                },
            },
        ]);
        const rerun = t.nextTerminal("k1");
        lease.release();
        const second = await t.provider.request(1);
        expect(t.provider.asked(second)).toContain("Char line 2");
        second.answer("Summary 2");
        expect((await rerun).status).toMatchObject({ state: "done", done: 1, total: 1 });
        expect(t.summaries("k1")).toEqual(["Job summary", "Summary 2"]);
    });

    it("a hand-off while the lease is held queues and runs after the release; a second lease holder keeps it queued", async () => {
        const t = harness();
        const first = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        const second = await t.service.acquireSummaryWriter(ref("k1"), "job-2");
        handOff(t, "k1", { entries: 2 });
        first.release();
        first.release();
        await turns();
        expect(t.provider.requests).toHaveLength(0);
        const terminal = t.nextTerminal("k1");
        second.release();
        (await t.provider.request(0)).answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done" });
    });
});

it.each(["chat", "default"] as const)(
    "a queued task becomes stale only when editing its own preset, editing %s",
    async (edited) => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const t = harness();
            t.replace("hypaV3Presets", (data) => ({
                items: [
                    { ...data.items[0], id: "default" },
                    { ...data.items[0], id: "chat" },
                ],
                selectedId: "default",
            }));
            t.write("k1", [{ op: "meta", set: { memoryPresetId: "chat" } }]);
            const lease = await t.service.acquireSummaryWriter(ref("k1"), "hold-start");
            const terminal = t.nextTerminal("k1");
            handOff(t, "k1", { entries: 2 });
            expect(t.service.status(ref("k1"))?.state).toBe("queued");
            t.replace("hypaV3Presets", (data) => ({
                ...data,
                items: data.items.map((item: { id: string; settings: object }) =>
                    item.id === edited ? { ...item, settings: { ...item.settings, memoryTokensRatio: 0.3 } } : item,
                ),
            }));
            lease.release();
            const outcome = await Promise.race([
                terminal.then((event) => ({ kind: "terminal" as const, status: event.status })),
                t.provider.request(0).then((request) => ({ kind: "request" as const, request })),
            ]);
            if (edited === "chat") {
                expect(outcome).toMatchObject({
                    kind: "terminal",
                    status: { state: "skipped", reason: "staleInput", done: 0 },
                });
                expect(t.summaries("k1")).toEqual([]);
            } else {
                expect(outcome.kind).toBe("request");
                if (outcome.kind !== "request") throw new Error("The unrelated preset edit skipped this task");
                outcome.request.answer("The chat remembers its journey");
                expect((await terminal).status).toMatchObject({ state: "done", done: 1 });
                expect(t.summaries("k1")).toEqual(["The chat remembers its journey"]);
            }
        } finally {
            vi.useRealTimers();
        }
    },
);

describe("the start checks", () => {
    it.each([true, false])("memoryOff follows each chat when the owner's default is %s", async (ownerOn) => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const t = harness();
            t.updateOwner((owner) => ({ ...owner, supaMemory: ownerOn }));
            t.write("k1", [{ op: "meta", set: { memoryEnabled: false } }]);
            t.write("k2", [{ op: "meta", set: { memoryEnabled: true } }]);
            const skipped = t.nextTerminal("k1");
            handOff(t, "k1", { entries: 2 });
            const off = await Promise.race([
                skipped.then((event) => event.status),
                t.provider.request(0).then(() => ({ state: "unexpectedProviderRequest" })),
            ]);
            expect(off).toMatchObject({ state: "skipped", reason: "memoryOff" });
            expect(t.summaries("k1")).toEqual([]);
            const finished = t.nextTerminal("k2");
            handOff(t, "k2", { entries: 2 });
            const on = await Promise.race([
                t.provider.request(0).then((request) => ({ request })),
                finished.then((event) => ({ status: event.status })),
            ]);
            expect(on).toHaveProperty("request");
            if (!("request" in on)) throw new Error("The enabled chat skipped memory");
            on.request.answer("The enabled chat's summary");
            expect((await finished).status).toMatchObject({ state: "done", done: 1 });
            expect(t.summaries("k2")).toEqual(["The enabled chat's summary"]);
        } finally {
            vi.useRealTimers();
        }
    });

    for (const [name, reason, options, change] of [
        [
            "the owner's memory turned off",
            "memoryOff",
            {},
            (t: Harness) => t.updateOwner((o) => ({ ...o, supaMemory: false })),
        ],
        [
            "Structured Memory selected",
            "notHypaV3",
            {},
            (t: Harness) => t.write("k1", [{ op: "meta", set: { memoryMode: "structuredMemory" } }]),
        ],
        ["a Plugin `memory` slot", "pluginModel", { memoryModelId: "pluginmodel:::prov" }, () => {}],
        [
            "an applicable `request` trigger",
            "requestTrigger",
            {},
            (t: Harness) => t.updateOwner((o) => ({ ...o, triggerscript: [REQUEST_TRIGGER] })),
        ],
        [
            "a local summarization model",
            "localSummarization",
            {},
            (t: Harness) =>
                t.replace("hypaV3Presets", (d: any) => ({
                    ...d,
                    items: [{ ...d.items[0], settings: { ...d.items[0].settings, summarizationModel: "localModel" } }],
                })),
        ],
        [
            "a changed memory setting (the fingerprint)",
            "staleInput",
            {},
            (t: Harness) =>
                t.replace("hypaV3Presets", (d: any) => ({
                    ...d,
                    items: [{ ...d.items[0], settings: { ...d.items[0].settings, memoryTokensRatio: 0.3 } }],
                })),
        ],
        [
            "a changed chat binding",
            "bindingInvalid",
            {},
            (t: Harness) => t.write("k1", [{ op: "meta", set: { promptPresetId: "p2" } }]),
        ],
        [
            "a whole-chat replace before the start (no invalidation listener)",
            "staleInput",
            { invalidations: false },
            (t: Harness) => t.write("k1", [{ op: "replace", chat: t.chat("k1")! }]),
        ],
    ] as const) {
        it(`${name}: the task ends \`skipped\` (\`${reason}\`) without a request`, async () => {
            const t = harness(options);
            const terminal = t.nextTerminal("k1");
            handOff(t, "k1", { entries: 4 });
            change(t);
            const end = await terminal;
            expect(end.status).toEqual({
                taskId: end.status.taskId,
                state: "skipped",
                reason,
                done: 0,
                total: 0,
                terminalRevision: t.revision("k1"),
            });
            await turns();
            expect(t.provider.requests).toHaveLength(0);
            expect(t.summaries("k1")).toEqual([]);
            expect(t.states("k1")).toEqual(["queued", "running", "skipped"]);
        });
    }

    it("a chat deleted before the start (no invalidation listener): `skipped` (`chatGone`) with a null revision", async () => {
        const t = harness({ invalidations: false });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        deleteChatThroughTrash(t.store, "c", "k1");
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "chatGone", terminalRevision: null });
    });

    it("resumes after the surviving source of a preserved summary and still refuses a shorter input", async () => {
        const t = harness({ hypaSettings: { preserveOrphanedMemory: true } });
        const summaries = [
            { text: "Opening", chatMemos: [null, "m1"], isImportant: false },
            { text: "Edited", chatMemos: ["m2", "m3"], isImportant: true },
        ];
        t.write("k1", [{ op: "meta", set: { hypaV3Data: { summaries } } }]);
        t.write("k1", [{ op: "remove", ids: ["m3"] }]);

        // A queued input ending at m1 still predates the surviving source m2.
        const stale = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        expect((await stale).status).toMatchObject({ state: "skipped", reason: "staleInput" });
        expect(t.provider.requests).toHaveLength(0);

        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 6 });
        const request = await Promise.race([
            t.provider.request(0),
            terminal.then(({ status }) => {
                throw new Error(JSON.stringify(status));
            }),
        ]);
        expect(t.provider.asked(request)).toContain("Char line 4");
        expect(t.provider.asked(request)).not.toContain("Char line 2");
        request.answer("New summary");
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        expect(t.memory("k1")!.summaries).toEqual([
            ...summaries,
            expect.objectContaining({ text: "New summary", chatMemos: ["m4", "m5"] }),
        ]);
    });

    it.each([
        { preserveOrphanedMemory: true, useExperimentalImpl: false },
        { preserveOrphanedMemory: true, useExperimentalImpl: true },
        { preserveOrphanedMemory: false, useExperimentalImpl: false },
    ])(
        "resumes after the furthest source of a nonadjacent merge with a deleted boundary (preserved=$preserveOrphanedMemory, experimental=$useExperimentalImpl)",
        async (hypaSettings) => {
            const t = harness({ hypaSettings });
            const summaries = [
                { text: "Opening and third pair", chatMemos: [null, "m1", "m4", "m5"], isImportant: false },
                { text: "Middle pair", chatMemos: ["m2", "m3"], isImportant: true },
            ];
            t.write("k1", [{ op: "meta", set: { hypaV3Data: { summaries } } }]);
            t.write("k1", [{ op: "remove", ids: ["m3"] }]);

            const terminal = t.nextTerminal("k1");
            handOff(t, "k1");
            const request = await Promise.race([
                t.provider.request(0),
                terminal.then(({ status }) => {
                    throw new Error(JSON.stringify(status));
                }),
            ]);
            expect(t.provider.asked(request)).toContain("Char line 6");
            expect(t.provider.asked(request)).not.toContain("Char line 4");
            request.answer("New summary");
            expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
            expect(t.memory("k1")!.summaries).toEqual([
                ...summaries,
                expect.objectContaining({ text: "New summary", chatMemos: ["m6"] }),
            ]);
        },
    );

    it("stored coverage past the input's history: `skipped` (`staleInput`) after the preparation, with the stored summary kept", async () => {
        const t = harness();
        t.write("k1", [
            {
                op: "meta",
                set: {
                    hypaV3Data: {
                        summaries: [{ text: "Covers more", chatMemos: ["m1", "m2", "m3", "m4"], isImportant: false }],
                    },
                },
            },
        ]);
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 3 });
        const end = await terminal;
        expect(end.status).toMatchObject({
            state: "skipped",
            reason: "staleInput",
            done: 0,
            total: 0,
            terminalRevision: t.revision("k1"),
        });
        expect(t.provider.requests).toHaveLength(0);
        expect(t.summaries("k1")).toEqual(["Covers more"]);
    });

    it("an input of another epoch or source generation is not accepted by a hand-off", async () => {
        const t = harness();
        const input = t.input("k1", { entries: 2 });
        t.service.handOff({ ...input, epoch: "another-epoch" });
        t.service.handOff({ ...input, sourceGeneration: input.sourceGeneration + 1 });
        expect(t.service.status(ref("k1"))).toBeNull();
        expect(t.service.queuedCount()).toBe(0);
        expect(t.service.retainedBytes()).toBe(0);
    });
});

describe("a manual start", () => {
    it("reuses the chat's retained input while it is current, and after a changed setting discards it and waits for the next send (`pendingManual`), which a hand-off satisfies", async () => {
        const t = harness();
        const k1Done = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(0)).answer("Summary 1");
        await k1Done;
        expect(t.service.pendingManual(ref("k1"))).toBe(false);
        // The retained input is current: queued again under a new task id.
        const started = t.service.start(ref("k1"));
        expect(started).toMatchObject({ outcome: "queued", status: { state: "queued" } });
        expect(t.service.start(ref("k1"))).toEqual(started);
        const again = t.nextTerminal("k1");
        // The stored summary covers the input: nothing to summarize.
        expect((await again).status).toMatchObject({ state: "done", done: 0, total: 0 });
        expect(t.provider.requests).toHaveLength(1);
        // The ended task's work settles a turn later; the input is the chat's idle latest one then.
        await turns();

        t.replace("hypaV3Presets", (d: any) => ({
            ...d,
            items: [{ ...d.items[0], settings: { ...d.items[0].settings, memoryTokensRatio: 0.3 } }],
        }));
        expect(t.service.start(ref("k1"))).toEqual({ outcome: "pendingManual" });
        expect(t.service.pendingManual(ref("k1"))).toBe(true);
        expect(t.service.retainedBytes()).toBe(0);
        await turns();
        expect(t.provider.requests).toHaveLength(1);
        // A whole-chat replace discards the pending manual start.
        t.write("k1", [{ op: "replace", chat: t.chat("k1")! }]);
        expect(t.service.pendingManual(ref("k1"))).toBe(false);
        expect(t.service.start(ref("k1"))).toEqual({ outcome: "pendingManual" });
        handOff(t, "k1", { entries: 2 });
        expect(t.events.at(-1)!.status.state).toBe("queued");
        expect(t.service.pendingManual(ref("k1"))).toBe(false);
        expect(t.service.start(ref("k1"))).toMatchObject({ outcome: "queued" });
        expect(t.service.cancel(ref("k1"))).toBe(true);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "cancelled", reason: "cancelled" });
        expect(t.service.cancel(ref("k1"))).toBe(false);
    });

    it("refuses a gone chat and a full queue, and reports a running task", async () => {
        const t = harness({ limits: { maxPendingChats: 1 } });
        expect(t.service.start(ref("nope"))).toEqual({ outcome: "refused", reason: "chatGone" });
        handOff(t, "k1", { entries: 4 });
        await t.provider.request(0);
        expect(t.service.start(ref("k1"))).toMatchObject({
            outcome: "running",
            status: { state: "running", total: 2 },
        });
        const k2Done = t.nextTerminal("k2");
        handOff(t, "k2", { entries: 2 });
        (await t.provider.request(1)).answer("Summary 2");
        await k2Done;
        const lease = await t.service.acquireSummaryWriter(ref("k3"), "job-3");
        handOff(t, "k3", { entries: 2 });
        expect(t.service.start(ref("k2"))).toEqual({ outcome: "refused", reason: "queueFull" });
        lease.release();
    });
});

describe("late work and terminals", () => {
    it("a late completion after a cancel does not overwrite a newer task's status", async () => {
        const t = harness({ ignoreAbort: true });
        handOff(t, "k1", { entries: 2 });
        const first = await t.provider.request(0);
        const cancelled = t.nextTerminal("k1");
        expect(t.service.cancel(ref("k1"))).toBe(true);
        expect((await cancelled).status).toMatchObject({ state: "cancelled", reason: "cancelled" });
        expect(t.service.aliveCount()).toBe(1);
        const newer = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(1)).answer("Summary 1");
        const done = await newer;
        expect(done.status).toMatchObject({ state: "done", done: 1, total: 1 });
        const seen = t.events.length;
        // The cancelled task's provider answers now: its result is dropped, nothing is published.
        first.answer("Late summary");
        await turns();
        expect(t.service.aliveCount()).toBe(0);
        expect(t.events).toHaveLength(seen);
        expect(t.service.status(ref("k1"))).toEqual(done.status);
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
    });

    it("a warming failure keeps the summaries: the task ends `done` with `warmingFailed` and the redacted error", async () => {
        const t = harness({ embeddingFail: true });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(0)).answer("Summary 1");
        const end = await terminal;
        expect(end.status).toMatchObject({ state: "done", reason: "warmingFailed", done: 1, total: 1 });
        expect(end.status.state === "done" ? end.status.error : "").toContain("the embedding provider is down");
        expect(t.embeddings.bodies).toHaveLength(1);
        expect(t.summaries("k1")).toEqual(["Summary 1"]);
    });

    it("a failed first request ends `failed` with the redacted provider error, no commit, and the chat's revision", async () => {
        const t = harness();
        const revision = t.revision("k1");
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        (await t.provider.request(0)).fail(`denied for ${PROXY_KEY}`);
        const end = await terminal;
        expect(end.status).toMatchObject({ state: "failed", done: 0, total: 2, terminalRevision: revision });
        expect(end.status).not.toHaveProperty("lastCommittedRevision");
        const error = end.status.state === "failed" ? end.status.error! : "";
        expect(error).toContain("Summarization failed");
        expect(error).toContain("denied for");
        expect(error).not.toContain(PROXY_KEY);
        await turns();
        expect(t.provider.requests).toHaveLength(1);
        expect(t.summaries("k1")).toEqual([]);
    });

    it("a queued task cancelled before it starts carries the chat's revision", async () => {
        const t = harness();
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        handOff(t, "k1", { entries: 2 });
        const queued = t.events.at(-1)!;
        expect(t.service.cancel(ref("k1"))).toBe(true);
        expect(t.events.at(-1)!.status).toEqual({
            taskId: queued.status.taskId,
            state: "cancelled",
            reason: "cancelled",
            done: 0,
            total: 0,
            terminalRevision: t.revision("k1"),
        });
        expect(t.service.queuedCount()).toBe(0);
        lease.release();
        await turns();
        expect(t.provider.requests).toHaveLength(0);
    });

    it("the deadline fails the task once the clock passes it, closing its writes", async () => {
        const t = harness({ limits: { taskDeadlineMs: 60_000 } });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        const first = await t.provider.request(0);
        t.clock.now += 60_000;
        first.answer("Summary 1");
        const end = await terminal;
        expect(end.status).toMatchObject({
            state: "failed",
            reason: "deadline",
            done: 0,
            total: 2,
            terminalRevision: t.revision("k1"),
        });
        await turns();
        expect(t.summaries("k1")).toEqual([]);
        expect(t.provider.requests).toHaveLength(1);
    });

    it("a terminal status is reported for the retention time, then forgotten", async () => {
        const t = harness({ limits: { terminalRetentionMs: 600_000 } });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 2 });
        (await t.provider.request(0)).answer("Summary 1");
        await terminal;
        t.clock.now += 599_999;
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "done" });
        expect(t.service.snapshot()).toHaveLength(1);
        t.clock.now += 1;
        expect(t.service.status(ref("k1"))).toBeNull();
        expect(t.service.snapshot()).toEqual([]);
        // The chat's retained input outlives the status: a manual start reuses it.
        expect(t.service.start(ref("k1"))).toMatchObject({ outcome: "queued" });
    });
});

describe("re-entrant callers", () => {
    it("a listener that cancels on `queued` leaves the other listeners seeing `queued` before `cancelled`", async () => {
        const t = harness();
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        const seen: string[] = [];
        t.service.onStatus((event) => {
            if (event.status.state === "queued") {
                t.service.cancel(ref("k1"));
            }
        });
        t.service.onStatus((event) => seen.push(event.status.state));
        handOff(t, "k1", { entries: 2 });
        expect(seen).toEqual(["queued", "cancelled"]);
        expect(t.states("k1")).toEqual(["queued", "cancelled"]);
        expect(t.service.status(ref("k1"))).toMatchObject({ state: "cancelled" });
        lease.release();
    });

    it("a listener that restores and resets the epoch while maintenance ends the tasks: no old-epoch terminal follows", async () => {
        const t = harness();
        const file = path.join(t.dir, "snapshot.sqlite");
        await t.store.backupTo(file);
        const staged = await stageSnapshot(file, t.kinds);
        const lease1 = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        const lease2 = await t.service.acquireSummaryWriter(ref("k2"), "job-2");
        handOff(t, "k1", { entries: 2 });
        handOff(t, "k2", { entries: 2 });
        const oldEpoch = t.store.epoch();
        const seen: [string, string, string][] = [];
        let reset = false;
        t.service.onStatus((event) => {
            seen.push([event.chatRef.chatId, event.status.state, event.epoch === oldEpoch ? "old" : "new"]);
            if (!reset && event.status.state === "cancelled") {
                reset = true;
                t.store.replaceAll(staged.file, staged.report);
                t.service.resetEpoch();
            }
        });
        // A listener after the resetting one: the old epoch's event does not reach it.
        const later: string[] = [];
        t.service.onStatus((event) => later.push(`${event.chatRef.chatId}:${event.status.state}`));
        t.service.pause();
        expect(seen).toEqual([["k1", "cancelled", "old"]]);
        expect(later).toEqual([]);
        expect(t.service.snapshot()).toEqual([]);
        expect(t.service.queuedCount()).toBe(0);
        expect(t.service.retainedBytes()).toBe(0);
        lease1.release();
        lease2.release();
    });

    it("a hand-off made from an abort callback of a task the epoch reset ends is admitted to the new registry", async () => {
        const t = harness();
        handOff(t, "k1", { entries: 2 });
        const first = await t.provider.request(0);
        const admitted = t.input("k2", { entries: 2 });
        first.signal.addEventListener("abort", () => t.service.handOff(admitted), { once: true });
        t.service.resetEpoch();
        expect(t.service.queuedCount()).toBe(1);
        expect(t.service.snapshot().map((e) => [e.chatRef.chatId, e.status.state])).toEqual([["k2", "queued"]]);
        const terminal = t.nextTerminal("k2");
        (await t.provider.request(1)).answer("Summary 2");
        expect((await terminal).status).toMatchObject({ state: "done" });
        expect(t.summaries("k2")).toEqual(["Summary 2"]);
        await turns();
        expect(t.service.aliveCount()).toBe(0);
        // Only k2's idle latest input is retained; the ended task's input was freed when it settled.
        expect(t.service.retainedBytes()).toBe(sizeOf(admitted));
    });

    it("an abort callback of a task the writer lease ends never sees it running: a manual start made there queues the retained input", async () => {
        const t = harness();
        handOff(t, "k1", { entries: 2 });
        const first = await t.provider.request(0);
        let started: unknown;
        let seen: unknown;
        first.signal.addEventListener(
            "abort",
            () => {
                seen = t.service.status(ref("k1"));
                started = t.service.start(ref("k1"));
            },
            { once: true },
        );
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        expect(seen).toMatchObject({ state: "cancelled", reason: "writerLease" });
        expect(started).toMatchObject({ outcome: "queued" });
        const states = t.states("k1");
        // Running at the start and with the plan's total, the lease's terminal, then the queued input.
        expect(states.slice(0, 4)).toEqual(["queued", "running", "running", "cancelled"]);
        expect(states.length).toBeGreaterThan(4);
        expect(states.slice(4).every((state) => state === "queued")).toBe(true);
        lease.release();
        const terminal = t.nextTerminal("k1");
        (await t.provider.request(1)).answer("Summary 1");
        expect((await terminal).status).toMatchObject({ state: "done" });
    });

    it("a listener that removes and registers itself again during delivery is called once per event", async () => {
        const t = harness();
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "job-1");
        let calls = 0;
        const listen = () => {
            const off = t.service.onStatus(() => {
                calls++;
                if (calls < 4) {
                    off();
                    listen();
                }
            });
        };
        listen();
        handOff(t, "k1", { entries: 2 });
        expect(calls).toBe(1);
        lease.release();
    });
});
