// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { character } from "../../../shared/database.ts";
import { LLMTokenizer } from "../../../shared/llm.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    CHARACTER_SECTION_SLOTS,
    type MemoryPage,
    type StructuredMemorySettings,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    isWriterRun,
    writerFailing,
} from "../../../shared/structuredMemory.ts";
import { commitWindow, flushPendingPatches, pendingBatch } from "../prompt/memory/structured/writer.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
import { runMemoryTest } from "../prompt/memory/structured/testRun.ts";
import { anchoredMessages, windowOf, writerGreeting } from "../prompt/memory/structured/window.ts";
import { readRecordSet } from "../prompt/memory/structured/rebuild.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { ResourceConflictError } from "../data/resourceStore.ts";
import { messageSourceHash, type MemoryEventWrite } from "../data/memoryStore.ts";
import { createMemoryTaskHost } from "../prompt/memory/memoryTaskHost.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    turns,
    GREETING,
    m,
    ref,
    type HarnessOptions,
    type Harness,
    structuredHarness,
    writerInput,
    stageConnections,
    event,
    contents,
    analysis,
    runRecord,
    eventRecord,
    beginAnalysis,
    pageRecords,
    nextPatch,
    finishRecording,
    recordOnly,
    beginStagedRun,
} from "./memoryTasksHarness.ts";

// Batched page updates and automatic Timeline chapters during Structured Memory recording.

