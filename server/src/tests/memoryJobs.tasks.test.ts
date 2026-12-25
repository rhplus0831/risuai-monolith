// @vitest-environment node
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type GenerationPreviewResult, type MemoryTaskStatus, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { LLMFlags, LLMFormat, type LLMModel, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import {
    analysis,
    api,
    base,
    batch,
    blockingStack,
    candidateReply,
    closeStack,
    createFakeMemoryTasks,
    currentJobId,
    embedCalls,
    epoch,
    installReceiptPlugin,
    job,
    mains,
    memoryCard,
    modelPresetId,
    patchHypaV3,
    patchPreset,
    patchSettings,
    pluginHooks,
    presetId,
    providerUrl,
    questions,
    readChat,
    registerMemoryJobsHooks,
    requestTrigger,
    rootDir,
    seedCharacter,
    server,
    setChatMeta,
    signer,
    single,
    SLOW,
    type Stack,
    startStack,
    state,
    summaries,
    upstream,
    use,
} from "./memoryJobsHarness.ts";

registerMemoryJobsHooks();

// A stack with a fake service covers the select-only sends, the gap question, the initial runs with their
// stop control, the protected history tail, and the hand-offs. A stack with the server's own service
// (production) covers the task's summaries written after the job's terminal and selected by the next send,
// and a manual start through the route.

// A memory task service makes a send select from the stored summaries instead of summarizing
// (`docs/structure/memory.md`, "HypaV3 job modes"): the dispatch (previews and server-slot
// sends select only; a Plugin `memory` slot and a request trigger keep the summaries in the job), the
// `memoryProgress` runs before any legacy progress of the same work, the gap question and its
// answers, the approved initial run with its per-summary saves, the retryable error of an edit, the
// abort and the stop control, the protected history tail at the final re-check, and the hand-off
// with its source-generation check.
describe("HypaV3 with a memory task service", () => {
    const fake = createFakeMemoryTasks();
    let tasksStack: Stack;
    /** A `request` trigger with a request effect: the owner's summaries stay in the job. */
    const REQUEST_TRIGGER = {
        comment: "request",
        type: "request",
        conditions: [],
        effect: [{ type: "v2SetVar", indent: 0, var: "seen", operator: "=", value: "1", valueType: "value" }],
        lowLevelAccess: true,
    };
    const luaTrigger = (code: string) => ({
        comment: "lua",
        type: "manual",
        conditions: [],
        effect: [{ type: "triggerlua", indent: 0, code }],
        lowLevelAccess: true,
    });
    /** The provider descriptor the tab registers for the job's plugin provider `prov`. */
    const PLUGIN_DESCRIPTOR: LLMModel = {
        id: "pluginmodel:::prov",
        name: "prov",
        shortName: "prov",
        fullName: "prov",
        internalID: "pluginmodel:::prov",
        provider: LLMProvider.AsIs,
        format: LLMFormat.Plugin,
        flags: [LLMFlags.hasFullSystemPrompt],
        parameters: ["temperature"],
        tokenizer: LLMTokenizer.Unknown,
    };
    const PLUGIN_HOOKS = { ...NO_GENERATION_HOOKS, providers: [{ name: "prov", model: PLUGIN_DESCRIPTOR }] };
    const PLUGIN_PROFILE_ID = "plugin-memory";
    const seededSummary = { text: "Seeded summary of the first steps.", chatMemos: ["m0", "m1"], isImportant: false };
    // Only one of the two summaries fits the similarity allocation, so ranking is required.
    const rankedPreset = { enableSimilarityCorrection: true, recentMemoryRatio: 0, similarMemoryRatio: 0.1 };
    const seededSummariesWithCandidate = [
        {
            text: "Older summary of earlier events.",
            chatMemos: ["m0"],
            isImportant: false,
        },
        { ...seededSummary, chatMemos: ["m1"] },
    ];

    const memoryNotices = (events: any[]) =>
        events.filter((event) => event.type === "notice" && event.kind === "memoryProgress").map((e) => e.payload);
    const legacyNotices = (events: any[]) =>
        events.filter((event) => event.type === "notice" && event.kind === "progress").map((e) => e.payload);
    /** Every legacy `progress` open notice falls inside a `memoryProgress` run (opened before, closed after). */
    function expectRunsToCoverLegacyProgress(events: any[]) {
        const runs = new Map<string, { openAt: number; closeAt: number }>();
        events.forEach((event, index) => {
            if (event.type !== "notice" || event.kind !== "memoryProgress") {
                return;
            }
            const run = runs.get(event.payload.runId) ?? { openAt: Number.POSITIVE_INFINITY, closeAt: -1 };
            if (event.payload.open) {
                run.openAt = Math.min(run.openAt, index);
            } else {
                run.closeAt = index;
            }
            runs.set(event.payload.runId, run);
        });
        const legacyOpens = events
            .map((event, index) => ({ event, index }))
            .filter(({ event }) => event.type === "notice" && event.kind === "progress" && event.payload.open === true);
        expect(legacyOpens.length).toBeGreaterThan(0);
        for (const { event, index } of legacyOpens) {
            const covered = [...runs.values()].some((run) => run.openAt < index && run.closeAt > index);
            expect(
                covered,
                `legacy progress at event ${index} (${event.payload.msg}) inside a memoryProgress run`,
            ).toBe(true);
        }
        for (const [runId, run] of runs) {
            expect(run.openAt, `${runId} opened`).toBeLessThan(Number.POSITIVE_INFINITY);
            expect(run.closeAt, `${runId} closed`).toBeGreaterThan(run.openAt);
        }
        return runs;
    }
    /** Patches the selected HypaV3 preset for `body` and restores the fields after. */
    async function withHypaV3(settings: Record<string, unknown>, body: () => Promise<void>) {
        const current = await single("hypaV3Presets");
        const selected = current.data.items.find((item: any) => item.id === current.data.selectedId);
        const before = Object.fromEntries(Object.keys(settings).map((key) => [key, selected.settings[key]]));
        await patchHypaV3(settings);
        try {
            await body();
        } finally {
            await patchHypaV3(before);
        }
    }
    /** The `memory` slot on a reverse-proxy profile whose format is Plugin (the tab's provider `prov`). */
    async function withPluginMemorySlot(body: () => Promise<void>) {
        const profiles = await single("modelProfiles");
        const presets = await single("modelPresets");
        const preset = presets.data.find((entry: any) => entry.id === modelPresetId);
        const before = { auxSlots: preset.auxSlots, seperateModelsForAxModels: preset.seperateModelsForAxModels };
        const added = await batch({
            ops: [
                {
                    kind: "modelProfiles",
                    id: "main",
                    baseRevision: profiles.revision,
                    data: [
                        ...profiles.data,
                        {
                            ...profiles.data[0],
                            id: PLUGIN_PROFILE_ID,
                            name: "plugin memory",
                            customAPIFormat: LLMFormat.Plugin,
                            currentPluginProvider: "prov",
                        },
                    ],
                },
            ],
        });
        expect(added.status, JSON.stringify(added.body).slice(0, 300)).toBe(200);
        await patchPreset("modelPresets", {
            auxSlots: { memory: { profileId: PLUGIN_PROFILE_ID } },
            seperateModelsForAxModels: true,
        });
        try {
            await body();
        } finally {
            await patchPreset("modelPresets", before);
            const now = await single("modelProfiles");
            await batch({
                ops: [
                    {
                        kind: "modelProfiles",
                        id: "main",
                        baseRevision: now.revision,
                        data: now.data.filter((entry: any) => entry.id !== PLUGIN_PROFILE_ID),
                    },
                ],
            });
        }
    }
    /** Answers the job's `provider` callbacks with one plugin summary each. */
    function pluginAnswers() {
        const calls: any[] = [];
        return {
            calls,
            answerCallback: (event: any) => {
                calls.push(event);
                return {
                    outcome: "answered",
                    value: { success: true, content: `Plugin summary ${calls.length}: events happened.` },
                };
            },
        };
    }
    /** A message edit as another client makes it (`setText`). */
    async function editMessage(chaId: string, id: string, text: string) {
        const chat = await readChat(chaId);
        const res = await batch({
            chats: [
                { characterId: chaId, chatId: "k", baseRevision: chat.revision, ops: [{ op: "setText", id, text }] },
            ],
        });
        expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    }
    const stopMemoryRun = (runId: string) =>
        api(`/api/generations/${currentJobId}/memory-stop?clientId=tab`, {
            method: "POST",
            body: JSON.stringify({ runId }),
        });

    beforeAll(async () => {
        tasksStack = await startStack({ memoryTasks: fake.service });
        await patchSettings({ hypaV3: true });
    }, SLOW);
    afterAll(async () => {
        use(blockingStack);
        await closeStack(tasksStack);
    });
    // The file's `afterEach` turns memory off again after the inner hooks ran: on before each test.
    beforeEach(async () => {
        fake.reset();
        await patchSettings({ hypaV3: true });
    });

    it(
        "a request trigger keeps the summaries in the send: stored before the main request under the chat's lease, and memoryProgress names the reason; nothing is handed off",
        async () => {
            const chaId = await seedCharacter({ extra: { triggerscript: [REQUEST_TRIGGER] } });
            state.onMain = async () => (await readChat(chaId)).data.hypaV3Data;
            const { events, terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(summaries().length).toBeGreaterThan(0);
            expect(mains()).toHaveLength(1);
            const atMain = mains()[0].chatAtRequest as { summaries: unknown[] };
            expect(atMain.summaries).toHaveLength(summaries().length);
            expect(memoryCard(mains()[0].body.messages)?.content).toContain("Summary 1: events happened.");
            const notices = memoryNotices(events);
            expect(notices[0]).toMatchObject({ phase: "blocking", reason: "requestTrigger", open: true, done: 0 });
            expect(notices.at(-1)).toMatchObject({ runId: notices[0].runId, open: false });
            expect(notices.filter((n) => n.open).at(-1)).toMatchObject({
                done: summaries().length,
                total: summaries().length,
            });
            expect(fake.leases).toEqual([{ chatRef: { chaId, chatId: "k" }, ownerId: currentJobId, released: true }]);
            expect(fake.handOffs).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "a Plugin memory slot keeps the summaries in the send through the tab's provider callback, before the main request, and memoryProgress names the reason",
        async () => {
            await withPluginMemorySlot(async () => {
                const chaId = await seedCharacter();
                const plugin = pluginAnswers();
                state.onMain = async () => (await readChat(chaId)).data.hypaV3Data;
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    { input: "Hello", userMessageId: "u1" },
                    { hooks: PLUGIN_HOOKS, answerCallback: plugin.answerCallback },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(plugin.calls.length).toBeGreaterThan(0);
                expect(plugin.calls.every((call) => call.name === "provider" && call.payload.name === "prov")).toBe(
                    true,
                );
                expect(JSON.stringify(plugin.calls[0].payload.argument.prompt_chat)).toContain(
                    "Summarize the ongoing role story",
                );
                // The summaries never reached the HTTP provider; the main request did, after the writes.
                expect(summaries()).toHaveLength(0);
                expect(mains()).toHaveLength(1);
                const atMain = mains()[0].chatAtRequest as { summaries: { text: string }[] };
                expect(atMain.summaries.map((s) => s.text)).toEqual(
                    plugin.calls.map((_, i) => `Plugin summary ${i + 1}: events happened.`),
                );
                expect(memoryCard(mains()[0].body.messages)?.content).toContain("Plugin summary 1: events happened.");
                expect(memoryNotices(events)[0]).toMatchObject({
                    phase: "blocking",
                    reason: "pluginModel",
                    open: true,
                });
                expect(fake.handOffs).toHaveLength(0);
            });
        },
        SLOW,
    );

    it(
        "both preview kinds select only, under a request trigger and under a Plugin slot: no history summary, no new stored summary, no question, no hand-off",
        async () => {
            const previews = async (chaId: string, options: Parameters<typeof job>[3] = {}) => {
                for (const kind of ["preview", "previewPrompt"]) {
                    const { events, terminal } = await job(kind, chaId, {}, { ...options, answer: () => "generate" });
                    expect(terminal?.type, `${kind}: ${JSON.stringify(terminal)}`).toBe("done");
                    expect(questions(events)).toHaveLength(0);
                    if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
                    const messages =
                        kind === "preview"
                            ? (terminal.result as GenerationPreviewResult).messages
                            : JSON.parse(terminal.result as string).body.messages;
                    expect(memoryCard(messages)?.content, kind).toEqual(expect.stringContaining(seededSummary.text));
                    expect(JSON.stringify(messages), kind).not.toContain("Message number 2:");
                    expect(JSON.stringify(messages), kind).toContain("Message number 23:");
                }
                expect(summaries()).toHaveLength(0);
                expect(mains()).toHaveLength(0);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual([
                    seededSummary.text,
                ]);
                expect(fake.handOffs).toHaveLength(0);
            };
            const triggered = await seedCharacter({ extra: { triggerscript: [REQUEST_TRIGGER] } });
            await setChatMeta(triggered, { hypaV3Data: { summaries: [seededSummary] } });
            await previews(triggered);
            await withPluginMemorySlot(async () => {
                const plugged = await seedCharacter();
                await setChatMeta(plugged, { hypaV3Data: { summaries: [seededSummary] } });
                const plugin = pluginAnswers();
                await previews(plugged, { hooks: PLUGIN_HOOKS, answerCallback: plugin.answerCallback });
                expect(plugin.calls).toHaveLength(0);
            });
        },
        SLOW,
    );

    it(
        "a server-slot send selects the stored summaries without a summary request, trims the uncovered history behind the protected tail without asking for a gap under the threshold, and hands the chat off",
        async () => {
            const chaId = await seedCharacter();
            await setChatMeta(chaId, { hypaV3Data: { summaries: [seededSummary] } });
            const { events, terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(questions(events)).toHaveLength(0);
            expect(summaries()).toHaveLength(0);
            expect(mains()).toHaveLength(1);
            const prompt = JSON.stringify(mains()[0].body.messages);
            expect(memoryCard(mains()[0].body.messages)?.content).toContain(seededSummary.text);
            // The uncovered history is dropped oldest first; the last `queryChatCount` entries and the input stay.
            expect(prompt).not.toContain("Message number 2:");
            expect(prompt).toContain("Message number 22:");
            expect(prompt).toContain("Message number 23:");
            expect(prompt).toContain("Hello");
            // The hand-off: the history as read for the prompt, with its sources and the chat's generation.
            expect(fake.handOffs).toHaveLength(1);
            const input = fake.handOffs[0];
            expect(input).toMatchObject({
                chatRef: { chaId, chatId: "k" },
                epoch,
                speakerId: chaId,
                historyStart: 1,
                maxContext: 900,
                maxResponse: 100,
                effective: { fromChain: false },
            });
            expect(typeof input.sourceGeneration).toBe("number");
            expect(input.history.length).toBe(input.sources.length);
            expect(input.history.some((entry) => entry.content.includes("Message number 0:"))).toBe(true);
            expect(input.sources[1]).toMatchObject({ kind: "greeting", fmIndex: -1 });
            expect(input.sources[2]).toMatchObject({ kind: "message", id: "m0" });
            expect(input.tokenPolicy.tokenizer.customTokenizer).toBe("tik");
            expect(typeof input.settingsFingerprint).toBe("string");
            // The stored summaries are untouched; the job's own append and meta writes did not block the hand-off.
            expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual([
                seededSummary.text,
            ]);
        },
        SLOW,
    );

    it.each([false, true])(
        "a select-only send makes a correction request only for a contested similarity allocation (contested=%s)",
        async (contested) => {
            await withHypaV3(contested ? rankedPreset : { ...rankedPreset, similarMemoryRatio: 1 }, async () => {
                const chaId = await seedCharacter();
                await setChatMeta(chaId, { hypaV3Data: { summaries: seededSummariesWithCandidate } });
                const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(upstream.map((entry) => entry.summary)).toEqual(contested ? [true, false] : [false]);
                if (!contested) expect(embedCalls).toEqual([]);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual(
                    seededSummariesWithCandidate.map((s) => s.text),
                );
                expect(fake.handOffs).toHaveLength(1);
            });
        },
        SLOW,
    );

    it(
        "a correction query cut off at the output limit still searches, because nothing stores it",
        async () => {
            await withHypaV3(rankedPreset, async () => {
                const chaId = await seedCharacter();
                await setChatMeta(chaId, { hypaV3Data: { summaries: seededSummariesWithCandidate } });
                state.summaries = [{ content: "The recent chats are ab", finish_reason: "length" }];
                const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(embedCalls.flatMap((call) => call.input)).toContain("The recent chats are ab");
            });
        },
        SLOW,
    );

    it(
        "a WebLLM preset searches stored summaries with recent messages even when similarity correction is saved",
        async () => {
            await withHypaV3(
                {
                    summarizationModel: "Qwen3-4B-q4f32_1-MLC",
                    ...rankedPreset,
                },
                async () => {
                    const chaId = await seedCharacter();
                    await setChatMeta(chaId, { hypaV3Data: { summaries: seededSummariesWithCandidate } });
                    const { terminal } = await job("send", chaId, {
                        input: "Find the first steps",
                        userMessageId: "u1",
                    });
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    expect(summaries()).toHaveLength(0);
                    expect(embedCalls.flatMap((call) => call.input)).toContain("Find the first steps");
                    expect(memoryCard(mains()[0].body.messages)?.content).toContain(seededSummary.text);
                },
            );
        },
        SLOW,
    );

    it(
        "consecutive sends with a WebLLM preset trim uncovered history without offering generation or forecasting a background summary",
        async () => {
            await withHypaV3({ summarizationModel: "Qwen3-4B-q4f32_1-MLC", gapConfirmTokens: 0 }, async () => {
                const chaId = await seedCharacter();
                for (const userMessageId of ["u1", "u2"]) {
                    const { events, terminal } = await job(
                        "send",
                        chaId,
                        { input: "Hello", userMessageId },
                        { answer: () => "generate" },
                    );
                    expect(questions(events)).toHaveLength(0);
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    const memory = (await readChat(chaId)).data.message.at(-1).generationInfo.context.memory;
                    expect(memory.coverage).toBe("gap");
                    expect(memory.lookaheadIn).toBeUndefined();
                }
                expect(fake.leases).toHaveLength(0);
                expect(summaries()).toHaveLength(0);
                expect(mains()).toHaveLength(2);
            });
        },
        SLOW,
    );

    it(
        "a gap over the threshold asks once with the planned count: 'continue', a dismissed question, and a running task's silence all trim and hand off; a failed task's error is shown",
        async () => {
            await withHypaV3({ gapConfirmTokens: 0 }, async () => {
                const expectTrimmedAndHandedOff = async (
                    result: Awaited<ReturnType<typeof job>>,
                    chaId: string,
                    handOffs: number,
                ) => {
                    expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                    expect(summaries()).toHaveLength(0);
                    expect(mains().length).toBeGreaterThan(0);
                    const prompt = JSON.stringify(mains().at(-1)!.body.messages);
                    expect(prompt).not.toContain("Message number 0:");
                    expect(prompt).toContain("Message number 23:");
                    expect(fake.handOffs).toHaveLength(handOffs);
                    expect(fake.handOffs.at(-1)?.chatRef).toEqual({ chaId, chatId: "k" });
                };
                const continued = await seedCharacter();
                const first = await job(
                    "send",
                    continued,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => "continue" },
                );
                expect(questions(first.events)).toEqual([
                    expect.objectContaining({
                        kind: "memoryGap",
                        payload: { gapTokens: expect.any(Number), plannedCalls: expect.any(Number) },
                    }),
                ]);
                expect(questions(first.events)[0].payload.gapTokens).toBeGreaterThan(0);
                expect(questions(first.events)[0].payload.plannedCalls).toBeGreaterThan(1);
                await expectTrimmedAndHandedOff(first, continued, 1);

                upstream.length = 0;
                fake.setStatus({
                    taskId: "t1",
                    state: "failed",
                    done: 1,
                    total: 3,
                    error: "the summary model broke",
                    terminalRevision: null,
                });
                const dismissed = await seedCharacter();
                const second = await job(
                    "send",
                    dismissed,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => null },
                );
                expect(questions(second.events)).toHaveLength(1);
                expect(questions(second.events)[0].payload.lastTaskError).toBe("the summary model broke");
                await expectTrimmedAndHandedOff(second, dismissed, 2);

                upstream.length = 0;
                fake.setStatus({ taskId: "t2", state: "running", done: 0, total: 3 });
                const busy = await seedCharacter();
                const third = await job(
                    "send",
                    busy,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => "generate" },
                );
                expect(questions(third.events)).toHaveLength(0);
                await expectTrimmedAndHandedOff(third, busy, 3);
            });
        },
        SLOW,
    );

    it(
        "Generate starts after the last surviving message of preserved summaries",
        async () => {
            await withHypaV3({ preserveOrphanedMemory: true, gapConfirmTokens: 0 }, async () => {
                const chaId = await seedCharacter();
                const preserved = [
                    seededSummary,
                    { text: "Edited after the first steps.", chatMemos: ["m2", "m3"], isImportant: true },
                ];
                await setChatMeta(chaId, { hypaV3Data: { summaries: preserved } });
                const chat = await readChat(chaId);
                const removed = await batch({
                    chats: [
                        {
                            characterId: chaId,
                            chatId: "k",
                            baseRevision: chat.revision,
                            ops: [{ op: "remove", ids: ["m3"] }],
                        },
                    ],
                });
                expect(removed.status).toBe(200);
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => "generate" },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(questions(events)).toHaveLength(1);
                const saved = (await readChat(chaId)).data.hypaV3Data.summaries;
                expect(saved.slice(0, 2)).toEqual(preserved);
                expect(saved[2].chatMemos[0]).toBe("m4");
                expect(saved).toHaveLength(2 + questions(events)[0].payload.plannedCalls);
            });
        },
        SLOW,
    );

    it(
        "'generate' takes the lease, summarizes the gap one window at a time with each summary saved before the next request and before the main request, reuses the gap measurement's correction, and reports the initial run",
        async () => {
            await withHypaV3(
                {
                    gapConfirmTokens: 0,
                    ...rankedPreset,
                },
                async () => {
                    const chaId = await seedCharacter();
                    await setChatMeta(chaId, { hypaV3Data: { summaries: seededSummariesWithCandidate } });
                    fake.setPendingManual(true);
                    const storedAtRequest: number[] = [];
                    state.holdSummary = async () => {
                        storedAtRequest.push((await readChat(chaId)).data.hypaV3Data.summaries.length);
                    };
                    state.onMain = async () => (await readChat(chaId)).data.hypaV3Data;
                    const { events, terminal } = await job(
                        "send",
                        chaId,
                        { input: "Hello", userMessageId: "u1" },
                        { answer: () => "generate" },
                    );
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    const question = questions(events)[0];
                    expect(question.payload.plannedCalls).toBeGreaterThan(1);
                    // One correction request (the gap measurement's, reused by the run), then the history summaries.
                    const planned = question.payload.plannedCalls as number;
                    expect(summaries()).toHaveLength(planned + 1);
                    expect(storedAtRequest).toEqual([2, ...Array.from({ length: planned }, (_, i) => 2 + i)]);
                    expect(mains()).toHaveLength(1);
                    const atMain = mains()[0].chatAtRequest as { summaries: { text: string }[] };
                    expect(atMain.summaries).toHaveLength(2 + planned);
                    expect(atMain.summaries.slice(0, 2).map((s) => s.text)).toEqual(
                        seededSummariesWithCandidate.map((s) => s.text),
                    );
                    const stored = (await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text);
                    expect(stored).toEqual(atMain.summaries.map((s) => s.text));
                    const prompt = mains()[0].body.messages as { content: string }[];
                    expect(memoryCard(prompt)?.content).toContain("events happened.");
                    expect(JSON.stringify(prompt)).toContain("Message number 23:");
                    expect(fake.leases).toEqual([
                        { chatRef: { chaId, chatId: "k" }, ownerId: currentJobId, released: true },
                    ]);
                    const initial = memoryNotices(events).filter((n) => n.phase === "initial");
                    expect(initial[0]).toMatchObject({ reason: "gap", open: true, done: 0, total: planned });
                    expect(initial.filter((n) => n.open).at(-1)).toMatchObject({ done: planned, total: planned });
                    expect(
                        memoryNotices(events)
                            .filter((n) => n.runId === initial[0].runId)
                            .at(-1),
                    ).toEqual({
                        chatRef: { chaId, chatId: "k" },
                        runId: initial[0].runId,
                        open: false,
                    });
                    // A manual start waits for the chat: the input is handed off whatever the lookahead says.
                    expect(fake.handOffs).toHaveLength(1);
                },
            );
        },
        SLOW,
    );

    it(
        "a message edited during 'generate' ends the send with the retryable error and saves nothing past the valid prefix",
        async () => {
            await withHypaV3({ gapConfirmTokens: 0 }, async () => {
                const chaId = await seedCharacter();
                let edited = false;
                state.holdSummary = async () => {
                    // During the second window's request: a message of that window changes.
                    if (state.summaryIndex === 1 && !edited) {
                        edited = true;
                        await editMessage(chaId, "m8", "Message number 8, rewritten by another tab.");
                    }
                };
                const { terminal } = await job(
                    "send",
                    chaId,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => "generate" },
                );
                expect(terminal).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("[HypaV3] The chat changed during summarization"),
                });
                expect(edited).toBe(true);
                expect(summaries()).toHaveLength(2);
                expect(mains()).toHaveLength(0);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual([
                    "Summary 1: events happened.\n\nPart two of 1.",
                ]);
                expect(fake.leases.map((lease) => lease.released)).toEqual([true]);
                expect(fake.handOffs).toHaveLength(0);
            });
        },
        SLOW,
    );

    it(
        "an abort after two summaries of an initial run keeps the two, makes no later request, and releases the lease",
        async () => {
            await withHypaV3({ gapConfirmTokens: 0 }, async () => {
                const chaId = await seedCharacter({ count: 36 });
                state.holdSummary = async () => {
                    if (state.summaryIndex === 2) {
                        await api(`/api/generations/${currentJobId}?clientId=tab`, { method: "DELETE" });
                    }
                };
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    { input: "Hello", userMessageId: "u1" },
                    { answer: () => "generate" },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("error");
                expect((terminal as any).message).toMatch(/abort/i);
                expect(questions(events)[0].payload.plannedCalls).toBeGreaterThan(3);
                expect(summaries()).toHaveLength(3);
                expect(mains()).toHaveLength(0);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual([
                    "Summary 1: events happened.\n\nPart two of 1.",
                    "Summary 2: events happened.\n\nPart two of 2.",
                ]);
                expect(fake.leases.map((lease) => lease.released)).toEqual([true]);
                expect(fake.handOffs).toHaveLength(0);
            });
        },
        SLOW,
    );

    it(
        "memory-stop after two summaries keeps the two, trims the rest, and hands the stopped gap to the task service",
        async () => {
            await withHypaV3({ gapConfirmTokens: 0 }, async () => {
                const chaId = await seedCharacter({ count: 36 });
                let runId: string | undefined;
                let stopped: { status: number; body: any } | undefined;
                state.holdSummary = async () => {
                    if (state.summaryIndex === 1 && !stopped) {
                        expect(runId).toBeDefined();
                        stopped = await stopMemoryRun(runId!);
                    }
                };
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    { input: "Hello", userMessageId: "u1" },
                    {
                        answer: () => "generate",
                        onEvent: (event) => {
                            if (
                                event.type === "notice" &&
                                event.kind === "memoryProgress" &&
                                event.payload.phase === "initial"
                            ) {
                                runId = event.payload.runId;
                            }
                        },
                    },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(stopped).toMatchObject({ status: 200, body: { stopped: true } });
                expect(questions(events)).toHaveLength(1);
                expect(summaries()).toHaveLength(2);
                expect((await readChat(chaId)).data.hypaV3Data.summaries.map((s: any) => s.text)).toEqual([
                    "Summary 1: events happened.\n\nPart two of 1.",
                    "Summary 2: events happened.\n\nPart two of 2.",
                ]);
                // The reply came from the stored summaries with the rest of the history trimmed.
                expect(mains()).toHaveLength(1);
                const prompt = JSON.stringify(mains()[0].body.messages);
                expect(memoryCard(mains()[0].body.messages)?.content).toContain("Summary 1: events happened.");
                expect(prompt).not.toContain("Message number 20:");
                expect(prompt).toContain("Message number 35:");
                expect(
                    memoryNotices(events)
                        .filter((n) => n.runId === runId)
                        .at(-1),
                ).toMatchObject({ open: false });
                expect(memoryNotices(events).filter((n) => n.phase === "blocking")).toHaveLength(0);
                expect(fake.leases).toHaveLength(1);
                expect(fake.handOffs).toHaveLength(1);
                expect(fake.handOffs[0].speakerId).toBe(chaId);
            });
        },
        SLOW,
    );

    it(
        "the protected tail survives the final re-check: an editRequest growth drops the older history first, and one past the tail ends with the too-many-tokens error, also when sendChatAsSystem merged them into one system message",
        async () => {
            const grow = (words: number) =>
                luaTrigger(
                    `listenEdit('editRequest', function(id, data) data[#data + 1] = { role = 'system', content = string.rep('word ', ${words}) } return data end)`,
                );
            // A short chat that fits: the protected tail (the last three history entries) and the
            // removable entries before it.
            const fits = await seedCharacter({ count: 8, extra: { triggerscript: [grow(450)] } });
            const kept = await job("send", fits, { input: "Hi", userMessageId: "u1" });
            expect(kept.terminal?.type, JSON.stringify(kept.terminal)).toBe("done");
            const prompt = JSON.stringify(mains()[0].body.messages);
            expect(prompt).not.toContain("Message number 0:");
            expect(prompt).toContain("Message number 6:");
            expect(prompt).toContain("Message number 7:");
            expect(prompt).toContain("word word");
            // Nothing is due for a chat this short.
            expect(fake.handOffs).toHaveLength(0);

            upstream.length = 0;
            const over = await seedCharacter({ count: 8, extra: { triggerscript: [grow(760)] } });
            const refused = await job("send", over, { input: "Hi", userMessageId: "u1" });
            expect(refused.terminal).toMatchObject({
                type: "error",
                message: expect.stringContaining("At token rechecking"),
            });
            expect(mains()).toHaveLength(0);

            const presets = await single("presets");
            const preset = presets.data.find((entry: any) => entry.id === presetId);
            const before = {
                promptTemplate: preset.promptTemplate ?? null,
                promptSettings: preset.promptSettings ?? null,
            };
            await patchPreset("presets", {
                promptTemplate: [
                    { type: "plain", type2: "main", role: "system", text: "Main prompt." },
                    { type: "description" },
                    { type: "chat", rangeStart: 0, rangeEnd: "end" },
                ],
                promptSettings: {
                    assistantPrefill: "",
                    postEndInnerFormat: "",
                    sendChatAsSystem: true,
                    sendName: false,
                    utilOverride: false,
                },
            });
            try {
                const merged = await seedCharacter({ count: 8, extra: { triggerscript: [grow(760)] } });
                const result = await job("send", merged, { input: "Hi", userMessageId: "u1" });
                expect(result.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("At token rechecking"),
                });
                expect(mains()).toHaveLength(0);
            } finally {
                await patchPreset("presets", before);
            }
        },
        SLOW,
    );

    it(
        "a whole-chat replace during the step (same ids, texts, and memory; another scriptstate) hands off nothing",
        async () => {
            await withHypaV3(
                // The correction runs after the step has read the history and its generation.
                rankedPreset,
                async () => {
                    const chaId = await seedCharacter();
                    await setChatMeta(chaId, { hypaV3Data: { summaries: seededSummariesWithCandidate } });
                    let replaced = false;
                    state.holdSummary = async () => {
                        if (!replaced) {
                            replaced = true;
                            const chat = await readChat(chaId);
                            const res = await batch({
                                chats: [
                                    {
                                        characterId: chaId,
                                        chatId: "k",
                                        baseRevision: chat.revision,
                                        ops: [
                                            { op: "replace", chat: { ...chat.data, scriptstate: { reloaded: "1" } } },
                                        ],
                                    },
                                ],
                            });
                            expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
                        }
                    };
                    const { terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    expect(replaced).toBe(true);
                    expect(mains()).toHaveLength(1);
                    const chat = (await readChat(chaId)).data;
                    expect(chat.scriptstate).toEqual({ reloaded: "1" });
                    expect(chat.hypaV3Data.summaries.map((s: any) => s.text)).toEqual(
                        seededSummariesWithCandidate.map((s) => s.text),
                    );
                    expect(chat.message.at(-1).data).toBe("Main reply.");
                    expect(fake.handOffs).toHaveLength(0);
                },
            );
        },
        SLOW,
    );

    it(
        "continue, reroll, and an auto-continue round each hand off the last round's input",
        async () => {
            const chaId = await seedCharacter();
            const continued = await job("continue", chaId, {});
            expect(continued.terminal?.type, JSON.stringify(continued.terminal)).toBe("done");
            expect(fake.handOffs).toHaveLength(1);
            expect(fake.handOffs[0].history.at(-1)?.content).toContain("Message number 23:");

            const rerolled = await job("reroll", chaId, {});
            expect(rerolled.terminal?.type, JSON.stringify(rerolled.terminal)).toBe("done");
            expect(fake.handOffs).toHaveLength(2);

            await patchSettings({ autoContinueChat: true });
            try {
                upstream.length = 0;
                state.mainTexts = ["Main reply without an end", "Main reply."];
                const other = await seedCharacter();
                const auto = await job("send", other, { input: "Hello", userMessageId: "u1" });
                expect(auto.terminal?.type, JSON.stringify(auto.terminal)).toBe("done");
                expect(mains()).toHaveLength(2);
                expect((await readChat(other)).data.message.at(-1).data).toBe("Main reply without an endMain reply.");
                // The continue round's history ends with the reply it continued.
                expect(fake.handOffs).toHaveLength(3);
                expect(fake.handOffs[2].history.at(-1)?.content).toContain("Main reply without an end");
            } finally {
                await patchSettings({ autoContinueChat: false });
            }
        },
        SLOW,
    );

    it(
        "the experimental selection's embedding queue reports inside a selection run: memoryProgress opens before the legacy progress and closes after it",
        async () => {
            await withHypaV3(
                {
                    useExperimentalImpl: true,
                    summarizationMaxConcurrent: 1,
                    embeddingMaxConcurrent: 1,
                    recentMemoryRatio: 0,
                    similarMemoryRatio: 0.1,
                },
                async () => {
                    const chaId = await seedCharacter();
                    await setChatMeta(chaId, {
                        hypaV3Data: {
                            summaries: [
                                {
                                    text: "Alpha: the party left the village.",
                                    chatMemos: ["m0", "m1"],
                                    isImportant: false,
                                },
                                {
                                    text: "Beta: the desert crossing began.",
                                    chatMemos: ["m2", "m3"],
                                    isImportant: false,
                                },
                            ],
                        },
                    });
                    const { events, terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    expect(summaries()).toHaveLength(0);
                    expect(
                        legacyNotices(events).some((n) => n.open && String(n.msg).includes("Similarity searching")),
                    ).toBe(true);
                    const runs = expectRunsToCoverLegacyProgress(events);
                    expect(
                        memoryNotices(events)
                            .filter((n) => n.open)
                            .every((n) => n.phase === "selection" && n.reason === null),
                    ).toBe(true);
                    // The summary chunks were embedded (the queue the notices report), not only the queries.
                    expect(embedCalls.some((call) => call.input.some((text) => text.startsWith("Alpha:")))).toBe(true);
                    expect(runs.size).toBeGreaterThan(0);
                    expect(fake.handOffs).toHaveLength(1);
                },
            );
        },
        SLOW,
    );

    it(
        "an experimental blocking run reports its summaries and its selection inside memoryProgress runs that open before and close after the legacy progress",
        async () => {
            await withHypaV3(
                { useExperimentalImpl: true, summarizationMaxConcurrent: 1, embeddingMaxConcurrent: 1 },
                async () => {
                    const chaId = await seedCharacter({ extra: { triggerscript: [REQUEST_TRIGGER] } });
                    const { events, terminal } = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    expect(summaries().length).toBeGreaterThan(0);
                    expect(legacyNotices(events).some((n) => n.open && String(n.msg).includes("Summarizing"))).toBe(
                        true,
                    );
                    const runs = expectRunsToCoverLegacyProgress(events);
                    const notices = memoryNotices(events);
                    expect(notices[0]).toMatchObject({ phase: "blocking", reason: "requestTrigger", open: true });
                    const blocking = runs.get(notices[0].runId)!;
                    const firstLegacy = events.findIndex(
                        (event) => event.type === "notice" && event.kind === "progress",
                    );
                    expect(blocking.openAt).toBeLessThan(firstLegacy);
                    expect((await readChat(chaId)).data.hypaV3Data.summaries.length).toBe(summaries().length);
                },
            );
        },
        SLOW,
    );
});

