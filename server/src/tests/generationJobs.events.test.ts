// @vitest-environment node
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import {
    GENERATION_KINDS,
    HIDDEN_HYDRATION_KINDS,
    NO_GENERATION_HOOKS,
    type GenerationEvent,
} from "../../../shared/jobs.ts";
import type { ChangeFeedEvent } from "../data/changeFeed.ts";
import { CommittedWriteError } from "../data/resourceStore.ts";
import { GENERATION_PROGRESS_INTERVAL_MS, type RunningJob } from "../jobs/generationJobs.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    withResolvers,
    kinds,
    m,
    ref,
    group,
    begin,
    aborted,
    checkpoint,
    cleanups,
    setup,
} from "./generationJobsHarness.ts";

// The generation job registry (`server/src/jobs/generationJobs.ts`) in process, with a fake runner:
// job chat checkpoints, record delivery to job sockets, generation progress on the live-update
// feed, the presentation stage, and the locks a job's writes and end publish.

describe("job chat checkpoints", () => {
    const query = "&hydration=patch&rows=streamed&proto=1";
    const chatEvents = (events: GenerationEvent[]) =>
        events.filter((event) => event.type === "chatPatch" || (event.type === "resource" && event.kind === "chats"));
    async function live() {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const s = setup();
        s.store.applyChanges({
            chats: [
                group(s.revision(), [{ op: "append", anchor: { end: true }, messages: [m("second", "", "char")] }]),
            ],
        });
        const started = withResolvers<RunningJob>();
        s.run(async (job) => {
            started.resolve(job);
            await aborted(job);
        });
        const created = s.jobs.create(
            {
                kind: "send",
                context: s.context(),
                clientId: "tab",
                hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
            },
            s.store.epoch(),
        );
        if (!created.ok) throw new Error(JSON.stringify(created));
        const job = await started.promise;
        const owner = await s.follow(job.id, "tab", query);
        await owner.fence();
        const write = (ops: ChatOp[]) => job.write(() => ({ chats: [group(s.revision(), ops)] }));
        const deliver = async () => {
            owner.events.length = owner.frames.length = 0;
            job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
            await owner.fence();
            const events = chatEvents(owner.events);
            expect(events).toHaveLength(1);
            const event = events[0];
            if (event.type !== "chatPatch") throw new Error("A checkpoint must be delivered as a chatPatch");
            expect(event.revision).toBe(s.revision());
            return event;
        };
        return { ...s, job, owner, write, deliver };
    }

    it("omits a delivered finished reply from later checkpoints, but carries its stored edits and a new begin", async () => {
        const h = await live();
        const text = "x".repeat(128 * 1024);
        h.write([begin("r", "g1"), checkpoint("r", "g1", 1, text, true)]);
        const final = await h.deliver();
        expect(final.messages).toEqual([{ after: "u", message: m("r", text, "char") }]);
        expect(final.streaming).toEqual([]);

        h.write([begin("second", "g2")]);
        h.job.emit({
            type: "accepted",
            jobId: h.job.id,
            messageId: "second",
            generationId: "g2",
            text: "",
            revision: h.revision(),
        });
        await h.owner.fence();
        const streamSecond = async (seq: number) => {
            const text = `second ${seq}`;
            h.job.emit({ type: "chunk", messageId: "second", generationId: "g2", seq, text });
            h.job.write(() => ({ chats: [group(h.revision(), [checkpoint("second", "g2", seq, text)])] }), {
                covers: [{ messageId: "second", generationId: "g2", seq, raw: true }],
            });
            const event = await h.deliver();
            const frame = h.owner.frames.find((frame) => JSON.parse(frame).type === "chatPatch")!;
            // The complete wire frame stays a few hundred bytes despite the finished 128 KiB row.
            expect(Buffer.byteLength(frame, "utf8")).toBeLessThan(1024);
            expect(event.messages).toEqual([{ after: "r", id: "second", streamed: { generationId: "g2", seq } }]);
            expect(event.streaming).toEqual([{ messageId: "second", generationId: "g2", seq }]);
        };
        await streamSecond(1);
        await streamSecond(2);

        h.write([{ op: "patchMessage", id: "r", set: { saying: "speaker-one" } }]);
        const edited = await h.deliver();
        expect(edited.messages).toEqual([
            { after: "u", message: { ...m("r", text, "char"), saying: "speaker-one" } },
            { after: "r", id: "second", streamed: { generationId: "g2", seq: 2 } },
        ]);
        await streamSecond(3);

        h.write([begin("r", "g3")]);
        const restarted = await h.deliver();
        expect(restarted.messages).toEqual([
            { after: "u", message: { ...m("r", text, "char"), saying: "speaker-one" } },
            { after: "r", id: "second", streamed: { generationId: "g2", seq: 3 } },
        ]);
        expect(restarted.streaming).toContainEqual({ messageId: "r", generationId: "g3", seq: 0 });
        h.write([checkpoint("r", "g3", 1, text, true)]);
        const finishedAgain = await h.deliver();
        expect(finishedAgain.messages).toEqual(restarted.messages);
        expect(finishedAgain.streaming).toEqual([{ messageId: "second", generationId: "g2", seq: 3 }]);
        await streamSecond(4);
    });

    it("keeps a finished unchanged row pending when its chat event had no open socket", async () => {
        const h = await live();
        h.write([begin("r", "g1"), checkpoint("r", "g1", 1, "first")]);
        const active = await h.deliver();
        expect(active.messages).toEqual([{ after: "u", message: m("r", "first", "char") }]);
        expect(active.streaming).toEqual([{ messageId: "r", generationId: "g1", seq: 0 }]);
        await h.owner.close();
        h.write([checkpoint("r", "g1", 2, "first", true), begin("second", "g2")]);
        // `accepted` attempts the chat delivery even without a socket; the stored first row is unchanged.
        h.job.emit({
            type: "accepted",
            jobId: h.job.id,
            messageId: "second",
            generationId: "g2",
            text: "",
            revision: h.revision(),
        });
        const returned = await h.follow(h.job.id, "tab", query);
        await returned.fence();
        expect(chatEvents(returned.events)).toEqual([
            expect.objectContaining({
                type: "chatPatch",
                baseRevision: active.revision,
                revision: h.revision(),
                messages: [
                    { after: "u", message: m("r", "first", "char") },
                    { after: "r", message: m("second", "", "char") },
                ],
                streaming: [{ messageId: "second", generationId: "g2", seq: 0 }],
            }),
        ]);
    });
});