describe("structured memory tasks", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    describe("batched page updates", () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

        const batched = (settings: Partial<StructuredMemorySettings> = {}) =>
            structuredHarness({
                hypaSettings: {
                    structured: { cadence: "everyTurn", patchBatchEvents: 3, patchFlushImportant: false, ...settings },
                },
                limits: { maxWriterWindows: 1 },
            });
        const candidate = (targetId: string, reason = "New facts") => ({ targetId, reason, confidence: 1 });
        const create = {
            create: { type: "location", title: "Archive", aliases: [] },
            reason: "Arrival",
            confidence: 1,
        };
        const pending = (t: Harness, id: string, indices: number[], pageIds: string[]): MemoryEventWrite => ({
            ...event(
                id,
                indices.map((index) => ({
                    messageId: t.chat("k1")!.message[index].chatId!,
                    index,
                    hash: messageSourceHash(t.chat("k1")!.message[index]),
                })),
            ),
            pendingPatch: { targets: pageIds.map((pageId) => ({ pageId, reason: `From ${id}` })) },
        });
        const readEvent = (t: Harness, id: string) => t.store.memory.readRecord("c", "k1", "events", id)!.data;
        const setBatchSize = (t: Harness, patchBatchEvents: number) =>
            t.replace("hypaV3Presets", (data) => {
                data.items[0].settings.structured.patchBatchEvents = patchBatchEvents;
                return data;
            });
        const startPatch = async (t: Harness, answer: object, ceiling = "m5") => {
            const { request, terminal } = await beginAnalysis(t, writerInput(t, ceiling));
            request.answer(JSON.stringify(answer));
            return { terminal, patch: await nextPatch(t, request.index + 1, terminal) };
        };
        const locationPages = (ids: string[], title?: string) =>
            memoryRecords(ids, title).pages.map((page) => ({
                ...page,
                sections: [{ ...page.sections[0], heading: "overview" }],
            }));
        const patchGate = (pageId: string, body = "The gate opened.") => ({
            pageId,
            heading: "overview",
            op: "upsert",
            body,
        });

        const flush = (t: Harness, remote = false) => {
            const scope = t.jobScope("k1");
            const input = writerInput(t);
            if (remote) {
                Object.assign(input.tokenPolicy.tokenizer, {
                    aiModel: "gemini-test",
                    googleClaudeTokenizing: true,
                    model: { tokenizer: LLMTokenizer.GoogleCloud },
                });
            }
            const signal = new AbortController().signal;
            const { host, tokenizer } = createMemoryTaskHost({
                scope,
                input,
                deps: t.hostDeps,
                signal,
                fence: () => {},
            });
            return flushPendingPatches(
                t.store,
                {
                    scope,
                    input,
                    host,
                    tokenizer,
                    tokenPolicy: input.tokenPolicy,
                    signal,
                    recordFailure: (run) => t.store.memory.appendRun("c", "k1", input.epoch, run),
                    commit: (baseRevision, changes) => {
                        try {
                            return {
                                outcome: "committed",
                                revision: t.store.memory.write(
                                    "c",
                                    "k1",
                                    { epoch: input.epoch, baseRevision },
                                    changes,
                                ),
                            };
                        } catch (error) {
                            if (error instanceof ResourceConflictError)
                                return { outcome: "refused", reason: "revisionConflict" };
                            throw error;
                        }
                    },
                },
                { now: () => t.clock.now },
            );
        };
        const flushRequest = (t: Harness, finished: ReturnType<typeof flush>, index = t.provider.requests.length) =>
            Promise.race([
                t.provider.request(index),
                finished.then((result) => {
                    throw new Error(`Flush ended before its request: ${JSON.stringify(result)}`);
                }),
            ]);

        it("retains pendingBatch across position holes and refuses commits on window resets", () => {
            const t = batched();
            t.write("k1", [
                {
                    op: "append",
                    anchor: { start: true },
                    messages: Array.from({ length: 93 }, (_, i) => m(`older-${i}`, "Older text", "user")),
                },
            ]);
            const chat = t.chat("k1")!;
            const messages = chat.message;
            const window = windowOf(anchoredMessages(messages).slice(95, 97));
            const input = writerInput(t, "m5");
            const run = { ...memoryRecords(["run"]).runs[0], window: window.sources };
            writeMemory(t.store, "c", "k1", { events: [pending(t, "arrival", [93, 94], ["harbor"])] });
            const batch = () => pendingBatch(t.store, input.chatRef, contents(t)).map(({ id }) => id);
            const commit = (result: "pending" | "recorded") =>
                commitWindow(t.store, {
                    charactersKind: t.kinds.get("characters")!,
                    input,
                    window,
                    ceiling: { id: input.confirmedBefore, inclusive: false },
                    baseRevision: contents(t).revision,
                    changes: { runs: [{ ...run, result }] },
                    writeReceipt: vi.fn(),
                });
            expect(commit("pending").outcome).toBe("committed");
            expect(batch()).toEqual(["arrival"]);
            expect(commit("recorded").outcome).toBe("committed");

            // A deleted row leaves a hole in SQLite positions, but no gap in the transcript.
            t.write("k1", [{ op: "append", anchor: { after: "m1" }, messages: [m("extra", "Inserted", "char")] }]);
            expect(batch()).toEqual([]);
            t.write("k1", [{ op: "remove", ids: ["extra"] }]);
            expect(batch()).toEqual(["arrival"]);
            // An earlier reset affects the greeting alone. A later one invalidates the whole window.
            t.write("k1", [{ op: "patchMessage", id: "older-0", set: { disabled: "allBefore" } }]);
            window.greeting = writerGreeting({ firstMessage: GREETING }, chat)!;
            expect(commit("pending")).toEqual({ outcome: "refused", reason: "windowChanged" });
            delete window.greeting;
            expect(commit("pending").outcome).toBe("committed");
            t.write("k1", [{ op: "patchMessage", id: "m7", set: { disabled: "allBefore" } }]);
            expect(commit("pending")).toEqual({ outcome: "refused", reason: "windowChanged" });
        });

        const fact = (id: string) => ({
            id,
            fact: id,
            visibility: "common" as const,
            holders: [],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: 1,
        });

        it("checks adoption at both writer commits and refuses once the last live record is removed", () => {
            const t = batched();
            const ids = Array.from({ length: 16 }, (_, i) => `row-${i}`);
            const { pages, events, threads } = memoryRecords(ids);
            const window = windowOf(anchoredMessages(t.chat("k1")!.message).slice(0, 2));
            const input = writerInput(t, "m3");
            const run = { ...memoryRecords(["run"]).runs[0], window: window.sources };
            const commit = (result: "pending" | "recorded") =>
                commitWindow(t.store, {
                    charactersKind: t.kinds.get("characters")!,
                    input,
                    window,
                    ceiling: { id: "m3", inclusive: false },
                    baseRevision: t.store.memory.readRevision("c", "k1")!,
                    changes: { runs: [{ ...run, result }] },
                    writeReceipt: vi.fn(),
                });
            const hypaV3Data = { summaries: [{ text: "Earlier memory", chatMemos: ["m1"], isImportant: false }] };
            t.write("k1", [{ op: "meta", set: { hypaV3Data } }]);
            writeMemory(t.store, "c", "k1", { events, pages, threads, facts: ids.map(fact) });
            expect(commit("pending").outcome).toBe("committed");
            expect(commit("recorded").outcome).toBe("committed");

            // Only a run and trash remain after removing the last fact.
            writeMemory(t.store, "c", "k1", {
                pages: pages.map((page) => ({ ...page, trashedAt: 1 })),
                remove: { events: ids, threads: ids },
            });
            expect(commit("pending").outcome).toBe("committed");
            writeMemory(t.store, "c", "k1", { remove: { facts: ids } });
            const held = contents(t);
            for (const phase of ["pending", "recorded"] as const) {
                expect(commit(phase), phase).toEqual({ outcome: "refused", reason: "windowChanged" });
                expect(contents(t), phase).toEqual(held);
            }
            writeMemory(t.store, "c", "k1", { adoptionDeclined: true });
            expect(commit("recorded").outcome).toBe("committed");
        });

        it.each(["deferred", "targetless", "empty patch"])(
            "records pendingPatch only when targets are deferred (%s)",
            async (mode) => {
                const callsPatch = mode === "empty patch";
                const t = batched({ patchBatchEvents: callsPatch ? 1 : 3 });
                const pages = locationPages(["harbor", "lighthouse", "bridge"]);
                writeMemory(t.store, "c", "k1", {
                    pages,
                    events: [event("arrival", [])],
                    facts: pages.map(({ id }) => fact(id)),
                });
                const { request, terminal } = await beginAnalysis(t);
                request.answer(
                    JSON.stringify({
                        ...analysis(),
                        pageCandidates: mode === "targetless" ? [] : [candidate("harbor")],
                    }),
                );
                if (callsPatch)
                    (await nextPatch(t, request.index + 1, terminal)).answer(JSON.stringify({ patches: [] }));
                await finishRecording(t, terminal);
                expect(!!eventRecord(t).pendingPatch).toBe(mode === "deferred");
            },
        );

        it("rechecks a deferred target when the first closing write loses a revision race", async () => {
            const t = batched();
            writeMemory(t.store, "c", "k1", { pages: locationPages(["harbor"]) });
            const { request, terminal } = await beginAnalysis(t);
            const write = t.store.memory.write;
            vi.spyOn(t.store.memory, "write").mockImplementationOnce((...args) => {
                writeMemory(t.store, "c", "k1", { remove: { pages: ["harbor"] } });
                return write(...args);
            });
            request.answer(JSON.stringify({ ...analysis(), pageCandidates: [candidate("harbor")] }));
            await finishRecording(t, terminal);
            expect(eventRecord(t).pendingPatch).toBeUndefined();
            expect(runRecord(t).receipt?.refused).toMatchObject([
                { candidate: { targetId: "harbor" }, refusal: "unknownPage" },
            ]);
        });

        it.each([false, true])("commits pages and flush usage together with remote counts %s", async (remote) => {
            const t = structuredHarness({ embeddingFail: true });
            stageConnections(t);
            const [harbor] = locationPages(["harbor"], "Harbor");
            const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
            const later = pending(t, "opening", [2, 3], [harbor.id]);
            const runs = memoryRecords(["failed-1", "failed-2"]).runs.map((run) => ({
                ...run,
                result: "failed" as const,
                window: earlier.sources.map((source) => ({ ...source, index: source.index!, hash: source.hash! })),
            }));
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier, later], runs });
            const before = contents(t);
            const chat = t.chat("k1");
            const writes = vi.spyOn(t.store.memory, "write");
            const count = vi.spyOn(t.hostDeps.tokens, "count");
            if (remote) count.mockImplementation(async (text) => text.length);
            const startedAt = t.clock.now;
            const finished = flush(t, remote);
            const patch = await flushRequest(t, finished, 0);
            expect(t.provider.asked(patch)).toContain("Recorded arrival");
            expect(t.provider.asked(patch)).toContain("Recorded opening");
            const patchAnswer = JSON.stringify({ patches: [patchGate(harbor.id, "Long".repeat(400))] });
            t.clock.now += 11;
            patch.answer(patchAnswer);
            const compact = await flushRequest(t, finished, 1);
            const compactAnswer = JSON.stringify({ body: "The gate opened." });
            t.clock.now += 19;
            compact.answer(compactAnswer);
            const answer = await finished;
            expect(answer).toMatchObject({
                outcome: "flushed",
                result: {
                    kind: "memoryFlush",
                    events: [earlier.id, later.id],
                    pages: [
                        {
                            pageId: harbor.id,
                            sections: [
                                expect.objectContaining({ heading: "overview" }),
                                expect.objectContaining({ heading: "overview" }),
                            ],
                        },
                    ],
                    refused: [],
                    warnings: [expect.objectContaining({ kind: "compacted", pageId: harbor.id, heading: "overview" })],
                    model: "reported-compact",
                    outputTokens: patchAnswer.length + compactAnswer.length,
                },
            });
            expect(answer.outcome === "flushed" && answer.result.inputTokens).toBeGreaterThan(0);
            expect(writes).toHaveBeenCalledTimes(1);
            expect(writes.mock.calls[0][2].baseRevision).toBe(before.revision);
            const run = runRecord(t);
            expect(writes.mock.calls[0][3]).toMatchObject({
                events: [expect.objectContaining({ id: earlier.id }), expect.objectContaining({ id: later.id })],
                pages: [expect.objectContaining({ id: harbor.id })],
                runs: [run],
            });
            expect(Number(contents(t).revision.split(":").at(-1))).toBe(Number(before.revision.split(":").at(-1)) + 1);
            expect(contents(t).runs.filter(isWriterRun)).toEqual(before.runs);
            expect(contents(t).runs).toHaveLength(3);
            expect(run).toMatchObject({
                kind: "flush",
                trigger: "manual",
                result: "recorded",
                window: [],
                startedAt,
                durationMs: 30,
                subject: { kind: "flush", events: 2, pages: 1, eventTitles: [earlier.title, later.title] },
                labels: { harbor: "Harbor" },
                patches: [patchGate(harbor.id, "Long".repeat(400))],
                receipt: {
                    runId: run.id,
                    model: "reported-compact",
                    state: "recorded",
                    inputTokens: run.inputTokens,
                    outputTokens: run.outputTokens,
                },
                usage: {
                    stages: [
                        {
                            stage: "patch",
                            model: "reported-patch",
                            modelName: expect.any(String),
                            calls: 1,
                            status: "ok",
                            durationMs: 11,
                            outputTokens: patchAnswer.length,
                            inputBreakdown: {
                                system: expect.any(Number),
                                cast: expect.any(Number),
                                previous: expect.any(Number),
                            },
                        },
                        {
                            stage: "compact",
                            model: "reported-compact",
                            modelName: expect.any(String),
                            calls: 1,
                            status: "ok",
                            durationMs: 19,
                            outputTokens: compactAnswer.length,
                            inputBreakdown: { system: expect.any(Number), sections: expect.any(Number) },
                        },
                    ],
                },
            });
            expect(run).not.toHaveProperty("input");
            expect(run).not.toHaveProperty("patchInput");
            if (remote) {
                const messages = (request: typeof patch) =>
                    request.body.messages.map(({ content }: OpenAIChat) => content);
                expect(count.mock.calls.map(([text]) => text)).toEqual([
                    ...messages(patch),
                    patchAnswer,
                    ...messages(compact),
                    compactAnswer,
                ]);
                expect(run.usage!.stages.every(({ inputBreakdown }) => inputBreakdown?.estimated)).toBe(true);
            }
            expect(contents(t).runs.filter(({ result }) => result === "failed")).toHaveLength(2);
            for (const row of runs) expect(t.store.memory.readRecord("c", "k1", "runs", row.id)!.data).toEqual(row);
            for (const row of [earlier, later]) expect(readEvent(t, row.id)).not.toHaveProperty("pendingPatch");
            expect(pageRecords(t)).toEqual([
                expect.objectContaining({
                    id: harbor.id,
                    links: [],
                    sections: [
                        expect.objectContaining({
                            body: "The gate opened.",
                            provenance: [earlier.id, later.id],
                            sources: [...earlier.sources, ...later.sources],
                        }),
                    ],
                }),
            ]);
            expect(t.chat("k1")).toEqual(chat);
            expect(t.embeddings.bodies.length).toBeGreaterThan(0);
            expect(t.provider.requests).toHaveLength(2);
        });

        it.each(["manual", "auto"] as const)(
            "%s patch omits held events, settles deleted targets, and retries the held targets",
            async (mode) => {
                const t = batched({ patchBatchEvents: 2 });
                const [shown, budget, locked, trash] = locationPages(["shown", "budget", "locked", "trash"]);
                shown.type = "note";
                shown.sections = Array.from({ length: LIMITS.promptPatchChars / LIMITS.sectionBodyChars }, (_, i) => ({
                    ...shown.sections[0],
                    heading: `Full ${i}`,
                    body: "x".repeat(LIMITS.sectionBodyChars),
                }));
                locked.type = "note";
                locked.sections = Array.from({ length: LIMITS.sectionsPerPage }, (_, i) => ({
                    ...locked.sections[0],
                    heading: i ? `Locked ${i}` : "overview",
                    locked: true,
                }));
                const earlier = pending(t, "arrival", [0, 1], [shown.id, budget.id, locked.id, trash.id, "deleted"]);
                const held = [budget, locked, trash].map(({ id }) => pending(t, `held-${id}`, [0, 1], [id]));
                const gone = pending(t, "deleted-only", [0, 1], ["deleted"]);
                writeMemory(t.store, "c", "k1", {
                    pages: [shown, budget, locked, { ...trash, trashedAt: 1 }],
                    events: [earlier, ...held, gone],
                });
                const run = async (retry: boolean) => {
                    const patches = retry
                        ? [budget, locked, trash].map(({ id }) => patchGate(id, "Applied on retry"))
                        : [];
                    let prompt: string;
                    if (mode === "manual") {
                        const index = t.provider.requests.length;
                        const finished = flush(t);
                        const patch = await flushRequest(t, finished, index);
                        prompt = t.provider.asked(patch);
                        patch.answer(JSON.stringify({ patches }));
                        expect(await finished).toMatchObject({ outcome: "flushed" });
                    } else {
                        const { terminal, patch } = await startPatch(
                            t,
                            {
                                ...analysis({ summary: retry ? "Later arrival" : "Arrival" }),
                                pageCandidates: [candidate(retry ? budget.id : shown.id)],
                            },
                            retry ? "m7" : "m5",
                        );
                        prompt = t.provider.asked(patch);
                        patch.answer(JSON.stringify({ patches }));
                        await finishRecording(t, terminal);
                    }
                    return prompt;
                };
                const prompt = await run(false);
                expect(prompt).toContain(earlier.summary);
                for (const { summary } of [...held, gone]) {
                    expect.soft(prompt).not.toContain(summary);
                }
                for (const { id, pendingPatch } of held) expect(readEvent(t, id).pendingPatch).toEqual(pendingPatch);
                expect(readEvent(t, gone.id)).not.toHaveProperty("pendingPatch");
                expect(
                    runRecord(t).receipt!.refused.map(({ candidate, refusal }) => [candidate.targetId, refusal]),
                ).toEqual([
                    [locked.id, "allLocked"],
                    [budget.id, "overBudget"],
                ]);
                expect(readEvent(t, earlier.id).pendingPatch).toEqual({
                    targets: earlier.pendingPatch!.targets.slice(1, 4),
                });
                expect(t.store.memory.readRecord("c", "k1", "pages", trash.id)!.data.trashedAt).toBe(1);
                writeMemory(t.store, "c", "k1", {
                    pages: [
                        { ...locked, sections: locked.sections.map((section, i) => ({ ...section, locked: i !== 0 })) },
                        trash,
                    ],
                });
                await run(true);
                expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
                for (const { id } of held) expect(readEvent(t, id)).not.toHaveProperty("pendingPatch");
                for (const { id } of [budget, locked, trash]) {
                    const page = t.store.memory.readRecord("c", "k1", "pages", id)!.data;
                    expect(page).not.toHaveProperty("trashedAt");
                    expect(page.sections.find(({ heading }) => heading === "overview")).toMatchObject({
                        body: "Applied on retry",
                        provenance: expect.arrayContaining([earlier.id]),
                    });
                }
            },
        );

        it("preserves the failed-run pause and the test run's window across a standalone flush", async () => {
            const t = batched();
            const earlier = pending(t, "arrival", [0, 1], ["gone"]);
            const runs = memoryRecords(["f1", "f2", "f3", "f4", "f5"]).runs.map((run) => ({
                ...run,
                result: "failed" as const,
                window: earlier.sources.map((source) => ({ ...source, index: source.index!, hash: source.hash! })),
            }));
            writeMemory(t.store, "c", "k1", { events: [earlier], runs });
            const probe = async () => {
                const terminal = t.nextTerminal("k1");
                const index = t.provider.requests.length;
                t.service.handOff(writerInput(t));
                const paused = await Promise.race([
                    terminal,
                    t.provider.request(index).then(() => {
                        throw new Error("The paused writer requested analysis");
                    }),
                ]);
                expect(paused.status).toMatchObject({ state: "skipped", reason: "writerPaused" });
                await t.service.drain();
                const emit = vi.fn<RunningJob["emit"]>();
                const finished = runMemoryTest(
                    {
                        id: "test-memory",
                        epoch: t.store.epoch(),
                        context: {
                            characterId: "c",
                            chatId: "k1",
                            presetId: t.ids.presetId,
                            modelPresetId: t.ids.modelPresetId,
                            personaId: t.ids.personaId,
                            chatRevision: t.revision("k1")!,
                            input: "",
                        },
                        signal: new AbortController().signal,
                        hooks: { providers: [] },
                        emit,
                    } as unknown as RunningJob,
                    {
                        ...t.hostDeps,
                        store: t.store,
                        kinds: t.kinds,
                        memoryTasks: t.service,
                    } as unknown as GenerationRunnerDeps,
                );
                const request = await Promise.race([
                    t.provider.request(index),
                    finished.then(() => {
                        throw new Error("Test run ended before analysis");
                    }),
                ]);
                request.answer(JSON.stringify(analysis()));
                await finished;
                expect(emit).toHaveBeenCalledWith(
                    expect.objectContaining({
                        type: "done",
                        result: expect.objectContaining({
                            kind: "memoryTest",
                            messageIds: ["m1", "m2"],
                            outcome: "recorded",
                        }),
                    }),
                );
            };
            await probe();
            expect(await flush(t)).toMatchObject({ outcome: "flushed", result: { events: [earlier.id] } });
            await probe();
            expect(runRecord(t).kind).toBe("flush");
            expect(writerFailing(contents(t).runs)).toBe(true);
            expect(contents(t).runs.filter(({ result }) => result === "failed")).toHaveLength(5);
            expect(t.provider.requests).toHaveLength(2);
        });

        it("settles deleted pending targets without a call", async () => {
            const t = batched();
            const earlier = pending(t, "arrival", [0, 1], ["gone"]);
            writeMemory(t.store, "c", "k1", { events: [earlier] });
            const before = pageRecords(t);
            const writes = vi.spyOn(t.store.memory, "write");
            expect(await flush(t)).toEqual({
                outcome: "flushed",
                result: {
                    kind: "memoryFlush",
                    events: [earlier.id],
                    pages: [],
                    warnings: [],
                    inputTokens: 0,
                    outputTokens: 0,
                    refused: [],
                },
            });
            expect(t.provider.requests).toEqual([]);
            expect(writes).toHaveBeenCalledTimes(1);
            expect(Object.keys(writes.mock.calls[0][3])).toEqual(["events", "runs"]);
            expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
            expect(pageRecords(t)).toEqual(before);
            expect(runRecord(t)).toMatchObject({
                kind: "flush",
                result: "recorded",
                subject: { events: 1, pages: 0, eventTitles: [earlier.title] },
                usage: { stages: [{ stage: "patch", calls: 0 }] },
            });
        });

        it("returns held refusals without writing a flush run, but commits when a deleted target settles", async () => {
            const t = batched();
            const locked = memoryRecords(["locked"]).pages[0];
            locked.type = "character";
            locked.sections = CHARACTER_SECTION_SLOTS.map((heading) => ({
                ...locked.sections[0],
                heading,
                locked: true,
            }));
            const trash = { ...memoryRecords(["trash"]).pages[0], trashedAt: 1 };
            const held = pending(t, "held", [0, 1], [locked.id, trash.id]);
            writeMemory(t.store, "c", "k1", { pages: [locked, trash], events: [held] });
            const before = contents(t);
            const writes = vi.spyOn(t.store.memory, "write");
            const refused = [{ candidate: candidate(locked.id, "From held"), refusal: "allLocked" }];
            expect(await flush(t)).toEqual({
                outcome: "flushed",
                result: {
                    kind: "memoryFlush",
                    events: [],
                    pages: [],
                    refused,
                    warnings: [],
                    inputTokens: 0,
                    outputTokens: 0,
                },
            });
            expect(writes).not.toHaveBeenCalled();
            expect(contents(t)).toEqual(before);
            expect(readEvent(t, held.id)).toMatchObject(held);

            const gone = pending(t, "gone", [0, 1], ["deleted"]);
            writeMemory(t.store, "c", "k1", { events: [gone] });
            writes.mockClear();
            expect(await flush(t)).toMatchObject({ outcome: "flushed", result: { refused } });
            expect(writes).toHaveBeenCalledTimes(1);
            expect(writes.mock.calls[0][3]).toMatchObject({
                events: expect.arrayContaining([expect.objectContaining({ id: gone.id })]),
                runs: [expect.objectContaining({ kind: "flush", result: "recorded" })],
            });
            expect(readEvent(t, gone.id)).not.toHaveProperty("pendingPatch");
            expect(readEvent(t, held.id)).toMatchObject(held);
            expect(t.provider.requests).toEqual([]);
        });

        it("settles only eligible pending events and writes nothing when only stale, retracted or re-record marked events remain", async () => {
            const t = batched();
            const stale = pending(t, "stale", [0], ["gone"]);
            const marked = { ...pending(t, "marked", [1], ["gone"]), rerecord: true };
            const retired = { ...pending(t, "retired", [1], ["gone"]), status: "retracted" as const };
            const live = pending(t, "live", [1], ["gone"]);
            writeMemory(t.store, "c", "k1", { events: [stale, marked, retired, live] });
            t.write("k1", [{ op: "setText", id: "m1", text: "Changed source" }]);
            const waiting = [stale, marked, retired].map(({ id }) => readEvent(t, id));
            expect(await flush(t)).toMatchObject({ outcome: "flushed", result: { events: [live.id] } });
            const before = contents(t);
            const writes = vi.spyOn(t.store.memory, "write");
            expect(await flush(t)).toMatchObject({ outcome: "flushed", result: { events: [], pages: [] } });
            expect(writes).not.toHaveBeenCalled();
            expect(contents(t)).toEqual(before);
            expect(waiting.map(({ id }) => readEvent(t, id))).toEqual(waiting);
            expect(t.provider.requests).toEqual([]);
        });

        it("bounds the event titles in a flush run", async () => {
            const t = batched();
            const events = Array.from({ length: 10 }, (_, i) => ({
                ...pending(t, `event-${i}`, [1], ["gone"]),
                title: `${i} ${"x".repeat(LIMITS.eventTitleChars)}`,
            }));
            writeMemory(t.store, "c", "k1", { events });

            const answer = await flush(t);
            if (answer.outcome !== "flushed") throw new Error("Expected all events to settle");
            const titles = new Map(events.map(({ id, title }) => [id, title]));
            expect(answer.result.events).toHaveLength(10);
            expect(runRecord(t).subject).toEqual({
                kind: "flush",
                events: 10,
                pages: 0,
                eventTitles: answer.result.events
                    .slice(0, 8)
                    .map((id) => titles.get(id)!.slice(0, LIMITS.eventTitleChars)),
            });
        });

        it("logs a failed standalone patch without moving the memory revision or changing records", async () => {
            const t = batched();
            const [page] = locationPages(["harbor"]);
            writeMemory(t.store, "c", "k1", { pages: [page], events: [pending(t, "arrival", [0, 1], [page.id])] });
            const before = readRecordSet(t.store.memory, "c", "k1")!;
            const revision = contents(t).revision;
            const writes = vi.spyOn(t.store.memory, "write");
            const finished = flush(t);
            (await flushRequest(t, finished, 0)).fail("Patch unavailable");
            expect(await finished).toMatchObject({
                outcome: "failed",
                error: expect.stringContaining("Patch unavailable"),
            });
            expect(writes).not.toHaveBeenCalled();
            expect(contents(t).revision).toBe(revision);
            const run = runRecord(t);
            expect(readRecordSet(t.store.memory, "c", "k1")).toEqual({
                ...before,
                contents: {
                    ...before.contents,
                    runs: [expect.objectContaining({ id: run.id, kind: "flush", result: "failed" })],
                },
            });
            expect(run).toMatchObject({
                kind: "flush",
                trigger: "manual",
                error: expect.stringContaining("Patch unavailable"),
                usage: { stages: [{ stage: "patch", calls: 1, status: "failed", outputTokens: 0 }] },
            });
            expect(writerFailing(contents(t).runs)).toBe(false);
        });

        it("flushes structured relationships with soft/hard caps, zero compaction, labels, and vector warming", async () => {
            const t = batched({
                relationshipStandingSoftChars: 80,
                relationshipStandingHardChars: 130,
            });
            const [cara] = memoryRecords(["cara"], "Cara").pages;
            cara.type = "character";
            cara.sections = [{ ...cara.sections[0], heading: "identity", body: "Courier" }];
            const [mira] = memoryRecords(["mira"], "Mira").pages;
            mira.type = "character";
            mira.sections = [{ ...mira.sections[0], heading: "identity", body: "Navigator" }];
            const earlier = pending(t, "voyage", [0, 1], [cara.id, mira.id]);
            writeMemory(t.store, "c", "k1", { pages: [cara, mira], events: [earlier] });

            const finished = flush(t);
            const request = await flushRequest(t, finished, 0);
            expect(JSON.stringify(request.body)).toContain("in at most 80 characters");
            request.answer(
                JSON.stringify({
                    patches: [
                        {
                            pageId: "cara",
                            heading: "relationships",
                            targetPageId: "mira",
                            op: "upsert",
                            body: "Trusted navigator on deck.",
                        },
                        {
                            pageId: "cara",
                            heading: "goals",
                            entryLabel: "Deliver ledger",
                            op: "upsert",
                            body: "Deliver the ledger.",
                        },
                        {
                            pageId: "mira",
                            heading: "relationships",
                            targetPageId: "cara",
                            op: "upsert",
                            body: "x".repeat(131),
                        },
                    ],
                }),
            );
            const flushed = await finished;
            expect(flushed).toMatchObject({
                outcome: "flushed",
                result: {
                    kind: "memoryFlush",
                    warnings: [
                        expect.objectContaining({
                            kind: "relationshipTooLong",
                            pageId: "mira",
                            heading: "relationships",
                        }),
                    ],
                },
            });
            expect(t.provider.requests).toHaveLength(1);
            expect(runRecord(t)).toMatchObject({
                kind: "flush",
                labels: { cara: "Cara", mira: "Mira" },
                usage: { stages: [{ stage: "patch", calls: 1 }] },
            });
            expect(pageRecords(t).find(({ id }) => id === "cara")!.relationships).toEqual([
                expect.objectContaining({
                    target: { kind: "page", pageId: "mira", fallbackName: "Mira" },
                    standing: "Trusted navigator on deck.",
                }),
            ]);
            expect(t.embeddings.bodies.flatMap(({ input }) => input)).toContain(
                "Cara: relationships - Mira: Trusted navigator on deck.",
            );
        });

        it.each(["edited", "retracted"] as const)(
            "refuses a standalone flush when a participating event is %s during the call",
            async (change) => {
                const t = batched();
                const [page] = locationPages(["harbor"]);
                const earlier = pending(t, "arrival", [0, 1], [page.id]);
                writeMemory(t.store, "c", "k1", { pages: [page], events: [earlier] });
                const finished = flush(t);
                const request = await flushRequest(t, finished, 0);
                writeMemory(t.store, "c", "k1", {
                    events: [
                        {
                            ...readEvent(t, earlier.id),
                            ...(change === "edited"
                                ? { summary: "A corrected arrival." }
                                : { status: "retracted" as const }),
                        },
                    ],
                });
                const before = readMemoryRecords(t.store, "c", "k1");
                const revision = contents(t).revision;
                const writes = vi.spyOn(t.store.memory, "write");
                request.answer(JSON.stringify({ patches: [patchGate(page.id)] }));
                expect(await finished).toEqual({ outcome: "skipped", reason: "windowChanged" });
                expect(writes).not.toHaveBeenCalled();
                expect(contents(t).revision).toBe(revision);
                expect(readMemoryRecords(t.store, "c", "k1")).toEqual(before);
            },
        );

        it("rebuilds seven windows in batches of three and queues the final flush when its window share is spent", async () => {
            const t = structuredHarness({
                hypaSettings: { structured: { cadence: "everyTurn", patchBatchEvents: 3, patchFlushImportant: false } },
                limits: { maxWriterWindows: 7 },
            });
            t.write(
                "k1",
                Array.from({ length: 8 }, (_, i): ChatOp => ({
                    op: "append",
                    anchor: { end: true },
                    messages: [
                        {
                            chatId: `m${i + 8}`,
                            role: i % 2 === 0 ? "char" : "user",
                            data: `Line ${i + 8}`,
                        },
                    ],
                })),
            );
            const page = { ...locationPages(["harbor"])[0], contextMode: "always" as const };
            writeMemory(t.store, "c", "k1", { pages: [page] });
            const before = contents(t).revision;
            const input = beginStagedRun(
                t,
                "rebuild",
                Array.from({ length: 7 }, (_, i) => [`m${2 * i + 1}`, `m${2 * i + 2}`]),
            );
            const finished = t.nextEvent(
                ({ status }) =>
                    ("reason" in status && status.reason === "rebuilt") ||
                    status.state === "failed" ||
                    status.state === "skipped",
            );
            expect(t.service.rebuild(input).outcome).toBe("queued");
            const discoveries = [
                "The crew arrived by ferry.",
                "Mira found a silver key inside the archive.",
                "A storm destroyed the eastern bridge.",
                "The baker confessed to hiding the ledger.",
                "Two guards abandoned their posts at dawn.",
                "Someone painted a warning on the lighthouse wall.",
                "The captain paid every outstanding debt.",
            ];
            let index = 0;
            for (let window = 1; window <= 7; window++) {
                (await nextPatch(t, index++, finished)).answer(
                    JSON.stringify({
                        ...analysis({ title: `Turn ${window}`, summary: discoveries[window - 1] }),
                        pageCandidates: [candidate(page.id)],
                    }),
                );
                if (window % 3 === 0) {
                    const patch = await nextPatch(t, index++, finished);
                    for (let member = window - 2; member <= window; member++)
                        expect(t.provider.asked(patch)).toContain(discoveries[member - 1]);
                    expect(contents(t).revision).toBe(before);
                    patch.answer(JSON.stringify({ patches: [patchGate(page.id, `Batch ${window}.`)] }));
                }
            }
            const last = await nextPatch(t, index++, finished);
            expect(t.provider.asked(last)).toContain(discoveries[6]);
            expect(t.provider.asked(last)).not.toContain(discoveries[5]);
            const staged = t.store.memory.rebuild.staged;
            expect(staged.readContents("c", "k1")!.events.filter(({ pendingPatch }) => pendingPatch)).toHaveLength(1);
            expect(
                t.events.filter(({ status }) => "reason" in status && status.reason === "rebuildContinues"),
            ).toHaveLength(1);
            expect(t.events.filter(({ status }) => status.state === "queued")).toHaveLength(2);
            expect(contents(t).revision).toBe(before);
            last.answer(JSON.stringify({ patches: [patchGate(page.id, "Final discovery.")] }));
            expect((await finished).status).toMatchObject({ state: "done", reason: "rebuilt", done: 7, total: 7 });
            await t.service.drain();
            expect(t.provider.requests).toHaveLength(10);
            expect(contents(t).events).toHaveLength(7);
            for (const { id } of contents(t).events) expect(readEvent(t, id)).not.toHaveProperty("pendingPatch");
            expect(contents(t).runs.filter(isWriterRun)).toHaveLength(7);
            expect(contents(t).runs).toHaveLength(8);
            expect(runRecord(t)).toMatchObject({
                kind: "flush",
                trigger: "rebuild",
                result: "recorded",
                window: [],
                subject: { events: 1, pages: 1, eventTitles: ["Turn 7"] },
            });
            expect(t.store.memory.readRecord("c", "k1", "pages", page.id)!.data.sections[0].body).toBe(
                "Final discovery.",
            );
            expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        });

        it("keeps a disabled reply's pending event through a rebuild and drops its removed target on the next flush", async () => {
            const t = structuredHarness({
                hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
            });
            const [page] = locationPages(["harbor"]);
            const earlier = pending(t, "arrival", [1], [page.id]);
            writeMemory(t.store, "c", "k1", { pages: [page], events: [earlier] });
            t.write("k1", [{ op: "patchMessage", id: "m2", set: { disabled: true } }]);
            const saved = readEvent(t, earlier.id);
            const input = beginStagedRun(t, "rebuild", [["m3", "m4"]]);
            const terminal = t.nextTerminal("k1");
            t.service.rebuild(input);
            (await nextPatch(t, 0, terminal)).answer(JSON.stringify(analysis()));
            expect((await terminal).status).toMatchObject({ state: "done", reason: "rebuilt" });
            await t.service.drain();
            expect(readEvent(t, earlier.id)).toEqual(saved);
            expect(t.store.memory.readRecord("c", "k1", "pages", page.id)).toBeNull();
            t.write("k1", [{ op: "patchMessage", id: "m2", set: { disabled: false } }]);
            expect(await flush(t)).toMatchObject({
                outcome: "flushed",
                result: { events: [earlier.id], pages: [], refused: [] },
            });
            expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
            expect(t.provider.requests).toHaveLength(1);
        });

        it("keeps staging after a failed final flush and resumes the flush before swapping", async () => {
            const t = structuredHarness({
                hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
            });
            const page = { ...locationPages(["harbor"])[0], contextMode: "always" as const };
            writeMemory(t.store, "c", "k1", { pages: [page] });
            const before = readRecordSet(t.store.memory, "c", "k1");
            const input = beginStagedRun(t, "rebuild", [["m1", "m2"]]);
            const terminal = t.nextTerminal("k1");
            t.service.rebuild(input);
            (await nextPatch(t, 0, terminal)).answer(
                JSON.stringify({ ...analysis(), pageCandidates: [candidate(page.id)] }),
            );
            const patch = await nextPatch(t, 1, terminal);
            const staged = readRecordSet(t.store.memory.rebuild.staged, "c", "k1");
            patch.fail("Final patch unavailable");
            expect((await terminal).status).toMatchObject({
                state: "failed",
                done: 1,
                total: 1,
                error: expect.stringContaining("Final patch unavailable"),
            });
            await t.service.drain();
            expect(readRecordSet(t.store.memory, "c", "k1")).toEqual(before);
            expect(readRecordSet(t.store.memory.rebuild.staged, "c", "k1")).toEqual(staged);
            expect(staged!.events[0]).toHaveProperty("pendingPatch");
            const resumed = t.nextTerminal("k1");
            expect(t.service.rebuild(input).outcome).toBe("queued");
            const retry = await nextPatch(t, 2, resumed);
            expect(retry.body.messages).toEqual(patch.body.messages);
            retry.answer(JSON.stringify({ patches: [patchGate(page.id)] }));
            expect((await resumed).status).toMatchObject({ state: "done", reason: "rebuilt", done: 1, total: 1 });
            await t.service.drain();
            expect(t.provider.requests).toHaveLength(3);
            expect(eventRecord(t)).not.toHaveProperty("pendingPatch");
            expect(contents(t).runs).toHaveLength(2);
            expect(runRecord(t)).toMatchObject({ kind: "flush", trigger: "rebuild", result: "recorded" });
            expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        });

        it("patches backfill windows immediately without deferring or consuming live pending events", async () => {
            const t = structuredHarness({
                hypaSettings: { structured: { patchBatchEvents: 3, patchFlushImportant: false } },
            });
            const earlier = pending(t, "waiting", [5], ["gone"]);
            writeMemory(t.store, "c", "k1", { events: [earlier] });
            const saved = readEvent(t, earlier.id);
            const input = beginStagedRun(t, "backfill", [["m1", "m2"]]);
            const terminal = t.nextTerminal("k1");
            t.service.rebuild(input);
            (await nextPatch(t, 0, terminal)).answer(JSON.stringify({ ...analysis(), pageCandidates: [create] }));
            const patch = await nextPatch(t, 1, terminal);
            expect(t.store.memory.rebuild.status("c", "k1")).toMatchObject({ done: 0 });
            expect(t.provider.asked(patch)).toContain("Archive");
            patch.answer(JSON.stringify({ patches: [] }));
            expect((await terminal).status).toMatchObject({ state: "done", reason: "rebuilt" });
            await t.service.drain();
            expect(t.provider.requests).toHaveLength(2);
            expect(readEvent(t, earlier.id)).toEqual(saved);
            const recorded = contents(t).events.find(({ id }) => id !== earlier.id)!;
            expect(readEvent(t, recorded.id)).not.toHaveProperty("pendingPatch");
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
        });

        it.each(["trashed", "allLocked"] as const)(
            "excludes two %s events from both batching limits and settles deleted targets in the eventual batch",
            async (heldKind) => {
                const t = batched();
                const [harbor] = locationPages(["harbor"], "Harbor");
                // These distinct held pages would overflow pendingPatchPages if charged to this window.
                const heldPages = locationPages(
                    Array.from({ length: LIMITS.pendingPatchPages + 1 }, (_, i) => `held-${i}`),
                );
                for (const page of heldPages) {
                    if (heldKind === "trashed") page.trashedAt = 1;
                    else {
                        page.type = "character";
                        page.sections = CHARACTER_SECTION_SLOTS.map((heading) => ({
                            ...page.sections[0],
                            heading,
                            locked: true,
                        }));
                    }
                }
                const stuck = [
                    pending(
                        t,
                        "stuck-a",
                        [0, 1],
                        heldPages.slice(0, 8).map(({ id }) => id),
                    ),
                    pending(
                        t,
                        "stuck-b",
                        [0, 1],
                        heldPages.slice(8).map(({ id }) => id),
                    ),
                ];
                const gone = pending(t, "gone", [0, 1], ["deleted"]);
                writeMemory(t.store, "c", "k1", { pages: [harbor, ...heldPages], events: [...stuck, gone] });
                await recordOnly(t, { ...analysis(), pageCandidates: [candidate(harbor.id)] }, writerInput(t, "m5"));
                const deferred = eventRecord(t);
                expect(deferred.pendingPatch).toEqual({ targets: [{ pageId: harbor.id, reason: "New facts" }] });
                expect(runRecord(t).receipt).toMatchObject({ patchDeferred: true });
                expect(t.provider.requests).toHaveLength(1);
                for (const earlier of [...stuck, gone]) expect(readEvent(t, earlier.id)).toMatchObject(earlier);

                setBatchSize(t, 1);
                const writes = vi.spyOn(t.store.memory, "write");
                const { terminal, patch } = await startPatch(
                    t,
                    { ...analysis({ summary: "The gate opened." }), pageCandidates: [candidate(harbor.id)] },
                    "m7",
                );
                patch.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
                await finishRecording(t, terminal);
                expect(readEvent(t, gone.id)).not.toHaveProperty("pendingPatch");
                expect(readEvent(t, deferred.id)).not.toHaveProperty("pendingPatch");
                for (const earlier of stuck) expect(readEvent(t, earlier.id)).toMatchObject(earlier);
                const closing = writes.mock.calls.filter(([, , , changes]) => changes.events?.length);
                expect(closing).toHaveLength(1);
                expect(closing[0][3]).toMatchObject({
                    events: expect.arrayContaining([expect.objectContaining({ id: gone.id })]),
                    pages: expect.arrayContaining([
                        expect.objectContaining({
                            id: harbor.id,
                            sections: [expect.objectContaining({ body: "The gate opened." })],
                        }),
                    ]),
                    runs: [expect.objectContaining({ result: "recorded" })],
                });
            },
        );

        it("defers two windows with their records and settles the third with one atomic patch write", async () => {
            const t = batched({ highlightMode: "important", highlightKinds: ["change"] });
            const [harbor] = locationPages(["harbor"], "Harbor");
            writeMemory(t.store, "c", "k1", { pages: [harbor] });
            await recordOnly(t, {
                ...analysis({
                    summary: "The crew arrived.",
                    axes: { persistence: 3, change: 3, reach: 3 },
                    openThreads: { add: [{ title: "Find the ledger", who: [] }], close: [], transitions: [] },
                }),
                scene: { place: "Harbor", time: "Dawn", state: "Searching", participants: [] },
                pageCandidates: [candidate(harbor.id, "Arrival"), create],
            });
            const first = eventRecord(t);
            const archive = pageRecords(t).find(({ title }) => title === "Archive")!;
            expect(first.pendingPatch).toEqual({
                targets: [
                    { pageId: "harbor", reason: "Arrival" },
                    { pageId: archive.id, reason: "Arrival" },
                ],
            });
            expect(archive.sections).toEqual([]);
            expect(archive.history).toEqual([expect.objectContaining({ kind: "create", eventId: first.id })]);
            expect(contents(t).threads).toEqual([expect.objectContaining({ title: "Find the ledger", state: "open" })]);
            expect(pageRecords(t).find(({ type }) => type === "scene")!.sections).toEqual([
                expect.objectContaining({ heading: "place", body: "Harbor", provenance: [first.id] }),
                expect.objectContaining({ heading: "time", body: "Dawn", provenance: [first.id] }),
                expect.objectContaining({ heading: "state", body: "Searching", provenance: [first.id] }),
            ]);
            expect(runRecord(t)).toMatchObject({
                result: "recorded",
                eventId: first.id,
                receipt: { patchDeferred: true },
                labels: { [harbor.id]: harbor.title, [archive.id]: archive.title },
                usage: {
                    stages: [
                        { stage: "analysis", status: "ok", calls: 1 },
                        {
                            stage: "patch",
                            status: "deferred",
                            calls: 0,
                            inputTokens: 0,
                            outputTokens: 0,
                            durationMs: 0,
                        },
                    ],
                },
            });
            const firstReceipt = t.chat("k1")!.message[1].generationInfo?.memory;
            expect(firstReceipt).toMatchObject({ patchDeferred: true });
            await recordOnly(
                t,
                {
                    ...analysis({ summary: "The crew found a key." }),
                    pageCandidates: [candidate(harbor.id, "Found a key")],
                },
                writerInput(t, "m5"),
            );
            const second = eventRecord(t);
            expect(second.pendingPatch).toEqual({ targets: [{ pageId: "harbor", reason: "Found a key" }] });
            expect(runRecord(t).receipt).toMatchObject({ patchDeferred: true });
            expect(t.provider.requests).toHaveLength(2);
            expect(t.store.memory.readRecord("c", "k1", "pages", harbor.id)!.data).toEqual(harbor);

            const writes = vi.spyOn(t.store.memory, "write");
            const { terminal, patch } = await startPatch(
                t,
                { ...analysis({ summary: "The gate opened." }), pageCandidates: [candidate(harbor.id, "Opened gate")] },
                "m7",
            );
            expect(t.provider.asked(patch)).toContain('"events":[{"title"');
            expect(readEvent(t, first.id)).toEqual(first);
            expect(readEvent(t, second.id)).toEqual(second);
            patch.answer(
                JSON.stringify({ patches: [patchGate(harbor.id), patchGate(archive.id, "The ledger is here.")] }),
            );
            await finishRecording(t, terminal);
            const third = eventRecord(t);
            const closing = writes.mock.calls.filter(([, , , changes]) => changes.events?.length);
            expect(closing).toHaveLength(1);
            const changes = closing[0][3];
            expect(changes.events!.map(({ id }) => id)).toEqual([third.id, first.id, second.id]);
            expect(changes.pages).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        id: harbor.id,
                        sections: [expect.objectContaining({ body: "The gate opened." })],
                    }),
                    expect.objectContaining({
                        id: archive.id,
                        sections: [expect.objectContaining({ body: "The ledger is here." })],
                    }),
                ]),
            );
            expect(changes.runs).toEqual([
                expect.objectContaining({ id: runRecord(t).id, result: "recorded", eventId: third.id }),
            ]);
            expect(contents(t).events).toHaveLength(3);
            for (const { id } of contents(t).events) expect(readEvent(t, id)).not.toHaveProperty("pendingPatch");
            const saved = pageRecords(t);
            expect(saved.find(({ id }) => id === harbor.id)!.sections[0]).toMatchObject({
                body: "The gate opened.",
                provenance: [first.id, second.id, third.id],
                sources: [...first.sources, ...second.sources, ...third.sources],
            });
            expect(saved.find(({ id }) => id === harbor.id)!.history.at(-1)).toMatchObject({
                eventId: third.id,
                highlighted: true,
            });
            expect(saved.find(({ id }) => id === archive.id)!.sections[0]).toMatchObject({
                body: "The ledger is here.",
                provenance: [first.id],
                sources: first.sources,
            });
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
            expect(t.chat("k1")!.message[1].generationInfo?.memory).toEqual(firstReceipt);
            expect(t.provider.requests).toHaveLength(4);
        });

        it("does not count a targetless window or a repeat, preserving pending targets until a targeted window flushes", async () => {
            const t = batched({ patchBatchEvents: 2 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            writeMemory(t.store, "c", "k1", { pages: [harbor] });
            await recordOnly(t, { ...analysis(), pageCandidates: [candidate(harbor.id)] });
            const first = eventRecord(t);
            await recordOnly(
                t,
                { ...analysis(), pageCandidates: [candidate(harbor.id, "Repeated")] },
                writerInput(t, "m5"),
            );
            expect(eventRecord(t)).toMatchObject({ id: first.id, repeatCount: 1, pendingPatch: first.pendingPatch });
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
            await recordOnly(t, analysis({ summary: "The crew rested." }), writerInput(t, "m7"));
            expect(eventRecord(t)).not.toHaveProperty("pendingPatch");
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
            expect(readEvent(t, first.id).pendingPatch).toEqual(first.pendingPatch);
            t.write("k1", [
                {
                    op: "append",
                    anchor: { end: true },
                    messages: [m("m8", "A new clue.", "char"), m("m9", "Go on.", "user")],
                },
            ]);
            const { terminal, patch } = await startPatch(
                t,
                { ...analysis({ summary: "A new clue appeared." }), pageCandidates: [candidate(harbor.id)] },
                "m9",
            );
            const prompt = t.provider.asked(patch);
            expect(prompt).toContain("Cara promises to return.");
            expect(prompt).not.toContain("The crew rested.");
            patch.answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, terminal);
            expect(readEvent(t, first.id)).not.toHaveProperty("pendingPatch");
            expect(t.provider.requests).toHaveLength(5);
        });

        it.each([
            { trigger: "important event", enabled: true, outcome: "flushes" },
            { trigger: "important event", enabled: false, outcome: "defers" },
            { trigger: "created page", enabled: true, outcome: "flushes" },
            { trigger: "created page", enabled: false, outcome: "defers" },
            { trigger: "below-threshold event", enabled: true, outcome: "defers" },
        ])("$trigger $outcome with immediate important flushing $enabled", async ({ trigger, enabled, outcome }) => {
            const t = batched({
                patchBatchEvents: 10,
                patchFlushImportant: enabled,
                highlightMode: "important",
                highlightKinds: ["change"],
            });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
            earlier.grade = 9;
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier] });
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            request.answer(
                JSON.stringify({
                    ...analysis({
                        summary: "The archive opened.",
                        ...(trigger === "important event" ? { axes: { persistence: 2, change: 2, reach: 2 } } : {}),
                        ...(trigger === "below-threshold event"
                            ? { axes: { persistence: 2, change: 2, reach: 1 } }
                            : {}),
                    }),
                    pageCandidates: [trigger === "created page" ? create : candidate(harbor.id)],
                }),
            );
            if (outcome === "flushes") {
                const patch = await nextPatch(t, request.index + 1, terminal);
                const prompt = t.provider.asked(patch);
                expect(prompt).toContain('"reason":"From arrival');
                if (trigger === "created page") expect(prompt).toContain('"title":"Archive"');
                const archiveId =
                    trigger === "created page"
                        ? JSON.parse(
                              prompt
                                  .split("\n")
                                  .find((line) => line.startsWith('{"id":') && line.includes('"title":"Archive"'))!,
                          ).id
                        : undefined;
                if (archiveId) expect(t.store.memory.readRecord("c", "k1", "pages", archiveId)).toBeNull();
                patch.answer(
                    JSON.stringify({
                        patches: [
                            patchGate(harbor.id),
                            ...(archiveId ? [patchGate(archiveId, "The archive opened.")] : []),
                        ],
                    }),
                );
                await finishRecording(t, terminal);
                const current = eventRecord(t);
                expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
                expect(current).not.toHaveProperty("pendingPatch");
                const saved = pageRecords(t).find(({ id }) => id === harbor.id)!;
                expect(saved.sections[0]).toMatchObject({
                    provenance: archiveId ? [earlier.id] : [earlier.id, current.id],
                    sources: archiveId ? earlier.sources : [...earlier.sources, ...current.sources],
                });
                expect(saved.history.at(-1)).toMatchObject({
                    eventId: archiveId ? earlier.id : current.id,
                    highlighted: true,
                });
                if (archiveId) {
                    const archive = pageRecords(t).find(({ id }) => id === archiveId)!;
                    expect(archive.sections[0]).toMatchObject({
                        body: "The archive opened.",
                        provenance: [current.id],
                        sources: current.sources,
                    });
                    expect(archive.history[0]).toMatchObject({ kind: "create", eventId: current.id });
                }
            } else {
                await finishRecording(t, terminal);
                expect(readEvent(t, earlier.id)).toEqual({ ...earlier, createdRevision: 1 });
                expect(eventRecord(t).pendingPatch?.targets).toHaveLength(1);
                expect(runRecord(t).receipt).toMatchObject({ patchDeferred: true });
                expect(t.store.memory.readRecord("c", "k1", "pages", harbor.id)!.data).toEqual(harbor);
            }
            if (trigger === "below-threshold event") expect(eventRecord(t).grade).toBe(LIMITS.importantEventGrade - 1);
            expect(t.provider.requests).toHaveLength(outcome === "flushes" ? 2 : 1);
        });

        it.each([16, 17])("flushes only when the target union exceeds sixteen pages (%i pages)", async (count) => {
            const t = batched({ patchBatchEvents: 10 });
            const pages = locationPages(Array.from({ length: count }, (_, i) => `p${i}`));
            const earlier = pending(
                t,
                "arrival",
                [0, 1],
                pages.slice(0, 16).map(({ id }) => id),
            );
            writeMemory(t.store, "c", "k1", { pages, events: [earlier] });
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            request.answer(JSON.stringify({ ...analysis(), pageCandidates: [candidate(pages.at(-1)!.id)] }));
            if (count > 16) (await nextPatch(t, request.index + 1, terminal)).answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, terminal);
            expect(Boolean(readEvent(t, earlier.id).pendingPatch)).toBe(count === 16);
            expect(Boolean(eventRecord(t).pendingPatch)).toBe(count === 16);
            expect(t.provider.requests).toHaveLength(count === 16 ? 1 : 2);
        });

        it("keeps pending events and pages after a failed flush and retries only the patch", async () => {
            const t = batched({ patchBatchEvents: 2 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier] });
            const draft = {
                ...analysis({ openThreads: { add: [{ title: "Find the key", who: [] }], close: [], transitions: [] } }),
                pageCandidates: [candidate(harbor.id)],
            };
            const { terminal, patch } = await startPatch(t, draft);
            patch.fail("Patch unavailable");
            expect((await terminal).status).toMatchObject({ state: "failed", done: 0 });
            await t.service.drain();
            expect(contents(t).events.map(({ id }) => id)).toEqual([earlier.id]);
            expect(readEvent(t, earlier.id)).toEqual({ ...earlier, createdRevision: 1 });
            expect(pageRecords(t)).toEqual([harbor]);
            expect(contents(t).threads).toEqual([]);
            const failed = runRecord(t);
            expect(failed).toMatchObject({ result: "failed", receipt: { reason: "patchFailed" } });
            const auxiliary = flush(t);
            (await flushRequest(t, auxiliary, 2)).answer("This is not a patch answer.");
            expect(await auxiliary).toMatchObject({ outcome: "failed" });
            expect(runRecord(t)).toMatchObject({ kind: "flush", result: "failed" });
            const retryEnd = t.nextTerminal("k1");
            t.service.handOff(writerInput(t, "m5"));
            const retry = await nextPatch(t, 3, retryEnd);
            expect(retry.body.messages).toEqual(patch.body.messages);
            retry.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
            await finishRecording(t, retryEnd);
            expect(runRecord(t).analysis).toEqual(failed.analysis);
            expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
            expect(contents(t).threads).toEqual([expect.objectContaining({ title: "Find the key" })]);
            expect(t.provider.requests).toHaveLength(4);
        });

        it("names the setting to raise when a token limit cut a flush's answer off, and keeps its events waiting", async () => {
            const t = batched();
            const [harbor] = locationPages(["harbor"], "Harbor");
            const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier] });
            const error =
                'The model\'s answer was cut off at the output limit, so it was not used. Raise "Max Response Size" in the prompt preset.';
            // Thinking can use the whole limit and leave no text at all.
            for (const cut of ["", JSON.stringify({ patches: [patchGate(harbor.id)] }).slice(0, -5)]) {
                const flushed = flush(t);
                (await flushRequest(t, flushed)).answer(cut, "length");
                expect(await flushed).toEqual({ outcome: "failed", error });
                expect(runRecord(t)).toMatchObject({ kind: "flush", result: "failed", error });
                expect(runRecord(t).receipt).toMatchObject({ reason: "cutOff" });
            }
            expect(readEvent(t, earlier.id)).toEqual({ ...earlier, createdRevision: 1 });
            expect(pageRecords(t)).toEqual([harbor]);
        });

        it.each(["retracted", "event text edited", "source text edited"] as const)(
            "refuses a flush when an earlier event is %s while its call is held",
            async (change) => {
                const t = batched({ patchBatchEvents: 2 });
                const [harbor] = locationPages(["harbor"], "Harbor");
                const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
                writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier] });
                const { terminal, patch } = await startPatch(t, {
                    ...analysis(),
                    pageCandidates: [candidate(harbor.id)],
                });
                if (change === "source text edited")
                    t.write("k1", [{ op: "setText", id: "m2", text: "A changed arrival." }]);
                else
                    writeMemory(t.store, "c", "k1", {
                        events: [
                            {
                                ...earlier,
                                ...(change === "retracted"
                                    ? { status: "retracted" as const }
                                    : { summary: "An edited event." }),
                            },
                        ],
                    });
                const before = readMemoryRecords(t.store, "c", "k1");
                patch.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
                expect((await terminal).status).toMatchObject({ state: "skipped", reason: "windowChanged", done: 0 });
                await t.service.drain();
                expect(readMemoryRecords(t.store, "c", "k1")).toEqual(before);
                expect(runRecord(t).result).toBe("pending");
            },
        );

        it("leaves stale and re-record marked events pending while flushing an eligible event", async () => {
            const t = batched({ patchBatchEvents: 2 });
            const pages = locationPages(["stale-page", "marked-page", "live-page"]);
            const stale = pending(t, "stale", [0], [pages[0].id]);
            const marked = { ...pending(t, "marked", [1], [pages[1].id]), rerecord: true };
            const live = pending(t, "live", [0, 1], [pages[2].id]);
            writeMemory(t.store, "c", "k1", { pages, events: [stale, marked, live] });
            t.write("k1", [{ op: "setText", id: "m1", text: "Edited source" }]);
            // The live event cites only the unchanged reply.
            live.sources = live.sources.slice(1);
            writeMemory(t.store, "c", "k1", { events: [live] });
            const { terminal, patch } = await startPatch(t, {
                ...analysis(),
                pageCandidates: [candidate(pages[2].id)],
            });
            expect(t.provider.asked(patch)).toContain("Recorded live");
            expect(t.provider.asked(patch)).not.toContain("Recorded stale");
            expect(t.provider.asked(patch)).not.toContain("Recorded marked");
            patch.answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, terminal);
            expect(readEvent(t, stale.id)).toEqual({ ...stale, createdRevision: 1 });
            expect(readEvent(t, marked.id)).toEqual({ ...marked, createdRevision: 1 });
            expect(readEvent(t, live.id)).not.toHaveProperty("pendingPatch");
        });

        it("settles a pending event and stores the facts only it knew in one write", async () => {
            const t = batched({ patchBatchEvents: 2 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const knowledge = (fact: string, quote: string) => [
                { pageId: harbor.id, fact, stance: "knows" as const, quote },
            ];
            const old = {
                ...pending(t, "arrival", [0, 1], [harbor.id]),
                knowledge: knowledge("The mill is haunted", "The mill is haunted"),
            };
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [old] });
            const { terminal, patch } = await startPatch(t, {
                ...analysis({ knowledge: knowledge("Cara will return", "Char line 4 of the story.") }),
                pageCandidates: [candidate(harbor.id)],
            });
            patch.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
            await finishRecording(t, terminal);
            const { facts } = readMemoryRecords(t.store, "c", "k1");
            expect(facts.map(({ fact }) => fact)).toEqual(["The mill is haunted", "Cara will return"]);
            const settled = readEvent(t, old.id);
            expect(settled).not.toHaveProperty("pendingPatch");
            expect(settled.knowledge[0].factId).toBe(facts[0].id);
        });

        it("re-records a pending event once and defers its replacement as a new window", async () => {
            const t = batched({ patchBatchEvents: 2 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const old = { ...pending(t, "arrival", [0, 1], [harbor.id]), rerecord: true };
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [old] });
            const writes = vi.spyOn(t.store.memory, "write");
            const terminal = t.nextTerminal("k1");
            expect(t.service.record(writerInput(t), { through: "m2" }).outcome).toBe("queued");
            (await nextPatch(t, 0, terminal)).answer(
                JSON.stringify({ ...analysis({ summary: old.summary }), pageCandidates: [candidate(harbor.id)] }),
            );
            await finishRecording(t, terminal);
            const { pendingPatch, rerecord, ...retired } = old;
            expect(readEvent(t, old.id)).toEqual({ ...retired, status: "retracted", createdRevision: 1 });
            const replacement = contents(t).events.find(({ id }) => id !== old.id)!;
            expect(readEvent(t, replacement.id)).toMatchObject({
                status: "active",
                summary: old.summary,
                pendingPatch: { targets: [{ pageId: harbor.id, reason: "New facts" }] },
            });
            const closing = writes.mock.calls.filter(([, , , changes]) => changes.events?.length);
            expect(closing).toHaveLength(1);
            expect(closing[0][3].events!.map(({ id }) => id)).toEqual([replacement.id, old.id]);
            expect(runRecord(t).receipt).toMatchObject({ patchDeferred: true });
            expect(t.provider.requests).toHaveLength(1);
        });

        it("retains locked and trashed pending targets while settling deleted pages without a patch call", async () => {
            // Held targets never make a flush due; a batch of one flushes this window.
            const t = batched({ patchBatchEvents: 1 });
            const locked: MemoryPage = {
                ...memoryRecords(["locked"]).pages[0],
                type: "character",
                sections: CHARACTER_SECTION_SLOTS.map((heading) => ({
                    heading,
                    body: "Locked",
                    locked: true,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                })),
            };
            const trashed = { ...memoryRecords(["trashed"]).pages[0], trashedAt: 1 };
            const earlier = pending(t, "arrival", [0, 1], [locked.id, trashed.id, "gone"]);
            writeMemory(t.store, "c", "k1", { pages: [locked, trashed], events: [earlier] });
            await recordOnly(t, { ...analysis(), pageCandidates: [candidate(locked.id)] }, writerInput(t, "m5"));
            expect(readEvent(t, earlier.id).pendingPatch).toEqual({
                targets: earlier.pendingPatch!.targets.slice(0, 2),
            });
            expect(eventRecord(t)).not.toHaveProperty("pendingPatch");
            expect(runRecord(t).receipt!.refused).toEqual([
                { candidate: candidate(locked.id, "From arrival\nNew facts"), refusal: "allLocked" },
            ]);
            expect(t.store.memory.readRecord("c", "k1", "pages", locked.id)!.data).toEqual(locked);
            expect(t.store.memory.readRecord("c", "k1", "pages", trashed.id)!.data).toEqual(trashed);
            expect(t.provider.requests).toHaveLength(1);
        });

        it("flushes existing pending events when the batch setting returns to one", async () => {
            const t = batched();
            const [harbor] = locationPages(["harbor"], "Harbor");
            writeMemory(t.store, "c", "k1", { pages: [harbor] });
            await recordOnly(t, { ...analysis(), pageCandidates: [candidate(harbor.id)] });
            const earlier = eventRecord(t);
            setBatchSize(t, 1);
            const { terminal, patch } = await startPatch(t, {
                ...analysis({ summary: "The gate opened." }),
                pageCandidates: [candidate(harbor.id)],
            });
            expect(t.provider.asked(patch)).toContain("Cara promises to return.");
            patch.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
            await finishRecording(t, terminal);
            expect(readEvent(t, earlier.id)).not.toHaveProperty("pendingPatch");
            expect(pageRecords(t).find(({ id }) => id === harbor.id)!.sections[0].provenance).toEqual([
                earlier.id,
                eventRecord(t).id,
            ]);
            expect(t.provider.requests).toHaveLength(3);
        });

        it("records a historical window with its own patch while leaving later pending events alone", async () => {
            const t = batched({ patchBatchEvents: 10 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const later = pending(t, "later", [4, 5], [harbor.id]);
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [later] });
            const terminal = t.nextTerminal("k1");
            expect(t.service.record(writerInput(t), { through: "m2" }).outcome).toBe("queued");
            (await nextPatch(t, 0, terminal)).answer(JSON.stringify({ ...analysis(), pageCandidates: [create] }));
            const patch = await nextPatch(t, 1, terminal);
            expect(t.provider.asked(patch)).toContain('"title":"Archive"');
            expect(t.provider.asked(patch)).not.toContain("Recorded later");
            expect(t.provider.asked(patch)).not.toContain('"events":');
            patch.answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, terminal);
            expect(readEvent(t, later.id)).toEqual({ ...later, createdRevision: 1 });
            const recorded = contents(t).events.find(({ id }) => id !== later.id)!;
            expect(readEvent(t, recorded.id)).not.toHaveProperty("pendingPatch");
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
            expect(t.provider.requests).toHaveLength(2);
        });

        it("tests a window with its own patch without consuming or writing pending events", async () => {
            const t = batched({ patchBatchEvents: 10 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            const earlier = pending(t, "arrival", [0, 1], [harbor.id]);
            writeMemory(t.store, "c", "k1", { pages: [harbor], events: [earlier] });
            const before = readRecordSet(t.store.memory, "c", "k1");
            const beforeChat = t.chat("k1");
            const emit = vi.fn<RunningJob["emit"]>();
            const job = {
                id: "test-memory",
                context: {
                    characterId: "c",
                    chatId: "k1",
                    presetId: t.ids.presetId,
                    modelPresetId: t.ids.modelPresetId,
                    personaId: t.ids.personaId,
                    chatRevision: t.revision("k1")!,
                    input: "",
                },
                epoch: t.store.epoch(),
                signal: new AbortController().signal,
                hooks: { providers: [] },
                emit,
            } as unknown as RunningJob;
            const finished = runMemoryTest(job, {
                ...t.hostDeps,
                store: t.store,
                kinds: t.kinds,
                memoryTasks: t.service,
            } as unknown as GenerationRunnerDeps);
            const next = (index: number) =>
                Promise.race([
                    t.provider.request(index),
                    finished.then(() => {
                        throw new Error("Test run ended before its request");
                    }),
                ]);
            (await next(0)).answer(JSON.stringify({ ...analysis(), pageCandidates: [candidate(harbor.id)] }));
            const patch = await next(1);
            expect(t.provider.asked(patch)).not.toContain("Recorded arrival");
            expect(t.provider.asked(patch)).not.toContain('"events":');
            patch.answer(JSON.stringify({ patches: [patchGate(harbor.id, "Long".repeat(400))] }));
            await Promise.race([
                finished,
                t.provider.request(2).then(() => {
                    throw new Error("Unexpected compaction in test run");
                }),
            ]);
            expect(emit).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: "done",
                    result: expect.objectContaining({ outcome: "recorded", patchCalled: true }),
                }),
            );
            expect(readRecordSet(t.store.memory, "c", "k1")).toEqual(before);
            expect(t.chat("k1")).toEqual(beforeChat);
            expect(t.provider.requests).toHaveLength(2);
        });

        it("keeps the single-window prompt and stored records when batching is one and nothing is pending", async () => {
            const t = batched({ patchBatchEvents: 1 });
            const [harbor] = locationPages(["harbor"], "Harbor");
            writeMemory(t.store, "c", "k1", { pages: [harbor] });
            const draft = analysis();
            const { terminal, patch } = await startPatch(t, { ...draft, pageCandidates: [candidate(harbor.id)] }, "m3");
            const previous = {
                title: "The promise",
                summary: "Cara promises to return.",
                participants: [],
                storyTime: { text: "" },
                keyLines: [],
                stateChanges: [],
                knowledge: [],
                relationshipShifts: [],
            };
            expect(t.provider.asked(patch)).toContain(JSON.stringify(previous));
            expect(t.provider.asked(patch)).not.toContain('"events":');
            expect(t.provider.asked(patch)).not.toContain("a later event overrides an earlier one");
            patch.answer(JSON.stringify({ patches: [patchGate(harbor.id)] }));
            await finishRecording(t, terminal);
            const saved = eventRecord(t);
            expect(saved).toEqual({
                ...draft,
                id: expect.any(String),
                status: "active",
                writerRun: runRecord(t).id,
                sources: [0, 1].map((index) => ({
                    messageId: `m${index + 1}`,
                    index,
                    hash: messageSourceHash(t.chat("k1")!.message[index]),
                })),
                greeting: writerGreeting(t.jobScope("k1").db.characters[0] as character, t.chat("k1")!)!.source,
                createdRevision: expect.any(Number),
            });
            const savedHarbor = pageRecords(t).find(({ id }) => id === harbor.id)!;
            expect(savedHarbor).toEqual({
                ...harbor,
                sections: [
                    {
                        ...harbor.sections[0],
                        body: "The gate opened.",
                        provenance: [saved.id],
                        sources: saved.sources,
                        updatedAt: expect.any(Number),
                    },
                ],
                history: [
                    {
                        id: expect.any(String),
                        heading: "overview",
                        before: { body: "Harbor", provenance: [], sources: [] },
                        kind: "change",
                        eventId: saved.id,
                        at: expect.any(Number),
                        highlighted: false,
                    },
                ],
            });
            expect(contents(t).events).toHaveLength(1);
            expect(contents(t).threads).toEqual([]);
            expect(runRecord(t)).toMatchObject({
                result: "recorded",
                eventId: saved.id,
                patches: [patchGate(harbor.id)],
                receipt: { state: "recorded", refused: [], warnings: [] },
            });
            expect(runRecord(t)).not.toHaveProperty("input");
            expect(runRecord(t)).not.toHaveProperty("patchInput");
            expect(runRecord(t).receipt).not.toHaveProperty("patchDeferred");
            expect(t.chat("k1")!.message[1].generationInfo!.memory).toEqual(runRecord(t).receipt);
            expect(t.provider.requests).toHaveLength(2);
        });
    });

    describe("automatic Timeline chapters", () => {
        const limits = { taskDeadlineMs: 100, chapterStepMs: 20, chapterStepMarginMs: 10, maxWriterWindows: 1 };
        const chapter = { title: "Arrival", synopsis: "The crew reached the harbor." };
        const timeline = ({
            chapterAuto = true,
            priorEvents = 15,
            ...options
        }: {
            chapterAuto?: boolean;
            priorEvents?: number;
        } & Pick<HarnessOptions, "ignoreAbort" | "embeddingFail"> = {}) => {
            const t = structuredHarness({
                ...options,
                limits,
                hypaSettings: { structured: { cadence: "everyTurn", chapterAuto, eventsPerGroup: 3 } },
            });
            // One more recording gives two groups of three older events ahead of the newest ten.
            const messages = Array.from({ length: priorEvents }, (_, i) => m(`old-${i}`, `Earlier turn ${i}`, "char"));
            t.write("k1", [{ op: "append", anchor: { start: true }, messages }]);
            writeMemory(t.store, "c", "k1", {
                events: messages.map((message, index) =>
                    event(`e${index}`, [{ messageId: message.chatId!, index, hash: messageSourceHash(message) }]),
                ),
            });
            return t;
        };
        const beginChapter = async (t: Harness) => {
            const { request, terminal } = await beginAnalysis(t);
            request.answer(JSON.stringify(analysis()));
            return { request: await nextPatch(t, request.index + 1, terminal), terminal };
        };

        it("reports usageLogFailed after an automatic chapter commits but its log append fails", async () => {
            const t = timeline();
            const { request, terminal } = await beginChapter(t);
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            onTestFinished(() => warn.mockRestore());
            vi.spyOn(t.store.memory, "appendRun").mockImplementationOnce(() => {
                throw new Error("Chapter log unavailable");
            });
            request.answer(JSON.stringify(chapter));
            expect(await finishRecording(t, terminal)).toMatchObject({
                state: "done",
                reason: "usageLogFailed",
                count: 1,
                error: "1 chapter usage log entry could not be saved. Chapter results are preserved, but the Memory log is incomplete.",
            });
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [chapter] });
            expect(runRecord(t).kind).not.toBe("chapter");
            expect(warn).toHaveBeenCalledExactlyOnceWith("Could not append chapter run", {
                chaId: "c",
                chatId: "k1",
                error: "Chapter log unavailable",
            });
        });

        it("makes only the oldest ready chapter when the preset loaded for the recording enables it", async () => {
            const t = timeline();
            stageConnections(t, { chapter: "chapter" });
            const { request, terminal } = await beginAnalysis(t);
            t.replace("hypaV3Presets", (data) => {
                data.items[0].settings.structured.chapterAuto = false;
                return data;
            });
            request.answer(JSON.stringify(analysis()));
            const chapterRequest = await nextPatch(t, 1, terminal);
            const { revision } = contents(t);
            const startedAt = t.clock.now;
            expect(chapterRequest.body.model).toBe("chapter-model");
            t.clock.now += 9;
            chapterRequest.answer(JSON.stringify(chapter));
            const status = await finishRecording(t, terminal);
            expect(status).not.toHaveProperty("reason");
            expect(t.provider.requests).toHaveLength(2);
            expect(contents(t).revision).toBe(revision);
            expect(runRecord(t)).toMatchObject({
                kind: "chapter",
                result: "recorded",
                trigger: "auto",
                startedAt,
                durationMs: 9,
                subject: { kind: "chapter", events: 3, title: chapter.title },
            });
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({
                chapters: [{ ...chapter, events: [{ id: "e0" }, { id: "e1" }, { id: "e2" }] }],
            });
        });

        it.each([
            { when: "the preset disables chapters", chapterAuto: false },
            { when: "only the newest ten events exist", priorEvents: 9 },
            { when: "the task records no window", confirmedBefore: "m1", windows: 0 },
            { when: "another window is left", confirmedBefore: "m5", reason: "windowsLeft" },
            { when: "only the step deadline and margin remain", recordingMs: 70 },
        ])(
            "makes no chapter request when $when",
            async ({ chapterAuto, priorEvents, confirmedBefore = "m3", windows = 1, reason, recordingMs = 0 }) => {
                const t = timeline({ chapterAuto, priorEvents });
                const terminal = t.nextTerminal("k1");
                t.service.handOff(writerInput(t, confirmedBefore));
                if (windows) {
                    const request = await nextPatch(t, 0, terminal);
                    t.clock.now += recordingMs;
                    request.answer(JSON.stringify(analysis()));
                }
                const status = await finishRecording(t, terminal, windows);
                expect("reason" in status ? status.reason : undefined).toBe(reason);
                expect(t.provider.requests).toHaveLength(windows);
                expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
            },
        );

        it("finishes recording when its automatic chapter connection needs a tab", async () => {
            const t = timeline();
            stageConnections(t, { chapter: "plugin" });
            const { request, terminal } = await beginAnalysis(t);
            request.answer(JSON.stringify(analysis()));
            await finishRecording(t, terminal);
            expect(t.provider.requests).toHaveLength(1);
            expect(t.hostDeps.llm.runInJob).toHaveBeenCalledTimes(1);
            expect(runRecord(t).result).toBe("recorded");
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });

        it("keeps the recording's warming failure when the chapter reply fails", async () => {
            const t = timeline({ embeddingFail: true });
            const { request, terminal } = await beginChapter(t);
            request.fail("Chapter unavailable");
            expect(await finishRecording(t, terminal)).toMatchObject({
                reason: "warmingFailed",
                error: expect.stringContaining("the embedding provider is down"),
            });
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });

        it("finishes the recording when the chapter host fails with a request outstanding", async () => {
            const t = timeline({ ignoreAbort: true });
            const requests = vi.spyOn(t.hostDeps.llm, "runInJob");
            const { request, terminal } = await beginChapter(t);
            const [[writerHost], [chapterHost]] = requests.mock.calls;
            chapterHost.endJob("Chapter host stopped");
            expect(writerHost.signal.aborted).toBe(false);
            await turns(1);
            expect(t.service.status(ref("k1"))).toMatchObject({ state: "done", done: 1, total: 1 });
            request.answer(JSON.stringify(chapter));
            const status = await finishRecording(t, terminal);
            expect(status).not.toHaveProperty("reason");
            expect(status).not.toHaveProperty("error");
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });

        it.each([
            ["honors", false],
            ["ignores", true],
        ] as const)("ends the recording at the chapter deadline when the provider %s abort", async (_, ignoreAbort) => {
            const t = timeline({ ignoreAbort });
            const { request } = await beginChapter(t);
            await vi.advanceTimersByTimeAsync(limits.chapterStepMs - 1);
            expect(t.service.status(ref("k1"))?.state).toBe("running");
            await vi.advanceTimersByTimeAsync(1);
            const status = t.service.status(ref("k1"));
            expect(status).toMatchObject({ state: "done", done: 1, total: 1 });
            expect(status).not.toHaveProperty("reason");
            expect(status).not.toHaveProperty("error");
            expect(request.signal.aborted).toBe(true);
            const drained = vi.fn();
            const drain = t.service.drain().then(drained);
            if (ignoreAbort) {
                await turns(1);
                expect(drained).not.toHaveBeenCalled();
                request.answer(JSON.stringify(chapter));
            }
            await drain;
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });

        it("aborts the automatic chapter fetch when the recording is cancelled and releases capacity after settlement", async () => {
            const t = timeline();
            const { request, terminal } = await beginChapter(t);
            expect(request.signal.aborted).toBe(false);
            expect(t.service.aliveCount()).toBe(1);

            expect(t.service.cancel(ref("k1"))).toBe(true);
            expect(request.signal.aborted).toBe(true);
            expect((await terminal).status).toMatchObject({ state: "cancelled", reason: "cancelled" });
            await t.service.drain();
            expect(t.service.aliveCount()).toBe(0);
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });

        it("stays cancelled when a chapter answer arrives after cancellation", async () => {
            const t = timeline({ ignoreAbort: true });
            const { request, terminal } = await beginChapter(t);
            expect(t.service.cancel(ref("k1"))).toBe(true);
            expect(request.signal.aborted).toBe(true);
            const cancelled = (await terminal).status;
            expect(cancelled).toMatchObject({ state: "cancelled", reason: "cancelled", done: 1, total: 1 });
            request.answer(JSON.stringify(chapter));
            await t.service.drain();
            expect(t.service.status(ref("k1"))).toEqual(cancelled);
            expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
        });
    });
});
