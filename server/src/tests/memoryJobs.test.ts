// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    batch,
    currentJobId,
    EMBED_KEY,
    embedCalls,
    installChatMemoryConnection,
    job,
    logged,
    longText,
    mains,
    memoryCard,
    modelPresetId,
    NO_ANSWER,
    patchCharacter,
    patchHypaV3,
    patchPreset,
    patchSettings,
    personaId,
    presetId,
    questions,
    readCharacter,
    readChat,
    registerMemoryJobsHooks,
    rootDir,
    seedCharacter,
    server,
    setChatMeta,
    single,
    SLOW,
    state,
    summaries,
    upstream,
} from "./memoryJobsHarness.ts";

registerMemoryJobsHooks();

// The four algorithms with their persistence: HypaV3's summaries requested and stored before the main request
// and the memory card in the prompt, the vectors reused from the cache on a later send, a preview writing
// too, a partial failure keeping the summaries made, the WebLLM summarization model refused; HypaV2's chunks,
// and its repeated failure writing nothing; SupaMemory's `supaMemoryData` and `lastMemory` kept when the main
// provider then fails; Hanurai writing no memory field, its exhaustion the job's error also with
// `inlayErrorResponse`; the priority Hanurai, V2, V3, Supa among enabled flags; an unrelated metadata edit
// during a delayed summary kept; an abort during a summary with no later request, write, or cache row; a
// progress notice closed; the embedding key never in the job's error, events, chat, or log when the provider
// echoes it; `additionalInformations` in the description; a WebLLM model's `previewPrompt` answered without
// inference. The algorithms' outputs against the browser are `memoryAlgorithms.test.ts`'s. This file uses the
// stack without a memory task service (every HypaV3 step summarizes inside the job).