describe("record delivery to job sockets", () => {
    async function live() {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const s = setup();
        const started = withResolvers<RunningJob>();
        s.run(async (job) => {
            started.resolve(job);
            await aborted(job);
        });
        s.create();
        return { ...s, job: await started.promise };
    }

    const records = { refs: [{ kind: "characters", id: "c" }], chats: [{ characterId: "c", id: "j" }] };
    const resources = (events: GenerationEvent[]) =>
        events.filter((event) => event.type === "resource" && (event.kind === "characters" || event.id === "j"));

    async function takeOver(h: Awaited<ReturnType<typeof live>>) {
        expect(h.jobs.handoff(h.job.id, { clientId: "tab", target: "worker" }, h.store.epoch()).ok).toBe(true);
        const takeover = h.jobs.takeover(h.job.id, { clientId: "worker" }, h.store.epoch());
        if (!takeover.ok) throw new Error(JSON.stringify(takeover));
        return h.follow(h.job.id, "worker", `&ticket=${takeover.body.ticket}`);
    }

    it("skips held refs and secondary chats per socket, preserves receipts, and replays them on reconnect", async () => {
        const h = await live();
        const creator = await h.follow(h.job.id);
        await creator.fence();
        creator.events.length = 0;
        const receipts = () => [
            { kind: "characters", id: "c", revision: h.store.get(kinds.get("characters")!, "c")!.revision },
            { kind: "chats", characterId: "c", id: "j", revision: h.store.chatRevision("c", "j")! },
        ];
        const initial = receipts();
        expect(h.job.emitRecords(records)).toEqual(initial);
        await creator.fence();
        expect(resources(creator.events)).toEqual([
            expect.objectContaining({ ...initial[0], data: expect.objectContaining({ name: "C" }) }),
            expect.objectContaining({ ...initial[1], data: expect.objectContaining({ name: "J" }), streaming: [] }),
        ]);

        creator.events.length = 0;
        expect(h.job.emitRecords(records)).toEqual(initial);
        await creator.fence();
        expect(resources(creator.events)).toEqual([]);

        const character = h.store.get(kinds.get("characters")!, "c")!;
        h.job.write(() => ({
            ops: [
                {
                    kind: kinds.get("characters")!,
                    id: "c",
                    baseRevision: character.revision,
                    data: { ...(character.data as object), name: "Changed C" },
                },
            ],
            chats: [group(h.store.chatRevision("c", "j"), [{ op: "meta", set: { name: "Changed J" } }], "j")],
        }));
        const changed = receipts();
        expect(changed[0].revision).not.toBe(initial[0].revision);
        expect(changed[1].revision).not.toBe(initial[1].revision);
        // Takeover reads the new records; the creator's socket still holds the old revisions.
        const worker = await takeOver(h);
        await worker.fence();
        const updated = [
            expect.objectContaining({ ...changed[0], data: expect.objectContaining({ name: "Changed C" }) }),
            expect.objectContaining({
                ...changed[1],
                data: expect.objectContaining({ name: "Changed J" }),
                streaming: [],
            }),
        ];
        expect(resources(worker.events)).toEqual(updated);
        worker.events.length = 0;
        expect(h.job.emitRecords(records)).toEqual(changed);
        await Promise.all([creator.fence(), worker.fence()]);
        expect(resources(creator.events)).toEqual(updated);
        expect(resources(worker.events)).toEqual([]);

        await creator.close();
        const reconnected = await h.follow(h.job.id);
        await reconnected.fence();
        expect(resources(reconnected.events)).toEqual(updated);
        reconnected.events.length = 0;
        expect(h.job.emitRecords(records)).toEqual(changed);
        await Promise.all([reconnected.fence(), worker.fence()]);
        expect(resources(reconnected.events)).toEqual([]);
        expect(resources(worker.events)).toEqual([]);
        await Promise.all([reconnected.close(), worker.close()]);
        expect(h.job.emitRecords(records)).toEqual(changed);
    });

    it("resends a secondary chat at the same revision only to sockets holding a different streaming list", async () => {
        const h = await live();
        // Persist an unfinished generation, as after a prior job ended without a final write.
        // Replaying its begin through the runner takes its lock without changing the stored chat.
        h.store.applyChanges({ chats: [group(h.store.chatRevision("c", "j"), [begin("x", "gJ")], "j")] });
        const receipt = { kind: "chats", characterId: "c", id: "j", revision: h.store.chatRevision("c", "j")! };
        const chats = { chats: records.chats };
        const creator = await h.follow(h.job.id);
        await creator.fence();
        expect(h.job.emitRecords(chats)).toEqual([receipt]);
        await creator.fence();
        expect(resources(creator.events)).toEqual([expect.objectContaining({ ...receipt, streaming: [] })]);
        creator.events.length = 0;

        h.job.write(() => ({ chats: [group(receipt.revision, [begin("x", "gJ")], "j")] }));
        expect(h.store.chatRevision("c", "j")).toBe(receipt.revision);
        const streaming = [{ messageId: "x", generationId: "gJ", seq: 0 }];
        const worker = await takeOver(h);
        await worker.fence();
        expect(resources(worker.events)).toEqual([expect.objectContaining({ ...receipt, streaming })]);
        worker.events.length = 0;

        expect(h.job.emitRecords(chats)).toEqual([receipt]);
        await Promise.all([creator.fence(), worker.fence()]);
        expect(resources(creator.events)).toEqual([expect.objectContaining({ ...receipt, streaming })]);
        expect(resources(worker.events)).toEqual([]);
        creator.events.length = 0;
        expect(h.job.emitRecords(chats)).toEqual([receipt]);
        await Promise.all([creator.fence(), worker.fence()]);
        expect(resources(creator.events)).toEqual([]);
        expect(resources(worker.events)).toEqual([]);
    });
});

