// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { displacement } from "../../../shared/contextReport.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { tokenizerIdentityKey } from "../../../shared/tokenizerChoice.ts";
import { type RequestDb, tokenScopeFor } from "../llm/settings.ts";
import { assemblePrompt, type AssemblyMemoryJob } from "../prompt/assemble.ts";
import type { CachedVector } from "../data/vectorCache.ts";
import { createVectorCache } from "../data/vectorCache.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { memoryRecords, writeMemory as writeStructuredMemory } from "./memoryFixtures.ts";
import * as hypaV3 from "../prompt/memory/hypav3.ts";
import {
    REPO_ROOT,
    type Entry,
    type Options,
    CHAT_CARD,
    contextAssembly,
    fixed,
    selectOnlyJob,
    fiveMessages,
} from "./assembleHarness.ts";

// The report `assemblePrompt` writes into `generationInfo.context` for HypaV3 summaries, and
// the tokenizer identity it records.

afterEach(() => {
    vi.restoreAllMocks();
});

function previewEmbeddings() {
    const cache = createVectorCache({ file: ":memory:", now: () => 0 });
    onTestFinished(() => cache.close());
    const runEmbedding = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0])));
    const fetchImpl = vi.fn<typeof fetch>();
    const embeddings = createEmbeddings({
        cache,
        fetchImpl,
        transformers: {
            runEmbedding,
            runSummarizer: async () => "",
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        },
    }).forJob({ db: { hypaModel: "MiniLM" } as never, supaMemoryKey: "", signal: new AbortController().signal });
    return { embeddings, runEmbedding, fetchImpl };
}

it("HypaV2 preview trims oldest history without generating summaries, embeddings or memory writes", async () => {
    const { embeddings, runEmbedding, fetchImpl } = previewEmbeddings();
    const assembly = contextAssembly({
        messages: fiveMessages,
        maxContext: 150,
        embeddings,
        storeMemory: true,
        character: { supaMemory: true },
        memoryJob: { ...selectOnlyJob, preview: true },
        db: { memoryAlgorithmType: "hypaMemoryV2", hypav2: true, hypaModel: "MiniLM" },
    });
    const request = vi.spyOn(assembly.host.memory, "request");
    const completions = vi.spyOn(assembly.host.memory, "completions");
    const summarizer = vi.spyOn(assembly.host.memory, "summarizer");
    const write = vi.spyOn(assembly.host, "writeMemory");
    const before = structuredClone(assembly.chat);
    const result = await assembly.run();
    expect(result.texts).toEqual(fiveMessages.slice(2).map(({ data }) => data));
    expect(result.generationInfo.inputTokens).toBe(69);
    expect(result.report.history).toMatchObject({ kept: 3, droppedTokens: 52 });
    for (const call of [request, completions, summarizer, runEmbedding, fetchImpl, write])
        expect(call).not.toHaveBeenCalled();
    expect(assembly.chat).toEqual(before);
});

it("HypaV3 preview retrieves similar stored summaries without the enabled similarity-correction LLM call", async () => {
    const { embeddings, runEmbedding } = previewEmbeddings();
    const preset = createHypaV3Preset(
        "Similarity",
        {
            memoryTokensRatio: 0.5,
            recentMemoryRatio: 0,
            similarMemoryRatio: 1,
            enableSimilarityCorrection: true,
            queryChatCount: 3,
        },
        "similarity",
    );
    const assembly = contextAssembly({
        messages: fiveMessages,
        maxContext: 200,
        embeddings,
        hypaV3: true,
        memoryJob: { ...selectOnlyJob, preview: true },
        template: [{ type: "memory" }, CHAT_CARD],
        db: { hypaModel: "MiniLM", hypaV3Presets: [preset], hypaV3PresetId: preset.id },
    });
    // Each summary fits the similarity allocation alone. Tied scores take the first one.
    assembly.chat.hypaV3Data = {
        summaries: [
            { text: "The gate is open.", chatMemos: [null as never, "m1"], isImportant: false },
            { text: "The guards have left their posts.", chatMemos: ["m2"], isImportant: false },
        ],
    };
    assembly.host.memory.regex = async (op) => {
        if (op.op !== "split") throw new Error("Only summary splitting is expected");
        return { value: op.input.split(new RegExp(op.pattern, op.flags)) };
    };
    const request = vi.spyOn(assembly.host.memory, "request");
    const result = await assembly.run();
    expect(result.texts.join("\n")).toContain("The gate is open.");
    expect(runEmbedding).toHaveBeenCalled(); // Retrieval actually ran, so the correction guard was reached.
    expect(request).not.toHaveBeenCalled();
    expect(preset.settings.enableSimilarityCorrection).toBe(true);
});

it.each([
    {
        hidden: "disabled message",
        messages: [
            { chatId: "A", data: "hidden", disabled: true as const },
            { chatId: "B", data: "raw" },
        ],
        index: 1,
        id: "B",
    },
    {
        hidden: "allBefore prefix",
        messages: [
            { chatId: "A", data: "hidden" },
            { chatId: "B", data: "cutoff", disabled: "allBefore" as const },
            { chatId: "C", data: "raw" },
        ],
        index: 2,
        id: "C",
    },
])("passes the source index and stable script target past a $hidden", async ({ messages, index, id }) => {
    const { host, run, chat } = contextAssembly({ greeting: "", messages });
    const process = vi.spyOn(host.scripts, "process");
    await run();
    const calls = process.mock.calls.filter(([, text]) => text === "raw");
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(2)).toEqual(["editprocess", index, { chatRole: "user" }, { messageId: id }]);
    expect(chat.message.map((m) => m.data)).toEqual(messages.map((m) => m.data));
});

