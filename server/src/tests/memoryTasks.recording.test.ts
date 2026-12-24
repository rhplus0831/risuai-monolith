// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../../../shared/llm.ts";
import { type MemoryPage, STRUCTURED_MEMORY_LIMITS as LIMITS } from "../../../shared/structuredMemory.ts";
import {
    reconcileEvents,
    reconcileMessageChanges,
    withUnsupportedSections,
} from "../prompt/memory/structured/reconcile.ts";
import { type MemoryEventWrite, messageSourceHash } from "../data/memoryStore.ts";
import { HypaProcesser } from "../prompt/embeddings.ts";
import { createMemoryTasks, type MemoryTaskEvent, type StructuredMemoryWriter } from "../prompt/memory/memoryTasks.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { measureInputBreakdown } from "../prompt/memory/structured/usage.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    PROXY_KEY,
    MEMORY_KEY,
    REQUEST_TRIGGER,
    TERMINAL,
    deferred,
    turns,
    m,
    ref,
    cleanups,
    type HarnessOptions,
    harness,
    type Harness,
    handOff,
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
    answerAnalysis,
    pageRecords,
    nextPatch,
    finishRecording,
    recordOnly,
    CHAT_ADDITIONAL,
    stageConnections,
} from "./memoryTasksHarness.ts";

// Structured Memory task admission, recording windows, repairs, commit fences, and lifecycle.