describe("generation progress on the live-update feed", () => {
    type Progress = Extract<ChangeFeedEvent, { type: "generation" }>;
    const clock = () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(100);
    };
    function holdRunner(s: ReturnType<typeof setup>) {
        const started = withResolvers<RunningJob>();
        const finish = withResolvers<void>();
        const completed = s.run(async (job) => {
            started.resolve(job);
            await Promise.race([finish.promise, aborted(job)]);
        });
        cleanups.push(() => finish.resolve());
        return { started: started.promise, finish: finish.resolve, completed };
    }

    it("publishes only the newest output each second per job, keeps snapshots current and sends no output to job sockets", async () => {
        clock();
        expect(GENERATION_PROGRESS_INTERVAL_MS).toBe(1000);
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        const jobId = s.create();
        const job = await held.started;
        const owner = await s.follow(jobId);
        expect(s.jobs.handoff(jobId, { clientId: "tab", target: "worker" }, s.store.epoch()).ok).toBe(true);
        const takeover = s.jobs.takeover(jobId, { clientId: "worker" }, s.store.epoch());
        if (!takeover.ok) throw new Error(JSON.stringify(takeover));
        const worker = await s.follow(jobId, "worker", `&ticket=${takeover.body.ticket}`);
        const running = published[0];
        await vi.advanceTimersByTimeAsync(100);
        job.emit({ type: "output", tokens: 2, since: 200, at: 200 });
        await vi.advanceTimersByTimeAsync(300);
        const newest = { tokens: 7, since: 200, at: 500 };
        job.emit({ type: "output", ...newest });
        expect(s.jobs.generationSnapshot()).toEqual([
            { jobId, ...ref, kind: "send", clientId: "tab", startedAt: 100, at: 500, output: newest },
        ]);
        await vi.advanceTimersByTimeAsync(599);
        expect(published).toEqual([running]);
        await vi.advanceTimersByTimeAsync(1);
        expect(published).toEqual([running, { ...running, at: 1100, output: newest }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(published).toHaveLength(2);
        // A second job's admission must not reset the first job's publication window.
        const other = holdRunner(s);
        const admitted = s.jobs.create(
            {
                kind: "send",
                clientId: "tab",
                context: {
                    ...s.context(),
                    chatId: "j",
                    chatRevision: s.store.chatRevision("c", "j")!,
                },
            },
            s.store.epoch(),
        );
        if (!admitted.ok) throw new Error(JSON.stringify(admitted));
        const otherJob = await other.started;
        otherJob.emit({ type: "output", tokens: 1, since: 2100, at: 2100 });
        const immediate = { tokens: 11, since: 200, at: 2100 };
        job.emit({ type: "output", ...immediate });
        expect(published.at(-1)).toEqual({ ...running, at: 2100, output: immediate });
        expect(published.filter((event) => event.jobId === admitted.jobId)).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1000);
        expect(published.filter((event) => event.jobId === admitted.jobId)).toHaveLength(2);
        expect(published.at(-1)).toMatchObject({
            jobId: admitted.jobId,
            at: 3100,
            output: { tokens: 1, since: 2100, at: 2100 },
        });
        for (const socket of [owner, worker]) {
            await socket.fence();
            expect(socket.events.some((event) => (event as { type: string }).type === "output")).toBe(false);
        }
    });

    it("publishes stages and retries immediately with the newest output and cancels its pending publication", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        s.create("", "command");
        const job = await held.started;
        const running = published[0];
        await vi.advanceTimersByTimeAsync(100);
        job.emit({ type: "output", tokens: 2, since: 200, at: 200 });
        await vi.advanceTimersByTimeAsync(100);
        const output = { tokens: 5, since: 200, at: 300 };
        job.emit({ type: "output", ...output });
        job.emit({ type: "stage", stage: "finishing" });
        expect(published).toEqual([running, { ...running, at: 300, stage: "finishing", output }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(published).toHaveLength(2);
        job.emit({ type: "stage", stage: "generating" });
        const before = published.length;
        await vi.advanceTimersByTimeAsync(100);
        const next = { tokens: 8, since: 200, at: Date.now() };
        job.emit({ type: "output", ...next });
        job.emit({ type: "retry" });
        expect(published).toHaveLength(before + 1);
        expect(published.at(-1)).toMatchObject({ at: Date.now(), stage: "generating", output: next, retry: 1 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(published).toHaveLength(before + 1);
    });

    it("keeps the estimate on retry and immediately publishes its removal when the output is discarded", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        s.create();
        const job = await held.started;
        const running = published[0];
        const output = { tokens: 9, since: 100, at: 100 };
        job.emit({ type: "output", ...output });
        job.emit({ type: "retry" });
        job.emit({ type: "outputReset" });
        expect(published).toEqual([running, { ...running, retry: 1, output }, { ...running, retry: 1 }]);
        expect(s.jobs.generationSnapshot()[0]).not.toHaveProperty("output");
    });

    it("clears the previous reply's output when another reply is accepted", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        s.create();
        const job = await held.started;
        job.emit({ type: "output", tokens: 9, since: 100, at: 100 });
        expect(s.jobs.generationSnapshot()[0].output).toEqual({ tokens: 9, since: 100, at: 100 });
        job.write(() => ({ chats: [group(s.revision(), [begin("r", "g1")])] }));
        job.emit({
            type: "accepted",
            jobId: job.id,
            messageId: "r",
            generationId: "g1",
            revision: s.revision(),
            text: "",
        });
        expect(s.jobs.generationSnapshot()[0]).not.toHaveProperty("output");
        await vi.advanceTimersByTimeAsync(1000);
        expect(published.at(-1)).not.toHaveProperty("output");
    });

    it("clears output when preparing the next reply even without another accepted event", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        s.create();
        const job = await held.started;
        job.emit({ type: "stage", stage: "generating" });
        job.emit({ type: "output", tokens: 9, since: 100, at: 100 });
        expect(s.jobs.generationSnapshot()[0].output).toEqual({ tokens: 9, since: 100, at: 100 });
        await vi.advanceTimersByTimeAsync(100);
        job.emit({ type: "stage", stage: "preparing" });
        expect(published.at(-1)).toMatchObject({ state: "running", stage: "preparing", at: 200 });
        expect(published.at(-1)).not.toHaveProperty("output");
        expect(s.jobs.generationSnapshot()[0]).not.toHaveProperty("output");
        const before = [...published];
        await vi.advanceTimersByTimeAsync(1000);
        expect(published).toEqual(before);
    });

    it("drops pending and late output after the terminal without throwing or publishing running again", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        const jobId = s.create();
        const job = await held.started;
        job.emit({ type: "output", tokens: 9, since: 100, at: 100 });
        job.emit({ type: "done", revision: s.revision() });
        const ended = { type: "generation", state: "ended", epoch: s.store.epoch(), jobId, ...ref };
        expect(published).toEqual([expect.objectContaining({ state: "running" }), ended]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(() => job.emit({ type: "output", tokens: 12, since: 100, at: 1100 })).not.toThrow();
        await vi.advanceTimersByTimeAsync(1000);
        expect(published).toEqual([expect.objectContaining({ state: "running" }), ended]);
        expect(s.jobs.generationSnapshot()).toEqual([]);
        held.finish();
        await held.completed;
    });

    it("publishes every admitted kind before its runner starts and removes it from the snapshot when it ends", async () => {
        clock();
        let now = 1_000;
        const published: Progress[] = [];
        const s = setup({ now: () => now, publishGeneration: (event) => published.push(event) });
        const epoch = s.store.epoch();
        for (const kind of GENERATION_KINDS) {
            published.length = 0;
            let atRunnerStart: Progress[] | undefined;
            const started = withResolvers<RunningJob>();
            const finish = withResolvers<void>();
            const completed = s.run(async (job) => {
                atRunnerStart = structuredClone(published);
                started.resolve(job);
                await Promise.race([finish.promise, aborted(job)]);
            });
            const body =
                kind === "command"
                    ? {
                          kind,
                          context: s.context("private input"),
                          clientId: "tab",
                          command: { type: "button" as const, data: "private command" },
                      }
                    : { kind, context: s.context("private input"), clientId: "tab" };
            const result = s.jobs.create(body, epoch);
            if (kind === "group") {
                expect(result).toEqual({
                    ok: false,
                    status: 400,
                    body: { error: 'kind "group" is no longer accepted' },
                });
                expect(published).toEqual([]);
                expect(s.jobs.generationSnapshot()).toEqual([]);
                continue;
            }
            cleanups.push(() => finish.resolve());
            if (!result.ok) throw new Error(JSON.stringify(result));
            const entry = { jobId: result.jobId, ...ref, kind, clientId: "tab", startedAt: now, at: now };
            const running = { type: "generation", epoch, state: "running", ...entry };
            expect(atRunnerStart).toBeUndefined();
            expect(published, kind).toEqual([running]);
            // A refused admission has no progress of its own.
            expect(s.jobs.create(body, epoch)).toMatchObject({ ok: false, body: { error: "chatBusy" } });
            expect(published).toEqual([running]);
            const job = await started.promise;
            expect(atRunnerStart).toEqual([running]);
            now += 10;
            expect(s.jobs.generationSnapshot()).toEqual([{ ...entry, at: now }]);
            job.emit({ type: "done", revision: s.revision(), result: { text: "private result" } });
            expect(published).toEqual([
                running,
                { type: "generation", epoch, state: "ended", jobId: result.jobId, ...ref },
            ]);
            expect(s.jobs.status(result.jobId, "tab")?.state).toBe("ended");
            expect(s.jobs.generationSnapshot()).toEqual([]);
            finish.resolve();
            await completed;
        }
    });

    it("publishes changed stages and every retry with the creating client", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        const jobId = s.create("private input", "command");
        const job = await held.started;
        const epoch = s.store.epoch();
        expect(s.jobs.handoff(jobId, { clientId: "tab", target: "worker" }, epoch).ok).toBe(true);
        const takeover = s.jobs.takeover(jobId, { clientId: "worker" }, epoch);
        if (!takeover.ok) throw new Error(JSON.stringify(takeover));
        const worker = await s.follow(jobId, "worker", `&ticket=${takeover.body.ticket}`);
        await worker.fence();
        expect(s.jobs.current("c", "k", "tab")).toMatchObject({ owned: true, handedOff: true });
        expect(s.jobs.current("c", "k", "worker")).toMatchObject({ owned: false });

        vi.setSystemTime(110);
        job.emit({ type: "stage", stage: "generating" });
        job.emit({ type: "stage", stage: "generating" });
        vi.setSystemTime(120);
        job.emit({ type: "retry" });
        job.emit({ type: "stage", stage: "generating" });
        vi.setSystemTime(130);
        job.emit({ type: "retry" });
        vi.setSystemTime(140);
        job.emit({ type: "stage", stage: "finishing" });
        job.emit({ type: "stage", stage: "finishing" });
        vi.setSystemTime(180);
        job.emit({ type: "retry" });

        const entry = { jobId, ...ref, kind: "command", clientId: "tab", startedAt: 100, at: 100 };
        const running = { type: "generation", epoch, state: "running", ...entry };
        expect(published).toEqual([
            running,
            { ...running, at: 110, stage: "generating" },
            { ...running, at: 120, stage: "generating", retry: 1 },
            { ...running, at: 130, stage: "generating", retry: 2 },
            { ...running, at: 140, stage: "finishing" },
            { ...running, at: 180, stage: "finishing", retry: 1 },
        ]);
        vi.setSystemTime(190);
        expect(s.jobs.generationSnapshot()).toEqual([{ ...entry, at: 190, stage: "finishing", retry: 1 }]);
    });

    it("omits a running job of an earlier epoch from snapshots and publishes neither its progress nor its end", async () => {
        clock();
        const published: Progress[] = [];
        const s = setup({ publishGeneration: (event) => published.push(event) });
        const held = holdRunner(s);
        const jobId = s.create("", "command");
        const job = await held.started;
        const epoch = s.store.epoch();
        const snapshot = path.join(s.dir, "snapshot.sqlite");
        await s.store.backupTo(snapshot);
        await installSnapshot(s.store, snapshot, kinds);
        expect(s.store.epoch()).not.toBe(epoch);
        expect(s.jobs.status(jobId, "tab")).toMatchObject({ state: "running", epoch });
        expect(s.jobs.generationSnapshot()).toEqual([]);
        published.length = 0;
        job.emit({ type: "stage", stage: "generating" });
        job.emit({ type: "retry" });
        job.emit({ type: "output", tokens: 3, since: 100, at: 100 });
        await vi.advanceTimersByTimeAsync(1000);
        job.emit({ type: "done", revision: s.revision() });
        expect(s.jobs.status(jobId, "tab")?.state).toBe("ended");
        expect(published).toEqual([]);
        expect(s.jobs.generationSnapshot()).toEqual([]);
        held.finish();
        await held.completed;
    });

    it("logs publication failures while the job keeps running and preserves its terminal", async () => {
        clock();
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const publishGeneration = vi.fn(() => {
            throw new Error("publisher failed");
        });
        const s = setup({ publishGeneration });
        const held = holdRunner(s);
        try {
            const jobId = s.create("", "command");
            const job = await held.started;
            job.emit({ type: "stage", stage: "generating" });
            job.emit({ type: "retry" });
            // The throttled output publication fails on its timer, as the immediate ones do.
            job.emit({ type: "output", tokens: 3, since: 100, at: 100 });
            await vi.advanceTimersByTimeAsync(1000);
            expect(s.jobs.status(jobId, "tab")).toEqual({
                jobId,
                ...ref,
                kind: "command",
                epoch: s.store.epoch(),
                state: "running",
            });
            const terminal = {
                type: "done" as const,
                revision: s.revision(),
                result: { text: "private result" },
            };
            job.emit(terminal);
            held.finish();
            await held.completed;
            expect(s.jobs.status(jobId, "tab")).toEqual({
                jobId,
                ...ref,
                kind: "command",
                epoch: s.store.epoch(),
                state: "ended",
                terminal: { ...terminal, epoch: s.store.epoch() },
            });
            expect(publishGeneration).toHaveBeenCalledTimes(5);
            const failures = log.mock.calls.filter(([line]) =>
                String(line).includes(`[Generation] progressPublish job=${jobId}`),
            );
            expect(failures).toHaveLength(5);
        } finally {
            log.mockRestore();
        }
    });
});