/** Another chat of `chaId`, bound as `seedCharacter`'s, with `count` long messages. */
async function seedChat(chaId: string, chatId: string, count = 24) {
    const res = await batch({
        chats: [
            {
                characterId: chaId,
                chatId,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: chatId,
                            name: chatId,
                            fmIndex: -1,
                            modelPresetId,
                            promptPresetId: presetId,
                            bindedPersona: personaId,
                            message: Array.from({ length: count }, (_, i) => ({
                                role: i % 2 === 0 ? "user" : "char",
                                data: longText(i),
                                chatId: `${chatId}-m${i}`,
                            })),
                        },
                    },
                ],
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
}

/** The vector cache file's row count, read directly. */
function cacheRows(): number {
    const db = new DatabaseSync(path.join(rootDir, "save", "data", "vectors.sqlite"), { readOnly: true });
    try {
        return Number((db.prepare("SELECT COUNT(*) AS n FROM vectors").get() as { n: number }).n);
    } finally {
        db.close();
    }
}

/** The `resource` events of the owner record `chaId`. */
const ownerRecords = (events: any[], chaId: string) =>
    events.filter((event) => event.type === "resource" && event.kind === "characters" && event.id === chaId);

it.each([
    { v2: false, field: "hypaV3Data", data: {}, missing: "V3 summaries" },
    {
        v2: false,
        field: "hypaV3Data",
        data: { summaries: [{ text: "A past event", isImportant: false }] },
        missing: "V3 chatMemos",
    },
    { v2: true, field: "hypaV2Data", data: {}, missing: "V2 both chunk lists" },
    { v2: true, field: "hypaV2Data", data: { chunks: [], lastMainChunkID: 0 }, missing: "V2 mainChunks" },
    { v2: true, field: "hypaV2Data", data: { mainChunks: [], lastMainChunkID: 0 }, missing: "V2 chunks" },
])("completes a memory-enabled send over stored metadata missing $missing", async ({ v2, field, data }) => {
    await patchSettings({ hypav2: v2, hypaV3: !v2, hypaModel: "MiniLM", hypaAllocatedTokens: 0 });
    const chaId = await seedCharacter({ messages: [{ role: "user", data: "Hello", chatId: "u1" }] });
    await setChatMeta(chaId, { memoryEnabled: true, [field]: data });
    expect((await readChat(chaId)).data[field]).toStrictEqual(data);

    const { terminal } = await job("send", chaId);

    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done" });
    expect(mains()).toHaveLength(1);
    expect(summaries()).toHaveLength(0);
    expect((await readChat(chaId)).data.message.at(-1)).toMatchObject({ role: "char", data: "Main reply." });
    if (!v2) expect((await readChat(chaId)).data[field]).toStrictEqual(data);
});

describe("HypaV3", () => {
    it("keeps taskless OOC summary checkpoints on the copy and selects them into the preview", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        try {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter();
            await setChatMeta(chaId, {
                oocLog: {
                    target: {
                        id: "target",
                        segment: "discussion",
                        anchorMessageId: "m23",
                        question: "Explain the journey",
                        time: 1,
                    },
                },
            });
            const before = JSON.stringify(await readChat(chaId));
            const characterBefore = JSON.stringify(await readCharacter(chaId));
            const { terminal } = await job("preview", chaId, { oocExchangeId: "target" });
            expect(JSON.stringify(await readChat(chaId))).toBe(before);
            expect(JSON.stringify(await readCharacter(chaId))).toBe(characterBefore);
            expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", result: { ooc: true } });
            if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
            const result = terminal.result as import("../../../shared/jobs.ts").GenerationPreviewResult;
            expect(summaries().length).toBeGreaterThan(0);
            expect(mains()).toEqual([]);
            expect(memoryCard(result.messages)?.content).toContain("Summary 1: events happened.");
            expect(result.messages.at(-1)).toMatchObject({ role: "user", content: "Explain the journey" });
        } finally {
            vi.useRealTimers();
        }
    });

    it(
        "requests the summaries without streaming, stores them before the main request, puts the memory card in the prompt, and reuses the vectors on the next send",
        async () => {
            await patchSettings({ hypaV3: true });
            // The similar allocation fits only one summary, so selection must rank the chunks.
            await patchHypaV3({ recentMemoryRatio: 0, similarMemoryRatio: 0.15, summaryChunkSeparator: "/\\n{2}/" });
            const chaId = await seedCharacter({
                // Leave input unchanged while providing a worker call before the memory step.
                extra: {
                    customscript: [
                        { comment: "Preserve input", in: "^", out: "", type: "editinput", flag: "", ableFlag: true },
                    ],
                },
            });
            state.onMain = async () => (await readChat(chaId)).data.hypaV3Data;
            // Restore even when a stage assertion fails while the summary is held.
            const regexes = vi.spyOn(server.context.scriptWorkers, "regex");
            onTestFinished(() => regexes.mockRestore());
            let releaseSummary!: () => void;
            const held = new Promise<void>((resolve) => {
                releaseSummary = resolve;
            });
            onTestFinished(releaseSummary);
            let summaryStarted!: () => void;
            const summarizing = new Promise<void>((resolve) => {
                summaryStarted = resolve;
            });
            state.holdSummary = async () => {
                summaryStarted();
                await held;
            };
            const stages: string[] = [];
            let progressReceived!: () => void;
            const progress = new Promise<void>((resolve) => {
                progressReceived = resolve;
            });
            const pending = job(
                "send",
                chaId,
                { input: "Hello V3", userMessageId: "u1" },
                {
                    observeStages: true,
                    onEvent: (event) => {
                        if (event.type === "stage") stages.push(event.stage);
                        // This later frame fences delivery of the preceding stage even if that stage
                        // is missing; waiting for `memory` itself would hide the defect behind a hang.
                        if (event.type === "notice" && event.kind === "memoryProgress" && event.payload.open) {
                            progressReceived();
                        }
                    },
                },
            );
            try {
                await Promise.race([Promise.all([summarizing, progress]), pending]);
                expect(stages.at(-1)).toBe("memory");
            } finally {
                releaseSummary();
                await pending;
                state.holdSummary = null;
            }
            const first = await pending;
            expect(
                first.events
                    .filter((event) => event.type === "stage" || event.type === "done")
                    .map((event) => (event.type === "stage" ? event.stage : event.type)),
            ).toEqual(["preparing", "memory", "preparing", "generating", "finishing", "done"]);
            const splits = regexes.mock.calls.filter(([op]) => op.op === "split");
            regexes.mockClear();
            expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
            const made = summaries();
            // The summaries the similarity search embeds (the recent share aside) were split on a
            // worker by the preset's separator, under the test server's separator limits (a production
            // split gets at most 1,000 ms), and their parts embedded apart.
            expect(splits.map(([op]) => op.input)).toContain("Summary 1: events happened.\n\nPart two of 1.");
            expect(
                splits.every(
                    ([op, opts]) => op.pattern === "\\n{2}" && op.flags === "" && (opts?.deadlineMs ?? 0) > 1000,
                ),
            ).toBe(true);
            expect(embedCalls.flatMap((call) => call.input)).toEqual(
                expect.arrayContaining(["Summary 1: events happened.", "Part two of 1."]),
            );
            expect(made.length).toBeGreaterThan(0);
            expect(made.every((entry) => entry.body.stream !== true && entry.body.model === "m")).toBe(true);
            expect(
                made.every((entry) => JSON.stringify(entry.body.messages).includes("Summarize the ongoing role story")),
            ).toBe(true);
            // The memory was stored before the provider got the main request.
            expect(mains()).toHaveLength(1);
            const atMain = mains()[0].chatAtRequest as { summaries: { text: string; chatMemos: string[] }[] };
            expect(atMain?.summaries?.length).toBe(made.length);
            const chat = await readChat(chaId);
            const data = chat.data.hypaV3Data as {
                summaries: { text: string; chatMemos: string[] }[];
                metrics: unknown;
            };
            expect(data.summaries.map((s) => s.text)).toEqual(
                made.map((_, i) => `Summary ${i + 1}: events happened.\n\nPart two of ${i + 1}.`),
            );
            // Each summary names the messages it covers (the greeting, without a memo, is among the first's as null).
            expect(data.summaries.every((s) => s.chatMemos.length > 0)).toBe(true);
            expect(data.summaries.flatMap((s) => s.chatMemos)).toEqual(expect.arrayContaining(["m0", "m1", "m2"]));
            expect(data.metrics).toBeDefined();
            // The main prompt: the card with the summaries, the summarized messages gone, the input kept.
            const prompt = mains()[0].body.messages as { role: string; content: string }[];
            const card = memoryCard(prompt);
            expect(card?.content).toContain("Summary 1: events happened.");
            expect(JSON.stringify(prompt)).not.toContain("Message number 0:");
            expect(JSON.stringify(prompt)).toContain("Hello V3");
            expect(chat.data.message.at(-1).data).toBe("Main reply.");
            // The embeddings: the summary chunks as documents with the settings' key and model, the recent chats as queries.
            const documentCalls = embedCalls.filter((call) =>
                call.input.some((text) => text.startsWith("Summary 1: events happened.")),
            );
            expect(documentCalls.length).toBeGreaterThan(0);
            expect(embedCalls.every((call) => call.auth === `Bearer ${EMBED_KEY}` && call.model === "emb-model")).toBe(
                true,
            );
            expect(cacheRows()).toBeGreaterThan(0);
            // The next send reuses both the custom split and the chunk vectors.
            upstream.length = 0;
            embedCalls.length = 0;
            const second = await job("send", chaId, { input: "Hello again", userMessageId: "u2" });
            expect(second.terminal?.type).toBe("done");
            expect(regexes.mock.calls.some(([op]) => op.op === "split" && op.input === data.summaries[0].text)).toBe(
                false,
            );
            expect(
                embedCalls.some((call) => call.input.some((text) => text.startsWith("Summary 1: events happened."))),
            ).toBe(false);
            expect(embedCalls.length).toBeGreaterThan(0);
            await patchHypaV3({ recentMemoryRatio: 0.4, similarMemoryRatio: 0.4, summaryChunkSeparator: "\\n\\n" });
        },
        SLOW,
    );

    it(
        "a preview runs the memory step and stores the summaries too",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter();
            const { terminal } = await job("preview", chaId);
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(summaries().length).toBeGreaterThan(0);
            expect(mains()).toHaveLength(0);
            const card = memoryCard((terminal as any).result.messages);
            expect(card?.content).toContain("Summary 1: events happened.");
            expect((await readChat(chaId)).data.hypaV3Data.summaries).toHaveLength(summaries().length);
        },
        SLOW,
    );

    it(
        "a summary that fails after another succeeded ends the job with the error, keeps the summary made, and makes no main request",
        async () => {
            await patchSettings({ hypaV3: true });
            state.summaries = ["First landed.", { fail: "summary provider down" }];
            const chaId = await seedCharacter();
            const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal).toMatchObject({
                type: "error",
                message: expect.stringMatching(/\[HypaV3\] Summarization failed/),
            });
            // The first answered, the second failed through the request layer's retries.
            expect(summaries().length).toBeGreaterThanOrEqual(2);
            expect(mains()).toHaveLength(0);
            const chat = await readChat(chaId);
            expect(chat.data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual(["First landed."]);
            // No reply, no user message write beyond the input stage.
            expect(chat.data.message.at(-1).data).toBe("Hello");
        },
        SLOW,
    );

    it(
        "refuses a WebLLM summarization model where a summary is needed, and serves a chat that needs none",
        async () => {
            await patchSettings({ hypaV3: true });
            await patchHypaV3({ summarizationModel: "Qwen3-0.6B-q4f16_1-MLC" });
            try {
                const needing = await seedCharacter();
                const refused = await job("send", needing, { input: "Hello", userMessageId: "u1" });
                expect(refused.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("Local summarization models are unsupported on the server"),
                });
                expect(summaries()).toHaveLength(0);
                expect(mains()).toHaveLength(0);
                const fitting = await seedCharacter({ count: 2 });
                const served = await job("send", fitting, { input: "Hello", userMessageId: "u1" });
                expect(served.terminal?.type, JSON.stringify(served.terminal)).toBe("done");
                expect(memoryCard(mains()[0].body.messages)?.content).toContain(
                    "<Past Events Summary>\n\n</Past Events Summary>",
                );
            } finally {
                await patchHypaV3({ summarizationModel: "subModel" });
            }
        },
        SLOW,
    );

    it(
        "keeps an unrelated metadata edit made while a summary was delayed, and writes the memory beside it",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter();
            let release!: () => void;
            const held = new Promise<void>((resolve) => {
                release = resolve;
            });
            let edited = false;
            state.holdSummary = async () => {
                if (!edited) {
                    edited = true;
                    await setChatMeta(chaId, { note: "edited during the summary" });
                    release();
                }
            };
            const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            await held;
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            const chat = await readChat(chaId);
            expect(chat.data.note).toBe("edited during the summary");
            expect(chat.data.hypaV3Data.summaries.length).toBeGreaterThan(0);
        },
        SLOW,
    );

    // The job's `hypaV3Data` write is placed onto the value stored at the write (`mergeHypaV3Write`),
    // not written over it.
    const seeded = { text: "Seeded summary.", chatMemos: ["m0", "m1"], isImportant: false };
    const edited = { ...seeded, text: "Seeded summary, edited meanwhile.", isImportant: true, tags: ["mine"] };
    /** Seeds `hypaV3Data` with one summary and edits it (or `set`s another value) at the first summary request. */
    async function seedAndEditDuringSummary(set: Record<string, unknown> = { summaries: [edited] }) {
        const chaId = await seedCharacter();
        await setChatMeta(chaId, { hypaV3Data: { summaries: [seeded], categories: [{ id: "c1", name: "Mine" }] } });
        let done = false;
        state.holdSummary = async () => {
            if (!done) {
                done = true;
                await setChatMeta(chaId, { hypaV3Data: { ...set, categories: [{ id: "c1", name: "Mine" }] } });
            }
        };
        return chaId;
    }
    const skipped = () => logged.some((line) => line.includes("[HypaV3] The memory data changed during the summary"));

    it.each([
        ["standard", false],
        ["experimental", true],
    ])(
        "%s: a summary edit saved during the summarization await survives the job's write, and the job's new summaries survive the edit",
        async (_mode, useExperimentalImpl) => {
            await patchSettings({ hypaV3: true });
            await patchHypaV3({ useExperimentalImpl, summarizationMaxConcurrent: 1, embeddingMaxConcurrent: 1 });
            try {
                const chaId = await seedAndEditDuringSummary();
                const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(summaries().length).toBeGreaterThan(0);
                const data = (await readChat(chaId)).data.hypaV3Data as {
                    summaries: { text: string; chatMemos: string[]; isImportant: boolean; tags?: string[] }[];
                    categories: unknown;
                    metrics?: Record<string, number[]>;
                };
                // The edit as saved, the job's summaries after it, none covering the seeded messages again.
                expect(data.summaries[0]).toEqual(edited);
                expect(data.summaries.length).toBe(1 + summaries().length);
                expect(data.summaries.slice(1).map((s) => s.text)).toEqual(
                    summaries().map((_, i) => `Summary ${i + 1}: events happened.\n\nPart two of ${i + 1}.`),
                );
                expect(data.summaries.slice(1).flatMap((s) => s.chatMemos)).not.toEqual(expect.arrayContaining(["m0"]));
                expect(data.categories).toEqual([{ id: "c1", name: "Mine" }]);
                // The run selected from the merged list: every index resolves.
                expect(data.metrics).toBeDefined();
                const indices = Object.values(data.metrics!).flat();
                expect(indices.length).toBeGreaterThan(0);
                expect(indices.every((index) => index >= 0 && index < data.summaries.length)).toBe(true);
                expect(skipped()).toBe(false);
                // The merge is of the write only: the prompt carried the algorithm's own memory card.
                expect(memoryCard(mains()[0].body.messages)).toBeDefined();
            } finally {
                await patchHypaV3({ useExperimentalImpl: false });
            }
        },
        SLOW,
    );

    it(
        "a summary saved at its checkpoint is placed onto the edit saved meanwhile, and the failure of the next summary keeps it",
        async () => {
            await patchSettings({ hypaV3: true });
            state.summaries = ["First landed.", { fail: "summary provider down" }];
            const chaId = await seedAndEditDuringSummary();
            const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal).toMatchObject({ type: "error", message: expect.stringMatching(/Summarization failed/) });
            const data = (await readChat(chaId)).data.hypaV3Data;
            expect(data.summaries.map((s: any) => s.text)).toEqual([edited.text, "First landed."]);
            expect(data.summaries[0]).toEqual(edited);
            expect(data.categories).toEqual([{ id: "c1", name: "Mine" }]);
            expect(skipped()).toBe(false);
        },
        SLOW,
    );

    it(
        "a reset saved during the summarization await skips the job's write: the stored value stands and the send goes on",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedAndEditDuringSummary({ summaries: [] });
            const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(summaries().length).toBeGreaterThan(0);
            expect(mains()).toHaveLength(1);
            expect((await readChat(chaId)).data.hypaV3Data).toEqual({
                summaries: [],
                categories: [{ id: "c1", name: "Mine" }],
            });
            expect(skipped()).toBe(true);
        },
        SLOW,
    );

    it(
        "an abort during a summary makes no later request, no memory write, and no cache row",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter();
            const rowsBefore = cacheRows();
            let abortRequest: ReturnType<typeof api> | undefined;
            state.holdSummary = async () => {
                abortRequest = api(`/api/generations/${currentJobId}?clientId=tab`, { method: "DELETE" });
                await abortRequest;
            };
            const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("error");
            expect((terminal as any).message).toMatch(/abort/i);
            expect(await abortRequest).toMatchObject({ status: 200, body: { aborted: true } });
            expect(summaries()).toHaveLength(1);
            expect(mains()).toHaveLength(0);
            expect(embedCalls).toHaveLength(0);
            expect((await readChat(chaId)).data.hypaV3Data).toBeUndefined();
            expect(cacheRows()).toBe(rowsBefore);
        },
        SLOW,
    );

    it(
        "the experimental implementation sends progress notices and closes the last one",
        async () => {
            await patchSettings({ hypaV3: true });
            await patchHypaV3({ useExperimentalImpl: true, summarizationMaxConcurrent: 1, embeddingMaxConcurrent: 1 });
            try {
                const chaId = await seedCharacter();
                const { events, terminal } = await job("send", chaId, { input: "Hello exp", userMessageId: "u1" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                const progress = events.filter((event) => event.type === "notice" && event.kind === "progress");
                expect(progress.length).toBeGreaterThan(1);
                expect(progress.some((event) => event.payload.open === true)).toBe(true);
                expect(progress.at(-1).payload.open).toBe(false);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.length).toBe(summaries().length);
            } finally {
                await patchHypaV3({ useExperimentalImpl: false });
            }
        },
        SLOW,
    );
});