// The server's own memory task service, as in production: a send over the lookahead line selects the
// stored summaries and hands its chat to the service, whose task writes the summaries after the job
// ended; the manual routes are open.
describe("HypaV3 with the server's memory task service", () => {
    let serviceStack: Stack;
    const TERMINAL_STATES = new Set(["done", "failed", "cancelled", "skipped"]);
    const tasks = () => server.context.memoryTasks!;
    /** The chat's next terminal task status (listened for from now on). */
    function nextTerminal(chaId: string) {
        return new Promise<MemoryTaskStatus>((resolve) => {
            const off = tasks().onStatus(({ chatRef, status }) => {
                if (chatRef.chaId === chaId && chatRef.chatId === "k" && TERMINAL_STATES.has(status.state)) {
                    off();
                    resolve(status);
                }
            });
        });
    }
    function deferred() {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => (resolve = done));
        return { promise, resolve };
    }
    /** The texts a summary's vectors are made of (the preset's `\n\n` separator). */
    const chunksOf = (texts: string[]) => texts.flatMap((text) => text.split("\n\n").map((part) => part.trim()));

    beforeAll(async () => {
        serviceStack = await startStack();
        await installReceiptPlugin();
        // The similar allocation fits only one summary, so selection must retrieve the warmed chunks.
        await patchHypaV3({ recentMemoryRatio: 0, similarMemoryRatio: 0.15 });
    }, SLOW);
    afterAll(async () => {
        use(blockingStack);
        await closeStack(serviceStack);
    });
    // The file's `afterEach` turns memory off again: on before each test.
    beforeEach(async () => {
        await patchSettings({ hypaV3: true });
    });

    describe("Record now task visibility", () => {
        const messages = [
            { chatId: "u1", role: "user", data: "Make a promise." },
            { chatId: "a1", role: "char", data: "Cara promises to return." },
            { chatId: "u2", role: "user", data: "What happens next?" },
            { chatId: "a2", role: "char", data: "Lightning destroys the harbor." },
        ];
        const trigger = requestTrigger;
        let previousAlgorithm: string;
        beforeEach(async () => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            previousAlgorithm = (await single("ui")).data.memoryAlgorithmType;
            await patchSettings({ hypaV3: false, memoryAlgorithmType: "structuredMemory" });
            await patchHypaV3({ structured: { cadence: "manual", windowTurns: 1 } });
        });
        afterEach(async () => {
            await patchPreset("modelPresets", { seperateModelsForAxModels: false, auxSlots: {} });
            await patchSettings({ memoryAlgorithmType: previousAlgorithm });
            vi.useRealTimers();
        });
        const observe = (chaId: string) => {
            const statuses: MemoryTaskStatus[] = [];
            const off = tasks().onStatus(({ chatRef, status }) => {
                if (chatRef.chaId === chaId && chatRef.chatId === "k") statuses.push(status);
            });
            onTestFinished(off);
            return statuses;
        };
        const record = (chaId: string, options: Parameters<typeof job>[3] = {}) =>
            job("command", chaId, {}, { command: { type: "memoryRecord", messageId: "a2" }, ...options });

        it.each(["Plugin memory model", "request trigger"] as const)(
            "publishes %s Record now progress and a mid-run hello, then done after receipts and metadata",
            async (mode) => {
                const plugin = mode === "Plugin memory model";
                await patchPreset("modelPresets", {
                    seperateModelsForAxModels: plugin,
                    auxSlots: plugin ? { memory: { profileId: "receipt-plugin" } } : {},
                });
                const chaId = await seedCharacter({
                    messages,
                    extra: plugin ? {} : { lowLevelAccess: true, triggerscript: [trigger] },
                });
                const statuses = observe(chaId);
                let calls = 0;
                let hello: any;
                const during: (MemoryTaskStatus | undefined)[] = [];
                let ws: WebSocket | undefined;
                const duringRequest = async () => {
                    const index = calls++;
                    during.push(statuses.at(-1));
                    if (index === 0) {
                        ws = new WebSocket(
                            `${base.replace("http", "ws")}/api/events/ws?risu-auth=${encodeURIComponent(await signer.jwt())}`,
                        );
                        hello = await new Promise<any>((resolve, reject) => {
                            ws!.onerror = () => reject(new Error("feed socket failed"));
                            ws!.onmessage = (event) => {
                                const frame = JSON.parse(String(event.data));
                                if (frame.type === "hello") resolve(frame);
                            };
                        });
                    }
                    await setChatMeta(chaId, { note: `Metadata during window ${index + 1}` });
                    return { outcome: "answered", value: { success: true, content: analysis(index) } };
                };
                state.summaries = [analysis(0), analysis(1)];
                if (!plugin)
                    state.holdSummary = async () => {
                        await duringRequest();
                    };
                try {
                    const result = await record(chaId, { hooks: pluginHooks, answerCallback: duringRequest });
                    expect(result.terminal?.type === "done" && result.terminal.result).toEqual({
                        memoryRecord: "completed",
                    });
                    expect(calls).toBe(2);
                    expect(during).toEqual([
                        expect.objectContaining({ kind: "structuredMemory", state: "running", done: 0, total: 2 }),
                        expect.objectContaining({ kind: "structuredMemory", state: "running", done: 1, total: 2 }),
                    ]);
                    expect(hello.memoryTasks).toContainEqual({ characterId: chaId, chatId: "k", status: during[0] });

                    const stored = await readChat(chaId);
                    expect(
                        stored.data.message
                            .filter((m: any) => m.role === "char")
                            .map((m: any) => m.generationInfo?.memory?.state),
                    ).toEqual(["recorded", "recorded"]);
                    expect(stored.data.note).toBe("Metadata during window 2");
                    expect(statuses.filter(({ state }) => TERMINAL_STATES.has(state))).toEqual([
                        expect.objectContaining({
                            state: "done",
                            done: 2,
                            total: 2,
                            terminalRevision: stored.revision,
                        }),
                    ]);
                    expect(new Set(statuses.map(({ taskId }) => taskId)).size).toBe(1);
                    expect(statuses.at(-1)).toMatchObject({ terminalRevision: stored.revision });
                } finally {
                    ws?.close();
                    state.holdSummary = null;
                }
            },
        );

        it.each(["skipped", "failed"] as const)(
            "ends Record now %s after its first recorded window and fails the command",
            async (outcome) => {
                const chaId = await seedCharacter({
                    messages,
                    extra: { lowLevelAccess: true, triggerscript: [trigger] },
                });
                const statuses = observe(chaId);
                const store = createResourceStore({
                    file: path.join(rootDir, "save", "data", "resources.sqlite"),
                    kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
                });
                state.summaries = [analysis(0), outcome === "failed" ? "" : analysis(1)];
                state.holdSummary = async () => {
                    if (outcome === "skipped" && state.summaryIndex === 1) {
                        store.applyChanges({
                            chats: [
                                {
                                    characterId: chaId,
                                    chatId: "k",
                                    baseRevision: store.chatRevision(chaId, "k"),
                                    ops: [{ op: "setText", id: "a2", text: "The storm never happened." }],
                                },
                            ],
                        });
                    }
                };
                try {
                    const result = await record(chaId);
                    expect(result.terminal).toMatchObject({
                        type: "error",
                        ...(outcome === "skipped" ? { code: "memoryRecordSkipped", message: "windowChanged" } : {}),
                    });
                    const stored = await readChat(chaId);
                    expect(stored.data.message[1].generationInfo.memory.state).toBe("recorded");
                    expect(statuses.at(-1)).toMatchObject({
                        kind: "structuredMemory",
                        state: outcome,
                        done: 1,
                        total: 2,
                        terminalRevision: stored.revision,
                        ...(outcome === "skipped" ? { reason: "windowChanged" } : { error: expect.any(String) }),
                    });
                    expect(statuses.filter(({ state }) => TERMINAL_STATES.has(state))).toHaveLength(1);
                } finally {
                    state.holdSummary = null;
                    store.close();
                }
            },
        );

        it("cancels the visible Record now task while its runner is still suspended on provider I/O", async () => {
            const chaId = await seedCharacter({ messages, extra: { lowLevelAccess: true, triggerscript: [trigger] } });
            const statuses = observe(chaId);
            const entered = deferred();
            const release = deferred();
            const fetch = globalThis.fetch;
            let suspended = false;
            const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
                if (String(url) === providerUrl) {
                    suspended = true;
                    entered.resolve();
                    await release.promise;
                    suspended = false;
                    return Response.json({ choices: [{ message: { role: "assistant", content: analysis(0) } }] });
                }
                return fetch(url, init);
            });
            const attached = deferred();
            const pending = record(chaId, {
                onEvent: () => attached.resolve(),
            });
            onTestFinished(() => {
                release.resolve();
                spy.mockRestore();
            });
            try {
                await Promise.race([
                    entered.promise,
                    pending.then((result) => {
                        throw new Error(`Runner did not suspend: ${JSON.stringify(result.terminal)}`);
                    }),
                ]);
                await attached.promise;
                expect(statuses.at(-1)).toMatchObject({ kind: "structuredMemory", state: "running" });
                expect((await api(`/api/generations/${currentJobId}?clientId=tab`, { method: "DELETE" })).status).toBe(
                    200,
                );
                expect(suspended).toBe(true);
                const stored = await readChat(chaId);
                expect(statuses.at(-1)).toMatchObject({
                    kind: "structuredMemory",
                    state: "cancelled",
                    reason: "cancelled",
                    terminalRevision: stored.revision,
                });
                expect(tasks().snapshot()).toContainEqual({ chatRef: { chaId, chatId: "k" }, status: statuses.at(-1) });
                expect(summaries()).toEqual([]);
            } finally {
                release.resolve();
                spy.mockRestore();
                expect((await pending).terminal).toMatchObject({ type: "error", reason: "aborted" });
            }
        });

        it("returns completed when there is nothing to record and queued when the service accepts the press", async () => {
            const empty = await seedCharacter({ messages: [] });
            const nothing = await job("command", empty, {}, { command: { type: "memoryRecord" } });
            expect(nothing.terminal?.type === "done" && nothing.terminal.result).toEqual({ memoryRecord: "completed" });
            const chaId = await seedCharacter({ messages: messages.slice(0, 2) });
            const terminal = nextTerminal(chaId);
            state.summaries = [analysis(0)];
            const result = await job("command", chaId, {}, { command: { type: "memoryRecord", messageId: "a1" } });
            expect(result.terminal?.type === "done" && result.terminal.result).toEqual({ memoryRecord: "queued" });
            expect(await terminal).toMatchObject({ state: "done", done: 1, total: 1 });
        });
    });

    it.each(["task service", "request trigger"] as const)(
        "Record now preserves Castle when repairing an earlier event through the %s",
        async (mode) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            const previousAlgorithm = (await single("ui")).data.memoryAlgorithmType;
            try {
                await patchSettings({ hypaV3: false, memoryAlgorithmType: "structuredMemory" });
                await patchHypaV3({ structured: { cadence: "manual", windowTurns: 1 } });
                const chaId = await seedCharacter({
                    messages: [
                        { chatId: "u1", role: "user", data: "Where are we?" },
                        { chatId: "a1", role: "char", data: "At the old farm." },
                        { chatId: "u2", role: "user", data: "Travel to the castle." },
                        { chatId: "a2", role: "char", data: "We have reached the castle." },
                    ],
                    extra:
                        mode === "request trigger"
                            ? {
                                  lowLevelAccess: true,
                                  triggerscript: [
                                      {
                                          comment: "Record request",
                                          type: "request",
                                          conditions: [],
                                          lowLevelAccess: true,
                                          effect: [
                                              {
                                                  type: "v2SetVar",
                                                  indent: 0,
                                                  var: "seen",
                                                  operator: "=",
                                                  value: "1",
                                                  valueType: "value",
                                              },
                                          ],
                                      },
                                  ],
                              }
                            : {},
                });
                state.summaries = [
                    { place: "Old farm", summary: "We visited the old farm." },
                    { place: "Castle", summary: "We reached the castle." },
                    { place: "Red old farm", summary: "The old farm was red." },
                ].map(({ place, summary }) =>
                    JSON.stringify({
                        title: place,
                        summary,
                        participants: [],
                        storyTime: { text: "" },
                        keyLines: [],
                        stateChanges: [],
                        knowledge: [],
                        relationshipShifts: [],
                        openThreads: { add: [], close: [], transitions: [] },
                        scene: { place, time: "", state: "", participants: [] },
                    }),
                );
                const record = async (messageId: string) => {
                    const recordedTask = mode === "task service" ? nextTerminal(chaId) : null;
                    const result = await job(
                        "command",
                        chaId,
                        {},
                        {
                            command: { type: "memoryRecord", messageId },
                        },
                    );
                    expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                    if (recordedTask) {
                        expect(await recordedTask).toMatchObject({ kind: "structuredMemory", state: "done", done: 1 });
                        await tasks().drain();
                    } else {
                        expect(
                            result.events
                                .filter((event) => event.type === "notice" && event.kind === "memoryProgress")
                                .map((event) => event.payload),
                        ).toContainEqual(
                            expect.objectContaining({
                                phase: "blocking",
                                reason: "requestTrigger",
                            }),
                        );
                    }
                };
                const store = createResourceStore({
                    file: path.join(rootDir, "save", "data", "resources.sqlite"),
                    kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
                });
                try {
                    const contents = () => store.memory.readContents(chaId, "k")!;
                    const event = (id: string) => store.memory.readRecord(chaId, "k", "events", id)!.data;
                    const scene = () =>
                        store.memory.readRecord(
                            chaId,
                            "k",
                            "pages",
                            contents().pages.find(({ type }) => type === "scene")!.id,
                        )!.data;
                    await record("a1");
                    const old = event(contents().events[0].id);
                    expect(scene().sections.find(({ heading }) => heading === "place")!.body).toBe("Old farm");
                    await record("a2");
                    const later = event(contents().events[1].id);
                    const sceneBefore = scene();
                    expect(sceneBefore.sections.find(({ heading }) => heading === "place")!.body).toBe("Castle");
                    expect(
                        (
                            await batch({
                                chats: [
                                    {
                                        characterId: chaId,
                                        chatId: "k",
                                        baseRevision: (await readChat(chaId)).revision,
                                        ops: [{ op: "setText", id: "a1", text: "At the red old farm." }],
                                    },
                                ],
                            })
                        ).status,
                    ).toBe(200);
                    expect(event(old.id).rerecord).toBe(true);

                    await record("a1");

                    expect(scene().sections.find(({ heading }) => heading === "place")!.body).toBe("Castle");
                    expect(scene()).toEqual(sceneBefore);
                    expect(event(later.id)).toEqual(later);
                    expect(event(old.id)).toEqual({ ...old, status: "retracted" });
                    expect(contents().events).toHaveLength(3);
                    const replacement = event(contents().events[2].id);
                    expect(replacement).toMatchObject({ status: "active", summary: "The old farm was red." });
                    expect(replacement).not.toHaveProperty("rerecord");
                    expect(replacement.sources.map(({ messageId }) => messageId)).toEqual(["u1", "a1"]);
                    expect(replacement.sources[1].hash).toBe(
                        messageSourceHash({ role: "char", data: "At the red old farm." }),
                    );
                    expect(summaries()).toHaveLength(3);
                } finally {
                    store.close();
                }
            } finally {
                await patchSettings({ memoryAlgorithmType: previousAlgorithm });
                vi.useRealTimers();
            }
        },
    );

    it("records only the selected candidate text when record now is pressed on the newest reply, and a later candidate switch marks the event for rerecording", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const previousAlgorithm = (await single("ui")).data.memoryAlgorithmType;
        try {
            await patchSettings({ hypaV3: false, memoryAlgorithmType: "structuredMemory" });
            await patchHypaV3({ structured: { cadence: "manual" } });
            const carrier = candidateReply();
            const chaId = await seedCharacter({
                messages: [{ chatId: "u2", role: "user", data: "Second user" }, { ...carrier }],
            });
            state.summaries = [
                JSON.stringify({
                    title: "The beacon",
                    summary: "The beacon shines blue.",
                    participants: [],
                    storyTime: { text: "" },
                    keyLines: [],
                    stateChanges: [],
                    knowledge: [],
                    relationshipShifts: [],
                    openThreads: { add: [], close: [], transitions: [] },
                }),
            ];
            const recordedTask = nextTerminal(chaId);
            const result = await job("command", chaId, {}, { command: { type: "memoryRecord", messageId: "a2" } });
            expect(result.terminal?.type, JSON.stringify(result)).toBe("done");
            expect(await recordedTask).toMatchObject({ kind: "structuredMemory", state: "done", done: 1 });
            expect(summaries()).toHaveLength(1);
            const input = JSON.stringify(summaries()[0].body.messages);
            expect(input).toContain("Second user");
            expect(input).toContain("Selected reply: the beacon shines blue.");
            expect(input).not.toContain("Discarded reply: the beacon shines red.");
            expect(input).not.toContain("Unused reply: the beacon shines green.");
            const store = createResourceStore({
                file: path.join(rootDir, "save", "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });
            try {
                const events = store.memory.readContents(chaId, "k")!.events;
                expect(events).toHaveLength(1);
                const recorded = store.memory.readRecord(chaId, "k", "events", events[0].id)!.data;
                expect(recorded.sources.map(({ messageId }) => messageId)).toEqual(["u2", "a2"]);
                expect(recorded.sources[1].hash).toBe(
                    messageSourceHash({ role: "char", data: "Selected reply: the beacon shines blue." }),
                );
            } finally {
                store.close();
            }
            const read = await readChat(chaId);
            const reply = read.data.message.at(-1);
            expect(reply.data).toBe(carrier.data);
            expect(reply.candidates[reply.selected].data).toBe(carrier.data);
            // Switching the recorded reply to another candidate changes the text the event cites.
            const switched = await batch({
                chats: [
                    {
                        characterId: chaId,
                        chatId: "k",
                        baseRevision: read.revision,
                        ops: [
                            {
                                op: "selectCandidate",
                                messageId: "a2",
                                candidateId: "discarded",
                                expect: { candidatesRevision: reply.candidatesRevision },
                            },
                        ],
                    },
                ],
            });
            expect(switched.status, JSON.stringify(switched.body).slice(0, 300)).toBe(200);
            expect(switched.body.chats[0].selections).toEqual(["applied"]);
            const reread = createResourceStore({
                file: path.join(rootDir, "save", "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });
            try {
                const [event] = reread.memory.readContents(chaId, "k")!.events;
                expect(reread.memory.readRecord(chaId, "k", "events", event.id)!.data.rerecord).toBe(true);
            } finally {
                reread.close();
            }
        } finally {
            await patchSettings({ memoryAlgorithmType: previousAlgorithm });
            vi.useRealTimers();
        }
    });

    it(
        "a send over the lookahead line ends `done` with no summary request, the task's summary requests start only after the job's terminal, and the next send selects the task's summaries without embedding them again",
        async () => {
            const chaId = await seedCharacter();
            state.onMain = async () => (await readChat(chaId)).data.hypaV3Data;
            // Every memory request the task makes records the send's job as it is at that moment.
            const jobAtMemoryRequest: (ReturnType<typeof server.context.generationJobs.status> | undefined)[] = [];
            const runInJob = server.context.llmRequests.runInJob;
            const spy = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementation((spec) => {
                if (spec.source === "memory") {
                    jobAtMemoryRequest.push(structuredClone(server.context.generationJobs.status(currentJobId, "tab")));
                }
                return runInJob(spec);
            });
            // The task's first summary waits until the send's terminal reached the tab.
            const reached = deferred();
            const release = deferred();
            state.holdSummary = async () => {
                reached.resolve();
                await release.promise;
            };
            const terminal = nextTerminal(chaId);
            try {
                const first = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
                expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
                expect(mains()).toHaveLength(1);
                expect((mains()[0].chatAtRequest as { summaries?: unknown[] } | undefined)?.summaries ?? []).toEqual(
                    [],
                );
                await reached.promise;
                expect(upstream.findIndex((entry) => entry.summary)).toBeGreaterThan(
                    upstream.findIndex((entry) => !entry.summary),
                );
                expect(tasks().status({ chaId, chatId: "k" })).toMatchObject({ state: "running", done: 0 });
                release.resolve();
                const status = await terminal;
                expect(status.state).toBe("done");
                expect(status.done).toBeGreaterThan(0);
                expect(status.done).toBe(status.total);
                expect(jobAtMemoryRequest.length).toBeGreaterThanOrEqual(status.done);
                for (const at of jobAtMemoryRequest) {
                    expect(at).toMatchObject({ jobId: currentJobId, state: "ended", terminal: { type: "done" } });
                }
            } finally {
                state.holdSummary = null;
                release.resolve();
                spy.mockRestore();
            }
            const made = summaries();
            const stored = (await readChat(chaId)).data.hypaV3Data.summaries.map((s: { text: string }) => s.text);
            expect(stored).toEqual(made.map((_, i) => `Summary ${i + 1}: events happened.\n\nPart two of ${i + 1}.`));
            // The task warmed the summaries' vectors.
            const warmed = embedCalls.flatMap((call) => call.input);
            expect(warmed).toEqual(expect.arrayContaining(chunksOf(stored)));

            // The next send: the task's summaries in the card, their vectors from the cache. A task the
            // send hands off holds its first summary until the send's embeddings are counted.
            upstream.length = 0;
            embedCalls.length = 0;
            state.onMain = null;
            const before = tasks().status({ chaId, chatId: "k" })!.taskId;
            const next = nextTerminal(chaId);
            const hold = deferred();
            state.holdSummary = () => hold.promise;
            try {
                const second = await job("send", chaId, { input: "Hello again", userMessageId: "u2" });
                expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
                expect(memoryCard(mains()[0].body.messages)?.content).toContain("Summary 1: events happened.");
                // A summary request, if any, is the handed-off task's, after the main request.
                const firstSummary = upstream.findIndex((entry) => entry.summary);
                expect(firstSummary === -1 || firstSummary > upstream.findIndex((entry) => !entry.summary)).toBe(true);
                const embedded = embedCalls.flatMap((call) => call.input);
                expect(embedded.length).toBeGreaterThan(0);
                expect(embedded.filter((text) => chunksOf(stored).includes(text))).toEqual([]);
            } finally {
                hold.resolve();
                state.holdSummary = null;
            }
            if (tasks().status({ chaId, chatId: "k" })!.taskId !== before) {
                expect((await next).state).toBe("done");
            }
        },
        SLOW,
    );

    it(
        "a background summary cut off at the output limit fails its task with the setting to raise and stores nothing, and the replies go on with the messages it was to replace",
        async () => {
            const chaId = await seedCharacter();
            const cut = { content: "The party wal", finish_reason: "length" };
            state.summaries = [cut, cut];
            for (const [index, userMessageId] of ["u1", "u2"].entries()) {
                const ended = nextTerminal(chaId);
                const { terminal } = await job("send", chaId, { input: "Hello", userMessageId });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(await ended).toMatchObject({
                    state: "failed",
                    done: 0,
                    error: expect.stringContaining('Raise "Max Response Size" in the prompt preset.'),
                });
                await tasks().drain();
                expect(summaries()).toHaveLength(index + 1);
                expect((await readChat(chaId)).data.hypaV3Data?.summaries ?? []).toEqual([]);
            }
            const [first, second] = mains().map((entry) => JSON.stringify(entry.body.messages));
            for (const prompt of [first, second]) {
                expect(prompt).not.toContain('The party wal"');
                expect(prompt).toContain("Message number 23:");
            }
        },
        SLOW,
    );

    it.each([
        ["in the background", {}],
        ["inside a send", { lowLevelAccess: true, triggerscript: [requestTrigger] }],
    ])(
        "several summaries at a time %s: while the first one is cut off, each send pays for one request",
        async (place, extra) => {
            await patchHypaV3({ useExperimentalImpl: true, summarizationMaxConcurrent: 4 });
            onTestFinished(() => patchHypaV3({ useExperimentalImpl: false, summarizationMaxConcurrent: 1 }));
            const chaId = await seedCharacter({ count: 48, extra });
            for (const [index, userMessageId] of ["u1", "u2"].entries()) {
                state.summaries[index] = { content: "The party wal", finish_reason: "length" };
                const ended = place === "in the background" ? nextTerminal(chaId) : undefined;
                const { terminal } = await job("send", chaId, { input: "Hello", userMessageId });
                expect(terminal?.type, JSON.stringify(terminal)).toBe(ended ? "done" : "error");
                await ended;
                await tasks().drain();
                expect(summaries()).toHaveLength(index + 1);
            }
        },
        SLOW,
    );

    it(
        "a manual start from the route on a chat under the lookahead line waits for the next send (`pendingManual`), which hands the chat off; a later start reuses the retained input and runs",
        async () => {
            const chaId = await seedCharacter({ count: 4 });
            const chatRef = { chaId, chatId: "k" };
            const startTask = () =>
                api("/api/memory/tasks", { method: "POST", body: JSON.stringify({ characterId: chaId, chatId: "k" }) });
            const first = await job("send", chaId, { input: "Hello", userMessageId: "u1" });
            expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
            // No summary is due: nothing is handed off.
            expect(tasks().status(chatRef)).toBeNull();

            expect(await startTask()).toEqual({ status: 200, body: { outcome: "pendingManual" } });
            expect(tasks().pendingManual(chatRef)).toBe(true);
            const handedOff = nextTerminal(chaId);
            const second = await job("send", chaId, { input: "Hello again", userMessageId: "u2" });
            expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
            expect(tasks().pendingManual(chatRef)).toBe(false);
            const ran = await handedOff;
            expect(ran).toMatchObject({ state: "done", done: 0, total: 0 });

            const again = nextTerminal(chaId);
            const restart = await startTask();
            expect(restart.status).toBe(200);
            expect(["running", "queued"]).toContain(restart.body.outcome);
            expect(restart.body.status.taskId).not.toBe(ran.taskId);
            expect(await again).toMatchObject({ taskId: restart.body.status.taskId, state: "done" });
        },
        SLOW,
    );
});