describe("the presentation stage", () => {
    it("counts retries for every participant, including before a stage, and resets only after a changed stage", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const { store, jobs, create, run, follow } = setup();
        const started = withResolvers<RunningJob>();
        run(async (job) => {
            started.resolve(job);
            await aborted(job);
        });
        const jobId = create();
        const job = await started.promise;
        const creator = await follow(jobId);
        expect(jobs.handoff(jobId, { clientId: "tab", target: "worker" }, store.epoch()).ok).toBe(true);
        const takeover = jobs.takeover(jobId, { clientId: "worker" }, store.epoch());
        if (!takeover.ok) throw new Error(JSON.stringify(takeover));
        const worker = await follow(jobId, "worker", `&ticket=${takeover.body.ticket}`);
        await creator.fence();
        expect(creator.events.filter((event) => event.type === "handoff").at(-1)).toMatchObject({ owner: "other" });

        job.emit({ type: "retry" });
        job.emit({ type: "retry" });
        job.emit({ type: "stage", stage: "generating" });
        job.emit({ type: "retry" });
        job.emit({ type: "stage", stage: "generating" });
        job.emit({ type: "retry" });
        job.emit({ type: "stage", stage: "finishing" });
        job.emit({ type: "stage", stage: "finishing" });
        job.emit({ type: "retry" });
        const epoch = store.epoch();
        for (const participant of [creator, worker]) {
            await participant.fence();
            expect(participant.events.filter((event) => event.type === "stage" || event.type === "retry")).toEqual([
                { type: "retry", epoch, retry: 1 },
                { type: "retry", epoch, retry: 2 },
                { type: "stage", epoch, stage: "generating" },
                { type: "retry", epoch, retry: null },
                { type: "retry", epoch, retry: 1 },
                { type: "retry", epoch, retry: 2 },
                { type: "stage", epoch, stage: "finishing" },
                { type: "retry", epoch, retry: null },
                { type: "retry", epoch, retry: 1 },
            ]);
        }
    });

    it("replays the current retry count after the stage on attach and omits it when absent, reset, or ended", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const { store, create, run, follow, revision } = setup();
        const started = withResolvers<RunningJob>();
        const finish = withResolvers<void>();
        const completed = run(async (job) => {
            started.resolve(job);
            await Promise.race([finish.promise, aborted(job)]);
        });
        cleanups.push(() => finish.resolve());
        const jobId = create();
        const job = await started.promise;
        const epoch = store.epoch();
        const snapshot = async () => {
            const socket = await follow(jobId);
            await socket.fence();
            return socket.events.filter((event) => event.type === "stage" || event.type === "retry");
        };
        job.emit({ type: "stage", stage: "generating" });
        expect(await snapshot()).toEqual([{ type: "stage", epoch, stage: "generating" }]);

        job.emit({ type: "retry" });
        job.emit({ type: "retry" });
        expect(await snapshot()).toEqual([
            { type: "stage", epoch, stage: "generating" },
            { type: "retry", epoch, retry: 2 },
        ]);

        job.emit({ type: "stage", stage: "finishing" });
        expect(await snapshot()).toEqual([{ type: "stage", epoch, stage: "finishing" }]);
        job.emit({ type: "retry" });
        job.emit({ type: "done", revision: revision() });
        finish.resolve();
        await completed;
        expect(await snapshot()).toEqual([]);
    });

    it("sends a repeated stage once and sends each changed stage to the owner", async () => {
        const { store, create, run, follow } = setup();
        let ready!: (job: RunningJob) => void;
        const started = new Promise<RunningJob>((resolve) => {
            ready = resolve;
        });
        run(async (job) => {
            ready(job);
            await aborted(job);
        });
        const jobId = create();
        const job = await started;
        const owner = await follow(jobId);
        for (const stage of ["preparing", "preparing", "memory", "memory", "generating", "finishing"] as const) {
            job.emit({ type: "stage", stage });
        }
        await owner.fence();
        expect(owner.events.filter((event) => event.type === "stage")).toEqual([
            { type: "stage", epoch: store.epoch(), stage: "preparing" },
            { type: "stage", epoch: store.epoch(), stage: "memory" },
            { type: "stage", epoch: store.epoch(), stage: "generating" },
            { type: "stage", epoch: store.epoch(), stage: "finishing" },
        ]);
    });

    it("replays the current stage on a late attach after the preset and before the current reply", async () => {
        const { store, create, run, follow, revision, bound } = setup();
        let ready!: () => void;
        const started = new Promise<void>((resolve) => {
            ready = resolve;
        });
        run(async (job) => {
            job.emit({ type: "stage", stage: "preparing" });
            job.emit({ type: "preset", presetId: bound.presetId });
            job.emit({ type: "stage", stage: "memory" });
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1")])] }));
            job.emit({
                type: "accepted",
                jobId: job.id,
                messageId: "r",
                generationId: "g1",
                revision: revision(),
                text: "",
            });
            job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "one two", seq: 1 });
            job.emit({ type: "stage", stage: "generating" });
            ready();
            await aborted(job);
        });
        const jobId = create();
        await started;
        const owner = await follow(jobId);
        await owner.fence();
        const snapshot = owner.events.filter(
            (event) => event.type === "preset" || event.type === "stage" || event.type === "accepted",
        );
        expect(snapshot.map((event) => event.type)).toEqual(["preset", "stage", "accepted"]);
        expect(snapshot[0]).toEqual({ type: "preset", epoch: store.epoch(), presetId: bound.presetId });
        expect(snapshot[1]).toEqual({ type: "stage", epoch: store.epoch(), stage: "generating" });
        expect(snapshot[2]).toMatchObject({ type: "accepted", messageId: "r", text: "one two", seq: 1 });
    });

    it("omits the stage from the snapshot when the job ended before its owner attached", async () => {
        const { store, create, run, follow, revision, bound } = setup();
        const outcome = run(async (job) => {
            job.emit({ type: "preset", presetId: bound.presetId });
            job.emit({ type: "stage", stage: "finishing" });
            job.emit({ type: "done", revision: revision() });
        });
        const jobId = create();
        await outcome;
        const owner = await follow(jobId);
        await owner.fence();
        expect(owner.events.filter((event) => event.type === "stage")).toEqual([]);
        expect(owner.events.at(-1)).toEqual({ type: "done", epoch: store.epoch(), revision: revision() });
    });
});

