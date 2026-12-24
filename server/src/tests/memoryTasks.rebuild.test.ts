// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
    MEMORY_SECTION_BUDGETS,
    coveredMessages,
    memoryChapterMark,
    type MemoryFact,
} from "../../../shared/structuredMemory.ts";
import { REBUILD_INLINE_COMPACT_CHARS } from "../prompt/memory/structured/compact.ts";
import { commitWindow, createStructuredWriter, flushPendingPatches } from "../prompt/memory/structured/writer.ts";
import { createMemoryTaskHost } from "../prompt/memory/memoryTaskHost.ts";
import { writerGreeting } from "../prompt/memory/structured/window.ts";
import { readRecordSet, rebuildPlan } from "../prompt/memory/structured/rebuild.ts";
import { adoptedEvents } from "../prompt/memory/structured/adopt.ts";
import { reconcileEvents, reconcileMessageChanges } from "../prompt/memory/structured/reconcile.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { HypaProcesser } from "../prompt/embeddings.ts";
import { createMemoryTasks, type MemoryTaskEvent } from "../prompt/memory/memoryTasks.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    GREETING,
    TERMINAL,
    deferred,
    cleanups,
    type Harness,
    bindMemoryConnection,
    type WriterCall,
    structuredHarness,
    writerInput,
    event,
    contents,
    arriveOrEnd,
    analysis,
    runRecord,
    eventRecord,
    beginAnalysis,
    beginPagePatch,
    pageRecords,
    nextPatch,
    finishRecording,
    recordOnly,
    beginStagedRun,
} from "./memoryTasksHarness.ts";

// Structured Memory rebuilds and backfills, including greeting windows, staged swaps, and adoption holds.