describe("HypaV2, SupaMemory, Hanurai, and the priority", () => {
    const v2Budget = { hypaAllocatedTokens: 200, hypaChunkSize: 300 };

    it(
        "HypaV2 stores its chunks; three failed summaries end the job without any memory written",
        async () => {
            // Route V2 summaries through the job's memory model.
            await patchSettings({
                hypav2: true,
                supaModelType: "subModel",
                ...v2Budget,
            });
            const chaId = await seedCharacter();
            const { terminal } = await job("send", chaId, { input: "Hello V2", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(summaries().length).toBeGreaterThan(0);
            const data = (await readChat(chaId)).data.hypaV2Data;
            expect(data.mainChunks.length).toBe(summaries().length);
            expect(data.mainChunks[0]).toMatchObject({
                id: 1,
                text: expect.stringContaining("Summary 1"),
                lastChatMemo: expect.stringMatching(/^m\d+$/),
            });
            expect(data.chunks.length).toBeGreaterThanOrEqual(data.mainChunks.length);
            upstream.length = 0;
            state.summaries = [{ fail: "down" }];
            state.summaryIndex = 0;
            const failing = await seedCharacter();
            const failed = await job("send", failing, { input: "Hello", userMessageId: "u1" });
            expect(failed.terminal).toMatchObject({ type: "error", message: expect.stringContaining("[HypaV2]") });
            // The memory layer answers its failure as text: the error is the assembly's, naming no
            // request.
            expect((failed.terminal as any).stage).toBe("assembly");
            expect("requestId" in failed.terminal!).toBe(false);
            expect(mains()).toHaveLength(0);
            expect((await readChat(failing)).data.hypaV2Data).toBeUndefined();
        },
        SLOW,
    );

    it(
        "SupaMemory stores supaMemoryData and lastMemory before the main request, and keeps them when the main provider fails",
        async () => {
            await patchSettings({ supaModelType: "subModel" });
            const chaId = await seedCharacter();
            state.summaries = [{ content: "Summary 1: events happened.", reasoning_content: "Private deliberation." }];
            state.mainStatus = 500;
            const storedMemory = async () => {
                const { supaMemoryData, lastMemory } = (await readChat(chaId)).data;
                return { supaMemoryData, lastMemory };
            };
            state.onMain = storedMemory;
            const { terminal } = await job("send", chaId, { input: "Hello Supa", userMessageId: "u1" });
            expect(terminal).toMatchObject({ type: "error", status: 500 });
            // The main request's failure names the request stage and the request.
            expect(terminal).toMatchObject({
                stage: "request",
                requestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
            });
            expect(summaries().length).toBeGreaterThan(0);
            // The failing main request is retried by the request layer; every attempt is after the write.
            expect(mains().length).toBeGreaterThanOrEqual(1);
            const saved = await storedMemory();
            expect(typeof saved.supaMemoryData).toBe("string");
            expect(saved.supaMemoryData).toContain("Summary 1: events happened.");
            expect(saved.supaMemoryData).not.toContain("Private deliberation.");
            expect(saved.supaMemoryData.split("\n")[0]).toBe(saved.lastMemory);
            expect(saved.lastMemory).toMatch(/^m\d+$/);
            for (const attempt of mains()) expect(attempt.chatAtRequest).toEqual(saved);
            // The provider receives the visible summary without the model's reasoning.
            expect(
                mains()[0].body.messages.some((m: any) => String(m.content).includes("Summary 1: events happened.")),
            ).toBe(true);
            expect(JSON.stringify(mains()[0].body.messages)).not.toContain("Private deliberation.");
        },
        SLOW,
    );

    it(
        "Hanurai embeds the chat and writes no memory field; its exhaustion is the job's error, also with inlayErrorResponse",
        async () => {
            await patchSettings({ hanuraiEnable: true, hanuraiTokens: 200 });
            // The vector cache is shared across chats. Give this send its own document texts.
            const messages = Array.from({ length: 24 }, (_, i) => ({
                role: i % 2 === 0 ? "user" : "char",
                data: `Hanurai ${longText(i)}`,
                chatId: `m${i}`,
            }));
            const chaId = await seedCharacter({ messages });
            const { terminal } = await job("send", chaId, { input: "Hello Hanurai", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(summaries()).toHaveLength(0);
            expect(embedCalls.length).toBeGreaterThan(0);
            expect(embedCalls[0].input.every((text) => text.startsWith("search_document: "))).toBe(true);
            expect(embedCalls.flatMap((call) => call.input)).toContain(`search_document: ${messages[0].data.trim()}`);
            expect(embedCalls.some((call) => call.input[0].startsWith("search_query: "))).toBe(true);
            const chat = await readChat(chaId);
            for (const field of ["hypaV3Data", "hypaV2Data", "supaMemoryData", "lastMemory"]) {
                expect(chat.data[field], field).toBeUndefined();
            }
            expect(chat.data.message.at(-1).data).toBe("Main reply.");
            // Exhaustion: a token reservation no trim can satisfy.
            await patchSettings({ hanuraiTokens: 5000, inlayErrorResponse: true });
            upstream.length = 0;
            const other = await seedCharacter({ count: 4 });
            const exhausted = await job("send", other, { input: "Hello", userMessageId: "u1" });
            expect(exhausted.terminal).toMatchObject({
                type: "error",
                message: expect.stringContaining("The minimum required token is greater than the max context size."),
            });
            // Not written into the chat as a message (the browser alerts), and no main request.
            const after = await readChat(other);
            expect(after.data.message.map((m: any) => m.data)).toEqual([
                ...Array.from({ length: 4 }, (_, i) => longText(i)),
                "Hello",
            ]);
            expect(mains()).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "runs Hanurai before V2 before V3 before Supa when several flags are on",
        async () => {
            await patchSettings({
                hanuraiEnable: true,
                hypav2: true,
                hypaV3: true,
                supaModelType: "subModel",
                hanuraiTokens: 200,
                ...v2Budget,
            });
            const hanurai = await seedCharacter();
            expect((await job("send", hanurai, { input: "Hi", userMessageId: "u1" })).terminal?.type).toBe("done");
            expect(summaries()).toHaveLength(0);
            const chat1 = (await readChat(hanurai)).data;
            expect([chat1.hypaV2Data, chat1.hypaV3Data, chat1.supaMemoryData]).toEqual([
                undefined,
                undefined,
                undefined,
            ]);
            await patchSettings({ hanuraiEnable: false });
            const v2 = await seedCharacter();
            expect((await job("send", v2, { input: "Hi", userMessageId: "u1" })).terminal?.type).toBe("done");
            const chat2 = (await readChat(v2)).data;
            expect(chat2.hypaV2Data).toBeDefined();
            expect([chat2.hypaV3Data, chat2.supaMemoryData]).toEqual([undefined, undefined]);
            await patchSettings({ hypav2: false });
            const v3 = await seedCharacter();
            expect((await job("send", v3, { input: "Hi", userMessageId: "u1" })).terminal?.type).toBe("done");
            const chat3 = (await readChat(v3)).data;
            expect(chat3.hypaV3Data).toBeDefined();
            expect([chat3.hypaV2Data, chat3.supaMemoryData]).toEqual([undefined, undefined]);
        },
        SLOW,
    );

    it(
        "a chat without supaMemory on its character runs no algorithm and trims instead, once the trim question is answered 'once'",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: false } });
            const { events, terminal } = await job(
                "send",
                chaId,
                { input: "Hi", userMessageId: "u1" },
                { answer: () => "once" },
            );
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            // One question, with no text of its own (the tab localizes it).
            expect(questions(events)).toEqual([expect.objectContaining({ kind: "memoryTrim", payload: {} })]);
            expect(summaries()).toHaveLength(0);
            expect(embedCalls).toHaveLength(0);
            const chat = await readChat(chaId);
            expect(chat.data.hypaV3Data).toBeUndefined();
            expect(chat.data.lastMemory).toMatch(/^m\d+$/);
            // "Once" records nothing: neither on the chat nor on the character.
            expect(chat.data.memoryTrimAck).toBeUndefined();
            const owner = (await readCharacter(chaId)).data;
            expect([owner.supaMemory, owner.supaMemoryOnCount]).toEqual([false, undefined]);
            expect(ownerRecords(events, chaId)).toHaveLength(0);
            // The next over-budget send asks again.
            const again = await job(
                "send",
                chaId,
                { input: "Hi again", userMessageId: "u2" },
                { answer: () => "once" },
            );
            expect(again.terminal?.type, JSON.stringify(again.terminal)).toBe("done");
            expect(questions(again.events)).toHaveLength(1);
            expect(summaries()).toHaveLength(0);
        },
        SLOW,
    );
});

describe("per-chat memory sends", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    it("uses the chat connection for HypaV3 summaries and the preset's main slot for the reply", async () => {
        await patchSettings({ hypaV3: true });
        await installChatMemoryConnection();
        const chaId = await seedCharacter();
        await setChatMeta(chaId, { memoryProfileId: "chat-memory" });
        const result = await job("send", chaId, { input: "Continue", userMessageId: "latest" });
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        expect(summaries().length).toBeGreaterThan(0);
        expect(summaries().map(({ body }) => body.model)).toEqual(summaries().map(() => "chat-memory-model"));
        expect(mains().map(({ body }) => body.model)).toEqual(["m"]);
        expect((await readChat(chaId)).data.hypaV3Data.summaries.length).toBeGreaterThan(0);
    });

    it("fails a send needing a new HypaV3 summary with the named-profile refusal for a gone connection", async () => {
        await patchSettings({ hypaV3: true });
        const chaId = await seedCharacter();
        await setChatMeta(chaId, { memoryProfileId: "deleted" });
        const result = await job("send", chaId, { input: "Continue", userMessageId: "latest" });
        expect(result.terminal).toMatchObject({
            type: "error",
            message: expect.stringContaining("Cannot send the request: the connection it names no longer exists."),
        });
        expect(upstream).toEqual([]);
        expect((await readChat(chaId)).data.hypaV3Data?.summaries ?? []).toEqual([]);
    });

    it(
        "sends two chats of one owner with and without memory, asking even when the owner is on",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter();
            await seedChat(chaId, "off");
            await setChatMeta(chaId, { memoryEnabled: true });
            const off = await readChat(chaId, "off");
            expect(
                (
                    await batch({
                        chats: [
                            {
                                characterId: chaId,
                                chatId: "off",
                                baseRevision: off.revision,
                                ops: [{ op: "meta", set: { memoryEnabled: false } }],
                            },
                        ],
                    })
                ).status,
            ).toBe(200);
            const onSend = await job(
                "send",
                chaId,
                { input: "Remember this", userMessageId: "on-user" },
                { answer: () => "once" },
            );
            expect(onSend.terminal?.type, JSON.stringify(onSend.terminal)).toBe("done");
            expect(questions(onSend.events)).toEqual([]);
            expect(summaries().length).toBeGreaterThan(0);
            expect(memoryCard(mains()[0].body.messages)).toBeDefined();
            expect((await readChat(chaId)).data.hypaV3Data.summaries.length).toBeGreaterThan(0);
            upstream.length = 0;
            embedCalls.length = 0;
            const offSend = await job(
                "send",
                chaId,
                { chatId: "off", input: "Continue", userMessageId: "off-user" },
                { answer: () => "once" },
            );
            expect(offSend.terminal?.type, JSON.stringify(offSend.terminal)).toBe("done");
            expect(questions(offSend.events)).toEqual([expect.objectContaining({ kind: "memoryTrim" })]);
            expect(summaries()).toEqual([]);
            expect(embedCalls).toEqual([]);
            expect(memoryCard(mains()[0].body.messages)).toBeUndefined();
            expect((await readChat(chaId, "off")).data).not.toHaveProperty("hypaV3Data");
        },
        SLOW,
    );

    it(
        "the memory answer enables only this chat, clears its ack, and runs memory in the same send",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: false, supaMemoryOnCount: 7 } });
            await setChatMeta(chaId, { memoryEnabled: false, memoryTrimAck: 6 });
            const owner = await readCharacter(chaId);
            const result = await job(
                "send",
                chaId,
                { input: "Remember", userMessageId: "memory-user" },
                { answer: () => "memory" },
            );
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(questions(result.events)).toEqual([expect.objectContaining({ kind: "memoryTrim" })]);
            const chat = (await readChat(chaId)).data;
            expect(chat).toHaveProperty("memoryEnabled", true);
            expect(chat).not.toHaveProperty("memoryTrimAck");
            expect(await readCharacter(chaId)).toEqual(owner);
            expect(ownerRecords(result.events, chaId)).toEqual([]);
            expect(summaries().length).toBeGreaterThan(0);
            expect(memoryCard(mains()[0].body.messages)).toBeDefined();
            expect(chat.hypaV3Data.summaries.length).toBeGreaterThan(0);
        },
        SLOW,
    );

    it(
        "ignore suppresses this chat's question until its switch turns on and off again",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: true, supaMemoryOnCount: 7 } });
            await setChatMeta(chaId, { memoryEnabled: false });
            const owner = await readCharacter(chaId);
            const send = (id: string) =>
                job("send", chaId, { input: "Continue", userMessageId: id }, { answer: () => "ignore" });
            const first = await send("first");
            expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
            expect(questions(first.events)).toHaveLength(1);
            expect((await readChat(chaId)).data.memoryTrimAck).toBe(7);
            const second = await send("second");
            expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
            expect(questions(second.events)).toEqual([]);
            // The tab's on operation sets the switch and removes the ack in one write.
            const current = await readChat(chaId);
            expect(
                (
                    await batch({
                        chats: [
                            {
                                characterId: chaId,
                                chatId: "k",
                                baseRevision: current.revision,
                                ops: [{ op: "meta", set: { memoryEnabled: true }, unset: ["memoryTrimAck"] }],
                            },
                        ],
                    })
                ).status,
            ).toBe(200);
            await setChatMeta(chaId, { memoryEnabled: false });
            const third = await send("third");
            expect(third.terminal?.type, JSON.stringify(third.terminal)).toBe("done");
            expect(questions(third.events)).toHaveLength(1);
            expect((await readChat(chaId)).data.memoryTrimAck).toBe(7);
            expect(await readCharacter(chaId)).toEqual(owner);
            expect(summaries()).toEqual([]);
        },
        SLOW,
    );
});