// The change feed carries the generation locks. A job's write publishes, with its change, every lock
// of each chat it touched (`chatStreaming` from the committed hook: a `begin`'s new owner, a
// checkpoint's watermark, a final write's release), and the job's end publishes the chats it locked
// once more with no refs (`publishStreaming`), so a release reaches every tab without a write.
describe("the locks a job's writes and end publish", () => {
    const locks = (event: ChangeFeedEvent | undefined) => {
        if (event?.type !== "change") throw new Error("expected a committed change");
        return event.streaming;
    };
    const chatK = (streaming: { messageId: string; generationId: string; seq: number }[]) => ({
        characterId: "c",
        id: "k",
        streaming,
    });

    it("lists the new owner on `begin`, the watermark on a checkpoint, the release on the final write, and the empty list again at the job's end", async () => {
        const { jobs, create, run, ended, revision, events } = setup({ feed: true });
        const outcome = run(async (job) => {
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1")])] }));
            expect(events.at(-1)).toMatchObject({ changes: { chats: [{ characterId: "c", id: "k" }] } });
            expect(locks(events.at(-1))).toEqual([chatK([{ messageId: "r", generationId: "g1", seq: 0 }])]);
            // The listed `seq` is the write's `covers` claim (the newest stream chunk the stored text
            // includes), as the job's own chat events list it; a write without a claim is 0.
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 1, "one")])] }), {
                covers: [{ messageId: "r", generationId: "g1", seq: 3 }],
            });
            expect(locks(events.at(-1))).toEqual([chatK([{ messageId: "r", generationId: "g1", seq: 3 }])]);
            // A duplicate checkpoint changes nothing stored (the claim stays) but still announces the locks.
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 1, "one")])] }));
            expect(locks(events.at(-1))).toEqual([chatK([{ messageId: "r", generationId: "g1", seq: 3 }])]);
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 4, "one two", true)])] }));
            // The final write's own frame already carries the release.
            expect(events.at(-1)).toMatchObject({ changes: { chats: [{ characterId: "c", id: "k" }] } });
            expect(locks(events.at(-1))).toEqual([chatK([])]);
            const published = events.length;
            job.emit({ type: "done", revision: revision(), messageId: "r" });
            return published;
        });
        const jobId = create();
        const published = await outcome;
        await ended(jobId);
        // The end publishes the chat's (empty) list again, with no refs.
        const end = events.slice(published).filter((event) => event.type === "change" && event.streaming);
        expect(end).toEqual([
            {
                type: "change",
                epoch: expect.any(String),
                changes: { resources: [], chats: [], chatOrders: [] },
                streaming: [chatK([])],
            },
        ]);
    });

    it("a replayed `begin` of a generation the job released takes no lock again", async () => {
        const { create, run, ended, revision, owner, events } = setup({ feed: true });
        const outcome = run(async (job) => {
            job.write(() => ({
                chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one", true)])],
            }));
            expect(owner("r")).toBeNull();
            // The store treats the replay as a no-op; the job's released generation stays released.
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1")])] }));
            expect(owner("r")).toBeNull();
            expect(locks(events.at(-1))).toEqual([chatK([])]);
            // A new generation on the same message locks it as before.
            job.write(() => ({ chats: [group(revision(), [begin("r", "g2")])] }));
            expect(owner("r")).toBe("g2");
            job.emit({ type: "done", revision: revision(), messageId: "r" });
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(owner("r")).toBeNull();
    });

    it("a handoff lists only the generation that owns the message now, each chat lists its own locks, and an abort without a final write releases every locked chat at the end", async () => {
        const { jobs, store, create, run, ended, revision, owner, events } = setup({ feed: true });
        const outcome = run(async (job) => {
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one")])] }));
            job.write(() => ({
                chats: [group(revision(), [checkpoint("r", "g1", 2, "one two", true), begin("r", "g2")])],
            }));
            expect(owner("r")).toBe("g2");
            // g1's final applied and released g1; the begin of g2 in the same write keeps r locked by g2,
            // whose stored text holds no chunk of g2 yet.
            expect(locks(events.at(-1))).toEqual([chatK([{ messageId: "r", generationId: "g2", seq: 0 }])]);
            // A write touching another chat lists that chat's locks only.
            job.write(() => ({ chats: [group(store.chatRevision("c", "j"), [begin("x", "gJ")], "j")] }));
            expect(locks(events.at(-1))).toEqual([
                { characterId: "c", id: "j", streaming: [{ messageId: "x", generationId: "gJ", seq: 0 }] },
            ]);
            await aborted(job);
        });
        const jobId = create();
        expect(jobs.abort(jobId, "tab")).toBe(true);
        await outcome;
        await ended(jobId);
        expect(owner("r")).toBeNull();
        // No final write: the end's frame releases both chats the job locked, in the order it locked them.
        expect(locks(events.at(-1))).toEqual([chatK([]), { characterId: "c", id: "j", streaming: [] }]);
        expect(events.at(-1)).toMatchObject({ changes: { resources: [], chats: [], chatOrders: [] } });
    });

    it("a `committed` that throws surfaces as `CommittedWriteError`: the committed write and its owner stand, nothing is restored or retried, and the job's later writes and end still publish", async () => {
        const failing = { current: false };
        const { create, run, ended, revision, owner, text, events } = setup({ feed: true, failCommitted: failing });
        const outcome = run(async (job) => {
            failing.current = true;
            const before = events.length;
            expect(() =>
                job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one")])] })),
            ).toThrow(CommittedWriteError);
            // The write committed and was published (without lists); the lock it took is kept.
            expect(text("r")).toBe("one");
            expect(owner("r")).toBe("g1");
            expect(events).toHaveLength(before + 1);
            expect(events.at(-1)).toMatchObject({ changes: { chats: [{ characterId: "c", id: "k" }] } });
            expect(events.at(-1)).not.toHaveProperty("streaming");
            failing.current = false;
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 2, "one two")])] }), {
                covers: [{ messageId: "r", generationId: "g1", seq: 2 }],
            });
            expect(locks(events.at(-1))).toEqual([chatK([{ messageId: "r", generationId: "g1", seq: 2 }])]);
            job.emit({ type: "done", revision: revision(), messageId: "r" });
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(owner("r")).toBeNull();
        expect(locks(events.at(-1))).toEqual([chatK([])]);
    });
});