describe("structured memory tasks", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    it.each(["rebuild", "fresh", "backfill"] as const)(
        "defers changed section embeddings in %s writer windows while still warming recorded events",
        async (trigger) => {
            // Use the service's real host and commit path, with the historical window trigger supplied to the writer.
            const t: Harness = structuredHarness({
                structuredWriter: (arg) =>
                    createStructuredWriter(t.store, { now: () => t.clock.now })({ ...arg, trigger }),
            });
            const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
            harbor.reshaped = true;
            harbor.sections[0].heading = "overview";
            const { terminal, patchRequest } = await beginPagePatch(t, [harbor]);
            patchRequest.answer(
                JSON.stringify({
                    patches: [{ pageId: "harbor", heading: "overview", op: "upsert", body: "Intermediate gate state" }],
                }),
            );
            await finishRecording(t, terminal);
            expect(pageRecords(t)[0].sections[0].body).toBe("Intermediate gate state");
            expect(runRecord(t)).toMatchObject({ trigger, result: "recorded" });
            expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(["Cara promises to return."]);
        },
    );

    it("embeds final section text after a pending rebuild patch flush commits", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
        });
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [harbor] });
        await recordOnly(t, {
            ...analysis(),
            pageCandidates: [{ targetId: "harbor", reason: "Gate opens", confidence: 1 }],
        });
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(["Cara promises to return."]);
        const scope = t.jobScope("k1");
        const input = writerInput(t);
        const signal = new AbortController().signal;
        const { host, tokenizer } = createMemoryTaskHost({ scope, input, deps: t.hostDeps, signal, fence: () => {} });
        const index = t.provider.requests.length;
        const finished = flushPendingPatches(
            t.store,
            {
                scope,
                input,
                host,
                tokenizer,
                tokenPolicy: input.tokenPolicy,
                signal,
                trigger: "rebuild",
                commit: (baseRevision, changes) => ({
                    outcome: "committed",
                    revision: t.store.memory.write("c", "k1", { epoch: input.epoch, baseRevision }, changes),
                }),
            },
            { now: () => t.clock.now },
        );
        const request = await Promise.race([
            t.provider.request(index),
            finished.then((result) => {
                throw new Error(`Patch did not run: ${JSON.stringify(result)}`);
            }),
        ]);
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(["Cara promises to return."]);
        request.answer(
            JSON.stringify({
                patches: [{ pageId: "harbor", heading: "overview", op: "upsert", body: "Final gate state" }],
            }),
        );
        expect(await finished).toMatchObject({ outcome: "flushed" });
        expect(pageRecords(t)[0].sections[0].body).toBe("Final gate state");
        expect(eventRecord(t).pendingPatch).toBeUndefined();
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([
            "Cara promises to return.",
            "Harbor: overview\nFinal gate state",
        ]);
    });

    it.each([
        ["rebuild", "remaps"],
        ["fresh", "removes"],
        ["backfill", "keeps"],
    ] as const)("a completed %s swap %s the chat's chapters", async (mode, effect) => {
        const t = structuredHarness();
        const old = {
            ...memoryRecords(["opening"]).events[0],
            sources: t
                .chat("k1")!
                .message.slice(0, 2)
                .map((message, index) => ({ messageId: message.chatId!, index, hash: messageSourceHash(message) })),
        };
        const chapter = {
            id: "arrival",
            title: "Arrival",
            synopsis: old.summary,
            events: [{ id: old.id, mark: memoryChapterMark(old.title, old.summary, old.storyTime.date) }],
        };
        for (const chatId of ["k1", "k2"]) {
            writeMemory(t.store, "c", chatId, { events: [old] });
            t.store.memory.chapters.add("c", chatId, t.store.epoch(), chapter);
        }
        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(beginStagedRun(t, mode, [["m1", "m2"]])).outcome).toBe("queued");
        const request = await nextPatch(t, 0, terminal);
        expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [chapter] });
        const startedAt = t.clock.now;
        const answer = JSON.stringify(analysis());
        t.clock.now += 25;
        request.answer(answer);
        await finishRecording(t, terminal);
        expect((await terminal).status).toMatchObject({ reason: "rebuilt" });
        const run = runRecord(t);
        expect(run).toMatchObject({
            trigger: mode,
            startedAt,
            durationMs: 25,
            outputTokens: answer.length,
            usage: {
                stages: [
                    {
                        stage: "analysis",
                        calls: 1,
                        durationMs: 25,
                        inputTokens: run.inputTokens,
                        outputTokens: answer.length,
                    },
                ],
            },
        });
        expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({
            chapters:
                effect === "removes"
                    ? []
                    : [
                          {
                              ...chapter,
                              events:
                                  effect === "remaps"
                                      ? [{ ...chapter.events[0], id: eventRecord(t).id }]
                                      : chapter.events,
                          },
                      ],
        });
        expect(t.store.memory.chapters.list("c", "k2")).toMatchObject({ chapters: [chapter] });
    });

    it("runs and swaps a greeting-only backfill historically without changing current pages or threads", async () => {
        const t = structuredHarness();
        const messages = t.chat("k1")!.message;
        const greeting = writerGreeting({ firstMessage: GREETING }, t.chat("k1"))!;
        const old = event(
            "old",
            messages.slice(0, 6).map((message, index) => ({
                messageId: message.chatId!,
                index,
                hash: messageSourceHash(message),
            })),
        );
        const records = memoryRecords(["place"]);
        const scene = {
            ...memoryRecords(["scene"]).pages[0],
            type: "scene" as const,
            contextMode: "always" as const,
            participants: [],
        };
        writeMemory(t.store, "c", "k1", { events: [old], pages: [...records.pages, scene], threads: records.threads });
        const savedOld = eventRecord(t);
        const before = t.store.readChatSource("c", "k1");
        const plan = rebuildPlan({
            messages,
            events: [savedOld],
            mode: "backfill",
            turns: 1,
            screening: { refusal: [], format: [] },
            greeting,
        });
        expect(plan).toEqual([{ ids: [], greeting: greeting.source }]);
        const input = { ...beginStagedRun(t, "backfill", plan), confirmedBefore: "" };
        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const request = await nextPatch(t, 0, terminal);
        expect(t.provider.asked(request)).toContain(`Messages to record:\n[greeting] Cara:\n[s1] ${GREETING}`);
        expect(t.provider.asked(request)).not.toContain("[m:m1]");
        request.answer(
            JSON.stringify({
                ...analysis({
                    openThreads: { add: [{ title: "Historical thread", who: [] }], close: ["place"], transitions: [] },
                }),
                scene: { place: "Old scene", time: "Yesterday", state: "Past", participants: [] },
                pageCandidates: [{ targetId: "place", reason: "Old fact", confidence: 1 }],
            }),
        );
        await finishRecording(t, terminal);
        expect((await terminal).status).toMatchObject({ reason: "rebuilt" });
        expect(t.provider.requests).toHaveLength(1);
        expect(contents(t).events).toHaveLength(2);
        expect(t.store.memory.readRecord("c", "k1", "events", "old")!.data).toEqual(savedOld);
        expect(eventRecord(t)).toMatchObject({
            greeting: greeting.source,
            sources: [],
            status: "active",
            openThreads: { add: [], close: [], transitions: [] },
        });
        expect(pageRecords(t)).toEqual([...records.pages, scene]);
        expect(t.store.memory.readRecord("c", "k1", "threads", "place")!.data).toEqual(records.threads[0]);
        expect(contents(t).threads).toHaveLength(1);
        expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        expect(t.store.readChatSource("c", "k1")).toEqual(before);
    });

    it("refuses a greeting-only backfill edited during analysis without advancing its cursor", async () => {
        const t = structuredHarness();
        const greeting = writerGreeting({ firstMessage: GREETING }, t.chat("k1"))!;
        const before = contents(t);
        const input = {
            ...beginStagedRun(t, "backfill", [{ ids: [], greeting: greeting.source }]),
            confirmedBefore: "",
        };
        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const request = await nextPatch(t, 0, terminal);
        t.updateOwner((owner) => ({ ...owner, firstMessage: "Changed during analysis" }));
        request.answer(JSON.stringify(analysis()));
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "windowChanged", done: 0, total: 1 });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(1);
        expect(contents(t)).toEqual(before);
        expect(t.store.memory.rebuild.staged.readContents("c", "k1")!.events).toEqual([]);
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 0, total: 1, reason: "windowChanged" });
    });

    it("resumes the stored greeting after restart and refuses a changed greeting before another model call", async () => {
        for (const changed of [false, true]) {
            const storedText = "Alternate greeting saved at the start";
            const t = structuredHarness({
                owner: { firstMessage: "Unused main greeting", alternateGreetings: [storedText] },
            });
            t.write("k1", [{ op: "meta", set: { fmIndex: 0 } }]);
            const greeting = writerGreeting(
                { firstMessage: "Unused main greeting", alternateGreetings: [storedText] },
                t.chat("k1"),
            )!;
            const plan = [{ ids: [], greeting: greeting.source }];
            const input = { ...beginStagedRun(t, "backfill", plan), confirmedBefore: "" };
            const failed = t.nextTerminal("k1");
            expect(t.service.rebuild(input).outcome).toBe("queued");
            (await nextPatch(t, 0, failed)).fail("Writer unavailable");
            expect((await failed).status).toMatchObject({ state: "failed", done: 0, total: 1 });
            t.service.beginShutdown();
            await t.service.drain();
            if (changed) t.updateOwner((owner) => ({ ...owner, alternateGreetings: ["Changed after shutdown"] }));
            const restarted = createMemoryTasks({
                store: t.store,
                kinds: t.kinds,
                gate: t.gate,
                hostDeps: t.hostDeps,
                now: () => t.clock.now,
            });
            cleanups.push(async () => {
                restarted.beginShutdown();
                t.provider.abortAll();
                await restarted.drain();
            });
            const terminal = deferred<MemoryTaskEvent>();
            restarted.onStatus((entry) => {
                if (TERMINAL.has(entry.status.state)) terminal.resolve(entry);
            });
            expect(restarted.rebuild({ ...writerInput(t, ""), rebuild: true }).outcome).toBe("queued");
            if (changed) {
                const stopped = await Promise.race([
                    terminal.promise,
                    t.provider.request(1).then(() => {
                        throw new Error("Changed greeting reached the model");
                    }),
                ]);
                expect(stopped.status).toMatchObject({ state: "skipped", reason: "windowChanged", done: 0, total: 1 });
                expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 0, reason: "windowChanged" });
                expect(t.store.memory.rebuild.plan("c", "k1")).toEqual(plan);
                expect(contents(t).events).toEqual([]);
                expect(t.provider.requests).toHaveLength(1);
            } else {
                const request = await nextPatch(t, 1, terminal.promise);
                expect(t.provider.asked(request)).toContain(`[greeting] Cara:\n[s1] ${storedText}`);
                request.answer(JSON.stringify(analysis()));
                expect((await terminal.promise).status).toMatchObject({
                    state: "done",
                    reason: "rebuilt",
                    done: 1,
                    total: 1,
                });
                expect(eventRecord(t)).toMatchObject({ sources: [], greeting: greeting.source });
                expect(runRecord(t).greeting).toEqual(greeting.source);
                expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
                expect(t.provider.requests).toHaveLength(2);
            }
            await restarted.drain();
        }
    });

    it("records the first solo greeting with expanded names and keeps its unexpanded source on the event and run", async () => {
        const storedText = "{{char}} welcomes {{user}} to the harbor.";
        const t = structuredHarness({
            owner: { firstMessage: "Unused main greeting", alternateGreetings: [storedText] },
        });
        t.write("k1", [{ op: "meta", set: { fmIndex: 0 } }]);
        const { request, terminal } = await beginAnalysis(t);
        const prompt = t.provider.asked(request);
        expect(prompt).toContain(
            "Messages to record:\n[greeting] Cara:\n[s1] Cara welcomes Uma to the harbor.\n\n[m:m1]",
        );
        request.answer(
            JSON.stringify(analysis({ keyLines: [{ speaker: "Cara", text: "Cara welcomes Uma to the harbor." }] })),
        );
        await finishRecording(t, terminal);
        const greeting = {
            fmIndex: 0,
            hash: `v3:${createHash("sha256")
                .update(JSON.stringify(["greeting", storedText]))
                .digest("hex")}`,
        };
        expect(eventRecord(t).greeting).toEqual(greeting);
        expect(eventRecord(t).keyLines).toEqual([{ speaker: "Cara", text: "Cara welcomes Uma to the harbor." }]);
        expect(runRecord(t).greeting).toEqual(greeting);
        expect(runRecord(t).receipt?.unverified).toEqual([]);
    });

    it("commits a greeting-only window without writing a chat receipt and keeps the run receipt", () => {
        const t = structuredHarness();
        const greeting = writerGreeting({ firstMessage: GREETING }, t.chat("k1"))!;
        const run = {
            ...memoryRecords(["greeting"]).runs[0],
            window: [],
            greeting: greeting.source,
            receipt: {
                state: "recorded" as const,
                runId: "greeting",
                pages: [],
                refused: [],
                unverified: [],
                warnings: [],
            },
        };
        const before = t.store.readChatSource("c", "k1");
        const writeReceipt = vi.fn();
        const result = commitWindow(t.store, {
            charactersKind: t.kinds.get("characters")!,
            input: writerInput(t, "m1"),
            window: { sources: [], messages: [], greeting },
            ceiling: { id: "m1", inclusive: false },
            baseRevision: contents(t).revision,
            changes: { events: [{ ...event("greeting", []), greeting: greeting.source }], runs: [run] },
            writeReceipt,
        });
        expect(result.outcome).toBe("committed");
        expect(eventRecord(t)).toMatchObject({ id: "greeting", sources: [], greeting: greeting.source });
        expect(runRecord(t).receipt).toEqual(run.receipt);
        expect(writeReceipt).not.toHaveBeenCalled();
        expect(t.store.readChatSource("c", "k1")).toEqual(before);
    });

    it("refuses a greeting commit after its index or prose changes but accepts markup-only changes", async () => {
        for (const change of ["index", "prose", "markup"] as const) {
            const t = structuredHarness({ owner: { firstMessage: "Welcome", alternateGreetings: ["Welcome"] } });
            const { request, terminal } = await beginAnalysis(t);
            if (change === "index") t.write("k1", [{ op: "meta", set: { fmIndex: 0 } }]);
            else
                t.updateOwner((owner) => ({
                    ...owner,
                    firstMessage: change === "prose" ? "Goodbye" : '<p class="new">Welcome</p>',
                }));
            request.answer(JSON.stringify(analysis()));
            const ended = await terminal;
            await t.service.drain();
            expect(ended.status, change).toMatchObject(
                change === "markup"
                    ? { state: "done", done: 1 }
                    : { state: "skipped", done: 0, reason: "windowChanged" },
            );
            expect(contents(t).events, change).toHaveLength(change === "markup" ? 1 : 0);
        }
    });

    it.each(["automatic", "record now", "rebuild"] as const)(
        "uses the named connection and records its model for %s recording",
        async (mode) => {
            // A distinct model id in the slot makes the persisted run's model observable too.
            const t = structuredHarness({ memoryModelId: "gpt-4o" });
            bindMemoryConnection(t);
            const terminal = t.nextTerminal("k1");
            if (mode === "rebuild")
                expect(t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]])).outcome).toBe("queued");
            else if (mode === "record now")
                expect(t.service.record(writerInput(t, "m3"), { through: "m2" }).outcome).toBe("queued");
            else t.service.handOff(writerInput(t, "m3"));
            const request = await nextPatch(t, 0, terminal);
            expect(request.body.model).toBe("chat-memory-model");
            const memory = mode === "rebuild" ? t.store.memory.rebuild.staged : t.store.memory;
            const pending = memory
                .readContents("c", "k1")!
                .runs.map(({ id }) => memory.readRecord("c", "k1", "runs", id)!.data);
            expect(pending).toEqual([expect.objectContaining({ result: "pending", model: "reverse_proxy" })]);
            request.answer(JSON.stringify(analysis()));
            expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
            await t.service.drain();
            expect(runRecord(t)).toMatchObject({ result: "recorded", model: "reverse_proxy" });
            expect(t.provider.requests).toHaveLength(1);
        },
    );

    const recordedWindow = (id: string, call: WriterCall) => ({
        events: [event(id, call.window.sources)],
        runs: [
            {
                id,
                window: call.window.sources,
                model: "test-writer",
                inputTokens: 0,
                outputTokens: 0,
                durationMs: 0,
                result: "recorded" as const,
            },
        ],
    });

    it.each([false, true])(
        "stops before another Structured window when the stored algorithm changes (rebuild=%s)",
        async (rebuild) => {
            let calls = 0;
            let saved: ReturnType<typeof readRecordSet>;
            const t = structuredHarness({
                structuredWriter: async (call) => {
                    calls++;
                    const memory = rebuild ? t.store.memory.rebuild.staged : t.store.memory;
                    const result = call.commit(memory.readContents("c", "k1")!.revision, recordedWindow("first", call));
                    expect(result.outcome).toBe("committed");
                    t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
                    saved = readRecordSet(memory, "c", "k1");
                    return { outcome: "recorded" };
                },
            });
            const terminal = t.nextTerminal("k1");
            if (rebuild)
                t.service.rebuild(
                    beginStagedRun(t, "rebuild", [
                        ["m1", "m2"],
                        ["m3", "m4"],
                    ]),
                );
            else t.service.handOff(writerInput(t, "m5"));
            expect((await terminal).status).toMatchObject({
                state: "skipped",
                reason: "notStructuredMemory",
                done: 1,
            });
            await t.service.drain();
            expect(calls).toBe(1);
            expect(readRecordSet(rebuild ? t.store.memory.rebuild.staged : t.store.memory, "c", "k1")).toEqual(saved!);
            if (rebuild) expect(contents(t).events).toEqual([]);
        },
    );

    it.each([false, true])(
        "refuses a returning Structured commit after the chat changes mode (rebuild=%s)",
        async (rebuild) => {
            const arrived = deferred<WriterCall>();
            const release = deferred();
            const t = structuredHarness({
                structuredWriter: async (call) => {
                    arrived.resolve(call);
                    await release.promise;
                    const memory = rebuild ? t.store.memory.rebuild.staged : t.store.memory;
                    call.commit(memory.readContents("c", "k1")!.revision, recordedWindow("late", call));
                    return { outcome: "recorded" };
                },
            });
            t.write("k1", [{ op: "meta", set: { memoryMode: "structuredMemory" } }]);
            const terminal = t.nextTerminal("k1");
            if (rebuild) t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]]));
            else t.service.handOff(writerInput(t, "m3"));
            await arriveOrEnd(arrived, terminal);
            t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
            const live = readRecordSet(t.store.memory, "c", "k1");
            const staged = rebuild ? readRecordSet(t.store.memory.rebuild.staged, "c", "k1") : null;
            release.resolve();
            expect((await terminal).status).toMatchObject({ state: "skipped", reason: "notStructuredMemory", done: 0 });
            await t.service.drain();
            expect(readRecordSet(t.store.memory, "c", "k1")).toEqual(live);
            if (rebuild) expect(readRecordSet(t.store.memory.rebuild.staged, "c", "k1")).toEqual(staged);
        },
    );

    it("keeps a finished rebuild staged when the chat changes mode before the swap", async () => {
        const t = structuredHarness({
            structuredWriter: async (call) => {
                const staged = t.store.memory.rebuild.staged;
                expect(
                    call.commit(staged.readContents("c", "k1")!.revision, recordedWindow("staged", call)).outcome,
                ).toBe("committed");
                t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
                return { outcome: "recorded" };
            },
        });
        const live = readRecordSet(t.store.memory, "c", "k1");
        const terminal = t.nextTerminal("k1");
        t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]]));
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "notStructuredMemory", done: 1 });
        expect(readRecordSet(t.store.memory, "c", "k1")).toEqual(live);
        expect(t.store.memory.rebuild.staged.readContents("c", "k1")!.events.map(({ id }) => id)).toEqual(["staged"]);
    });

    it.each(["during analysis", "before the flush", "during the flush", "before the swap"] as const)(
        "pauses a rebuild and preserves live records when memory is turned off %s",
        async (when) => {
            const t = structuredHarness({
                hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
            });
            const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
            harbor.reshaped = true;
            harbor.sections[0].heading = "overview";
            writeMemory(t.store, "c", "k1", { pages: [harbor] });
            const live = readRecordSet(t.store.memory, "c", "k1");
            const done = when === "during analysis" ? 0 : 1;
            const disable = () => t.write("k1", [{ op: "meta", set: { memoryEnabled: false } }]);
            const body = "The rebuilt gate is open";
            if (when === "before the flush") {
                t.service.onStatus(({ status }) => {
                    if (status.state === "running" && status.done === 1) disable();
                });
            }
            if (when === "before the swap") {
                const addText = HypaProcesser.prototype.addText;
                const warm = vi.spyOn(HypaProcesser.prototype, "addText").mockImplementation(async function (
                    this: HypaProcesser,
                    texts,
                ) {
                    if (texts.includes(`Harbor: overview\n${body}`)) disable();
                    return addText.call(this, texts);
                });
                onTestFinished(() => warm.mockRestore());
            }
            const terminal = t.nextTerminal("k1");
            expect(t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]])).outcome).toBe("queued");
            const request = await nextPatch(t, 0, terminal);
            if (when === "during analysis") disable();
            request.answer(
                JSON.stringify({
                    ...analysis(),
                    pageCandidates:
                        when === "during analysis"
                            ? []
                            : [{ targetId: harbor.id, reason: "Gate opens", confidence: 1 }],
                }),
            );
            if (when === "during the flush" || when === "before the swap") {
                const flush = await nextPatch(t, 1, terminal);
                if (when === "during the flush") disable();
                flush.answer(
                    JSON.stringify({
                        patches: [{ pageId: harbor.id, heading: "overview", op: "upsert", body }],
                    }),
                );
            }

            const ended = await Promise.race([
                terminal,
                t.provider.request(when === "during analysis" || when === "before the flush" ? 1 : 2).then(() => {
                    throw new Error("Unexpected model request after memory was turned off");
                }),
            ]);
            expect(ended.status).toMatchObject({ state: "skipped", reason: "memoryOff", done, total: 1 });
            await t.service.drain();
            expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ reason: "memoryOff", done, total: 1 });
            expect(readRecordSet(t.store.memory, "c", "k1")).toEqual(live);
            const staged = t.store.memory.rebuild.staged;
            expect(staged.readContents("c", "k1")!.events).toHaveLength(done);
            expect(staged.readRecord("c", "k1", "pages", harbor.id)?.data?.sections[0].body).toBe(
                when === "before the swap" ? body : harbor.sections[0].body,
            );
        },
    );

    it("uses the chat highlight override before the preset and suppresses rule highlights in rebuilds and backfills", async () => {
        for (const row of [
            { preset: "all", override: undefined, mode: undefined, highlighted: true },
            { preset: "all", override: "none", mode: undefined, highlighted: false },
            { preset: "none", override: "all", mode: undefined, highlighted: true },
            { preset: "all", override: "all", mode: "rebuild", highlighted: false },
            { preset: "all", override: "all", mode: "backfill", highlighted: false },
        ] as const) {
            const t = structuredHarness({
                hypaSettings: { structured: { cadence: "everyTurn", highlightMode: row.preset } },
            });
            if (row.override)
                t.store.applyChanges({
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k1",
                            baseRevision: t.store.chatRevision("c", "k1"),
                            ops: [{ op: "meta", set: { structuredMemoryHighlight: row.override } }],
                        },
                    ],
                });
            const input = row.mode ? beginStagedRun(t, row.mode, [["m1", "m2"]]) : writerInput(t, "m3");
            await recordOnly(
                t,
                { ...analysis(), scene: { place: "Harbor", time: "Dawn", state: "Arriving", participants: [] } },
                input,
            );
            const entries = pageRecords(t).flatMap(({ history }) => history);
            expect(entries.length).toBeGreaterThan(0);
            expect(
                entries.map(({ highlighted }) => highlighted),
                JSON.stringify(row),
            ).toEqual(entries.map(() => row.highlighted));
            expect(
                runRecord(t)
                    .receipt!.pages.flatMap(({ sections }) => sections)
                    .every(({ highlighted }) => !!highlighted === row.highlighted),
            ).toBe(true);
        }
    });

    const adoptReplies = (t: Harness, chatMemos = ["m2", "m4", "m6"]) => {
        const data = { summaries: [{ text: "The journey so far.", chatMemos, isImportant: false }] };
        t.write("k1", [{ op: "meta", set: { hypaV3Data: data } }]);
        writeMemory(t.store, "c", "k1", {
            events: adoptedEvents({
                data,
                messages: t.chat("k1")!.message,
                hashOf: messageSourceHash,
                newId: () => "adopted",
            }),
        });
        return t.store.memory.readRecord("c", "k1", "events", "adopted")!.data;
    };

    it.each([true, false])(
        "backfills an adopted chat with omitUserMessages=%s, covering its leftover users",
        async (omitUserMessages) => {
            const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn", omitUserMessages } } });
            const adopted = adoptReplies(t);
            const messages = t.chat("k1")!.message;
            const plan = rebuildPlan({
                messages,
                events: [adopted],
                mode: "backfill",
                turns: 1,
                screening: { refusal: [], format: [] },
                omitUserMessages,
            });
            expect(plan).toEqual([["m1"], ["m3"], ["m5"]]);
            const input = beginStagedRun(t, "backfill", plan);
            const terminal = t.nextTerminal("k1");
            expect(t.service.rebuild(input).outcome).toBe("queued");
            if (!omitUserMessages) {
                for (const [index, id] of ["m1", "m3", "m5"].entries()) {
                    const request = await nextPatch(t, index, terminal);
                    expect(t.provider.asked(request)).toContain(`[m:${id}]`);
                    expect(t.provider.asked(request)).toContain(messages.find(({ chatId }) => chatId === id)!.data);
                    request.answer(JSON.stringify(analysis({ summary: `Recorded ${id}.` })));
                }
            }
            const ended = await Promise.race([
                terminal,
                t.provider.request(omitUserMessages ? 0 : 3).then(() => {
                    throw new Error("Unexpected model call for adopted users");
                }),
            ]);
            await t.service.drain();
            expect(ended.status).toMatchObject({ state: "done", reason: "rebuilt", done: 3, total: 3 });
            expect(t.provider.requests).toHaveLength(omitUserMessages ? 0 : 3);
            const records = readRecordSet(t.store.memory, "c", "k1")!.events;
            expect(coveredMessages(reconcileEvents(records, messages))).toEqual({
                messages: new Set(["m1", "m2", "m3", "m4", "m5", "m6"]),
                greeting: false,
            });
            expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
            const savedAdoption = records.find(({ id }) => id === "adopted")!;
            if (omitUserMessages) {
                expect(records).toHaveLength(1);
                expect(savedAdoption).toEqual({
                    ...adopted,
                    sources: messages.slice(0, 6).map((message, index) => ({
                        messageId: message.chatId!,
                        index,
                        hash: messageSourceHash(message),
                    })),
                });
                expect(contents(t).runs).toEqual([]);
            } else {
                expect(savedAdoption).toEqual(adopted);
                expect(
                    records
                        .filter(({ id }) => id !== "adopted")
                        .map(({ sources }) => sources.map(({ messageId }) => messageId)),
                ).toEqual([["m1"], ["m3"], ["m5"]]);
                expect(contents(t).runs).toHaveLength(3);
            }
        },
    );

    it("swaps staged replies with folds only when the preset switch is on at the swap", async () => {
        for (const omitAtSwap of [true, false]) {
            const t = structuredHarness({
                hypaSettings: { structured: { cadence: "everyTurn", omitUserMessages: true } },
            });
            const adopted = adoptReplies(t, ["m2", "m4"]);
            const messages = t.chat("k1")!.message;
            const plan = rebuildPlan({
                messages,
                events: [adopted],
                mode: "backfill",
                turns: 1,
                screening: { refusal: [], format: [] },
                omitUserMessages: true,
            });
            expect(plan).toEqual([["m1"], ["m3"], ["m5", "m6"]]);
            const input = beginStagedRun(t, "backfill", plan);
            const before = contents(t).revision;
            const terminal = t.nextTerminal("k1");
            expect(t.service.rebuild(input).outcome).toBe("queued");
            const request = await nextPatch(t, 0, terminal);
            expect(t.provider.asked(request)).toContain("[m:m6]");
            expect(t.provider.asked(request)).not.toContain("User line");
            expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 2, total: 3 });
            expect(t.store.memory.readRecord("c", "k1", "events", "adopted")!.data).toEqual(adopted);
            expect(contents(t).revision).toBe(before);
            t.replace("hypaV3Presets", (data) => ({
                ...data,
                items: data.items.map((item: any) => ({
                    ...item,
                    settings: {
                        ...item.settings,
                        structured: { ...item.settings.structured, omitUserMessages: omitAtSwap },
                    },
                })),
            }));
            request.answer(JSON.stringify(analysis()));
            const ended = await Promise.race([
                terminal,
                t.provider.request(1).then(() => {
                    throw new Error("Unexpected model call for leftover users");
                }),
            ]);
            await t.service.drain();
            expect(ended.status).toMatchObject({ state: "done", reason: "rebuilt", done: 3, total: 3 });
            expect(t.provider.requests).toHaveLength(1);
            const records = readRecordSet(t.store.memory, "c", "k1")!.events;
            expect(records).toHaveLength(2);
            expect(records.find(({ id }) => id === "adopted")).toEqual(
                omitAtSwap
                    ? {
                          ...adopted,
                          sources: messages.slice(0, 4).map((message, index) => ({
                              messageId: message.chatId!,
                              index,
                              hash: messageSourceHash(message),
                          })),
                      }
                    : adopted,
            );
            expect(records.find(({ id }) => id !== "adopted")?.sources.map(({ messageId }) => messageId)).toEqual([
                "m5",
                "m6",
            ]);
            expect(coveredMessages(reconcileEvents(records, messages))).toEqual({
                messages: new Set(omitAtSwap ? ["m1", "m2", "m3", "m4", "m5", "m6"] : ["m2", "m4", "m5", "m6"]),
                greeting: false,
            });
            expect(Number(contents(t).revision.split(":").at(-1))).toBe(Number(before.split(":").at(-1)) + 1);
            expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        }
    });

    it("advances a reply-less rebuild window without a model call when users are omitted", async () => {
        const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn", omitUserMessages: true } } });
        const input = beginStagedRun(t, "backfill", [["m1"], ["m3", "m4"]]);
        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const request = await nextPatch(t, 0, terminal);
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 1, total: 2 });
        expect(t.provider.asked(request)).toContain("[m:m4]");
        expect(t.provider.asked(request)).not.toContain("User line");
        request.answer(JSON.stringify(analysis()));
        const ended = await Promise.race([
            terminal,
            t.provider.request(1).then(() => {
                throw new Error("Unexpected model call for the reply-less window");
            }),
        ]);
        expect(ended.status).toMatchObject({ state: "done", done: 2, total: 2, reason: "rebuilt" });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(1);
        expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m3", "m4"]);
        expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
    });

    it("rechecks screening after the plan when each rebuild or backfill window reaches the writer", async () => {
        for (const mode of ["rebuild", "backfill"] as const) {
            const t = structuredHarness({
                hypaSettings: {
                    structured: { cadence: "everyTurn", screening: { refusal: ["cannot help"], format: [] } },
                },
            });
            const old = event("already-recorded", [
                { messageId: "m4", index: 3, hash: messageSourceHash(t.chat("k1")!.message[3]) },
            ]);
            writeMemory(t.store, "c", "k1", { events: [old] });
            const original = eventRecord(t);
            const input = beginStagedRun(t, mode, [
                ["m1", "m2"],
                ["m3", "m4"],
            ]);
            const terminal = t.nextTerminal("k1");
            expect(t.service.rebuild(input).outcome).toBe("queued");
            const first = await nextPatch(t, 0, terminal);
            t.write("k1", [{ op: "setText", id: "m4", text: "I CANNOT HELP with that" }]);
            first.answer(JSON.stringify(analysis({ summary: "First event" })));
            const second = await nextPatch(t, 1, terminal);
            expect(t.provider.asked(second)).toContain("[m:m3]");
            expect(t.provider.asked(second)).not.toContain("[m:m4]");
            expect(t.provider.asked(second)).not.toContain("I CANNOT HELP with that");
            second.answer(JSON.stringify(analysis({ summary: "Another event" })));
            expect((await terminal).status).toMatchObject({ state: "done", done: 2, total: 2, reason: "rebuilt" });
            await t.service.drain();
            expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m3"]);
            expect(t.store.memory.readRecord("c", "k1", "events", "already-recorded")!.data).toEqual(original);
        }
    });

    it("chains a rebuild with whole-run progress and resumes failed staging after a service restart without recording finished windows again", async () => {
        const t = structuredHarness({ limits: { maxWriterWindows: 1, taskDeadlineMs: 100 } });
        writeMemory(t.store, "c", "k1", { ...memoryRecords(["live"]), adoptionDeclined: true });
        const before = contents(t);
        const chatBefore = t.store.readChatSource("c", "k1");
        const input = beginStagedRun(t);
        const failed = t.nextEvent(({ status }) => status.state === "failed");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const first = await nextPatch(t, 0, failed);
        t.clock.now += 50;
        first.answer(JSON.stringify(analysis({ summary: "First window" })));
        (await nextPatch(t, 1, failed)).fail("Writer unavailable");
        expect((await failed).status).toMatchObject({ state: "failed", done: 1, total: 3 });
        expect(
            t.events.some(
                ({ status }) =>
                    status.state === "done" &&
                    status.reason === "rebuildContinues" &&
                    status.done === 1 &&
                    status.total === 3,
            ),
        ).toBe(true);
        expect(contents(t)).toEqual(before);
        expect(t.store.readChatSource("c", "k1")).toEqual(chatBefore);
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 1, total: 3, resumable: true });
        t.service.beginShutdown();
        await t.service.drain();
        const restarted = createMemoryTasks({
            store: t.store,
            kinds: t.kinds,
            gate: t.gate,
            hostDeps: t.hostDeps,
            now: () => t.clock.now,
            limits: { maxWriterWindows: 1 },
        });
        cleanups.push(async () => {
            restarted.beginShutdown();
            t.provider.abortAll();
            await restarted.drain();
        });
        const finished = deferred<MemoryTaskEvent>();
        restarted.onStatus((entry) => {
            if (entry.status.state === "done" && entry.status.reason === "rebuilt") finished.resolve(entry);
        });
        expect(restarted.rebuild({ ...writerInput(t), rebuild: true }).outcome).toBe("queued");
        const second = await nextPatch(t, 2, finished.promise);
        expect(t.provider.asked(second)).toContain("[m:m3]");
        expect(t.provider.asked(second)).not.toContain("[m:m1]");
        second.answer(JSON.stringify(analysis({ summary: "Second window" })));
        (await nextPatch(t, 3, finished.promise)).answer(JSON.stringify(analysis({ summary: "Third window" })));
        expect((await finished.promise).status).toMatchObject({ state: "done", reason: "rebuilt", done: 3, total: 3 });
        await restarted.drain();
        expect(
            contents(t).events.map(({ id }) => t.store.memory.readRecord("c", "k1", "events", id)!.data.summary),
        ).toEqual(["Saved 한글 😀", "First window", "Second window", "Third window"]);
        const swapped = contents(t).revision;
        expect(Number(swapped.split(":").at(-1))).toBe(Number(before.revision.split(":").at(-1)) + 1);
        expect(contents(t).adoptionDeclined).toBe(true);
        expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        expect(t.store.readChatSource("c", "k1")).toEqual(chatBefore);
        expect(t.provider.requests).toHaveLength(4);
    });

    it.each(["backfill", "rebuild"] as const)(
        "keeps a seeded page in trash after a confirmed delete during %s",
        async (mode) => {
            const t = structuredHarness();
            t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
            const latest = event("latest", [
                { messageId: "m6", index: 5, hash: messageSourceHash(t.chat("k1")!.message[5]) },
            ]);
            const [page] = memoryRecords(["port"], "Port").pages;
            page.sections[0] = { ...page.sections[0], provenance: [latest.id], sources: latest.sources, locked: true };
            page.history.push({
                id: "created",
                kind: "create",
                heading: null,
                before: null,
                eventId: latest.id,
                highlighted: false,
                at: 123,
            });
            writeMemory(t.store, "c", "k1", { events: [latest], pages: [page] });
            const terminal = t.nextTerminal("k1");
            t.service.rebuild(beginStagedRun(t, mode, [["m1", "m2"]]));
            const request = await nextPatch(t, 0, terminal);
            t.write("k1", [{ op: "remove", ids: ["m5", "m6"], retract: true }]);
            const trashed = t.store.memory.readRecord("c", "k1", "pages", page.id)!.data;
            expect(trashed).toEqual({ ...page, trashedAt: expect.any(Number) });
            expect(t.store.memory.rebuild.staged.readContents("c", "k1")!.pages).toMatchObject([{ id: page.id }]);

            request.answer(JSON.stringify(analysis()));
            expect(await finishRecording(t, terminal)).toMatchObject({ reason: "rebuilt" });
            expect(contents(t).pages.map(({ id }) => id)).not.toContain(page.id);
            expect(contents(t).trash).toMatchObject([{ id: page.id }]);
            expect(t.store.memory.readRecord("c", "k1", "pages", page.id)!.data).toEqual(trashed);
            expect(eventRecord(t, 0)).toMatchObject({ id: latest.id, status: "retracted" });
            expect(eventRecord(t, 1).sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
        },
    );

    it("backfills historically without merging events, moving threads or patching live pages, preserving flags gained during the run", async () => {
        const t = structuredHarness();
        const records = memoryRecords(["place"]);
        records.pages[0].contextMode = "always";
        const scene = {
            ...memoryRecords(["scene"]).pages[0],
            type: "scene" as const,
            contextMode: "always" as const,
            participants: [],
        };
        const later = event("later", [
            { messageId: "m6", index: 5, hash: messageSourceHash(t.chat("k1")!.message[5]) },
        ]);
        later.summary = analysis().summary;
        writeMemory(t.store, "c", "k1", {
            pages: [...records.pages, scene],
            events: [later],
            threads: records.threads,
        });
        const input = beginStagedRun(t, "backfill", [["m1"], ["m3", "m4"]]);
        const terminal = t.nextTerminal("k1");
        t.service.rebuild(input);
        const draft = {
            ...analysis({
                openThreads: { add: [{ title: "Historical thread", who: [] }], close: ["place"], transitions: [] },
            }),
            scene: { place: "Old scene", time: "Yesterday", state: "Past", participants: [] },
            pageCandidates: [{ targetId: "place", reason: "Old fact", confidence: 1 }],
        };
        const first = await nextPatch(t, 0, terminal);
        first.answer(JSON.stringify(draft));
        const second = await nextPatch(t, 1, terminal);
        expect(t.provider.asked(second)).toContain("[m:m3]");
        const changed = { ...records.pages[0], contextMode: "never" as const, grade: 9, gradeByUser: true };
        writeMemory(t.store, "c", "k1", { pages: [changed] });
        second.answer(
            JSON.stringify({
                ...draft,
                pageCandidates: [
                    ...draft.pageCandidates,
                    {
                        create: { type: "location", title: "Archive", aliases: [] },
                        reason: "Historical place",
                        confidence: 1,
                    },
                ],
            }),
        );
        const patch = await nextPatch(t, 2, terminal);
        expect(t.provider.asked(patch)).toContain("Archive");
        patch.answer(JSON.stringify({ patches: [] }));
        expect((await terminal).status).toMatchObject({ state: "done", done: 2, total: 2, reason: "rebuilt" });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(3);
        expect(
            pageRecords(t)
                .filter(({ id }) => id !== "place" && id !== "scene")
                .map(({ title }) => title),
        ).toEqual(["Archive"]);
        expect(t.store.memory.readRecord("c", "k1", "pages", "place")?.data).toEqual(changed);
        expect(t.store.memory.readRecord("c", "k1", "pages", "scene")?.data).toEqual(scene);
        expect(t.store.memory.readRecord("c", "k1", "threads", "place")?.data).toEqual(records.threads[0]);
        expect(contents(t).threads).toHaveLength(1);
        expect(contents(t).events).toHaveLength(3);
        expect(eventRecord(t, 1).sources.map(({ messageId }) => messageId)).toEqual(["m1"]);
        expect(eventRecord(t, 2).sources.map(({ messageId }) => messageId)).toEqual(["m3", "m4"]);
        expect(eventRecord(t, 1).openThreads).toEqual({ add: [], close: [], transitions: [] });
        expect(eventRecord(t, 2).openThreads).toEqual({ add: [], close: [], transitions: [] });
    });

    it("leaves the facts a rebuild records again with the marks a person gave them before and during the run", async () => {
        const t = structuredHarness();
        const [cara] = memoryRecords(["cara"], "Cara").pages;
        const fact = (id: string, text: string, fields: Partial<MemoryFact> = {}): MemoryFact => ({
            id,
            fact: text,
            visibility: "common",
            holders: [{ pageId: cara.id, stance: "knows", sinceEventId: "old" }],
            quote: text,
            provenance: ["old"],
            sources: [],
            locked: false,
            updatedAt: 1,
            ...fields,
        });
        const hidden = fact("hidden", "The mill is haunted", { suppressed: true });
        const released = fact("released", "The well is dry", { suppressed: true });
        const hiddenLater = fact("hidden-later", "The gate is shut");
        const lockedLater = fact("locked-later", "The bridge fell");
        const sources = t
            .chat("k1")!
            .message.slice(0, 2)
            .map((message, index) => ({ messageId: message.chatId!, index, hash: messageSourceHash(message) }));
        writeMemory(t.store, "c", "k1", {
            pages: [{ ...cara, contextMode: "always" }],
            events: [event("old", sources)],
            facts: [hidden, released, hiddenLater, lockedLater],
        });
        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]])).outcome).toBe("queued");
        const request = await nextPatch(t, 0, terminal);
        const { suppressed, ...shown } = released;
        writeMemory(t.store, "c", "k1", {
            facts: [shown, { ...hiddenLater, suppressed: true }, { ...lockedLater, locked: true, suppressed: true }],
        });
        request.answer(
            JSON.stringify(
                analysis({
                    knowledge: [hidden, released, hiddenLater, lockedLater].map(({ fact }) => ({
                        pageId: cara.id,
                        fact,
                        stance: "knows",
                        quote: "Char line 2 of the story.",
                    })),
                }),
            ),
        );
        await finishRecording(t, terminal);
        const told = readMemoryRecords(t.store, "c", "k1").facts.filter(({ suppressed }) => !suppressed);
        expect(told.map(({ fact }) => fact)).toEqual(["The well is dry"]);
        const kept = contents(t).facts.map(({ id }) => t.store.memory.readRecord("c", "k1", "facts", id)!.data!);
        expect(kept.filter(({ locked }) => locked)).toMatchObject([{ id: "locked-later", fact: "The bridge fell" }]);
        expect(kept.filter(({ fact }) => fact === "The gate is shut")).toHaveLength(1);
    });

    it("holds rebuild starts and resumes, stops a run that becomes held during analysis, and permits abandon", async () => {
        const t = structuredHarness();
        const input = beginStagedRun(t, "rebuild", [["m1", "m2"]]);
        const terminal = t.nextTerminal("k1");
        t.service.rebuild(input);
        const request = await nextPatch(t, 0, terminal);
        t.write("k1", [
            {
                op: "meta",
                set: { hypaV3Data: { summaries: [{ text: "Held summary", chatMemos: ["m1"], isImportant: false }] } },
            },
        ]);
        const held = contents(t);
        request.answer(JSON.stringify(analysis()));
        expect((await terminal).status.state).toBe("skipped");
        await t.service.drain();
        expect(contents(t)).toEqual(held);
        expect(t.store.memory.rebuild.staged.readContents("c", "k1")!.events).toEqual([]);
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 0 });
        for (let attempt = 0; attempt < 2; attempt++) {
            const stopped = t.nextTerminal("k1");
            t.service.rebuild({ ...writerInput(t), rebuild: true });
            expect((await stopped).status).toMatchObject({ state: "skipped" });
            await t.service.drain();
        }
        expect(t.provider.requests).toHaveLength(1);
        expect(t.store.memory.rebuild.abandon("c", "k1", t.store.epoch())).toBe(true);
        expect(contents(t)).toEqual(held);
    });

    it("uses the owner's current greeting at the rebuild swap after the last staged commit", async () => {
        const t = structuredHarness({
            structuredWriter: async (call) => {
                const staged = t.store.memory.rebuild.staged;
                expect(
                    call.commit(staged.readContents("c", "k1")!.revision, recordedWindow("replacement", call)).outcome,
                ).toBe("committed");
                t.updateOwner((owner) => ({ ...owner, firstMessage: "" }));
                return { outcome: "recorded" };
            },
        });
        const greeting = writerGreeting({ firstMessage: GREETING }, t.chat("k1"))!;
        const sources = t
            .chat("k1")!
            .message.slice(0, 2)
            .map((message, index) => ({
                messageId: message.chatId!,
                index,
                hash: messageSourceHash(message),
            }));
        writeMemory(t.store, "c", "k1", { events: [{ ...event("mixed", sources), greeting: greeting.source }] });
        const input = beginStagedRun(t, "rebuild", [["m1", "m2"]]);
        const terminal = t.nextTerminal("k1");

        expect(t.service.rebuild(input).outcome).toBe("queued");
        expect((await terminal).status).toMatchObject({ state: "done", reason: "rebuilt" });
        await t.service.drain();
        expect(contents(t).events.map(({ id }) => id)).toEqual(["replacement"]);
        expect(eventRecord(t).sources).toEqual(sources);
    });

    it("rechecks the adoption hold at the swap after the last staged commit", async () => {
        const t = structuredHarness({
            structuredWriter: async (call) => {
                const staged = t.store.memory.rebuild.staged;
                const result = call.commit(staged.readContents("c", "k1")!.revision, {
                    events: [event("staged", call.window.sources)],
                    runs: memoryRecords(["recorded"]).runs,
                });
                expect(result.outcome).toBe("committed");
                t.write("k1", [
                    {
                        op: "meta",
                        set: {
                            hypaV3Data: {
                                summaries: [{ text: "Hold before swap", chatMemos: ["m1"], isImportant: false }],
                            },
                        },
                    },
                ]);
                return { outcome: "recorded" };
            },
        });
        const before = contents(t);
        const input = beginStagedRun(t, "rebuild", [["m1", "m2"]]);
        const terminal = t.nextTerminal("k1");
        t.service.rebuild(input);
        expect((await terminal).status).toMatchObject({
            state: "skipped",
            reason: "awaitingAdoption",
            done: 1,
            total: 1,
        });
        expect(contents(t)).toEqual(before);
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 1, reason: "awaitingAdoption" });
    });

    it("refuses live writer commits and skips automatic work while a stopped rebuild holds the chat", async () => {
        const t = structuredHarness();
        const { request, terminal } = await beginAnalysis(t);
        const input = beginStagedRun(t);
        const before = contents(t);
        request.answer(JSON.stringify(analysis()));
        expect((await terminal).status.state).toBe("skipped");
        await t.service.drain();
        expect(contents(t)).toEqual(before);
        const automatic = t.nextTerminal("k1");
        t.service.handOff(writerInput(t));
        expect((await automatic).status).toMatchObject({ state: "skipped" });
        expect(t.provider.requests).toHaveLength(1);
        t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
        const switched = t.nextTerminal("k1");
        t.service.rebuild({ ...input, ...writerInput(t), rebuild: true });
        expect((await switched).status).toMatchObject({ state: "skipped", reason: "notStructuredMemory" });
        expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 0, total: 3 });
    });

    it("retries a staged commit from fresh records and carries a live event retracted while the patch was in flight", async () => {
        const t = structuredHarness();
        const page = { ...memoryRecords(["place"]).pages[0], contextMode: "always" as const };
        const sources = t
            .chat("k1")!
            .message.slice(0, 2)
            .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) }));
        writeMemory(t.store, "c", "k1", { pages: [page], events: [event("live", sources)] });
        const input = beginStagedRun(t, "rebuild", [["m1", "m2"]]);
        const terminal = t.nextTerminal("k1");
        t.service.rebuild(input);
        (await nextPatch(t, 0, terminal)).answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "place", reason: "New facts", confidence: 1 }],
            }),
        );
        const patch = await nextPatch(t, 1, terminal);
        const staged = t.store.memory.rebuild.staged;
        const corrected = {
            ...page,
            sections: [
                { ...page.sections[0], body: "Corrected while patch was in flight", locked: true, userCorrected: true },
            ],
        };
        staged.write(
            "c",
            "k1",
            { epoch: t.store.epoch(), baseRevision: staged.readContents("c", "k1")!.revision },
            { pages: [corrected] },
        );
        const retired = { ...eventRecord(t), status: "retracted" as const };
        writeMemory(t.store, "c", "k1", { events: [retired] });
        patch.answer(
            JSON.stringify({ patches: [{ pageId: "place", heading: "Gate", op: "upsert", body: "Outdated patch" }] }),
        );
        expect((await terminal).status).toMatchObject({ state: "done", reason: "rebuilt", done: 1, total: 1 });
        await t.service.drain();
        expect(t.store.memory.readRecord("c", "k1", "pages", "place")?.data).toEqual(corrected);
        expect(t.store.memory.readRecord("c", "k1", "events", "live")?.data).toEqual(retired);
        expect(contents(t).events).toHaveLength(2);
        expect(t.provider.requests).toHaveLength(2);
    });

    it("holds automatic and manual recording on stored summaries despite a failed run, then records the oldest turn after decline", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const t = structuredHarness();
        const captured = writerInput(t, "m3");
        const summaries = { summaries: [{ text: "Old HypaV3 memory", chatMemos: ["m1", "m2"], isImportant: false }] };
        t.write("k1", [{ op: "meta", set: { hypaV3Data: summaries } }]);
        writeMemory(t.store, "c", "k1", { runs: [{ ...memoryRecords(["failed"]).runs[0], result: "failed" }] });
        const held = contents(t);
        const writes = t.store.writeCount();
        for (const manual of [false, true]) {
            const terminal = t.nextTerminal("k1");
            if (manual) expect(t.service.record(captured, { through: "m2" }).outcome).toBe("queued");
            else t.service.handOff(captured);
            const ended = await Promise.race([
                terminal,
                t.provider.request(0).then(() => {
                    throw new Error("Held recording called the provider");
                }),
            ]);
            expect(ended.status.done).toBe(0);
            await t.service.drain();
            expect(contents(t)).toEqual(held);
            expect(t.store.writeCount()).toBe(writes);
        }
        writeMemory(t.store, "c", "k1", { adoptionDeclined: true });
        await recordOnly(t, analysis(), writerInput(t, "m3"));
        expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
        expect(t.chat("k1")?.hypaV3Data).toEqual(summaries);
    });

    it("records when blank or malformed summaries would adopt no events", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const t = structuredHarness();
        t.write("k1", [
            {
                op: "meta",
                set: {
                    hypaV3Data: { summaries: [null, {}, { text: 42 }, { text: " \n\t", chatMemos: ["m1", "m2"] }] },
                },
            },
        ]);
        await recordOnly(t, analysis());
        expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
    });

    it("refuses a recording commit when real summaries arrive during analysis", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const t = structuredHarness({ invalidations: false });
        const { request, terminal } = await beginAnalysis(t);
        const generationInfo = { model: "reply-model", inputTokens: 123, outputTokens: 45 };
        t.write("k1", [
            { op: "patchMessage", id: "m2", set: { generationInfo } },
            {
                op: "meta",
                set: {
                    hypaV3Data: {
                        summaries: [{ text: "Arrived from another tab", chatMemos: ["m1"], isImportant: false }],
                    },
                },
            },
        ]);
        const held = contents(t);
        request.answer(JSON.stringify(analysis()));
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "windowChanged", done: 0 });
        await t.service.drain();
        expect(contents(t)).toEqual(held);
        const reply = t.chat("k1")!.message.find(({ chatId }) => chatId === "m2");
        expect(reply?.generationInfo).toEqual(generationInfo);
    });

    it.each(["rebuild", "fresh"] as const)(
        "ignores patchFlushImportant during %s while still honoring patchBatchEvents",
        async (mode) => {
            const t = structuredHarness({
                hypaSettings: { structured: { patchBatchEvents: 2, patchFlushImportant: true } },
            });
            const terminal = t.nextTerminal("k1");
            expect(
                t.service.rebuild(
                    beginStagedRun(t, mode, [
                        ["m1", "m2"],
                        ["m3", "m4"],
                    ]),
                ).outcome,
            ).toBe("queued");

            // Window 1 creates a new page and has high grade (>= 6); normal live recording would flush immediately,
            // but rebuild/fresh defers it until patchBatchEvents (2) is reached on Window 2.
            (await nextPatch(t, 0, terminal)).answer(
                JSON.stringify({
                    ...analysis({ axes: { persistence: 2, change: 2, reach: 2 } }),
                    pageCandidates: [
                        { create: { type: "location", title: "Harbor" }, reason: "Arrived", confidence: 1 },
                    ],
                }),
            );
            const window2Analysis = await nextPatch(t, 1, terminal);
            const harborId = t.store.memory.rebuild.staged
                .readContents("c", "k1")!
                .pages.find(({ title }) => title === "Harbor")!.id;
            window2Analysis.answer(
                JSON.stringify({
                    ...analysis(),
                    pageCandidates: [{ targetId: harborId, reason: "Gate opens", confidence: 1 }],
                }),
            );
            const batchPatch = await nextPatch(t, 2, terminal);
            batchPatch.answer(
                JSON.stringify({
                    patches: [{ pageId: harborId, heading: "overview", op: "upsert", body: "Harbor gate open" }],
                }),
            );
            await finishRecording(t, terminal, 2);
            expect(t.provider.requests).toHaveLength(3);
            expect(pageRecords(t).find(({ id }) => id === harborId)?.sections[0].body).toBe("Harbor gate open");
        },
    );

    it("defers routine compaction during rebuild and compacts untouched staged sections once before swap", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { patchBatchEvents: 1, patchFlushImportant: false } },
        });
        const harbor = { ...memoryRecords(["harbor"], "Harbor").pages[0], reshaped: true as const };
        harbor.sections[0] = {
            ...harbor.sections[0],
            heading: "overview",
            body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 50),
        };
        writeMemory(t.store, "c", "k1", { pages: [harbor] });

        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]])).outcome).toBe("queued");

        // Analysis + patch on window 1: patch keeps section between budget (1200) and REBUILD_INLINE_COMPACT_CHARS (3400),
        // so inline compaction is skipped during the window and handled once by compactStagedPages before swap.
        const overBudgetBody = "y".repeat(MEMORY_SECTION_BUDGETS.location + 200);
        expect(overBudgetBody.length).toBeLessThanOrEqual(REBUILD_INLINE_COMPACT_CHARS);
        (await nextPatch(t, 0, terminal)).answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Expanded harbor", confidence: 1 }],
            }),
        );
        (await nextPatch(t, 1, terminal)).answer(
            JSON.stringify({
                patches: [{ pageId: "harbor", heading: "overview", op: "upsert", body: overBudgetBody }],
            }),
        );
        const preSwapCompact = await nextPatch(t, 2, terminal);
        expect(preSwapCompact.rawBody).toContain(overBudgetBody);
        preSwapCompact.answer(JSON.stringify({ body: "Compact harbor overview" }));
        await finishRecording(t, terminal, 1);

        expect(t.provider.requests).toHaveLength(3);
        const saved = pageRecords(t).find(({ id }) => id === "harbor")!;
        expect(saved.sections[0].body).toBe("Compact harbor overview");
        expect(contents(t).runs.map(({ kind }) => kind ?? "record")).toEqual(["record", "compact"]);
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([
            "Cara promises to return.",
            "Harbor: overview\nCompact harbor overview",
        ]);
    });

    it("compacts all staged pages in the final flush and skips compactStagedPages even if a section stays over budget", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
        });
        const harbor = { ...memoryRecords(["harbor"], "Harbor").pages[0], reshaped: true as const };
        harbor.sections[0] = {
            ...harbor.sections[0],
            heading: "overview",
            body: "a".repeat(MEMORY_SECTION_BUDGETS.location + 100),
        };
        const dock = { ...memoryRecords(["dock"], "Dock").pages[0], reshaped: true as const };
        dock.sections[0] = {
            ...dock.sections[0],
            heading: "overview",
            body: "b".repeat(MEMORY_SECTION_BUDGETS.location + 100),
        };
        writeMemory(t.store, "c", "k1", { pages: [harbor, dock] });

        const terminal = t.nextTerminal("k1");
        expect(
            t.service.rebuild(
                beginStagedRun(t, "rebuild", [
                    ["m1", "m2"],
                    ["m3", "m4"],
                ]),
            ).outcome,
        ).toBe("queued");

        // Window 1 and Window 2 both defer patches; final flush patches harbor and batch-compacts harbor + untouched dock.
        (await nextPatch(t, 0, terminal)).answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Harbor note", confidence: 1 }],
            }),
        );
        (await nextPatch(t, 1, terminal)).answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Harbor follow-up", confidence: 1 }],
            }),
        );
        // Final pre-swap flush patch touches only harbor, while dock is also over budget on staged pages.
        (await nextPatch(t, 2, terminal)).answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: "harbor",
                        heading: "overview",
                        op: "upsert",
                        body: "c".repeat(MEMORY_SECTION_BUDGETS.location + 150),
                    },
                ],
            }),
        );
        // Batch compaction returns a shorter body for harbor, and a non-smaller body for dock (so dock remains over budget).
        // rebuildWork must NOT re-call compactStagedPages afterward.
        (await nextPatch(t, 3, terminal)).answer(
            JSON.stringify({
                compactions: [
                    { pageId: "harbor", heading: "overview", body: "Compact harbor" },
                    { pageId: "dock", heading: "overview", body: "d".repeat(MEMORY_SECTION_BUDGETS.location + 150) },
                ],
            }),
        );
        await finishRecording(t, terminal, 2);
        expect(t.provider.requests).toHaveLength(4);
        const pagesById = new Map(pageRecords(t).map((p) => [p.id, p]));
        expect(pagesById.get("harbor")?.sections[0].body).toBe("Compact harbor");
        expect(pagesById.get("dock")?.sections[0].body).toBe("b".repeat(MEMORY_SECTION_BUDGETS.location + 100));
        expect(contents(t).runs.map(({ kind }) => kind ?? "record")).toEqual(["record", "record", "flush"]);
    });

    it("compacts runaway sections inline above REBUILD_INLINE_COMPACT_CHARS and chains pre-swap compactStagedPages on window cap", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { patchBatchEvents: 1, patchFlushImportant: false } },
            limits: { maxWriterWindows: 1 },
        });
        const harbor = { ...memoryRecords(["harbor"], "Harbor").pages[0], reshaped: true as const };
        harbor.sections[0].heading = "overview";
        const dock = { ...memoryRecords(["dock"], "Dock").pages[0], reshaped: true as const };
        dock.sections[0] = {
            ...dock.sections[0],
            heading: "overview",
            body: "d".repeat(MEMORY_SECTION_BUDGETS.location + 100),
        };
        writeMemory(t.store, "c", "k1", { pages: [harbor, dock] });

        const chained = t.nextTerminal("k1");
        expect(t.service.rebuild(beginStagedRun(t, "rebuild", [["m1", "m2"]])).outcome).toBe("queued");

        // Window 1 updates harbor past REBUILD_INLINE_COMPACT_CHARS -> inline compaction runs immediately.
        // maxWriterWindows=1 is spent by window 1, so pre-swap compactStagedPages for dock chains to the next task.
        (await nextPatch(t, 0, chained)).answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Runaway harbor", confidence: 1 }],
            }),
        );
        (await nextPatch(t, 1, chained)).answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: "harbor",
                        heading: "overview",
                        op: "upsert",
                        body: "r".repeat(REBUILD_INLINE_COMPACT_CHARS + 50),
                    },
                ],
            }),
        );
        (await nextPatch(t, 2, chained)).answer(JSON.stringify({ body: "Trimmed harbor" }));
        expect((await chained).status).toMatchObject({ state: "done", reason: "rebuildContinues" });

        const final = t.nextTerminal("k1");
        (await nextPatch(t, 3, final)).answer(JSON.stringify({ body: "Trimmed dock" }));
        expect((await final).status).toMatchObject({ state: "done", reason: "rebuilt", done: 1, total: 1 });
        await t.service.drain();
        const pagesById = new Map(pageRecords(t).map((p) => [p.id, p]));
        expect(pagesById.get("harbor")?.sections[0].body).toBe("Trimmed harbor");
        expect(pagesById.get("dock")?.sections[0].body).toBe("Trimmed dock");
    });
});