// The no-memory trim question (`docs/structure/memory.md`, "The no-memory trim question"): a memory
// method is set, the owner's toggle is off, and the trim would drop chat history. The three answers
// through the owner socket; the per-chat "don't ask again" against the owner's `supaMemoryOnCount`
// and its invalidation by a later turn-on; the owner read when the answer is applied (a toggle
// another tab made while the question waited); a preview and an overflow the example dialogue absorbs
// ask nothing; an invalid answer and an abort while waiting end the job without a trim or a preference
// written.
describe("the no-memory trim question", () => {
    it(
        "'memory' turns this chat's memory on without touching the owner, runs memory in the same send, and is not asked again",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: false } });
            const owner = await readCharacter(chaId);
            const { events, terminal } = await job(
                "send",
                chaId,
                { input: "Hello V3", userMessageId: "u1" },
                { answer: () => "memory" },
            );
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(questions(events)).toHaveLength(1);
            // The chat stores the switch; the owner, its count, and its revision stay, and no record is sent.
            expect(await readCharacter(chaId)).toEqual(owner);
            expect(ownerRecords(events, chaId)).toEqual([]);
            // Memory ran in this send: the summaries, the card in the main request, the data stored.
            expect(summaries().length).toBeGreaterThan(0);
            expect(mains()).toHaveLength(1);
            expect(memoryCard(mains()[0].body.messages)?.content).toContain("Summary 1: events happened.");
            const chat = await readChat(chaId);
            expect(chat.data.memoryEnabled).toBe(true);
            expect(chat.data.hypaV3Data.summaries.length).toBe(summaries().length);
            expect(chat.data.memoryTrimAck).toBeUndefined();
            // The next send finds the chat on: no question, memory again.
            upstream.length = 0;
            const next = await job(
                "send",
                chaId,
                { input: "Hello again", userMessageId: "u2" },
                { answer: () => "once" },
            );
            expect(next.terminal?.type, JSON.stringify(next.terminal)).toBe("done");
            expect(questions(next.events)).toHaveLength(0);
            expect(memoryCard(mains()[0].body.messages)).toBeDefined();
        },
        SLOW,
    );

    it(
        "'ignore' trims, records the owner's count on the chat only, and is void once the toggle is turned on again",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: false } });
            const first = await job("send", chaId, { input: "Hi", userMessageId: "u1" }, { answer: () => "ignore" });
            expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
            expect(questions(first.events)).toHaveLength(1);
            expect(summaries()).toHaveLength(0);
            let chat = await readChat(chaId);
            expect(chat.data.memoryTrimAck).toBe(0);
            expect(chat.data.lastMemory).toMatch(/^m\d+$/);
            expect(chat.data.hypaV3Data).toBeUndefined();
            const owner = (await readCharacter(chaId)).data;
            expect([owner.supaMemory, owner.supaMemoryOnCount]).toEqual([false, undefined]);
            // The next over-budget send of this chat trims without asking.
            const second = await job("send", chaId, { input: "Hi 2", userMessageId: "u2" }, { answer: () => "memory" });
            expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
            expect(questions(second.events)).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
            expect((await readCharacter(chaId)).data.supaMemory).toBe(false);
            // Another chat of the same owner has no acknowledgment: it is asked.
            await seedChat(chaId, "k2");
            const other = await job(
                "send",
                chaId,
                { chatId: "k2", input: "Hi other", userMessageId: "u3" },
                { answer: () => "once" },
            );
            expect(other.terminal?.type, JSON.stringify(other.terminal)).toBe("done");
            expect(questions(other.events)).toHaveLength(1);
            expect((await readChat(chaId, "k2")).data.memoryTrimAck).toBeUndefined();
            // The toggle turned on (the tab counts it) and off again: the acknowledgment is void.
            await patchCharacter(chaId, { supaMemory: true, supaMemoryOnCount: 1 });
            await patchCharacter(chaId, { supaMemory: false });
            const third = await job("send", chaId, { input: "Hi 3", userMessageId: "u4" }, { answer: () => "ignore" });
            expect(third.terminal?.type, JSON.stringify(third.terminal)).toBe("done");
            expect(questions(third.events)).toHaveLength(1);
            chat = await readChat(chaId);
            expect(chat.data.memoryTrimAck).toBe(1);
            expect(summaries()).toHaveLength(0);
            const fourth = await job("send", chaId, { input: "Hi 4", userMessageId: "u5" }, { answer: () => "once" });
            expect(fourth.terminal?.type, JSON.stringify(fourth.terminal)).toBe("done");
            expect(questions(fourth.events)).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "a toggle another tab makes while the question waits is read when the answer is applied",
        async () => {
            await patchSettings({ hypaV3: true });
            // Turned on meanwhile (count 5): "memory" keeps that count (no second transition) and runs memory.
            const turnedOn = await seedCharacter({ extra: { supaMemory: false } });
            const onMeanwhile = await job(
                "send",
                turnedOn,
                { input: "Hi", userMessageId: "u1" },
                {
                    answer: async () => {
                        await patchCharacter(turnedOn, { supaMemory: true, supaMemoryOnCount: 5 });
                        return "memory";
                    },
                },
            );
            expect(onMeanwhile.terminal?.type, JSON.stringify(onMeanwhile.terminal)).toBe("done");
            expect(questions(onMeanwhile.events)).toHaveLength(1);
            const owner = (await readCharacter(turnedOn)).data;
            expect([owner.supaMemory, owner.supaMemoryOnCount]).toEqual([true, 5]);
            expect(summaries().length).toBeGreaterThan(0);
            expect((await readChat(turnedOn)).data.hypaV3Data).toBeDefined();
            // Cycled meanwhile (on with count 5, then off): "ignore" records the count of that moment, not the one before the question.
            upstream.length = 0;
            embedCalls.length = 0;
            const cycled = await seedCharacter({ extra: { supaMemory: false } });
            const offAgain = await job(
                "send",
                cycled,
                { input: "Hi", userMessageId: "u1" },
                {
                    answer: async () => {
                        await patchCharacter(cycled, { supaMemory: true, supaMemoryOnCount: 5 });
                        await patchCharacter(cycled, { supaMemory: false });
                        return "ignore";
                    },
                },
            );
            expect(offAgain.terminal?.type, JSON.stringify(offAgain.terminal)).toBe("done");
            expect(summaries()).toHaveLength(0);
            expect((await readChat(cycled)).data.memoryTrimAck).toBe(5);
            expect((await readCharacter(cycled)).data.supaMemoryOnCount).toBe(5);
            const next = await job("send", cycled, { input: "Hi 2", userMessageId: "u2" }, { answer: () => "memory" });
            expect(next.terminal?.type, JSON.stringify(next.terminal)).toBe("done");
            expect(questions(next.events)).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "a preview trims without asking, and an overflow the example dialogue absorbs asks nothing",
        async () => {
            await patchSettings({ hypaV3: true });
            const chaId = await seedCharacter({ extra: { supaMemory: false } });
            const preview = await job("preview", chaId, {}, { answer: () => "memory" });
            expect(preview.terminal?.type, JSON.stringify(preview.terminal)).toBe("done");
            expect(questions(preview.events)).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
            const result = (preview.terminal as any).result.messages as { content: string }[];
            expect(JSON.stringify(result)).not.toContain("Message number 0:");
            expect(memoryCard(result)).toBeUndefined();
            expect((await readCharacter(chaId)).data.supaMemory).toBe(false);
            expect((await readChat(chaId)).data.memoryTrimAck).toBeUndefined();
            // Two short stored messages after a long example dialogue: the trim drops only examples.
            const exampleMessage = Array.from({ length: 6 }, (_, i) =>
                ["<START>", `{{user}}: ${longText(100 + 2 * i)}`, `{{char}}: ${longText(101 + 2 * i)}`].join("\n"),
            ).join("\n");
            const examples = await seedCharacter({ count: 2, extra: { supaMemory: false, exampleMessage } });
            const sent = await job("send", examples, { input: "Hi", userMessageId: "u1" }, { answer: () => "memory" });
            expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
            expect(questions(sent.events)).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
            const prompt = JSON.stringify(mains().at(-1)!.body.messages);
            // The history stayed whole (the greeting and both stored messages); the first example did not.
            expect(prompt).toContain("Greetings.");
            expect(prompt).toContain("Message number 0:");
            expect(prompt).toContain("Message number 1:");
            expect(prompt).not.toContain("Message number 100:");
            expect((await readCharacter(examples)).data.supaMemory).toBe(false);
        },
        SLOW,
    );

    it(
        "an invalid answer, and an abort while the question waits, end the job with nothing trimmed or recorded",
        async () => {
            await patchSettings({ hypaV3: true });
            const invalid = await seedCharacter({ extra: { supaMemory: false } });
            const refused = await job("send", invalid, { input: "Hi", userMessageId: "u1" }, { answer: () => "nope" });
            expect(refused.terminal).toMatchObject({
                type: "error",
                message: expect.stringContaining("The memory question got no valid answer: nope"),
            });
            expect(questions(refused.events)).toHaveLength(1);
            expect(mains()).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
            let chat = await readChat(invalid);
            expect([chat.data.lastMemory, chat.data.memoryTrimAck]).toEqual([undefined, undefined]);
            // The user message of the input stage stays; the error is the job's, never a chat message.
            expect(chat.data.message.at(-1).data).toBe("Hi");
            expect((await readCharacter(invalid)).data.supaMemory).toBe(false);
            const aborted = await seedCharacter({ extra: { supaMemory: false } });
            let abortRequest: ReturnType<typeof api> | undefined;
            const cancelled = await job(
                "send",
                aborted,
                { input: "Hi", userMessageId: "u1" },
                {
                    answer: async () => {
                        abortRequest = api(`/api/generations/${currentJobId}?clientId=tab`, { method: "DELETE" });
                        await abortRequest;
                        return NO_ANSWER;
                    },
                },
            );
            expect(cancelled.terminal?.type, JSON.stringify(cancelled.terminal)).toBe("error");
            expect((cancelled.terminal as any).message).toMatch(/abort/i);
            expect(questions(cancelled.events)).toHaveLength(1);
            expect(await abortRequest).toMatchObject({ status: 200, body: { aborted: true } });
            expect(mains()).toHaveLength(0);
            chat = await readChat(aborted);
            expect([chat.data.lastMemory, chat.data.memoryTrimAck]).toEqual([undefined, undefined]);
            expect((await readCharacter(aborted)).data.supaMemory).toBe(false);
        },
        SLOW,
    );
});