it.each([false, true])(
    "HypaV3 snapshots memory without copying stored messages (writer lease %s)",
    async (blocking) => {
        const { run, chat } = contextAssembly({
            hypaV3: true,
            messages: fiveMessages,
            memoryJob: {
                ...selectOnlyJob,
                preview: false,
                input: true,
                blockingReason: () => (blocking ? "requestTrigger" : null),
                acquireWriter: async () => {
                    chat.hypaV3Data = { summaries: [{ text: "New", chatMemos: ["m1", "m2"], isImportant: false }] };
                    return { release() {} };
                },
            },
        });
        chat.hypaV3Data = { summaries: [{ text: "Old", chatMemos: ["m1"], isImportant: false }] };
        const clone = vi.spyOn(globalThis, "structuredClone");
        const { report } = await run();
        expect(report.memory?.prepared).toBe(blocking ? 2 : 1);
        expect(
            clone.mock.calls.filter(([value]) => (value as Chat | undefined)?.message === chat.message),
        ).toHaveLength(0);
    },
);

it.each(["hypaV2", "hypaV3", "supa"] as const)(
    "%s skips an unchanged memory write and leaves stored messages in place",
    async (algorithm) => {
        const supa = algorithm === "supa";
        const { run, host, chat } = contextAssembly({
            character: { supaMemory: true },
            db: { supaModelType: "subModel", hypav2: algorithm === "hypaV2", hypaAllocatedTokens: 100 },
            hypaV3: algorithm === "hypaV3",
            maxContext: supa ? 200 : 400,
            greeting: supa ? "old".repeat(100) : "Hi!",
            messages: supa ? [{ chatId: "past", data: "hidden", disabled: true }] : fiveMessages,
        });
        // A disabled final cursor leaves no history to summarize. Only the missing lastMemory needs saving.
        if (supa) chat.supaMemoryData = "past\n" + "s".repeat(140);
        const writes: Record<string, unknown>[] = [];
        host.writeMemory = (build) => {
            const fields = build(chat);
            if (!fields) return;
            writes.push(fields);
            Object.assign(chat, fields);
        };
        const clone = vi.spyOn(globalThis, "structuredClone");
        const first = await run();
        expect(first.report.memory?.kind).toBe(algorithm);
        expect(writes).toHaveLength(1);
        if (supa) expect(chat.lastMemory).toBe("past");
        writes.length = 0;
        expect((await run()).texts).toEqual(first.texts);
        expect({
            writes: writes.length,
            chatCopies: clone.mock.calls.filter(([value]) => (value as Chat | undefined)?.message === chat.message)
                .length,
        }).toEqual({ writes: 0, chatCopies: 0 });
    },
);

it("keeps edited memory in select-only previews when its sources are behind a cutoff", async () => {
    const { host, run, chat } = contextAssembly({
        hypaV3: true,
        memoryJob: selectOnlyJob,
        storeMemory: true,
        greeting: "",
        messages: [
            { chatId: "A", data: "hidden" },
            { chatId: "B", data: "cutoff", disabled: "allBefore" },
            { chatId: "C", data: "eligible" },
        ],
    });
    const summary = { text: "Human-edited summary.", chatMemos: ["A"], isImportant: false };
    chat.hypaV3Data = { summaries: [summary] };
    const prepare = vi.spyOn(hypaV3, "prepareHypaV3");
    await run();
    const outcomes = await Promise.all(prepare.mock.results.map((r) => r.value));
    expect(outcomes.length).toBeGreaterThan(0);
    for (const outcome of outcomes) {
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) throw new Error(outcome.result.error);
        expect(outcome.prepared.coverageAhead).toBe(false);
        expect(outcome.prepared.data.summaries[0].text).toBe(summary.text);
    }
    expect(chat.hypaV3Data.summaries[0].text).toBe(summary.text);
    expect(host.chat().message).toHaveLength(3);
});