describe("structured memory tasks", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    const record = (t: Harness, call: WriterCall) => {
        const id = call.window.sources.at(-1)!.messageId;
        const committed = call.commit(contents(t).revision, { events: [event(id, call.window.sources)] });
        expect(committed.outcome).toBe("committed");
        return { outcome: "recorded" as const };
    };
    const ids = (call: WriterCall) => call.window.messages.map((message) => message.chatId);

    it("finishes with zero model calls when active and retracted rerecord events already cover the chat", async () => {
        const t = structuredHarness();
        const sources = t
            .chat("k1")!
            .message.slice(0, 6)
            .map((message, index) => ({
                messageId: message.chatId!,
                index,
                hash: messageSourceHash(message),
            }));
        writeMemory(t.store, "c", "k1", {
            events: [
                event("first", sources.slice(0, 2)),
                event("second", sources.slice(2, 4)),
                { ...event("third", sources.slice(4), "retracted"), rerecord: true },
            ],
        });
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t));
        expect((await terminal).status).toMatchObject({ state: "done", done: 0, total: 0 });
        await t.service.drain();
        expect(t.provider.requests).toEqual([]);
    });

    it.each(["rewritten", "removed"])("reports a repairGap when a %s source lost its repair notice", async (change) => {
        const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn" } } });
        const messages = t.chat("k1")!.message.slice(0, 2);
        const old = event(
            "old",
            messages.map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
        );
        writeMemory(t.store, "c", "k1", { events: [old] });
        // No reconciliation listener: model a lost post-commit notice or suppressed reroll repair.
        t.write(
            "k1",
            change === "removed"
                ? [{ op: "remove", ids: ["m2"] }]
                : [{ op: "setText", id: "m2", text: "Rerolled reply" }],
        );
        expect(eventRecord(t)).not.toHaveProperty("rerecord");
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        expect((await terminal).status).toMatchObject({
            state: "done",
            reason: "repairGap",
            count: 1,
            error: "1 memory event is out of date after a message rewrite, reroll, or removal. Review or re-record them in the Memory panel.",
        });
        await t.service.drain();
        expect(t.provider.requests).toEqual([]);
        expect(eventRecord(t)).toMatchObject(old);
    });

    it("keeps input and output usage by stage through batched compaction and single-section fallbacks", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: {
                    cadence: "everyTurn",
                    fineTuning: true,
                    analysisPrompt: "<|im_start|>user<|im_sep|>{{slot::scene}}\n--\n{{slot::messages}}<|im_end|>",
                    patchPrompt: "<|im_start|>user<|im_sep|>{{slot::cast}}\n--\n{{slot::previous}}<|im_end|>",
                },
            },
        });
        stageConnections(t);
        vi.mocked(t.hostDeps.llm.runInJob).mockRestore();
        const request = t.hostDeps.llm.runInJob.bind(t.hostDeps.llm);
        vi.spyOn(t.hostDeps.llm, "runInJob").mockImplementation(async (spec) => ({
            ...(await request(spec)),
            model: undefined,
        }));
        const model = "xcustom:::12345678-abcd-4000-8000-123456789abc";
        const modelName = "Story recorder";
        t.replace("customModels", () => [
            {
                id: model,
                internalId: "story-recorder",
                name: modelName,
                url: "https://mock.test/v1/chat/completions",
                format: LLMFormat.OpenAICompatible,
                tokenizer: LLMTokenizer.tiktokenCl100kBase,
                flags: [LLMFlags.hasFullSystemPrompt],
                params: "",
            },
        ]);
        t.replace("modelProfiles", (profiles) =>
            profiles.map((profile: { id: string }) =>
                profile.id === "chat" ? { ...profile, modelId: model } : profile,
            ),
        );
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [page] });

        const startedAt = t.clock.now;
        const { request: analysisRequest, terminal } = await beginAnalysis(t);
        expect(analysisRequest.body.model).toBe("story-recorder");
        expect(runRecord(t)).toMatchObject({ startedAt, trigger: "auto", model, modelName });
        const analysisAnswer = JSON.stringify({
            ...analysis(),
            pageCandidates: [{ targetId: page.id, confidence: 1, reason: "New facts" }],
        });
        t.clock.now += 7;
        analysisRequest.answer(analysisAnswer);
        const patchRequest = await nextPatch(t, 1, terminal);
        const patchAnswer = JSON.stringify({
            patches: ["overview", "currentState"].map((heading) => ({
                pageId: page.id,
                heading,
                op: "upsert",
                body: "x".repeat(1201),
            })),
        });
        t.clock.now += 11;
        patchRequest.answer(patchAnswer);
        const batch = await nextPatch(t, 2, terminal);
        t.clock.now += 13;
        batch.answer("Unreadable");
        const first = await nextPatch(t, 3, terminal);
        const compactAnswer = '{"body":"Short"}';
        t.clock.now += 17;
        first.answer(compactAnswer);
        const second = await nextPatch(t, 4, terminal);
        t.clock.now += 19;
        second.fail("Compaction unavailable");
        await finishRecording(t, terminal);

        const countInput = ({ body }: typeof analysisRequest) =>
            body.messages.reduce((sum: number, { content }: OpenAIChat) => sum + content.length + CHAT_ADDITIONAL, 0);
        const [scene, messages] = t.provider.asked(analysisRequest).split("\n--\n");
        const [cast, previous] = t.provider.asked(patchRequest).split("\n--\n");
        const compactInput = countInput(batch) + countInput(first) + countInput(second);
        const batchData = t.provider.asked(batch).split("\nSections:\n")[1].length;
        const compactData = [first, second].reduce((sum, request) => {
            const data = t.provider.asked(request).split("\nPage:\n")[1].split("\n\nSection:\n");
            return sum + data[0].length + data[1].length;
        }, batchData);
        const run = runRecord(t);
        expect(run).toMatchObject({
            startedAt,
            trigger: "auto",
            durationMs: 67,
            stageModels: { analysis: model, patch: "reverse_proxy", compact: "reverse_proxy" },
            model,
            modelName,
            labels: { harbor: page.title },
        });
        expect(run.usage!.stages).toEqual([
            {
                stage: "analysis",
                model,
                modelName,
                calls: 1,
                status: "ok",
                durationMs: 7,
                inputTokens: countInput(analysisRequest),
                outputTokens: analysisAnswer.length,
                inputBreakdown: {
                    system: CHAT_ADDITIONAL + "\n--\n".length,
                    scene: scene.length,
                    messages: messages.length,
                },
            },
            {
                stage: "patch",
                model: "reverse_proxy",
                modelName: expect.any(String),
                calls: 1,
                status: "ok",
                durationMs: 11,
                inputTokens: countInput(patchRequest),
                outputTokens: patchAnswer.length,
                inputBreakdown: {
                    system: CHAT_ADDITIONAL + "\n--\n".length,
                    cast: cast.length,
                    previous: previous.length,
                },
            },
            {
                stage: "compact",
                model: "reverse_proxy",
                modelName: expect.any(String),
                calls: 3,
                status: "ok",
                durationMs: 49,
                inputTokens: compactInput,
                outputTokens: "Unreadable".length + compactAnswer.length,
                inputBreakdown: { system: compactInput - compactData, sections: compactData },
            },
        ]);
        expect(run.inputTokens).toBe(run.usage!.stages.reduce((total, stage) => total + stage.inputTokens, 0));
        expect(run.outputTokens).toBe(run.usage!.stages.reduce((total, stage) => total + stage.outputTokens, 0));
    });

    it("allocates Google counts by UTF-8 bytes without extra tokenizer calls", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: {
                    cadence: "everyTurn",
                    fineTuning: true,
                    analysisPrompt:
                        "<|im_start|>system<|im_sep|>S<|im_end|>\n" +
                        "<|im_start|>user<|im_sep|>{{slot::scene}}\n--\n{{slot::messages}}<|im_end|>",
                },
            },
        });
        t.write("k1", [{ op: "setText", id: "m2", text: "한글🙂".repeat(10) }]);
        const input = writerInput(t, "m3");
        Object.assign(input.tokenPolicy.tokenizer, {
            aiModel: "gemini-test",
            googleClaudeTokenizing: true,
            model: { tokenizer: LLMTokenizer.GoogleCloud },
        });
        const count = vi.spyOn(t.hostDeps.tokens, "count").mockResolvedValue(7);
        const { request, terminal } = await beginAnalysis(t, input);
        const answer = JSON.stringify(analysis());
        request.answer(answer);
        await finishRecording(t, terminal);
        const [system, user] = request.body.messages.map(({ content }: OpenAIChat) => content);
        expect(count.mock.calls.map(([text]) => text)).toEqual([system, user, answer]);
        const run = runRecord(t);
        expect(run.inputTokens).toBe(2 * (7 + CHAT_ADDITIONAL));
        expect(run.usage!.stages).toMatchObject([
            {
                stage: "analysis",
                calls: 1,
                inputTokens: run.inputTokens,
                outputTokens: 7,
                inputBreakdown: { system: 0, scene: 7, messages: 13, estimated: true },
            },
        ]);
    });

    it("counts unique local slot texts in parallel and charges every occurrence", async () => {
        const shared = deferred<number>();
        const distinct = deferred<number>();
        const host = { tokenize: vi.fn((text: string) => (text === "shared" ? shared.promise : distinct.promise)) };
        const measured = measureInputBreakdown({
            callInputTokens: 8,
            formated: [],
            slotOccurrences: [
                { name: "cast", text: "shared" },
                { name: "messages", text: "shared" },
                { name: "messages", text: "shared" },
                { name: "scene", text: "distinct" },
            ],
            host,
        });
        expect(host.tokenize.mock.calls).toEqual([["shared"], ["distinct"]]);
        shared.resolve(3);
        distinct.resolve(2);
        await expect(measured).resolves.toEqual({ cast: 3, messages: 6, scene: 2, system: 0 });
    });

    it("bounds the number and length of recorded entity labels", async () => {
        const t = structuredHarness();
        const ids = Array.from({ length: 33 }, (_, index) => `page-${index}`);
        const pages = memoryRecords(ids).pages.map((page) => ({
            ...page,
            title: page.id + "x".repeat(LIMITS.labelChars),
        }));
        writeMemory(t.store, "c", "k1", { pages });
        await recordOnly(
            t,
            analysis({
                participants: ids.slice(0, 16),
                stateChanges: ids
                    .slice(16, 24)
                    .map((pageId) => ({ pageId, section: "Gate", before: "", after: "Open", quote: "unverified" })),
                knowledge: [
                    { pageId: ids[24], fact: "A secret", stance: "knows", quote: "unverified", knowers: ids.slice(25) },
                ],
            }),
        );
        const labels = runRecord(t).labels!;
        expect(Object.keys(labels)).toHaveLength(32);
        expect(Object.values(labels).every((title) => title.length === LIMITS.labelChars)).toBe(true);
        expect(pages.filter(({ id, title }) => labels[id] === title.slice(0, LIMITS.labelChars))).toHaveLength(32);
    });

    it("snapshots a participant title when its page is trashed during analysis", async () => {
        const t = structuredHarness();
        const [page] = memoryRecords(["gate"], "North Gate").pages;
        writeMemory(t.store, "c", "k1", { pages: [page] });

        const { request, terminal } = await beginAnalysis(t);
        writeMemory(t.store, "c", "k1", { pages: [{ ...page, trashedAt: t.clock.now }] });
        request.answer(JSON.stringify(analysis({ participants: [page.id] })));
        await finishRecording(t, terminal);

        expect(runRecord(t)).toMatchObject({ result: "recorded", labels: { [page.id]: "North Gate" } });
    });

    it("keeps a cancelled recording charged until its outstanding local encode settles", async () => {
        const t = structuredHarness();
        const entered = deferred();
        const release = deferred();
        const encode = t.tokenizers.encode;
        const held = vi.spyOn(t.tokenizers, "encode").mockImplementationOnce(async (...args) => {
            entered.resolve();
            await release.promise;
            return encode(...args);
        });
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        try {
            await Promise.race([
                entered.promise,
                terminal.then(({ status }) => {
                    throw new Error(`Recording ended before the local encode: ${JSON.stringify(status)}`);
                }),
                t.provider.request(0).then(() => {
                    throw new Error("The recording reached the provider before the local encode");
                }),
            ]);
            expect(t.service.cancel(ref("k1"))).toBe(true);
            expect((await terminal).status).toMatchObject({ state: "cancelled", reason: "cancelled" });
            await turns(1);
            expect(t.service.aliveCount()).toBe(1);

            release.resolve();
            await t.service.drain();
            expect(t.service.aliveCount()).toBe(0);
            expect(contents(t).events).toEqual([]);
        } finally {
            release.resolve();
            held.mockRestore();
        }
    });

    it("keeps recorded windows and stops the remaining recording when memory is turned off during analysis", async () => {
        const t = structuredHarness();
        const { request, terminal } = await beginAnalysis(t, writerInput(t, "m7"));
        request.answer(JSON.stringify(analysis()));
        const second = await nextPatch(t, 1, terminal);
        const saved = contents(t).events;
        expect(saved).toHaveLength(1);
        t.write("k1", [{ op: "meta", set: { memoryEnabled: false } }]);
        second.answer(JSON.stringify(analysis({ title: "A second promise", summary: "Cara changes the plan." })));

        await Promise.race([
            terminal,
            t.provider.request(2).then(() => {
                throw new Error("Another window started after memory was turned off");
            }),
        ]);
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "memoryOff", done: 1 });
        await t.service.drain();
        expect(contents(t).events).toEqual(saved);
        expect(t.provider.requests).toHaveLength(2);
    });

    /** The oldest events can form a chapter after the newest ten are set aside. */
    const chapterHarness = (options: HarnessOptions = {}) => {
        const t = structuredHarness({
            ...options,
            hypaSettings: { structured: { chapterAuto: true, eventsPerGroup: 3 } },
        });
        const messages = Array.from({ length: 15 }, (_, i) => m(`old-${i}`, `Earlier turn ${i}`, "char"));
        t.write("k1", [{ op: "append", anchor: { start: true }, messages }]);
        writeMemory(t.store, "c", "k1", {
            events: messages.map((message, index) =>
                event(`e${index}`, [{ messageId: message.chatId!, index, hash: messageSourceHash(message) }]),
            ),
        });
        return t;
    };

    it.each([
        { change: "the memory switch is turned off", set: { memoryEnabled: false } },
        { change: "the memory mode changes", set: { memoryMode: "hypaV3" as const } },
    ])("keeps a finished recording and skips the automatic chapter when $change", async ({ set }) => {
        const t = chapterHarness();
        t.service.onStatus(({ status }) => {
            if (status.state === "running" && status.done === 1) t.write("k1", [{ op: "meta", set }]);
        });
        await recordOnly(t, analysis());

        expect(contents(t).events).toHaveLength(16);
        expect(runRecord(t)).toMatchObject({ result: "recorded" });
        expect(t.provider.requests).toHaveLength(1);
        expect(t.store.memory.chapters.list("c", "k1")).toMatchObject({ chapters: [] });
    });

    it.each([
        {
            outcome: "a trashed chat logs no run",
            end: (t: Harness) => {
                const target = { characterId: "c", chatId: "k1", revision: t.revision("k1")! };
                const answer = t.store.changeChatTrash("trash", target, t.store.epoch(), () => false);
                expect(answer).not.toHaveProperty("error");
            },
            runs: ["writer"],
            writes: 0,
        },
        {
            outcome: "a trashed and permanently deleted chat logs no run",
            end: (t: Harness) => void deleteChatThroughTrash(t.store, "c", "k1"),
            runs: undefined,
            writes: 0,
        },
        {
            outcome: "an active chat logs a failed run",
            end: (t: Harness) => void t.service.cancel(ref("k1")),
            runs: ["writer", "chapter"],
            writes: 1,
        },
    ])("$outcome for an automatic chapter request cancelled in flight", async ({ end, runs, writes }) => {
        const t = chapterHarness({ ignoreAbort: true });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());
        const { request, terminal } = await beginAnalysis(t);
        request.answer(JSON.stringify(analysis()));
        const chapterRequest = await nextPatch(t, 1, terminal);
        end(t);
        const before = t.store.writeCount();
        expect((await terminal).status).toMatchObject({ state: "cancelled", done: 1 });
        // The task has ended, but the provider still holds the chapter attempt.
        expect(chapterRequest.signal.aborted).toBe(true);
        expect(t.service.aliveCount()).toBe(1);
        chapterRequest.answer(JSON.stringify({ title: "Arrival", synopsis: "The crew reached the harbor." }));
        await t.service.drain();

        expect(t.service.aliveCount()).toBe(0);
        const saved = t.store.memory.readContents("c", "k1");
        expect(saved?.runs.map(({ kind }) => kind ?? "writer")).toEqual(runs);
        if (runs?.includes("chapter")) expect(runRecord(t)).toMatchObject({ kind: "chapter", result: "failed" });
        expect(t.store.writeCount()).toBe(before + writes);
        expect(warn).not.toHaveBeenCalled();
    });

    it.each(["structuredMemory", "hypaV3"] as const)(
        "admits a %s task by the stored chat mode under the opposite global selection",
        async (mode) => {
            const t = harness({ structuredWriter: async (call) => record(t, call) });
            t.replace("ui", (data) => ({
                ...data,
                memoryAlgorithmType: mode === "hypaV3" ? "structuredMemory" : "hypaV3",
            }));
            if (mode === "hypaV3") t.replace("memoryTranslateMedia", (data) => ({ ...data, hypaV3: false }));
            t.write("k1", [{ op: "meta", set: { memoryMode: mode } }]);
            const terminal = t.nextTerminal("k1");
            t.service.handOff(mode === "structuredMemory" ? writerInput(t, "m3") : t.input("k1", { entries: 2 }));
            if (mode === "hypaV3") {
                const request = await nextPatch(t, 0, terminal);
                request.answer("A remembered journey");
            }
            expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
            await t.service.drain();
            if (mode === "structuredMemory") expect(contents(t).events.map(({ id }) => id)).toEqual(["m2"]);
            else expect(t.summaries("k1")).toEqual(["A remembered journey"]);
        },
    );

    it.each(["structuredMemory", "hypaV3"] as const)(
        "skips a %s task when the stored mode disagrees, including a mode changed while queued",
        async (mode) => {
            for (const changeWhileQueued of [false, true]) {
                const t = structuredHarness({
                    structuredWriter: async () => {
                        throw new Error("An ineligible writer ran");
                    },
                });
                if (mode === "hypaV3") {
                    t.replace("ui", (data) => ({ ...data, memoryAlgorithmType: "hypaV3" }));
                    t.replace("memoryTranslateMedia", (data) => ({ ...data, hypaV3: true }));
                }
                t.write("k1", [{ op: "meta", set: { memoryMode: mode } }]);
                const input = mode === "structuredMemory" ? writerInput(t, "m3") : t.input("k1", { entries: 2 });
                const other = mode === "structuredMemory" ? "hypaV3" : "structuredMemory";
                const lease = await t.service.acquireSummaryWriter(ref("k1"), "hold-start");
                const terminal = t.nextTerminal("k1");
                if (!changeWhileQueued) t.write("k1", [{ op: "meta", set: { memoryMode: other } }]);
                t.service.handOff(input);
                expect(t.service.status(ref("k1"))?.state).toBe("queued");
                if (changeWhileQueued) t.write("k1", [{ op: "meta", set: { memoryMode: other } }]);
                lease.release();
                const ended = await Promise.race([
                    terminal,
                    t.provider.request(0).then(() => {
                        throw new Error("An ineligible summary request ran");
                    }),
                ]);
                expect(ended.status).toMatchObject({
                    state: "skipped",
                    reason: mode === "structuredMemory" ? "notStructuredMemory" : "notHypaV3",
                    done: 0,
                });
                await t.service.drain();
                expect(contents(t).events).toEqual([]);
                expect(t.summaries("k1")).toEqual([]);
            }
        },
    );

    it("keeps a queued Structured task valid when Legacy changes to the same explicit algorithm", async () => {
        const t = structuredHarness({ structuredWriter: async (call) => record(t, call) });
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "hold-start");
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        t.write("k1", [{ op: "meta", set: { memoryMode: "structuredMemory" } }]);
        lease.release();
        expect((await terminal).status).toMatchObject({ state: "done", done: 1 });
        expect(contents(t).events.map(({ id }) => id)).toEqual(["m2"]);
    });

    it("invalidates a queued Structured-mode task when its writer language changes under global HypaV3", async () => {
        const t = harness({
            structuredWriter: async () => {
                throw new Error("The stale writer ran");
            },
        });
        t.write("k1", [{ op: "meta", set: { memoryMode: "structuredMemory" } }]);
        const lease = await t.service.acquireSummaryWriter(ref("k1"), "hold-start");
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        t.write("k1", [{ op: "meta", set: { structuredMemoryLanguage: "Korean" } }]);
        lease.release();
        expect((await terminal).status).toMatchObject({ state: "skipped", reason: "staleInput", done: 0 });
        expect(contents(t).events).toEqual([]);
    });

    it("discards an in-flight HypaV3 summary without counting a save after the chat moves to Structured Memory", async () => {
        const t = harness();
        t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
        writeMemory(t.store, "c", "k1", { events: [event("dormant", [])] });
        const terminal = t.nextTerminal("k1");
        handOff(t, "k1", { entries: 4 });
        const request = await nextPatch(t, 0, terminal);
        t.write("k1", [{ op: "meta", set: { memoryMode: "structuredMemory" } }]);
        const before = t.chat("k1");
        expect(request.signal.aborted).toBe(false);
        request.answer("This result is now obsolete");
        const ended = await Promise.race([
            terminal,
            t.provider.request(1).then(() => {
                throw new Error("An obsolete task requested another summary");
            }),
        ]);
        await t.service.drain();
        expect(ended.status).toMatchObject({ state: "skipped", reason: "notHypaV3", done: 0 });
        expect(ended.status).not.toHaveProperty("lastCommittedRevision");
        expect(t.events.every(({ status }) => status.done === 0)).toBe(true);
        expect(t.chat("k1")).toEqual(before);
        expect(t.summaries("k1")).toEqual([]);
        expect(t.provider.requests).toHaveLength(1);
    });

    it("leaves a screened repair marked automatically and records it on a person's explicit start", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", screening: { refusal: ["cannot help"], format: [] } } },
        });
        t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
        const sources = t
            .chat("k1")!
            .message.slice(0, 2)
            .map((message, index) => ({ messageId: message.chatId!, index, hash: messageSourceHash(message) }));
        writeMemory(t.store, "c", "k1", { events: [event("old", sources)] });
        t.write("k1", [{ op: "setText", id: "m2", text: "I CANNOT HELP with that" }]);
        const marked = eventRecord(t);
        expect(marked.rerecord).toBe(true);
        const automatic = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        await Promise.race([
            automatic,
            t.provider.request(0).then(() => {
                throw new Error("Automatic writer read the screened repair");
            }),
        ]);
        await t.service.drain();
        expect(t.provider.requests).toEqual([]);
        expect(eventRecord(t)).toEqual(marked);
        const manual = t.nextTerminal("k1");
        expect(t.service.record(writerInput(t, "m3"), { through: "m2" }).outcome).toBe("queued");
        const request = await nextPatch(t, 0, manual);
        expect(t.provider.asked(request)).toContain("I CANNOT HELP with that");
        request.answer(JSON.stringify(analysis()));
        await finishRecording(t, manual);
        expect(runRecord(t).trigger).toBe("rerecord");
        expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
        expect(t.store.memory.readRecord("c", "k1", "events", "old")!.data.status).toBe("retracted");
    });

    it("automatically re-records an edited confirmed event at hand-off and retires it only with the replacement", async () => {
        const arrival = deferred<WriterCall>();
        const release = deferred<{ outcome: "recorded" }>();
        const t = structuredHarness({
            structuredWriter: async (call) => {
                arrival.resolve(call);
                return release.promise;
            },
        });
        t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
        const sources = t
            .chat("k1")!
            .message.slice(0, 2)
            .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) }));
        const page = memoryRecords(["facts"], "Section A before the rewrite").pages[0];
        page.sections[0].heading = "A";
        page.sections[0].provenance = ["old"];
        page.sections[0].sources = sources;
        page.sections.push({ ...page.sections[0], heading: "B", body: "Section B stays unchanged" });
        writeMemory(t.store, "c", "k1", { events: [event("old", sources)], pages: [page] });
        const old = eventRecord(t);
        t.write("k1", [{ op: "setText", id: "m2", text: "Edited reply" }]);
        expect(eventRecord(t)).toEqual({ ...old, rerecord: true });
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        try {
            const call = await arriveOrEnd(arrival, terminal);
            expect(ids(call)).toEqual(["m1", "m2"]);
            expect(call.window.rerecords).toBe("old");
            expect(call.trigger).toBe("rerecord");
            expect(call.window.messages[1].data).toBe("Edited reply");
            expect(eventRecord(t)).toEqual({ ...old, rerecord: true });
            expect(pageRecords(t)).toEqual([page]);
            const updatedPage: MemoryPage = {
                ...page,
                sections: [
                    {
                        ...page.sections[0],
                        body: "The writer's new body for A",
                        provenance: ["old", "new"],
                        sources: call.window.sources,
                    },
                    page.sections[1],
                ],
            };
            expect(
                call.commit(contents(t).revision, {
                    events: [event("new", call.window.sources)],
                    pages: [updatedPage],
                }).outcome,
            ).toBe("committed");
            expect(t.store.memory.readRecord("c", "k1", "events", "old")!.data).toEqual({
                ...old,
                status: "retracted",
            });
            expect(contents(t).events.map(({ id, status }) => ({ id, status }))).toEqual([
                { id: "old", status: "retracted" },
                { id: "new", status: "active" },
            ]);
            expect(pageRecords(t)).toStrictEqual([
                {
                    ...updatedPage,
                    sections: [updatedPage.sections[0], { ...page.sections[1], unsupported: true }],
                },
            ]);
        } finally {
            release.resolve({ outcome: "recorded" });
        }
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
    });

    it("automatically re-records a confirmed group turn after a speaker-only patch", async () => {
        const calls: WriterCall[] = [];
        const t = structuredHarness({
            owner: {
                type: "group",
                characters: ["member-a", "member-b"],
                characterTalks: [1, 1],
                characterActive: [true, true],
            },
            structuredWriter: async (call) => {
                calls.push(call);
                return record(t, call);
            },
        });
        t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
        t.write("k1", [{ op: "patchMessage", id: "m2", set: { saying: "member-a" } }]);
        const original = t.chat("k1")!.message.slice(0, 2);
        const sources = original.map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: messageSourceHash(message),
        }));
        writeMemory(t.store, "c", "k1", { events: [event("old", sources)] });
        t.write("k1", [{ op: "patchMessage", id: "m2", set: { saying: "member-b" } }]);
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));

        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        await t.service.drain();
        expect(calls).toHaveLength(1);
        expect(calls[0].window.rerecords).toBe("old");
        expect(calls[0].window.messages).toEqual([original[0], { ...original[1], saying: "member-b" }]);
        expect(contents(t).events.map(({ id, status }) => ({ id, status }))).toEqual([
            { id: "old", status: "retracted" },
            { id: "m2", status: "active" },
        ]);
        expect(eventRecord(t).sources[1].hash).not.toBe(sources[1].hash);
    });

    it.each([
        { label: "a markup-only patch to a version 3 event", like: undefined, prose: false, rerecords: false },
        { label: "a markup-only patch to a version 2 event", like: "v2:", prose: false, rerecords: true },
        { label: "a prose edit to a version 3 event", like: undefined, prose: true, rerecords: true },
    ])("re-records automatically after $label only when its stored hash version reads a change", async (row) => {
        const calls: WriterCall[] = [];
        const t = structuredHarness({
            limits: { maxWriterWindows: 1 },
            structuredWriter: async (call) => {
                calls.push(call);
                return record(t, call);
            },
        });
        t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
        const messages = t.chat("k1")!.message;
        const sources = messages
            .slice(0, 2)
            .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m, row.like) }));
        writeMemory(t.store, "c", "k1", { events: [event("old", sources)] });
        const block = '<div class="am-illustration-projection"><img src="{{raw::cara.__am__.chat.e6470a96}}"></div>';
        const prose = row.prose ? "An edited reply." : messages[1].data;
        t.write("k1", [{ op: "patchMessage", id: "m2", set: { data: `${prose}\n\n${block}\n` } }]);
        const before = eventRecord(t);
        expect(Boolean(before.rerecord)).toBe(row.rerecords);
        const stored = t.chat("k1")!.message;
        expect(reconcileEvents([before], stored)[0].status).toBe(row.rerecords ? "stale" : "active");
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));

        const total = row.rerecords ? 1 : 0;
        expect((await terminal).status).toMatchObject({ state: "done", done: total, total });
        await t.service.drain();
        expect(calls.map(({ window }) => window.rerecords)).toEqual(row.rerecords ? ["old"] : []);
        if (!row.rerecords) {
            expect(eventRecord(t)).toEqual(before);
        }
    });

    it("spends no automatic writer call on manual cadence, restored text, or missing sources, and keeps their marks", async () => {
        for (const condition of ["manual", "restored", "missing"] as const) {
            const calls: WriterCall[] = [];
            const t = structuredHarness({
                hypaSettings: { structured: { cadence: condition === "manual" ? "manual" : "everyTurn" } },
                limits: { maxWriterWindows: 1 },
                structuredWriter: async (call) => {
                    calls.push(call);
                    return record(t, call);
                },
            });
            t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
            const messages = t.chat("k1")!.message;
            const sources = messages
                .slice(0, 2)
                .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) }));
            writeMemory(t.store, "c", "k1", { events: [event("old", sources)] });
            t.write("k1", [{ op: "setText", id: "m2", text: "Edited reply" }]);
            if (condition === "restored") t.write("k1", [{ op: "setText", id: "m2", text: messages[1].data }]);
            if (condition === "missing") t.write("k1", [{ op: "remove", ids: ["m1"] }]);
            const before = eventRecord(t);
            expect(before.rerecord).toBe(true);
            const terminal = t.nextTerminal("k1");
            t.service.handOff(writerInput(t, "m3"));
            expect((await terminal).status, condition).toMatchObject({ state: "done", done: 0, total: 0 });
            await t.service.drain();
            expect(calls, condition).toEqual([]);
            expect(eventRecord(t), condition).toEqual(before);
            if (condition === "manual") {
                const pressed = t.nextTerminal("k1");
                expect(t.service.record(writerInput(t, "m3"), { through: "m2" }).outcome).toBe("queued");
                expect((await pressed).status).toMatchObject({ state: "done", done: 1, total: 1 });
                expect(calls.map(({ window }) => window.rerecords)).toEqual(["old"]);
            }
        }
    });

    it("refuses a re-record's final commit when its old event was retracted, unmarked, or removed", async () => {
        for (const change of ["retracted", "unmarked", "removed"] as const) {
            const arrival = deferred<WriterCall>();
            const release = deferred<{ outcome: "skipped"; reason: string }>();
            const t = structuredHarness({
                structuredWriter: async (call) => {
                    arrival.resolve(call);
                    return release.promise;
                },
            });
            const sources = t
                .chat("k1")!
                .message.slice(0, 2)
                .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) }));
            writeMemory(t.store, "c", "k1", { events: [{ ...event("old", sources), rerecord: true }] });
            const terminal = t.nextTerminal("k1");
            expect(t.service.record(writerInput(t, "m3"), { through: "m2" }).outcome).toBe("queued");
            try {
                const call = await arriveOrEnd(arrival, terminal);
                expect(call.window.rerecords).toBe("old");
                const { rerecord, ...old } = eventRecord(t);
                writeMemory(
                    t.store,
                    "c",
                    "k1",
                    change === "removed"
                        ? { remove: { events: ["old"] } }
                        : {
                              events: [
                                  {
                                      ...old,
                                      ...(change === "retracted"
                                          ? { status: "retracted" as const, rerecord: true }
                                          : {}),
                                  },
                              ],
                          },
                );
                const before = contents(t);
                // Use the current revision: a generic revision conflict must not hide the lost intent.
                expect(
                    call.commit(before.revision, { events: [event("second", call.window.sources)] }),
                    change,
                ).toMatchObject({ outcome: "refused" });
                expect(contents(t), change).toEqual(before);
                expect(t.store.memory.readRecord("c", "k1", "events", "second")).toBeNull();
            } finally {
                release.resolve({ outcome: "skipped", reason: "finished" });
            }
            await terminal;
        }
    });

    it("adds evidence and holders from an earlier window without replacing a later fact", async () => {
        const t = structuredHarness();
        const later = event("later", [
            { messageId: "m4", index: 3, hash: messageSourceHash(t.chat("k1")!.message[3]) },
        ]);
        const fact = {
            id: "return",
            fact: "Cara returned to the castle.",
            visibility: "common" as const,
            subjectPageId: "castle",
            holders: [],
            quote: "Char line 4 of the story.",
            axes: { persistence: 1, change: 1, reach: 1 },
            grade: 3,
            provenance: [later.id],
            sources: later.sources,
            locked: false,
            updatedAt: 1,
        };
        writeMemory(t.store, "c", "k1", {
            events: [later],
            pages: memoryRecords(["farm", "castle", "cara"]).pages,
            facts: [fact],
        });
        const earlier = {
            pageId: "cara",
            factId: fact.id,
            fact: "Cara will return to the farm.",
            subjectPageId: "farm",
            quote: "Char line 2 of the story.",
            stance: "knows" as const,
            axes: { persistence: 2, change: 2, reach: 2 },
        };
        await recordOnly(t, analysis({ knowledge: [earlier] }));
        const recorded = eventRecord(t);
        expect(recorded.knowledge).toMatchObject([earlier]);
        expect(t.store.memory.readRecord("c", "k1", "facts", fact.id)?.data).toEqual({
            ...fact,
            provenance: [later.id, recorded.id],
            sources: [...later.sources, ...recorded.sources],
            holders: [{ pageId: "cara", stance: "knows", sinceEventId: recorded.id }],
        });
    });

    it("gives a hidden fact's text to no embedding model when the story tells it again", async () => {
        const t = structuredHarness();
        const hidden = {
            id: "hidden",
            fact: "The mill is haunted",
            visibility: "secret" as const,
            holders: [{ pageId: "cara", stance: "knows" as const }],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            suppressed: true,
            updatedAt: 1,
        };
        writeMemory(t.store, "c", "k1", { pages: memoryRecords(["cara", "farm"]).pages, facts: [hidden] });
        const quote = "Char line 2 of the story.";
        await recordOnly(t, analysis({ knowledge: [{ pageId: "farm", fact: hidden.fact, stance: "knows", quote }] }));
        expect(t.store.memory.readRecord("c", "k1", "facts", hidden.id)!.data).toMatchObject({
            suppressed: true,
            holders: [{ pageId: "cara" }, { pageId: "farm" }],
        });
        expect(t.embeddings.bodies).toHaveLength(1);
        expect(t.embeddings.bodies[0].input).not.toContain(hidden.fact);
    });

    describe("in a chat whose events know more than its empty fact list", () => {
        const oldEvent = (t: Harness, id: string, fact: string, from: number): MemoryEventWrite => ({
            ...event(
                id,
                t
                    .chat("k1")!
                    .message.slice(from, from + 2)
                    .map((message, index) => ({
                        messageId: message.chatId!,
                        index: from + index,
                        hash: messageSourceHash(message),
                    })),
            ),
            knowledge: [{ pageId: "cara", fact, stance: "knows", quote: fact, knowers: ["cara"] }],
        });
        const factRecords = (t: Harness) =>
            contents(t).facts.map(({ id }) => t.store.memory.readRecord("c", "k1", "facts", id)!.data);

        it("lists the old facts to the writer and stores them with the first new one, for good", async () => {
            const t = structuredHarness();
            const old = oldEvent(t, "old", "The mill is haunted", 0);
            writeMemory(t.store, "c", "k1", { events: [old], pages: memoryRecords(["cara", "farm"]).pages });
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            const listed = /\[(\S+)\] \(secret\) The mill is haunted/.exec(t.provider.asked(request));
            expect(listed).not.toBeNull();
            const quote = "Char line 4 of the story.";
            request.answer(
                JSON.stringify(
                    analysis({
                        knowledge: [
                            { pageId: "farm", factId: listed![1], fact: "", stance: "knows", quote },
                            { pageId: "cara", fact: "Cara will return", stance: "knows", quote },
                        ],
                    }),
                ),
            );
            await finishRecording(t, terminal);
            const recorded = eventRecord(t);
            const facts = factRecords(t);
            expect(facts).toMatchObject([
                {
                    id: listed![1],
                    fact: "The mill is haunted",
                    visibility: "secret",
                    holders: [
                        { pageId: "cara", stance: "knows", sinceEventId: "old" },
                        { pageId: "farm", stance: "knows", sinceEventId: recorded.id },
                    ],
                    provenance: ["old", recorded.id],
                },
                { fact: "Cara will return", provenance: [recorded.id] },
            ]);
            expect(eventRecord(t, 0)).toMatchObject({ ...old, knowledge: [{ factId: listed![1] }] });
            // Deleting every fact is final, also once the event that recorded the new one is gone.
            writeMemory(t.store, "c", "k1", { remove: { facts: facts.map(({ id }) => id), events: [recorded.id] } });
            expect(readMemoryRecords(t.store, "c", "k1").facts).toEqual([]);
        });

        it.each([
            ["is not listed", "first"],
            ["went with an event taken back during the answer", "first:0"],
        ])("keeps telling them when the answer names a fact that %s", async (_, factId) => {
            const t = structuredHarness();
            const first = oldEvent(t, "first", "The mill is haunted", 0);
            const second = oldEvent(t, "second", "The mill is haunted", 2);
            writeMemory(t.store, "c", "k1", { events: [first, second], pages: memoryRecords(["cara", "farm"]).pages });
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m7"));
            expect(t.provider.asked(request)).toContain("[first:0] (secret) The mill is haunted");
            writeMemory(t.store, "c", "k1", { events: [{ ...first, status: "retracted" }] });
            const quote = "Char line 6 of the story.";
            request.answer(
                JSON.stringify(analysis({ knowledge: [{ pageId: "farm", factId, fact: "", stance: "knows", quote }] })),
            );
            await finishRecording(t, terminal);
            expect(factRecords(t)).toMatchObject([
                { fact: "The mill is haunted", visibility: "secret", holders: [{ pageId: "cara" }] },
            ]);
            expect(readMemoryRecords(t.store, "c", "k1").facts).toEqual(factRecords(t));
        });

        it("stores them beside a re-recorded event, which keeps being replaced once", async () => {
            const t = structuredHarness({ limits: { maxWriterWindows: 1 } });
            const kept = oldEvent(t, "kept", "The gate is shut", 2);
            const marked = { ...oldEvent(t, "marked", "The mill is haunted", 0), rerecord: true };
            writeMemory(t.store, "c", "k1", { events: [marked, kept], pages: memoryRecords(["cara"]).pages });
            const terminal = t.nextTerminal("k1");
            expect(t.service.record(writerInput(t), { through: "m2" }).outcome).toBe("queued");
            const quote = "Char line 2 of the story.";
            (await nextPatch(t, 0, terminal)).answer(
                JSON.stringify(
                    analysis({ knowledge: [{ pageId: "cara", fact: "A light burns", stance: "knows", quote }] }),
                ),
            );
            await finishRecording(t, terminal);
            expect(contents(t).events.map(({ id, status }) => [id, status])).toEqual([
                ["marked", "retracted"],
                ["kept", "active"],
                [eventRecord(t).id, "active"],
            ]);
            expect(factRecords(t).map(({ fact, unsupported }) => [fact, !!unsupported])).toEqual(
                expect.arrayContaining([
                    ["The gate is shut", false],
                    ["The mill is haunted", true],
                    ["A light burns", false],
                ]),
            );
            expect(eventRecord(t, 1).knowledge[0].factId).toBeDefined();
        });
    });

    it.each(["active", "stale", "retracted"] as const)(
        "automatically repairs an earlier event without changing the present when the later event is %s",
        async (status) => {
            const t = structuredHarness();
            t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
            await recordOnly(t, {
                ...analysis({ summary: "We visited the old farm." }),
                scene: { place: "Old farm", time: "", state: "", participants: [] },
            });
            const old = eventRecord(t);
            const [farm, castle] = memoryRecords(["farm", "castle"]).pages;
            farm.title = "Old farm";
            farm.links = [castle.id];
            castle.title = "Castle";
            writeMemory(t.store, "c", "k1", { pages: [farm, castle] });
            await recordOnly(
                t,
                {
                    ...analysis({
                        summary: "We reached the castle and took up the watch.",
                        openThreads: {
                            add: [
                                { title: "Keep gate watch", who: [] },
                                { title: "Deliver the letter", who: [] },
                            ],
                            close: [],
                            transitions: [],
                        },
                    }),
                    scene: { place: "Castle", time: "", state: "", participants: [] },
                },
                writerInput(t, "m5"),
            );
            const later = { ...eventRecord(t), status };
            writeMemory(
                t.store,
                "c",
                "k1",
                withUnsupportedSections(t.store, { chaId: "c", chatId: "k1" }, { events: [later] }),
            );
            const pagesBefore = pageRecords(t);
            const threadsBefore = contents(t).threads.map(
                ({ id }) => t.store.memory.readRecord("c", "k1", "threads", id)!.data,
            );
            const scene = () => pageRecords(t).find(({ type }) => type === "scene")!;
            expect(scene().sections.find(({ heading }) => heading === "place")!.body).toBe("Castle");
            expect(threadsBefore.map(({ title, state }) => ({ title, state }))).toEqual([
                { title: "Keep gate watch", state: "open" },
                { title: "Deliver the letter", state: "open" },
            ]);

            t.write("k1", [{ op: "setText", id: "m2", text: "The old farm was red." }]);
            expect(t.store.memory.readRecord("c", "k1", "events", old.id)!.data.rerecord).toBe(true);
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            request.answer(
                JSON.stringify({
                    ...analysis({
                        summary: "The old farm was red, and its archive held the letter.",
                        relationshipShifts: [
                            { from: "castle", to: "farm", direction: "owns", note: "The castle owns the farm." },
                            {
                                from: "Archive",
                                to: "castle",
                                direction: "serves",
                                note: "The archive serves the castle.",
                            },
                        ],
                        openThreads: {
                            add: [{ title: "Reopen the farm", who: [] }],
                            close: [threadsBefore[0].id],
                            transitions: [{ threadId: threadsBefore[1].id, to: "paused" }],
                        },
                    }),
                    scene: { place: "Red old farm", time: "", state: "", participants: [] },
                    pageCandidates: [
                        { targetId: "castle", reason: "Historical ownership", confidence: 1 },
                        {
                            create: { type: "location", title: "Archive", aliases: [] },
                            reason: "Historical archive",
                            confidence: 1,
                        },
                    ],
                }),
            );
            const patch = await nextPatch(t, request.index + 1, terminal);
            const patchText = patch.body.messages.find((message: OpenAIChat) => message.role === "user")
                .content as string;
            const rows = patchText
                .split("\n\nEvent:\n")[0]
                .slice("Pages:\n".length)
                .split("\n")
                .map((line) => JSON.parse(line));
            const archiveId = rows.find(({ title }) => title === "Archive").id as string;
            patch.answer(
                JSON.stringify({
                    patches: [
                        {
                            pageId: "castle",
                            heading: "overview",
                            op: "upsert",
                            body: "An old farm gate replaces the castle gate.",
                        },
                        {
                            pageId: archiveId,
                            heading: "overview",
                            op: "upsert",
                            body: "The farm's archive held the letter.",
                        },
                    ],
                }),
            );
            await finishRecording(t, terminal);

            expect(scene().sections.find(({ heading }) => heading === "place")!.body).toBe("Castle");
            // Retiring the old event can still flag a section every supporting event of which is now retracted.
            const content = (pages: MemoryPage[]) =>
                status === "retracted"
                    ? pages.map((page) => ({
                          ...page,
                          sections: page.sections.map(({ unsupported, ...rest }) => rest),
                      }))
                    : pages;
            expect(content(pageRecords(t).filter(({ id }) => id !== archiveId))).toEqual(content(pagesBefore));
            expect(
                contents(t).threads.map(({ id }) => t.store.memory.readRecord("c", "k1", "threads", id)!.data),
            ).toEqual(threadsBefore);
            expect(t.store.memory.readRecord("c", "k1", "events", later.id)!.data).toEqual(later);
            expect(t.store.memory.readRecord("c", "k1", "events", old.id)!.data).toEqual({
                ...old,
                status: "retracted",
            });
            expect(contents(t).events).toHaveLength(3);
            const replacement = eventRecord(t);
            expect(replacement).toMatchObject({
                status: "active",
                summary: "The old farm was red, and its archive held the letter.",
                relationshipShifts: [
                    { from: "castle", to: "farm", direction: "owns", note: "The castle owns the farm." },
                    { from: archiveId, to: "castle", direction: "serves", note: "The archive serves the castle." },
                ],
            });
            expect(replacement.sources).toEqual(
                t
                    .chat("k1")!
                    .message.slice(0, 2)
                    .map((message, index) => ({
                        messageId: message.chatId!,
                        index,
                        hash: messageSourceHash(message),
                    })),
            );
            expect(replacement).not.toHaveProperty("rerecord");
            expect(t.store.memory.readRecord("c", "k1", "pages", archiveId)!.data).toMatchObject({
                title: "Archive",
                sections: [{ heading: "overview", body: "The farm's archive held the letter." }],
                links: ["castle"],
            });
        },
    );

    it("retries a marked repair only on a press and atomically replaces it without repeat merging or lost user marks", async () => {
        const t = structuredHarness({ limits: { maxWriterWindows: 1 } });
        await recordOnly(t, analysis());
        const old = { ...eventRecord(t), pinned: true, suppressed: true, userCorrected: true, rerecord: true };
        writeMemory(t.store, "c", "k1", { events: [old] });
        // An insertion makes the event stale while its original source hashes still match:
        // without the repair guard, the identical summary would merge as a repeat.
        t.write("k1", [{ op: "append", anchor: { after: "m1" }, messages: [m("inserted", "Wait", "user")] }]);
        // The automatic pass sees no ordinary work before m3; a repair must remain for a press.
        const autoEnd = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        expect((await autoEnd).status).toMatchObject({ state: "done", done: 0, total: 0 });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(1);
        const readOld = () => t.store.memory.readRecord("c", "k1", "events", old.id)!.data;
        expect(readOld()).toEqual(old);
        // A memory revision may expose neither half of the replacement on its own.
        const observer = new DatabaseSync(path.join(t.dir, "resources.sqlite"));
        cleanups.push(() => observer.close());
        observer.exec(`CREATE TRIGGER complete_repair BEFORE UPDATE ON memory_state
            WHEN (EXISTS (SELECT 1 FROM memory_events WHERE id = '${old.id}' AND status = 'retracted'))
                != (EXISTS (SELECT 1 FROM memory_events WHERE chatSeq = NEW.chatSeq AND id != '${old.id}'))
            BEGIN SELECT RAISE(ABORT, 'partial repair write'); END`);
        for (const fail of [true, false]) {
            const terminal = t.nextTerminal("k1");
            const index = t.provider.requests.length;
            expect(t.service.record(writerInput(t), { through: "m6" }).outcome).toBe("queued");
            const request = await nextPatch(t, index, terminal);
            expect(runRecord(t).window.map((s) => s.messageId)).toEqual(["m1", "m2"]);
            expect(readOld()).toEqual(old);
            if (fail) request.fail("Temporary provider failure");
            else request.answer(JSON.stringify(analysis())); // identical summary must still create a replacement
            expect((await terminal).status.state).toBe(fail ? "failed" : "done");
            await t.service.drain();
            if (fail) {
                expect(contents(t).events).toHaveLength(1);
                expect(readOld()).toEqual(old);
            }
        }
        expect(contents(t).events).toHaveLength(2);
        const { rerecord, ...retired } = old;
        expect(readOld()).toEqual({ ...retired, status: "retracted" });
        const replacement = contents(t).events.find(({ id }) => id !== old.id)!;
        const saved = t.store.memory.readRecord("c", "k1", "events", replacement.id)!.data;
        expect(saved).toMatchObject({
            status: "active",
            summary: old.summary,
            pinned: true,
            suppressed: true,
            userCorrected: true,
        });
        expect(saved).not.toHaveProperty("repeatCount");
        expect(saved).not.toHaveProperty("rerecord");
        const current = t.chat("k1")!.message;
        expect(saved.sources).toEqual(
            [0, 2].map((index) => ({
                messageId: current[index].chatId,
                index,
                hash: messageSourceHash(current[index]),
            })),
        );
        // A replacement and the retraction must be visible together at the transaction boundary.
        expect(runRecord(t)).toMatchObject({ result: "recorded", eventId: replacement.id });
    });

    it("patches recorded and failed receipts onto every assistant in a window without changing its evidence or other generation info", async () => {
        for (const outcome of ["recorded", "failed"] as const) {
            const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyK", cadenceTurns: 2 } } });
            const before = t.chat("k1")!.message;
            const hashes = before.map((message) => messageSourceHash(message));
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            // An edit during inference must survive the receipt's by-id patch.
            for (const id of ["m2", "m4"]) {
                t.write("k1", [
                    {
                        op: "patchMessage",
                        id,
                        set: {
                            generationInfo: { model: `reply-${id}`, inputTokens: 123, outputTokens: 45 },
                            time: 987,
                        },
                    },
                ]);
            }
            if (outcome === "recorded") request.answer(JSON.stringify(analysis()));
            else request.fail("Provider unavailable");
            const status = (await terminal).status;
            await t.service.drain();
            expect(status.state).toBe(outcome === "recorded" ? "done" : "failed");
            const stored = t.chat("k1")!.message;
            expect(stored.map((message) => messageSourceHash(message))).toEqual(hashes);
            const receipt = runRecord(t).receipt!;
            expect(receipt).toMatchObject(
                outcome === "recorded"
                    ? { state: "recorded", eventId: eventRecord(t).id }
                    : { state: "failed", reason: "requestFailed" },
            );
            for (const id of ["m2", "m4"]) {
                expect(stored.find((message) => message.chatId === id)).toMatchObject({
                    time: 987,
                    generationInfo: { model: `reply-${id}`, inputTokens: 123, outputTokens: 45, memory: receipt },
                });
            }
            expect(stored.filter((message) => !["m2", "m4"].includes(message.chatId!))).toEqual(
                before.filter((message) => !["m2", "m4"].includes(message.chatId!)),
            );
            expect(contents(t).events).toHaveLength(outcome === "recorded" ? 1 : 0);
            expect(status).toMatchObject({
                terminalRevision: t.revision("k1"),
                lastCommittedRevision: t.revision("k1"),
            });
        }
    });

    it("refuses the whole window when a generation owns any of its messages before analysis commits", async () => {
        for (const messageId of ["m1", "m2"]) {
            const t = structuredHarness();
            const { request, terminal } = await beginAnalysis(t);
            const before = t.chat("k1");
            t.lock.addToken("generation-token");
            t.lock.acquire(
                { characterId: "c", chatId: "k1", messageId },
                {
                    jobId: "generation",
                    generationId: "g",
                    token: "generation-token",
                },
            );
            request.answer(JSON.stringify(analysis()));
            expect((await terminal).status).toMatchObject({ state: "skipped", reason: "windowChanged", done: 0 });
            await t.service.drain();
            expect(contents(t).events).toEqual([]);
            expect(runRecord(t).result).toBe("pending");
            expect(t.chat("k1")).toEqual(before);
        }
    });

    it("records through the pressed newest reply and resumes past a pause in oldest-window order", async () => {
        for (const through of ["m6", undefined]) {
            const t = structuredHarness({ hypaSettings: { structured: { cadence: "manual" } } });
            if (through) t.write("k1", [{ op: "remove", ids: ["m7"] }]);
            writeMemory(t.store, "c", "k1", {
                runs: Array.from({ length: 5 }, (_, index) => ({
                    id: `failure-${index}`,
                    window: [],
                    model: "writer",
                    inputTokens: 0,
                    outputTokens: 0,
                    durationMs: 0,
                    result: "failed" as const,
                })),
            });
            const terminal = t.nextTerminal("k1");
            // This stale captured ceiling cannot confirm any turn by itself.
            expect(t.service.record(writerInput(t, "m1"), through ? { through } : {}).outcome).toBe("queued");
            for (const [index, assistant] of ["m2", "m4", "m6"].entries()) {
                const request = await Promise.race([
                    t.provider.request(index),
                    terminal.then(({ status }) => {
                        throw new Error(`Recording stopped: ${JSON.stringify(status)}`);
                    }),
                ]);
                expect(contents(t).events).toHaveLength(index);
                expect(runRecord(t).window.map((source) => source.messageId)).toEqual([`m${index * 2 + 1}`, assistant]);
                request.answer(JSON.stringify(analysis({ summary: `Turn ${index + 1}` })));
            }
            expect((await terminal).status).toMatchObject({ state: "done", done: 3, total: 3 });
            await t.service.drain();
            expect(
                contents(t).events.map(
                    (entry) => t.store.memory.readRecord("c", "k1", "events", entry.id)!.data.summary,
                ),
            ).toEqual(["Turn 1", "Turn 2", "Turn 3"]);
            expect(
                t
                    .chat("k1")!
                    .message.filter((message) => message.role === "char")
                    .map((message) => message.generationInfo?.memory?.state),
            ).toEqual(["recorded", "recorded", "recorded"]);
        }
    });

    it("keeps a queued message confirmation across a send hand-off until a later press clears it", async () => {
        for (const clear of [false, true]) {
            const t = structuredHarness();
            t.write("k1", [{ op: "remove", ids: ["m7"] }]);
            const input = writerInput(t, "m3");
            const running = await beginAnalysis(t, input);
            const queued = t.service.record(input, { through: "m6" });
            if (queued.outcome !== "queued") throw new Error(`Recording refused: ${queued.reason}`);
            t.service.handOff(input);
            if (clear) expect(t.service.record(input).outcome).toBe("queued");
            const terminal = t.nextEvent(
                ({ status }) => status.taskId === queued.status.taskId && TERMINAL.has(status.state),
            );

            running.request.answer(JSON.stringify(analysis()));
            expect((await running.terminal).status.state).toBe("done");
            for (let index = 1; ; index++) {
                const request = await Promise.race([t.provider.request(index), terminal.then(() => null)]);
                if (!request) break;
                request.answer(
                    JSON.stringify(
                        analysis({
                            summary: index === 1 ? "Rain floods the harbor." : "The villagers rebuild the bridge.",
                        }),
                    ),
                );
            }
            expect((await terminal).status).toMatchObject({ state: "done", done: clear ? 1 : 2 });
            await t.service.drain();
            const windows = contents(t).events.map(({ id }) =>
                t.store.memory.readRecord("c", "k1", "events", id)!.data.sources.map((source) => source.messageId),
            );
            expect(windows).toEqual(
                clear
                    ? [
                          ["m1", "m2"],
                          ["m3", "m4"],
                      ]
                    : [
                          ["m1", "m2"],
                          ["m3", "m4"],
                          ["m5", "m6"],
                      ],
            );
        }
    });

    it("keeps only window quotes, read without display markup, lists rejected evidence in the receipt, and warms reusable event vectors", async () => {
        const t = structuredHarness();
        t.write("k1", [
            { op: "setText", id: "m2", text: "Only yesterday." },
            {
                op: "setText",
                id: "m4",
                text: 'I <b>will</b> return.\n<div class="am-illustration-projection"><img src="x"></div>\nBefore {{inlay::picture}} after.',
            },
        ]);
        writeMemory(t.store, "c", "k1", {
            events: [
                event(
                    "earlier",
                    t
                        .chat("k1")!
                        .message.slice(0, 2)
                        .map((message, index) => ({
                            messageId: message.chatId!,
                            index,
                            hash: messageSourceHash(message),
                        })),
                ),
            ],
            pages: memoryRecords(["cara"]).pages,
        });
        const quotes = ["I will return.", "I shall return.", "Only yesterday."];
        const keyLines = quotes.map((text) => ({ speaker: "Cara", text }));
        keyLines.push({ speaker: "Cara", text: "Before [Image] after." });
        const stateChanges = quotes.map((quote) => ({
            pageId: "cara",
            section: "goals",
            before: "unsure",
            after: "return",
            quote,
        }));
        const knowledge = quotes.map((quote) => ({
            pageId: "cara",
            fact: "A return is promised",
            stance: "knows" as const,
            quote,
        }));
        const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
        expect(t.provider.asked(request)).toContain("Only yesterday.");
        expect(t.provider.asked(request)).toContain("Before [Image] after.");
        expect(t.provider.asked(request)).toContain("I will return.");
        expect(t.provider.asked(request)).not.toContain("am-illustration-projection");
        request.answer(
            JSON.stringify(analysis({ summary: "  A return is promised.  ", keyLines, stateChanges, knowledge })),
        );
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        await t.service.drain();
        const saved = eventRecord(t);
        expect(saved).toMatchObject({
            keyLines: [keyLines[0]],
            stateChanges: [stateChanges[0]],
            knowledge: [knowledge[0]],
        });
        expect(saved.knowledge[0].factId).toBe(contents(t).facts[0].id);
        expect(saved).not.toHaveProperty("grade");
        expect(runRecord(t).receipt?.unverified).toEqual([
            { kind: "keyLine", text: "I shall return.", reason: "quoteNotFound" },
            { kind: "keyLine", text: "Only yesterday.", reason: "quoteNotFound" },
            { kind: "keyLine", text: "Before [Image] after.", reason: "quoteNotFound" },
            { kind: "stateChange", text: "I shall return.", reason: "quoteNotFound" },
            { kind: "stateChange", text: "Only yesterday.", reason: "quoteNotFound" },
            { kind: "knowledge", text: "I shall return.", reason: "quoteNotFound" },
            { kind: "knowledge", text: "Only yesterday.", reason: "quoteNotFound" },
        ]);
        expect(t.embeddings.bodies).toEqual([
            { input: ["A return is promised.", "I will return.", "A return is promised"] },
        ]);
        const env = t.hostDeps.embeddings.forJob({
            db: t.jobScope("k1").db,
            supaMemoryKey: MEMORY_KEY,
            signal: new AbortController().signal,
        });
        const reader = new HypaProcesser(env, "ada");
        await reader.addText([saved.summary.trim(), ...saved.keyLines.map(({ text }) => text.trim())]);
        expect(reader.vectors.map(({ content }) => content)).toEqual(["A return is promised.", "I will return."]);
        expect(t.embeddings.bodies).toHaveLength(1);
    });

    it("merges repeats into only the last stored event and closes the repeated window", async () => {
        const t = structuredHarness();
        t.write("k1", [
            {
                op: "append",
                anchor: { end: true },
                messages: [m("m8", "Fourth reply", "char"), m("m9", "Confirm fourth reply", "user")],
            },
        ]);
        const input = writerInput(t, "m9");
        const { request, terminal } = await beginAnalysis(t, input);
        request.answer(JSON.stringify(analysis()));
        (await t.provider.request(1)).answer(
            JSON.stringify(analysis({ title: "Elsewhere", summary: "The ship sinks beneath a storm." })),
        );
        (await t.provider.request(2)).answer(JSON.stringify(analysis()));
        const fourth = await t.provider.request(3);
        expect(contents(t).events).toHaveLength(3);
        const first = eventRecord(t, 0);
        const last = eventRecord(t);
        writeMemory(t.store, "c", "k1", { events: [{ ...last, pinned: true }] });
        fourth.answer(
            JSON.stringify(
                analysis({ title: "Different proposed title", axes: { persistence: 3, change: 3, reach: 3 } }),
            ),
        );
        expect((await terminal).status).toMatchObject({ state: "done", done: 4, total: 4 });
        await t.service.drain();
        expect(contents(t).events).toHaveLength(3);
        expect(eventRecord(t, 0)).toEqual(first);
        expect(eventRecord(t)).toEqual({
            ...last,
            pinned: true,
            repeatCount: 1,
            sources: [
                ...last.sources,
                ...t
                    .chat("k1")!
                    .message.slice(6, 8)
                    .map((message, index) => ({
                        messageId: message.chatId!,
                        index: index + 6,
                        hash: messageSourceHash(message),
                    })),
            ],
        });
        expect(runRecord(t)).toMatchObject({ result: "recorded", eventId: last.id });
        const empty = t.nextTerminal("k1");
        t.service.handOff(input);
        expect((await empty).status).toMatchObject({ state: "done", done: 0, total: 0 });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(4);
    });

    it("closes threads only by a known non-ended id and stores new threads and final transitions", async () => {
        const t = structuredHarness();
        writeMemory(t.store, "c", "k1", {
            threads: [
                { id: "open", title: "Open promise", who: [], state: "open" },
                { id: "title-target", title: "Title only", who: [], state: "open" },
                { id: "done", title: "Done promise", who: [], state: "done", closedBy: "old" },
                { id: "cancelled", title: "Cancelled promise", who: [], state: "cancelled", closedBy: "old" },
                { id: "moving", title: "Moving promise", who: [], state: "partial" },
            ],
        });
        expect(
            await answerAnalysis(
                t,
                analysis({
                    openThreads: {
                        add: [{ title: "New promise", who: [] }],
                        close: ["open", "Title only", "missing", "done", "cancelled"],
                        transitions: [
                            { threadId: "moving", to: "progress" },
                            { threadId: "moving", to: "paused" },
                            { threadId: "done", to: "open" },
                        ],
                    },
                }),
            ),
        ).toMatchObject({ state: "done", done: 1 });
        const saved = eventRecord(t);
        const threads = contents(t).threads.map(({ id }) => t.store.memory.readRecord("c", "k1", "threads", id)!.data);
        expect(threads).toHaveLength(6);
        expect(threads).toEqual(
            expect.arrayContaining([
                { id: "open", title: "Open promise", who: [], state: "done", closedBy: saved.id },
                { id: "title-target", title: "Title only", who: [], state: "open" },
                { id: "done", title: "Done promise", who: [], state: "done", closedBy: "old" },
                { id: "cancelled", title: "Cancelled promise", who: [], state: "cancelled", closedBy: "old" },
                { id: "moving", title: "Moving promise", who: [], state: "paused" },
                { id: expect.any(String), title: "New promise", who: [], state: "open", openedBy: saved.id },
            ]),
        );
        expect(saved.openThreads).toEqual({
            add: [{ title: "New promise", who: [] }],
            close: ["open"],
            transitions: [{ threadId: "moving", to: "paused" }],
        });
        expect(runRecord(t).receipt?.warnings).toEqual([
            { kind: "unknownThread", detail: "Title only" },
            { kind: "unknownThread", detail: "missing" },
            { kind: "endedThread", detail: "done" },
            { kind: "endedThread", detail: "cancelled" },
            { kind: "endedThread", detail: "done" },
        ]);
        expect(runRecord(t).labels).toEqual({
            open: "Open promise",
            done: "Done promise",
            cancelled: "Cancelled promise",
            moving: "Moving promise",
        });
    });

    it("records uncovered windows in order, resumes after a service restart, and keeps chat revisions in statuses", async () => {
        const seen: (string | undefined)[][] = [];
        const writer: StructuredMemoryWriter = async (call) => {
            seen.push(ids(call));
            return record(t, call);
        };
        const t = structuredHarness({ structuredWriter: writer, limits: { maxWriterWindows: 1 } });
        const chatRevision = t.revision("k1");
        // Every status covers its cited message, including a retracted user and a stale assistant.
        t.store.memory.write(
            "c",
            "k1",
            { epoch: t.store.epoch(), baseRevision: contents(t).revision },
            {
                events: [
                    event("active", [{ messageId: "m1", index: 0, hash: messageSourceHash(t.chat("k1")!.message[0]) }]),
                    event(
                        "retracted",
                        [{ messageId: "m3", index: 2, hash: messageSourceHash(t.chat("k1")!.message[2]) }],
                        "retracted",
                    ),
                    event(
                        "stale",
                        [{ messageId: "m2", index: 1, hash: messageSourceHash(t.chat("k1")!.message[1]) }],
                        "stale",
                    ),
                ],
            },
        );
        const input = writerInput(t);
        const first = t.nextTerminal("k1");
        t.service.handOff(input);
        expect((await first).status).toMatchObject({
            kind: "structuredMemory",
            state: "done",
            done: 1,
            total: 1,
            reason: "windowsLeft",
            terminalRevision: chatRevision,
        });
        expect(seen).toEqual([["m4"]]);
        expect(t.service.status(ref("k1"))).toEqual((await first).status);
        expect(t.states("k1")).toContain("queued");
        expect(t.states("k1")).toContain("running");
        expect(t.events.every(({ status }) => status.kind === "structuredMemory")).toBe(true);
        expect((await first).status).not.toHaveProperty("lastCommittedRevision");
        expect(t.store.memory.readRecord("c", "k1", "events", "m4")?.data).toMatchObject({
            summary: "Recorded m4",
            sources: [{ messageId: "m4" }],
        });
        expect(t.revision("k1")).toBe(chatRevision);
        expect(contents(t).revision).not.toBe(chatRevision);
        t.service.beginShutdown();
        await t.service.drain();

        const restarted = createMemoryTasks({
            store: t.store,
            kinds: t.kinds,
            gate: t.gate,
            hostDeps: t.hostDeps,
            now: () => t.clock.now,
            structuredWriter: writer,
        });
        cleanups.push(async () => {
            restarted.beginShutdown();
            await restarted.drain();
        });
        const terminal = () =>
            new Promise<MemoryTaskEvent>((resolve) => {
                const off = restarted.onStatus((entry) => {
                    if (TERMINAL.has(entry.status.state)) {
                        off();
                        resolve(entry);
                    }
                });
            });
        const second = terminal();
        restarted.handOff(input);
        expect((await second).status).toMatchObject({
            state: "done",
            done: 1,
            total: 1,
            terminalRevision: chatRevision,
        });
        expect((await second).status).not.toHaveProperty("reason");
        expect(seen).toEqual([["m4"], ["m5", "m6"]]);
        const empty = terminal();
        restarted.handOff(input);
        expect((await empty).status).toMatchObject({ state: "done", done: 0, total: 0 });
        expect(seen).toHaveLength(2);
    });

    it.each(["hand-off", "press"] as const)(
        "keeps a %s behind the job's visible writer until its terminal",
        async (mode) => {
            const t = structuredHarness();
            const input = writerInput(t, "m3");
            const lease = await t.service.acquireSummaryWriter(ref("k1"), "record-job");
            const job = t.service.openJobStatus(input)!;
            job.progress(1, 2);
            const running = t.service.status(ref("k1"));
            expect(running).toMatchObject({ kind: "structuredMemory", state: "running", done: 1, total: 2 });
            if (mode === "hand-off") t.service.handOff(input);
            else expect(t.service.record(input, { through: "m2" }).outcome).toBe("queued");
            const before = [...t.events];
            lease.release();
            await turns();
            expect(t.provider.requests).toEqual([]);
            expect(t.events).toEqual(before);
            expect(t.states("k1")).toEqual(["running", "running"]);
            expect(t.service.snapshot()).toEqual([{ chatRef: ref("k1"), status: running }]);
            t.write("k1", [{ op: "meta", set: { note: "Writer metadata saved" } }]);
            job.end("done");
            expect(t.events.slice(-2).map(({ status }) => status)).toEqual([
                { ...running, state: "done", terminalRevision: t.revision("k1") },
                expect.objectContaining({ kind: "structuredMemory", state: "queued" }),
            ]);
            const terminal = t.nextTerminal("k1");
            (await t.provider.request(0)).answer(JSON.stringify(analysis()));
            expect((await terminal).status).toMatchObject({ state: "done", done: 1 });
        },
    );

    it("stops at the first skipped or failed window and retries it without letting a later user extend the automatic ceiling", async () => {
        for (const outcome of ["skipped", "failed"] as const) {
            const seen: (string | undefined)[][] = [];
            let fail = true;
            const t = structuredHarness({
                structuredWriter: async (call) => {
                    seen.push(ids(call));
                    if (fail && call.window.sources.at(-1)!.messageId === "m4") {
                        return outcome === "skipped"
                            ? { outcome, reason: "writerDeclined" }
                            : { outcome, error: `Writer rejected ${PROXY_KEY}` };
                    }
                    return record(t, call);
                },
            });
            const input = writerInput(t);
            // An output trigger's user message arrives after the reply and after input capture.
            t.write("k1", [
                {
                    op: "append",
                    anchor: { end: true },
                    messages: [m("m8", "Unconfirmed reply", "char"), m("m9", "Trigger user", "user")],
                },
            ]);
            const stopped = t.nextTerminal("k1");
            t.service.handOff(input);
            const status = (await stopped).status;
            expect(status).toMatchObject({ state: outcome, done: 1, total: 3 });
            if (outcome === "skipped") expect(status).toHaveProperty("reason", "writerDeclined");
            else {
                expect(status).toHaveProperty("error", expect.stringContaining("Writer rejected"));
                expect(JSON.stringify(status)).not.toContain(PROXY_KEY);
            }
            expect(seen).toEqual([
                ["m1", "m2"],
                ["m3", "m4"],
            ]);
            expect(contents(t).events.map(({ id }) => id)).toEqual(["m2"]);
            fail = false;
            const retried = t.nextTerminal("k1");
            t.service.handOff(input);
            expect((await retried).status).toMatchObject({ state: "done", done: 2, total: 2 });
            expect(seen.slice(2)).toEqual([
                ["m3", "m4"],
                ["m5", "m6"],
            ]);
            expect(contents(t).events.map(({ id }) => id)).toEqual(["m2", "m4", "m6"]);
        }
    });

    it("manual starts close partial windows and use the newly confirmed stored chat on each start", async () => {
        for (const row of [
            {
                cadence: "everyK",
                ceiling: "m5",
                remove: ["m6", "m7"],
                nextReply: "m6",
                nextUser: "m7",
                expected: [
                    ["m1", "m2", "m3", "m4"],
                    ["m5", "m6"],
                ],
            },
            {
                cadence: "manual",
                ceiling: "m3",
                remove: ["m4", "m5", "m6", "m7"],
                nextReply: "m4",
                nextUser: "m5",
                expected: [
                    ["m1", "m2"],
                    ["m3", "m4"],
                ],
            },
        ]) {
            const seen: (string | undefined)[][] = [];
            const t = structuredHarness({
                hypaSettings: { structured: { cadence: row.cadence, cadenceTurns: 3 } },
                structuredWriter: async (call) => {
                    expect(call.trigger).toBe("manual");
                    seen.push(ids(call));
                    return record(t, call);
                },
            });
            t.write("k1", [{ op: "remove", ids: row.remove }]);
            const input = writerInput(t, row.ceiling);
            const automatic = t.nextTerminal("k1");
            t.service.handOff(input);
            expect((await automatic).status).toMatchObject({ state: "done", done: 0, total: 0 });
            const first = t.nextTerminal("k1");
            expect(t.service.start(ref("k1")).outcome).toBe("queued");
            expect((await first).status).toMatchObject({ state: "done", done: 1, total: 1 });
            t.write("k1", [
                {
                    op: "append",
                    anchor: { end: true },
                    messages: [m(row.nextReply, "Next reply", "char"), m(row.nextUser, "Next real user", "user")],
                },
            ]);
            const second = t.nextTerminal("k1");
            expect(t.service.start(ref("k1")).outcome).toBe("queued");
            expect((await second).status).toMatchObject({ state: "done", done: 1, total: 1 });
            expect(seen, row.cadence).toEqual(row.expected);
        }
    });

    it("reports structured skip reasons and keeps HypaV3 statuses without a kind key", async () => {
        const rows: { reason: string; options?: HarnessOptions; hypa?: boolean; deselect?: boolean }[] = [
            { reason: "pluginModel", options: { memoryModelId: "pluginmodel:::prov" } },
            { reason: "requestTrigger", options: { owner: { triggerscript: [REQUEST_TRIGGER] } } },
            { reason: "localSummarization", options: { hypaSettings: { summarizationModel: "localModel" } } },
            { reason: "notStructuredMemory", deselect: true },
            { reason: "notHypaV3", hypa: true },
        ];
        for (const row of rows) {
            const t = structuredHarness(row.options);
            const input = row.hypa ? t.input("k1") : writerInput(t);
            if (row.deselect) t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
            const ended = t.nextTerminal("k1");
            t.service.handOff(input);
            const terminal = await Promise.race([
                ended,
                t.provider.request(0).then(() => {
                    throw new Error("Skipped tasks must not request summaries");
                }),
            ]);
            expect(terminal.status, row.reason).toMatchObject({
                state: "skipped",
                reason: row.reason,
                done: 0,
                total: 0,
            });
            for (const { status } of t.events) {
                if (row.hypa) expect(status).not.toHaveProperty("kind");
                else expect(status).toHaveProperty("kind", "structuredMemory");
            }
            expect(t.service.status(ref("k1"))).toEqual((await ended).status);
            expect(contents(t).events).toEqual([]);
        }
    });

    it("refuses a commit when evidence loses confirmation, changes, disappears, or its revisions conflict", async () => {
        const rows: { name: string; reason: string; change(t: Harness): void }[] = [
            {
                name: "edited text",
                reason: "windowChanged",
                change: (t) => {
                    t.write("k1", [{ op: "setText", id: "m2", text: "Edited" }]);
                },
            },
            {
                name: "removed message",
                reason: "windowChanged",
                change: (t) => {
                    t.write("k1", [{ op: "remove", ids: ["m2"] }]);
                },
            },
            {
                name: "disabled evidence",
                reason: "windowChanged",
                change: (t) => {
                    t.write("k1", [{ op: "patchMessage", id: "m2", set: { disabled: true } }]);
                },
            },
            {
                name: "reset history",
                reason: "windowChanged",
                change: (t) => {
                    t.write("k1", [{ op: "patchMessage", id: "m3", set: { disabled: "allBefore" } }]);
                },
            },
            {
                name: "moved beyond the ceiling",
                reason: "windowChanged",
                change: (t) => {
                    const message = t.chat("k1")!.message[1];
                    t.write("k1", [
                        { op: "remove", ids: ["m2"] },
                        { op: "append", anchor: { end: true }, messages: [message] },
                    ]);
                },
            },
            {
                name: "removed ceiling",
                reason: "windowChanged",
                change: (t) => {
                    t.write("k1", [{ op: "remove", ids: ["m7"] }]);
                },
            },
            {
                name: "new memory revision",
                reason: "revisionConflict",
                change: (t) => {
                    t.store.memory.write(
                        "c",
                        "k1",
                        { epoch: t.store.epoch(), baseRevision: contents(t).revision },
                        { events: [event("other", [])] },
                    );
                },
            },
            {
                name: "new source generation",
                reason: "staleInput",
                change: (t) => {
                    t.write("k1", [{ op: "replace", chat: t.chat("k1")! }]);
                },
            },
            {
                name: "disabled confirming users",
                reason: "windowChanged",
                change: (t) => {
                    t.write(
                        "k1",
                        ["m3", "m5", "m7"].map((id) => ({ op: "patchMessage" as const, id, set: { disabled: true } })),
                    );
                },
            },
        ];
        for (const row of rows) {
            const arrival = deferred<WriterCall>();
            const release = deferred<{ outcome: "skipped"; reason: string }>();
            const t = structuredHarness({
                invalidations: false,
                structuredWriter: async (call) => {
                    arrival.resolve(call);
                    return await release.promise;
                },
            });
            const ended = t.nextTerminal("k1");
            t.service.handOff(writerInput(t));
            try {
                const call = await arriveOrEnd(arrival, ended);
                const revision = contents(t).revision;
                row.change(t);
                const before = contents(t);
                expect(call.commit(revision, { events: [event("late", call.window.sources)] }), row.name).toEqual({
                    outcome: "refused",
                    reason: row.reason,
                });
                expect(contents(t), row.name).toEqual(before);
            } finally {
                release.resolve({ outcome: "skipped", reason: "finished" });
            }
            await ended;
        }
    });

    it("a writer lease or cancel closes the commit fence before a late writer returns", async () => {
        for (const stop of ["lease", "cancel"] as const) {
            const arrival = deferred<WriterCall>();
            const release = deferred();
            const attempts: unknown[] = [];
            const t = structuredHarness({
                structuredWriter: async (call) => {
                    arrival.resolve(call);
                    await release.promise;
                    try {
                        attempts.push(
                            call.commit(contents(t).revision, {
                                events: [event("late", call.window.sources)],
                                runs: [
                                    {
                                        id: "late-run",
                                        window: call.window.sources,
                                        model: "writer",
                                        inputTokens: 1,
                                        outputTokens: 1,
                                        durationMs: 0,
                                        result: "recorded",
                                        receipt: {
                                            state: "recorded",
                                            eventId: "late",
                                            pages: [],
                                            refused: [],
                                            unverified: [],
                                            warnings: [],
                                        },
                                    },
                                ],
                            }),
                        );
                    } catch (error) {
                        attempts.push(error);
                    }
                    return { outcome: "recorded" };
                },
            });
            const ended = t.nextTerminal("k1");
            t.service.handOff(writerInput(t));
            await arriveOrEnd(arrival, ended);
            const before = contents(t);
            const chatBefore = t.chat("k1");
            const lease = stop === "lease" ? t.service.acquireSummaryWriter(ref("k1"), "new-send") : null;
            let cancelled: MemoryTaskEvent["status"];
            try {
                if (stop === "cancel") expect(t.service.cancel(ref("k1"))).toBe(true);
                cancelled = structuredClone((await ended).status);
                expect(cancelled).toMatchObject({ kind: "structuredMemory", state: "cancelled", done: 0 });
            } finally {
                release.resolve();
                await t.service.drain();
                (await lease)?.release();
            }
            expect(t.chat("k1")).toEqual(chatBefore);
            expect(attempts).toHaveLength(1);
            expect(attempts[0]).toBeInstanceOf(Error);
            expect(contents(t)).toEqual(before);
            expect(t.service.status(ref("k1"))).toEqual(cancelled);
        }
    });

    it("excludes contextMode=never subject page titles when warming saved fact vectors", async () => {
        const t = structuredHarness();
        t.write("k1", [{ op: "setText", id: "m4", text: "I will return." }]);
        const cara = { ...memoryRecords(["cara"], "Cara").pages[0], type: "character" as const };
        const veiled = {
            ...memoryRecords(["veiled"], "Veiled Vault").pages[0],
            type: "location" as const,
            contextMode: "never" as const,
        };
        const harbor = {
            ...memoryRecords(["harbor"], "Harbor").pages[0],
            type: "location" as const,
            contextMode: "auto" as const,
        };
        writeMemory(t.store, "c", "k1", {
            events: [
                event(
                    "earlier",
                    t
                        .chat("k1")!
                        .message.slice(0, 2)
                        .map((message, index) => ({
                            messageId: message.chatId!,
                            index,
                            hash: messageSourceHash(message),
                        })),
                ),
            ],
            pages: [cara, veiled, harbor],
        });
        const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
        request.answer(
            JSON.stringify(
                analysis({
                    summary: "A promise at dusk.",
                    knowledge: [
                        {
                            pageId: "cara",
                            fact: "Hidden subject fact",
                            subjectPageId: "veiled",
                            stance: "knows",
                            quote: "I will return.",
                        },
                        {
                            pageId: "cara",
                            fact: "Visible subject fact",
                            subjectPageId: "harbor",
                            stance: "knows",
                            quote: "I will return.",
                        },
                    ],
                }),
            ),
        );
        expect((await terminal).status).toMatchObject({ state: "done" });
        await t.service.drain();
        expect(t.embeddings.bodies).toEqual([
            { input: ["A promise at dusk.", "Hidden subject fact", "Harbor — Visible subject fact"] },
        ]);
    });
});