describe("credentials and the other consumers", () => {
    it.each(["provider refusal", "invalid patch"])(
        "logs a failed flush for %s and preserves pending rows",
        async (failure) => {
            vi.useFakeTimers({ toFake: ["Date"] });
            onTestFinished(() => {
                vi.useRealTimers();
            });
            vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
            await patchSettings({ memoryAlgorithmType: "structuredMemory" });
            onTestFinished(async () => patchSettings({ memoryAlgorithmType: "" }));
            const chaId = await seedCharacter({
                messages: [
                    { chatId: "u1", role: "user", data: "The harbor?" },
                    { chatId: "a1", role: "char", data: "The crew arrived." },
                ],
            });
            const store = createResourceStore({
                file: path.join(rootDir, "save", "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });
            onTestFinished(() => store.close());
            const {
                pages: [page],
                events: [event],
            } = memoryRecords(["arrival"], "The crew arrived.");
            event.sources = store.readChatSource(chaId, "k").data!.message.map((message, index) => ({
                messageId: message.chatId!,
                index,
                hash: messageSourceHash(message),
            }));
            const pending = { ...event, pendingPatch: { targets: [{ pageId: page.id, reason: "Arrival" }] } };
            const revision = writeMemory(store, chaId, "k", { pages: [page], events: [pending] });
            const before = store.memory.readRecord(chaId, "k", "events", event.id)!.data;
            state.summaries = [
                failure === "provider refusal" ? { fail: `Patch unavailable for ${EMBED_KEY}` } : '{"other":[]}',
            ];

            const { terminal } = await job("command", chaId, {}, { command: { type: "memoryFlush" } });

            const error = failure === "provider refusal" ? /Patch unavailable for \[redacted\]/ : /patch/i;
            expect(terminal).toMatchObject({ type: "error", message: expect.stringMatching(error) });
            expect(store.memory.readRecord(chaId, "k", "pages", page.id)!.data).toEqual(page);
            expect(store.memory.readRecord(chaId, "k", "events", event.id)!.data).toEqual(before);
            const log = await api(`/api/memory/structured/${chaId}/k/runs`);
            expect(log.body).toMatchObject({
                revision,
                total: 1,
                runs: [
                    {
                        kind: "flush",
                        trigger: "manual",
                        result: "failed",
                        error: expect.stringMatching(error),
                        startedAt: Date.now(),
                        window: [],
                        usage: { stages: [{ stage: "patch", calls: 1, status: "failed" }] },
                    },
                ],
            });
            expect(JSON.stringify(log.body)).not.toContain(EMBED_KEY);
        },
    );

    it(
        "an embedding error that echoes the key leaves it out of the job's error, every event, the chat, and the server log",
        async () => {
            await patchSettings({ hanuraiEnable: true });
            state.embedMode = "leak";
            logged.length = 0;
            const chaId = await seedCharacter();
            const { events, terminal } = await job("send", chaId, {
                input: "Uncached query for embedding leak check",
                userMessageId: "u1",
            });
            expect(terminal?.type).toBe("error");
            const forms = [EMBED_KEY, JSON.stringify(EMBED_KEY).slice(1, -1), encodeURIComponent(EMBED_KEY)];
            const everything = JSON.stringify(events) + JSON.stringify(await readChat(chaId)) + logged.join("\n");
            for (const form of forms) {
                expect(everything).not.toContain(form);
            }
            expect((terminal as any).message).toContain("[redacted]");
            expect(mains()).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "additionalInformations adds the three paragraphs nearest to the first four messages to the description",
        async () => {
            const chaId = await seedCharacter({
                count: 6,
                extra: { supaMemory: false, additionalText: ["far", "low", "near", "mid"].join("\n\n") },
            });
            const { terminal } = await job("preview", chaId);
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            // The description follows the main prompt in the first system message.
            const first = ((terminal as any).result.messages as { content: string }[])[0];
            expect(first.content).toBe("Main prompt.\n\nDesc of Mira.\n\nnear\n\nmid\n\nlow");
            // The paragraphs as documents, then the first four messages (each under its speaker) as the query.
            expect(embedCalls[0].input).toEqual(["far", "low", "near", "mid"]);
            // A message's `saying` is used as its speaker's name as it is (the client's rule), the persona names the user.
            const query = embedCalls[1].input[0];
            const persona = (await single("personas")).data[0].name;
            expect(query.split("\n\n").map((line) => line.split(":")[0])).toEqual([persona, chaId, persona, chaId]);
            expect(query).toContain(longText(0));
            expect(query).not.toContain(longText(4));
        },
        SLOW,
    );

    it(
        "answers a WebLLM model's previewPrompt without inference, as the browser does",
        async () => {
            await patchPreset("modelProfiles", { modelId: "hf:::Xenova/tiny-random-mistral" });
            try {
                const chaId = await seedCharacter({ count: 2, extra: { supaMemory: false } });
                const { terminal } = await job("previewPrompt", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(JSON.parse((terminal as any).result)).toEqual({
                    error: "Preview body is not supported for WebLLM",
                });
                expect(upstream).toHaveLength(0);
            } finally {
                await patchPreset("modelProfiles", { modelId: "reverse_proxy" });
            }
        },
        SLOW,
    );
});