describe("the context report", () => {
    const EMPTY_SUMMARY_CARD = "<Past Events Summary>\n\n</Past Events Summary>"; // 45 characters

    it("HypaV3 reports covered summaries as sent, and unknown coverage when the card is suppressed", async () => {
        const messages: Entry[] = [
            { chatId: "u1", data: "hello" },
            { chatId: "c1", data: "yo", role: "char" },
        ];
        // Without a task service the legacy count frees the response budget: the 79 counted
        // (`maxResponse` 10, assembly's allowance 50, the history 19) less 10 may grow past 400 less
        // the empty card it reserves (48) before the next send summarizes.
        const memoryBlock = (tokens: number, coverage: "covered" | "unknown") => ({
            kind: "hypaV3" as const,
            tokens,
            budget: 80, // floor(400 × 0.2)
            coverage,
            ...(coverage === "covered" ? { summarized: 0 } : {}),
            reserved: 48,
            summarizeIn: 400 - 48 - (79 - 10) + 1,
        });
        // No memory card: the empty summary card travels in the history, wrapped (23 + 45 + 24).
        const inline = contextAssembly({ messages, hypaV3: true });
        const a = await inline.run();
        expect(a.texts).toEqual([
            `<Previous Conversation>${EMPTY_SUMMARY_CARD}</Previous Conversation>`,
            "Hi!",
            "hello",
            "yo",
        ]);
        expect(a.report).toEqual({
            ...fixed(inline.chat),
            input: 95 + 19,
            sections: [
                { kind: "memory", tokens: 95 },
                { kind: "history", tokens: 19 },
            ],
            adjustment: 0,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            memory: memoryBlock(95, "covered"),
        });

        // A memory card: the card as formatted.
        const card = contextAssembly({ messages, hypaV3: true, template: [{ type: "memory" }, CHAT_CARD] });
        const b = await card.run();
        expect(b.texts).toEqual([EMPTY_SUMMARY_CARD, "Hi!", "hello", "yo"]);
        expect(b.report).toMatchObject({
            input: 48 + 19,
            sections: [
                { kind: "memory", tokens: 48 },
                { kind: "history", tokens: 19 },
            ],
            memory: memoryBlock(48, "covered"),
        });

        // A memory card whose inner format leaves nothing: the summaries never reach the prompt.
        const suppressed = contextAssembly({
            messages,
            hypaV3: true,
            template: [{ type: "memory", innerFormat: " " }, CHAT_CARD],
        });
        const c = await suppressed.run();
        expect(c.texts).toEqual(["Hi!", "hello", "yo"]);
        expect(c.report).toEqual({
            ...fixed(suppressed.chat),
            input: 19,
            sections: [{ kind: "history", tokens: 19 }],
            adjustment: 0,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            memory: memoryBlock(0, "unknown"),
        });
    });

    it("HypaV3 reports applied token budgets and includes reductions only when the preset does not fit", async () => {
        // C = 400, response = 10: half the prompt budget is 195. With extra = 200,
        // all headroom goes first, then extra falls to 195; memory independently falls to 195.
        for (const fits of [false, true]) {
            const preset = createHypaV3Preset(
                "Tokens",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: fits ? 100 : 6000,
                    lookaheadHeadroomTokens: fits ? 50 : 4000,
                    extraSummarizationTokens: fits ? 25 : 200,
                    memoryTokensRatio: 0.01,
                    similarMemoryRatio: 0,
                },
                "tokens",
            );
            const { run } = contextAssembly({
                hypaV3: true,
                maxContext: 400,
                memoryJob: { ...selectOnlyJob, preview: false, input: true },
                template: [{ type: "memory" }, CHAT_CARD],
                messages: [{ chatId: "u1", data: "hello" }],
                db: { hypaV3Presets: [preset], hypaV3PresetId: preset.id },
            });
            const { report } = await run();
            expect(report.memory?.budget).toBe(fits ? 100 : 195);
            if (fits) {
                expect(report.memory).not.toHaveProperty("budgetReduced");
            } else {
                expect(report.memory?.budgetReduced).toEqual([
                    { field: "memory", configured: 6000, applied: 195 },
                    { field: "headroom", configured: 4000, applied: 0 },
                    { field: "extra", configured: 200, applied: 195 },
                ]);
            }
        }
    });

    it("HypaV3 reports a gap when a select-only step trims uncovered history", async () => {
        const { run, chat } = contextAssembly({
            hypaV3: true,
            maxContext: 200,
            memoryJob: selectOnlyJob,
            messages: fiveMessages,
        });
        const stringify = vi.spyOn(JSON, "stringify");
        const { report, texts } = await run();
        const droppedSignatures = stringify.mock.calls.filter(
            ([v]) =>
                Array.isArray(v) &&
                v.length === 4 &&
                (v[1] === "Hi!" || v[1] === fiveMessages[0].data) &&
                v[2] === null &&
                v[3] === null,
        );
        expect(droppedSignatures).toHaveLength(0);
        // The ledger keeps the response budget: it reaches the selection at 181 + 40 (the full
        // memory budget, as the empty card does not fit) = 221; the trim runs from 221 − 40 + 48 =
        // 229 and drops the greeting (6) and m1 (23) to 200, never the last three history entries.
        expect(texts).toEqual([
            `<Previous Conversation>${EMPTY_SUMMARY_CARD}</Previous Conversation>`,
            "b".repeat(20),
            "c".repeat(20),
            "d".repeat(20),
            "e".repeat(20),
        ]);
        expect(report).toEqual({
            ...fixed(chat, 200),
            input: 95 + 4 * 23,
            sections: [
                { kind: "memory", tokens: 95 },
                { kind: "history", tokens: 92 },
            ],
            adjustment: 0,
            attributionExact: true,
            history: { total: 6, kept: 4, totalUser: 3, keptUser: 2, droppedTokens: 29 },
            // No summary covers the two entries left out. The summarizer still counts them (181 is
            // past 200 less the empty card), so the next send summarizes. A preview builds no task
            // input: no lookahead point.
            memory: {
                kind: "hypaV3",
                tokens: 95,
                budget: 40,
                coverage: "gap",
                summarized: 0,
                reserved: 48,
                summarizeIn: 0,
            },
        });
    });

    it("HypaV3 defers a stored summary while the prompt fits, counts the greeting it covers (a null memo), and reports the lookahead point of an input job", async () => {
        const inputJob: AssemblyMemoryJob = {
            ...selectOnlyJob,
            preview: false,
            input: true,
            // A task input needs the history's source generation.
            sourceGeneration: () => 1,
            confirmGap: async () => {
                throw new Error("Nothing uncovered is left out");
            },
            taskInput: (part) => part as never,
        };
        const { run, chat } = contextAssembly({
            hypaV3: true,
            memoryJob: inputJob,
            template: [{ type: "memory" }, CHAT_CARD],
            messages: fiveMessages,
        });
        chat.hypaV3Data = { summaries: [{ text: "S", chatMemos: [null as never, "m1"], isImportant: false }] };
        const { report, texts } = await run();
        // A context of 400: 181 counted with the empty card (48) fits, so the summary of the greeting
        // and m1 waits and the prompt keeps them raw.
        expect(texts).toEqual([
            "<Past Events Summary>\n\n</Past Events Summary>",
            "Hi!",
            ...["a", "b", "c", "d", "e"].map((letter) => letter.repeat(20)),
        ]);
        // The 181 may grow past 400 − 48 before the summary comes in. A lookahead starts at the stored
        // coverage: 181 less the greeting and m1 (29) with the budget of 80 is 232, and it asks once its
        // first window (m2 alone before the three-message tail, 23) leaves its target, 400 × 0.85,
        // reached: at 363.
        expect(report.memory).toEqual({
            kind: "hypaV3",
            tokens: 48,
            budget: 80,
            coverage: "covered",
            summarized: 0,
            prepared: 2,
            reserved: 48,
            summarizeIn: 400 - 48 - 181 + 1,
            lookaheadIn: 340 + 23 - 232,
        });

        // A chat whose summaries must run inside the job: a task would refuse it, so no lookahead point.
        const blocked = contextAssembly({
            hypaV3: true,
            memoryJob: {
                ...inputJob,
                blockingReason: () => "requestTrigger",
                acquireWriter: async () => ({ release() {} }),
            },
            template: [{ type: "memory" }, CHAT_CARD],
            messages: fiveMessages,
        });
        blocked.chat.hypaV3Data = structuredClone(chat.hypaV3Data);
        const blockedReport = (await blocked.run()).report;
        expect(blockedReport.memory).toMatchObject({ prepared: 2, summarizeIn: 400 - 48 - 181 + 1 });
        expect(blockedReport.memory!.lookaheadIn).toBeUndefined();
    });

    it("defers task hashes and keeps the pre-edit history available for a late manual start", async () => {
        const taskInput = vi.fn<AssemblyMemoryJob["taskInput"]>((part) => part as never);
        const { run, chat } = contextAssembly({
            hypaV3: true,
            memoryJob: { ...selectOnlyJob, preview: false, input: true, sourceGeneration: () => 1, taskInput },
            messages: fiveMessages,
            editRequest: (entries) => {
                const first = entries.find((entry) => entry.memo === "m1")!;
                first.content = "edited";
                first.thoughts!.push("new thought");
                return entries;
            },
        });
        const hash = vi.spyOn(hypaV3, "hypaV3SourceHash");
        const clone = vi.spyOn(globalThis, "structuredClone");
        const { texts } = await run();
        expect(texts).toContain("edited");
        expect({
            hashes: hash.mock.calls.length,
            copies: clone.mock.calls.filter(([value]) => Array.isArray(value) && value.length === 6).length,
        }).toEqual({ hashes: 0, copies: 0 });

        chat.message[0].data = "changed during reply";
        const [input] = taskInput.mock.calls[0];
        expect(input.history[1]).toMatchObject({ content: fiveMessages[0].data, thoughts: [] });
        expect(input.history[1]).not.toHaveProperty("removable");
        const sources = input.sources();
        expect(sources[1]).toMatchObject({ id: "m1", textHash: hypaV3.hypaV3SourceHash(fiveMessages[0].data) });
        expect(input.sources()).toBe(sources);
    });

    it.each([true, false, undefined])(
        "budgets and records the greeting source according to firstMessageDisabled=%s",
        async (firstMessageDisabled) => {
            const taskInput = vi.fn<AssemblyMemoryJob["taskInput"]>(() => null);
            const { run, chat } = contextAssembly({
                hypaV3: true,
                memoryJob: { ...selectOnlyJob, preview: false, input: true, sourceGeneration: () => 1, taskInput },
                template: [{ type: "memory" }, CHAT_CARD],
                messages: [{ chatId: "u1", data: "hello" }],
            });
            if (firstMessageDisabled !== undefined) chat.firstMessageDisabled = firstMessageDisabled;

            const { texts, report } = await run();
            expect(texts.slice(1)).toEqual(firstMessageDisabled ? ["hello"] : ["Hi!", "hello"]);
            expect(report.sections.find(({ kind }) => kind === "history")?.tokens).toBe(firstMessageDisabled ? 8 : 14);
            // The memory budget starts at 50 + 10 reserved tokens, then counts the live history.
            const greetingSource = { kind: "greeting", fmIndex: -1, textHash: hypaV3.hypaV3SourceHash("Hi!") };
            expect(taskInput).toHaveBeenCalledOnce();
            const [input] = taskInput.mock.calls[0];
            expect(input.currentTokens).toBe(firstMessageDisabled ? 68 : 74);
            expect(input.sources()).toEqual([
                ...(firstMessageDisabled ? [] : [greetingSource]),
                { kind: "message", id: "u1", textHash: hypaV3.hypaV3SourceHash("hello") },
            ]);
        },
    );

    it("HypaV3 never counts a legacy message without an id as covered by the greeting's empty memo", async () => {
        const { run, chat } = contextAssembly({
            hypaV3: true,
            template: [{ type: "memory" }],
            messages: [
                { chatId: undefined as never, data: "legacy not summarized" },
                { chatId: "t", data: "tail", role: "char" },
            ],
        });
        // A summary of the greeting alone; the memory card is the whole prompt.
        chat.hypaV3Data = { summaries: [{ text: "greeting only", chatMemos: [null as never], isImportant: false }] };
        const { report } = await run();
        expect(report.history).toMatchObject({ total: 3, kept: 0 });
        expect(report.memory!.summarized).toBe(1);
    });

    it("folds blank history into headroom and the preceding trim entry without using a queue slot", async () => {
        const nonblank: Entry[] = Array.from({ length: 9 }, (_, i) => ({
            chatId: `m${i + 1}`,
            data: "x",
            role: i % 2 ? "char" : "user",
        }));
        const { run, host } = contextAssembly({
            greeting: "ERASE",
            messages: [
                { chatId: "leading", data: "ERASE" },
                nonblank[0],
                { chatId: "middle", data: "ERASE", role: "char" },
                ...nonblank.slice(1, 8),
                { chatId: "after-eighth", data: "ERASE" },
                nonblank[8],
            ],
        });
        host.scripts.process = async (_char, data, mode) => ({
            data: mode === "editprocess" && data === "ERASE" ? "" : data,
            emoChanged: false,
        });
        const { report, formated } = await run();
        expect(formated.map(({ memo }) => memo)).toEqual(nonblank.map(({ chatId }) => chatId));
        // 400 - (10 response + 50 allowance + 9 * 4 nonblank + 4 * 3 blank) = 292.
        // The blank greeting and leading message free another 6 before any message is displaced.
        expect(report.trim).toEqual({
            headroom: 298,
            queue: [
                { tokens: 7, kind: "message", user: true },
                ...Array.from({ length: 6 }, (_, i) => ({ tokens: 4, kind: "message", user: i % 2 === 1 })),
                { tokens: 7, kind: "message", user: false },
            ],
            perMessage: 3,
        });
        expect(displacement(report, 298)).toEqual({ messages: 0, userMessages: 0 });
        // Removing m1 also frees the following blank's 3 tokens; it displaces only m1.
        expect(displacement(report, 305)).toEqual({ messages: 1, userMessages: 1 });
        // The blank immediately after m8 still belongs to m8, even at the queue limit.
        expect(displacement(report, 336)).toEqual({ messages: 8, userMessages: 4 });
        expect(displacement(report, 337)).toBe("beyondQueue");
    });

    it("omits the trim ledger when editprocess leaves the continued message blank", async () => {
        const { run, host } = contextAssembly({
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "ERASE", role: "char" },
            ],
        });
        host.scripts.process = async (_char, data, mode) => ({
            data: mode === "editprocess" && data === "ERASE" ? "" : data,
            emoChanged: false,
        });
        const { report, formated } = await run({ continue: true, continueMessageId: "c1" });
        expect(formated.map(({ memo }) => memo)).not.toContain("c1");
        expect(report.trim).toBeUndefined();
        expect(displacement(report, 400)).toBe("unavailable");
    });

    it("history left blank by its scripts is not counted as left out unsummarized", async () => {
        const messages = Array.from({ length: 30 }, (_, i) => ({
            chatId: `m${i + 1}`,
            data: String.fromCharCode(97 + (i % 26)).repeat(20),
            role: (i % 2 ? "char" : "user") as Message["role"],
        }));
        // A blank greeting and a blank message in the raw tail: formatting drops both, and HypaV3 never
        // summarizes a blank entry, so the stored summaries start at m1.
        messages[25].data = "   ";
        const { run, chat } = contextAssembly({
            hypaV3: true,
            memoryJob: selectOnlyJob,
            template: [{ type: "memory" }, CHAT_CARD],
            greeting: "",
            messages,
        });
        chat.hypaV3Data = {
            summaries: Array.from({ length: 12 }, (_, k) => ({
                text: `S${k}`,
                chatMemos: k === 0 ? ["m1"] : [`m${2 * k}`, `m${2 * k + 1}`],
                isImportant: false,
            })),
        };
        const { report } = await run();
        // The deferral brings in the summaries through m19; m20 to m30 are sent but m26. Neither blank
        // entry counts, so everything left out is summarized.
        expect(report.history).toMatchObject({ total: 29, kept: 10, totalUser: 15, keptUser: 5 });
        expect(report.memory).toMatchObject({ coverage: "covered", summarized: 19 });
    });

    it("a message with media and no text still counts as history", async () => {
        const { run } = contextAssembly({
            readInlay: async () => ({ type: "image", data: "data:image/png;base64,AA==", width: 1, height: 1 }),
            messages: [
                { chatId: "a", data: "{{inlayeddata::pic}}", role: "char" },
                { chatId: "b", data: "   " },
                { chatId: "c", data: "tail", role: "char" },
            ],
        });
        // The inlay leaves the first message without text; the second is blank. The greeting, the
        // image message, and the tail are the history.
        const { report } = await run();
        expect(report.history).toMatchObject({ total: 3, kept: 3, totalUser: 0, keptUser: 0, droppedTokens: 0 });
    });

    it("HypaV3's summarize count is the summarizer's, not the formatted prompt's", async () => {
        // A short chat range and a late depth prompt change the prompt the report describes, not the
        // 181 the step counts (`maxResponse` 10, the allowance 50, the greeting 6, five messages 115).
        const assembled = (options: Partial<Options>) =>
            contextAssembly({
                hypaV3: true,
                memoryJob: selectOnlyJob,
                template: [{ type: "memory" }, CHAT_CARD],
                messages: fiveMessages,
                ...options,
            }).run();
        const whole = (await assembled({})).report;
        const ranged = (
            await assembled({ template: [{ type: "memory" }, { type: "chat", rangeStart: -1, rangeEnd: "end" }] })
        ).report;
        const depth = (await assembled({ character: { depth_prompt: { depth: 0, prompt: "d".repeat(100) } } })).report;
        expect(ranged.input).toBeLessThan(whole.input);
        expect(depth.input).toBeGreaterThan(whole.input);
        for (const report of [whole, ranged, depth]) {
            expect(report.memory).toMatchObject({ reserved: 48, summarizeIn: 400 - 48 - 181 + 1 });
        }
    });

    it("a blocking HypaV3 step's summarize count starts after the windows it summarized", async () => {
        const assembly = contextAssembly({
            hypaV3: true,
            maxContext: 220,
            memoryJob: {
                ...selectOnlyJob,
                preview: false,
                input: true,
                blockingReason: () => "requestTrigger",
                acquireWriter: async () => ({ release() {} }),
                // The window's sources are checked against the chat as stored.
                readSource: () => ({ messages: chat.message, fmIndex: chat.fmIndex, greeting: "Hi!" }),
            },
            template: [{ type: "memory" }, CHAT_CARD],
            messages: fiveMessages,
            request: async () => ({ type: "success", result: "Sum" }),
            storeMemory: true,
        });
        const { chat } = assembly;
        const { report } = await assembly.run();
        // 181 counted with the empty card (48) is over 220, so the full budget (44) is held (225):
        // the one window before the three-message tail (the greeting, m1, and m2: 52) brings it to
        // 173. The next send counts the 129 entries after it, which may grow to 220 − 44.
        expect(chat.hypaV3Data?.summaries).toHaveLength(1);
        expect(report.memory).toMatchObject({ summarized: 3, reserved: 44, summarizeIn: 220 - 44 - (181 - 52) + 1 });
    });

    it.each([
        { mode: "structuredMemory", outcome: "skipped" },
        { mode: "hypaV3", outcome: "committed" },
    ] as const)("acknowledges a HypaV3 checkpoint as $outcome when storage is in $mode", async ({ mode, outcome }) => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        onTestFinished(() => store.close());
        const editMeta = (fields: Record<string, unknown>) =>
            store.applyChanges({
                chats: [
                    {
                        characterId: "counter",
                        chatId: "k",
                        baseRevision: store.chatRevision("counter", "k")!,
                        ops: [{ op: "meta", set: fields }],
                    },
                ],
            });
        const readChat = () =>
            store.readRefs([], { chats: [{ characterId: "counter", id: "k" }] }).chats[0].data as Chat;
        const marker = "#S#";
        const request = vi.fn(async () => {
            // A mode change while the summary is in flight makes the existing structured events
            // own hypaV3Data. The metadata write still succeeds but discards the summary field.
            editMeta({ memoryMode: mode });
            return { type: "success" as const, result: marker };
        });
        const assembly = contextAssembly({
            hypaV3: true,
            maxContext: 220,
            template: [{ type: "memory" }, CHAT_CARD],
            messages: fiveMessages,
            request,
            memoryJob: {
                ...selectOnlyJob,
                preview: false,
                input: true,
                blockingReason: () => "requestTrigger",
                acquireWriter: async () => ({ release() {} }),
                readSource: () => ({ messages: readChat().message, fmIndex: -1, greeting: "Hi!" }),
            },
        });
        Object.assign(assembly.host.db.hypaV3Presets[0].settings, {
            budgetMode: "tokens",
            memoryBudgetTokens: 80,
            extraSummarizationTokens: 0,
            lookaheadHeadroomTokens: 0,
            recentMemoryRatio: 1,
            similarMemoryRatio: 0,
        });
        store.applyChanges({
            ops: [{ kind: kinds.get("characters")!, id: "counter", baseRevision: null, data: { chaId: "counter" } }],
            chats: [
                {
                    characterId: "counter",
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { ...assembly.chat, memoryMode: "hypaV3", memoryEnabled: true } }],
                },
            ],
        });
        writeStructuredMemory(store, "counter", "k", memoryRecords(["existing"]));
        assembly.host.chat = readChat;
        assembly.host.writeMemory = (build) => {
            const fields = build(readChat());
            if (fields) editMeta(fields);
        };
        const acknowledgements: ("committed" | "skipped")[] = [];
        const execute = hypaV3.executeHypaV3Plan;
        vi.spyOn(hypaV3, "executeHypaV3Plan").mockImplementation((host, prepared, plan, hooks) =>
            execute(host, prepared, plan, {
                ...hooks,
                checkpoint: (write) => {
                    const result = hooks!.checkpoint!(write);
                    acknowledgements.push(result);
                    return result;
                },
            }),
        );
        const result = await assembly.run();
        expect(request).toHaveBeenCalledOnce();
        expect(acknowledgements).toEqual([outcome]);
        expect(store.chatMeta("counter", "k")!.data.memoryMode).toBe(mode);
        const stored = store.chatMeta("counter", "k")!.data.hypaV3Data as Chat["hypaV3Data"];
        if (outcome === "skipped") {
            expect(stored?.summaries ?? []).toEqual([]);
            expect(result.formated.some(({ content }) => content.includes(marker))).toBe(false);
            expect(result.report.memory).toMatchObject({ summarized: 0, coverage: "gap" });
        } else {
            expect(stored?.summaries.map(({ text }) => text)).toEqual([marker]);
            expect(result.formated.some(({ content }) => content.includes(marker))).toBe(true);
            expect(result.report.memory).toMatchObject({ summarized: 3 });
        }
    });

    it("a select-only HypaV3 step keeps the response budget free: it trims history the whole context would hold", async () => {
        const { run } = contextAssembly({
            hypaV3: true,
            maxContext: 220,
            memoryJob: selectOnlyJob,
            messages: fiveMessages,
        });
        const { report, texts } = await run();
        // 181 counted with `maxResponse` 10 and the empty card (48) is 229 > 220, so the full budget
        // (44) is held; the trim runs from 229 and drops the greeting (6) and m1 (23) to 200. Without
        // the response budget the ledger (219 with the card, before formatting) would fit whole.
        expect(texts).toEqual([
            `<Previous Conversation>${EMPTY_SUMMARY_CARD}</Previous Conversation>`,
            "b".repeat(20),
            "c".repeat(20),
            "d".repeat(20),
            "e".repeat(20),
        ]);
        expect(report.history).toEqual({ total: 6, kept: 4, totalUser: 3, keptUser: 2, droppedTokens: 29 });
        expect(report.memory).toEqual({
            kind: "hypaV3",
            tokens: 95,
            budget: 44,
            coverage: "gap",
            summarized: 0,
            reserved: 48,
            // The history trimmed without a summary still counts: the next send summarizes.
            summarizeIn: 0,
        });
        expect(report.input + report.maxResponse).toBeLessThanOrEqual(220);
    });

    /** A blocking step with half the context for memory and a stored summary of m1 and m2. */
    const halfBudgetBlocking = async (implementation: "standard" | "experimental", maxContext = 200) => {
        const blockingJob: AssemblyMemoryJob = {
            ...selectOnlyJob,
            preview: false,
            input: true,
            blockingReason: () => "requestTrigger",
            acquireWriter: async () => ({ release() {} }),
        };
        const preset = createHypaV3Preset(
            "Half",
            {
                memoryTokensRatio: 0.5,
                similarMemoryRatio: 0,
                useExperimentalImpl: implementation === "experimental",
            },
            "hypa-half",
        );
        const { run, chat } = contextAssembly({
            hypaV3: true,
            maxContext,
            memoryJob: blockingJob,
            template: [{ type: "memory" }, CHAT_CARD],
            db: { hypaV3Presets: [preset], hypaV3PresetId: preset.id },
            messages: fiveMessages,
        });
        chat.hypaV3Data = { summaries: [{ text: "S", chatMemos: ["m1", "m2"], isImportant: false }] };
        return run();
    };

    it("a blocking HypaV3 step (standard) whose plan reaches the protected tail over the context selects the real card instead of failing", async () => {
        const { report, texts } = await halfBudgetBlocking("standard");
        // 181 incoming (`maxResponse` 10 and 50 kept) with the empty card (48) is over 200, so the
        // stored summary comes in: less the summarized prefix (6 + 23 + 23) it is 129; with the full
        // budget 100 the plan holds 229 > 200 with only the tail (m3–m5) left. The real card
        // (`<Past Events Summary>\nS\n</Past Events Summary>`, 46 + 3) makes it 178, which fits.
        expect(texts).toEqual([
            "<Past Events Summary>\nS\n</Past Events Summary>",
            "c".repeat(20),
            "d".repeat(20),
            "e".repeat(20),
        ]);
        expect(report.input).toBe(49 + 3 * 23);
        // The stored summary covers m1 and m2, not the greeting; with a summary the next send
        // reserves the full budget, and its 229 is still over the context.
        expect(report.history.total - report.history.kept).toBe(3);
        expect(report.memory).toEqual({
            kind: "hypaV3",
            tokens: 49,
            budget: 100,
            coverage: "covered",
            summarized: 2,
            reserved: 100,
            summarizeIn: 0,
        });
    });

    it("a blocking HypaV3 step (experimental) whose plan reaches the protected tail over the context selects the real card instead of failing", async () => {
        const { report, texts } = await halfBudgetBlocking("experimental", 180);
        // 181 is over 180 without a card, so the stored summary comes in: less the summarized prefix
        // (6 + 23 + 23) it is 129; with the full budget 90 the plan holds 219 > 180 with only the tail
        // (m3–m5) left. The real card (46 + 3) makes it 178, which fits.
        expect(texts).toEqual([
            "<Past Events Summary>\nS\n</Past Events Summary>",
            "c".repeat(20),
            "d".repeat(20),
            "e".repeat(20),
        ]);
        expect(report.input).toBe(49 + 3 * 23);
        expect(report.history.total - report.history.kept).toBe(3);
        expect(report.memory).toEqual({
            kind: "hypaV3",
            tokens: 49,
            budget: 90,
            coverage: "covered",
            summarized: 2,
            reserved: 90,
            summarizeIn: 0,
        });
    });

    it("an experimental HypaV3 step holds no card while no summary is in: a stored summary waits while the raw history fits", async () => {
        const { report, texts } = await halfBudgetBlocking("experimental");
        // 181 fits in 200 without a card, so the summary of m1 and m2 is deferred and nothing is cut.
        expect(texts).toEqual(["Hi!", ...["a", "b", "c", "d", "e"].map((letter) => letter.repeat(20))]);
        expect(report.history.total - report.history.kept).toBe(0);
        expect(report.memory).toEqual({
            kind: "hypaV3",
            tokens: 0,
            budget: 100,
            coverage: "covered",
            summarized: 0,
            prepared: 2,
            reserved: 0,
            summarizeIn: 200 - 181 + 1,
        });
    });

    it("HypaV2 plans with its legacy count; the final recheck frees the response budget, dropping older history but never its last two chats", async () => {
        // `maxResponse` 300 of 1000 and an allocation of 10: HypaV2's own count (incoming less 300,
        // plus 10) fits, so it summarizes nothing; the formatted prompt is its card wrapped (137), the
        // greeting (6), m1–m3 (23 each), and m4.
        // HypaV2 always searches its chunks with the last chats: one local vector per text.
        const vectors = new Map<string, CachedVector>();
        const embeddings = createEmbeddings({
            cache: {
                get: (key) => vectors.get(key) ?? null,
                getMany(keys) {
                    return keys.map((key) => this.get(key));
                },
                hasMany: (keys) => keys.map((key) => vectors.has(key)),
                set: (key, vector) => vectors.set(key, vector),
                generation: () => 0,
                sync: () => {},
                clear: () => {},
                close: () => {},
                stats: () => ({ bytes: 0, rows: 0 }),
            },
            transformers: {
                runEmbedding: async (texts) => texts.map(() => new Float32Array([1, 0, 0, 0])),
                runSummarizer: async () => "",
                runImageCaption: async () => "",
                runTextGeneration: async () => "",
                dispose: async () => {},
            },
            fetchImpl: (async () => {
                throw new Error("No embedding request leaves these tests");
            }) as typeof fetch,
        }).forJob({ db: { hypaModel: "MiniLM" } as never, supaMemoryKey: "", signal: new AbortController().signal });
        const v2 = (last: number) =>
            contextAssembly({
                embeddings,
                maxContext: 1000,
                character: { supaMemory: true },
                db: { maxResponse: 300, hypav2: true, hypaAllocatedTokens: 10, hypaChunkSize: 3000 },
                messages: [
                    ...fiveMessages.slice(0, 3),
                    { chatId: "m4", data: "z".repeat(last), role: "user" as Message["role"] },
                ],
            });
        // m4 500 (503): 715 is over the 700 budget; the greeting and m1 go (686).
        const fits = await v2(500).run();
        expect(fits.texts).toEqual([
            "<Previous Conversation><Past Events Summary></Past Events Summary>\n<Past Events Details></Past Events Details></Previous Conversation>",
            "b".repeat(20),
            "c".repeat(20),
            "z".repeat(500),
        ]);
        expect(fits.generationInfo.inputTokens).toBe(686);
        // m4 700 (703): after the greeting, m1, and m2 the prompt is still 863; m3 and m4 stay, so the
        // send ends with the too-many-tokens error instead of a prompt without the user's message.
        const over = v2(700);
        const result = await assemblePrompt(over.host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "counting",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(result).toMatchObject({ type: "error", error: expect.stringContaining("At token rechecking") });
        expect(result).toMatchObject({ error: expect.stringContaining("Required Tokens: 1163") });
    });

    it("the runner's token scope is the job scope's identity, which never uses a plugin tokenizer", () => {
        const db = {
            aiModel: "gpt4o",
            currentPluginProvider: "plug",
            customTokenizer: "",
            googleClaudeTokenizing: false,
            useTokenizerCaching: false,
        } as unknown as RequestDb;
        const key = tokenizerIdentityKey(tokenScopeFor(db));
        expect(JSON.parse(key)).toEqual([
            "gpt4o",
            "",
            "plug",
            false,
            resolveModelInfo("gpt4o").tokenizer,
            resolveModelInfo("gpt4o").internalID ?? null,
            "none",
        ]);
        // A tab scope with the plugin's declared tokenizer is a different identity.
        expect(tokenizerIdentityKey({ ...tokenScopeFor(db), pluginTokenizer: "plug-tokenizer" })).not.toBe(key);
        const runner = readFileSync(path.join(REPO_ROOT, "server/src/prompt/runner.ts"), "utf8");
        expect(runner).toContain("tokenScope: tokenizerIdentityKey(tokenScopeFor(requestDb)),");
    });
});