describe("write-only auxiliary hydration", () => {
    it("omits secrets records from generation hydration while still delivering readable resources", async () => {
        const s = setup();
        const kind = kinds.get("secrets")!;
        const row = s.store.get(kind, "main")!;
        s.store.put(kind, "main", { ...(row.data as object), NAIApiKey: "hydration-SENTINEL-ABCD" }, row.revision);
        const started = withResolvers<RunningJob>();
        s.run(async (job) => {
            started.resolve(job);
            await aborted(job);
        });
        const created = s.jobs.create(
            { kind: "send", context: s.context(), clientId: "tab", hooks: NO_GENERATION_HOOKS },
            s.store.epoch(),
        );
        if (!created.ok) throw new Error(JSON.stringify(created));
        const job = await started.promise;
        const owner = await s.follow(job.id, "tab");
        await owner.fence();
        owner.events.length = 0;
        // An explicit attempt may be refused; either way it must emit no credential record.
        try {
            job.emitRecords({ refs: [{ kind: "secrets", id: "main" }] });
        } catch {
            // Hidden hydration is allowed to fail closed.
        }
        job.emitRecords({ refs: [{ kind: "ui", id: "main" }] });
        await owner.fence();
        expect(owner.events.filter((event) => event.type === "resource").map((event) => event.kind)).toEqual(["ui"]);
        expect(JSON.stringify(owner.events)).not.toContain("hydration-SENTINEL");
        expect(HIDDEN_HYDRATION_KINDS).toContain("secrets");
    });
});
