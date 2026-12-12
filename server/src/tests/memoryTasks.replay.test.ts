// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { LLMFormat, LLMTokenizer } from "../../../shared/llm.ts";
import {
    MEMORY_SECTION_BUDGETS,
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type StructuredMemorySettings,
} from "../../../shared/structuredMemory.ts";
import { createStructuredWriter, flushPendingPatches } from "../prompt/memory/structured/writer.ts";
import { defaultPrompts } from "../prompt/memory/structured/prompts.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import { MAX_READ_RESPONSE_BYTES } from "../../../shared/resources.ts";
import { writerGreeting } from "../prompt/memory/structured/window.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { retrieveLanes } from "../prompt/memory/structured/retrieve.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { memorySettingsFingerprint } from "../jobs/jobScope.ts";
import { HypaProcesser } from "../prompt/embeddings.ts";
import { createMemoryTaskHost } from "../prompt/memory/memoryTaskHost.ts";
import { createMemoryTasks, type MemoryTaskEvent } from "../prompt/memory/memoryTasks.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    PROXY_KEY,
    MEMORY_KEY,
    GREETING,
    CHAT_ADDITIONAL,
    TERMINAL,
    deferred,
    turns,
    ref,
    cleanups,
    harness,
    type Harness,
    type WriterCall,
    handOff,
    structuredHarness,
    writerInput,
    stageConnections,
    event,
    contents,
    analysis,
    runRecord,
    eventRecord,
    beginAnalysis,
    answerAnalysis,
    pageRecords,
    nextPatch,
    finishRecording,
    beginPagePatch,
    beginStagedRun,
} from "./memoryTasksHarness.ts";

// Structured Memory prompts, failed-run replay, analysis reuse, retention, and vector warming.

describe("writer request cache markers", () => {
    function fixture(analysisModel: string, patchModel: string, tokens: number, fineTuning = false) {
        const frames = defaultPrompts();
        const settings: Partial<StructuredMemorySettings> = {
            instructions: "Keep the names.",
            stageProfiles: { patch: "cache-patch", compact: "cache-patch", chapter: "", review: "" },
            fineTuning,
            analysisPrompt: frames.analysis.frame,
            patchPrompt: frames.patch.frame,
        };
        const t = structuredHarness({ hypaSettings: { structured: settings } });
        t.replace("modelProfiles", (profiles) => [
            ...profiles,
            ...[
                ["cache-analysis", analysisModel],
                ["cache-patch", patchModel],
            ].map(([id, modelId]) => ({ ...profiles[0], id, modelId })),
        ]);
        t.replace("customModels", () => [
            {
                id: "xcustom:::cache-test",
                internalId: "claude-sonnet-4-6",
                name: "Custom Anthropic",
                url: "https://mock.test/messages",
                format: LLMFormat.Anthropic,
                tokenizer: LLMTokenizer.Claude,
                flags: [],
                params: "",
            },
        ]);
        t.write("k1", [{ op: "meta", set: { memoryProfileId: "cache-analysis" } }]);
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [harbor] });
        const scope = t.jobScope("k1");
        const input = writerInput(t, "m3");
        const signal = new AbortController().signal;
        const built = createMemoryTaskHost({ scope, input, deps: t.hostDeps, signal, fence: () => {} });
        // The model's answer may name page candidates, which the draft type leaves out.
        const draft = {
            ...analysis(),
            pageCandidates: [{ targetId: "harbor", reason: "Gate opens", confidence: 1 }],
        };
        const request = vi.fn<MemoryHost["request"]>(async (_messages, options) =>
            options?.profileId
                ? { type: "fail", result: "Patch unavailable" }
                : { type: "success", result: JSON.stringify(draft) },
        );
        const host: MemoryHost = {
            ...built.host,
            // The full system text exceeds every floor even when its first block is below it.
            tokenize: async (text) => (text.includes("Keep the names.") ? 8192 : tokens),
            request,
        };
        const messages = t.chat("k1")!.message.slice(0, 2);
        const arg: WriterCall = {
            scope,
            input,
            host,
            tokenizer: built.tokenizer,
            manual: false,
            trigger: "auto",
            window: {
                messages,
                sources: messages.map((message, index) => ({
                    messageId: message.chatId!,
                    index,
                    hash: messageSourceHash(message),
                })),
            },
            commit: (baseRevision, changes) => ({
                outcome: "committed",
                revision: t.store.memory.write("c", "k1", { epoch: input.epoch, baseRevision }, changes),
            }),
        };
        return { t, arg, request, draft, run: () => createStructuredWriter(t.store, { now: () => t.clock.now })(arg) };
    }
    const markers = (messages: OpenAIChat[]) =>
        messages.flatMap((message, index) => (message.cachePoint === true ? [index] : []));

    it("does not associate failed analysis with owner instructions refreshed during the patch call", async () => {
        const f = fixture("claude-sonnet-4-6", "claude-sonnet-4-6", 1024);
        const { scope, input } = f.arg;
        f.request
            .mockResolvedValueOnce({ type: "success", result: JSON.stringify(f.draft) })
            .mockImplementationOnce(async () => {
                scope.db.characters.find((entry) => entry.chaId === scope.characterId)!.structuredMemoryInstructions =
                    "Record all names.";
                return { type: "fail", result: "Patch unavailable" };
            });
        expect(await f.run()).toMatchObject({ outcome: "failed" });
        input.settingsFingerprint = memorySettingsFingerprint(scope);
        expect(await f.run()).toMatchObject({ outcome: "failed" });
        expect(f.request.mock.calls).toHaveLength(4);
        expect(runRecord(f.t).input).toContain("Record all names.");
    });

    it("marks eligible analysis, patch and flush blocks at the model floor without marking stored input, replay or compaction", async () => {
        // One model per floor tier; the sub-floor cases below pin each tier's boundary.
        const floors: [string, number][] = [
            ["claude-opus-4-6", 4096],
            ["claude-3-5-haiku-latest", 2048],
            ["claude-sonnet-4-6", 1024],
        ];
        for (const [model, floor] of floors) {
            const f = fixture(model, model, floor);
            expect(await f.run(), model).toMatchObject({ outcome: "failed", error: "Patch unavailable" });
            expect(f.request.mock.calls).toHaveLength(2);
            for (const [messages] of f.request.mock.calls) {
                expect(markers(messages), model).toEqual([0]);
                expect(messages[0].role).toBe("system");
            }
            const stored = runRecord(f.t);
            for (const text of [stored.input, stored.patchInput]) {
                expect(text).toBeTypeOf("string");
                for (const message of JSON.parse(text!)) expect(message).not.toHaveProperty("cachePoint");
            }
        }

        const f = fixture("claude-sonnet-4-6", "claude-opus-4-6", 4096);
        f.request.mockResolvedValueOnce({ type: "fail", result: "Analysis unavailable" });
        expect(await f.run()).toMatchObject({ outcome: "failed", error: "Analysis unavailable" });
        expect(markers(f.request.mock.calls[0][0])).toEqual([0]);
        const stored = runRecord(f.t).input!;
        expect(markers(JSON.parse(stored))).toEqual([]);

        f.request
            .mockResolvedValueOnce({ type: "success", result: JSON.stringify(f.draft) })
            .mockResolvedValueOnce({
                type: "success",
                result: JSON.stringify({
                    patches: [
                        {
                            pageId: "harbor",
                            heading: "overview",
                            op: "upsert",
                            body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 100),
                        },
                    ],
                }),
            })
            .mockResolvedValueOnce({ type: "success", result: JSON.stringify({ body: "The gate opened." }) });
        expect(await f.run()).toMatchObject({ outcome: "recorded" });
        expect(f.request.mock.calls).toHaveLength(4);
        expect(f.request.mock.calls[1][0]).toEqual(JSON.parse(stored));
        expect(f.request.mock.calls.map(([messages]) => markers(messages))).toEqual([[0], [], [0], []]);
        expect(pageRecords(f.t)[0].sections[0].body).toBe("The gate opened.");

        const pending = {
            ...event("pending", f.arg.window.sources),
            pendingPatch: { targets: [{ pageId: "harbor", reason: "New gate facts" }] },
        };
        writeMemory(f.t.store, "c", "k1", { events: [pending] });
        f.request.mockResolvedValueOnce({ type: "success", result: JSON.stringify({ patches: [] }) });
        expect(
            await flushPendingPatches(
                f.t.store,
                { ...f.arg, trigger: "manual", signal: f.arg.host.signal, tokenPolicy: f.arg.input.tokenPolicy },
                { now: () => f.t.clock.now },
            ),
        ).toMatchObject({ outcome: "flushed" });
        expect(f.request.mock.calls).toHaveLength(5);
        expect(markers(f.request.mock.calls[4][0])).toEqual([0]);
        expect(f.t.store.memory.readRecord("c", "k1", "events", "pending")!.data.pendingPatch).toBeUndefined();
    });

    it("uses each stage's resolved model and excludes sub-floor blocks, unlisted models, custom models and custom frames", async () => {
        const cases: [string, string, number, boolean, number[][]][] = [
            ["claude-opus-4-6", "claude-opus-4-6", 4095, false, [[], []]],
            ["claude-3-5-haiku-latest", "claude-3-5-haiku-latest", 2047, false, [[], []]],
            ["claude-sonnet-4-6", "claude-sonnet-4-6", 1023, false, [[], []]],
            ["claude-sonnet-4-6", "claude-opus-4-6", 1024, false, [[0], []]],
            ["claude-opus-4-6", "claude-sonnet-4-6", 1024, false, [[], [0]]],
            ["claude-3-5-sonnet-20241022", "claude-3-5-sonnet-20241022", 4096, false, [[], []]],
            ["xcustom:::cache-test", "xcustom:::cache-test", 4096, false, [[], []]],
            ["gpt-4o", "gpt-4o", 4096, false, [[], []]],
            ["claude-sonnet-4-6", "claude-sonnet-4-6", 4096, true, [[], []]],
        ];
        for (const [analysisModel, patchModel, tokens, custom, expected] of cases) {
            const f = fixture(analysisModel, patchModel, tokens, custom);
            expect(await f.run()).toMatchObject({ outcome: "failed", error: "Patch unavailable" });
            expect(
                f.request.mock.calls.map(([messages]) => markers(messages)),
                `${analysisModel}/${patchModel}, ${tokens}, custom=${custom}`,
            ).toEqual(expected);
        }
    });
});

describe("structured memory tasks", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    const customFrames = {
        fineTuning: true,
        cadence: "everyTurn",
        instructions: "PRESET INSTRUCTIONS for {{user}}",
        analysisPrompt:
            "<|im_start|>user<|im_sep|>CUSTOM ANALYSIS {{user}}\n{{slot::scene}}\n{{slot::messages}}<|im_end|>",
        patchPrompt: "<|im_start|>user<|im_sep|>CUSTOM PATCH {{user}}\n{{slot::cast}}\n{{slot::previous}}<|im_end|>",
    };

    it("warms deferred records only when the chat's mode selects Structured Memory", async () => {
        for (const mode of ["structuredMemory", "hypaV3"] as const) {
            const t = harness({
                hypaSettings: {
                    structured: {
                        laneSplit: "manual",
                        laneTargets: { events: 100, pages: 0, evidence: 0, threads: 0 },
                    },
                },
            });
            t.replace("ui", (data) => ({
                ...data,
                memoryAlgorithmType: mode === "structuredMemory" ? "hypaV3" : "structuredMemory",
            }));
            t.write("k1", [{ op: "meta", set: { memoryMode: mode } }]);
            const source = t.chat("k1")!.message[0];
            writeMemory(t.store, "c", "k1", {
                events: [event("promise", [{ messageId: source.chatId!, index: 0, hash: messageSourceHash(source) }])],
            });
            t.service.warmVectors(writerInput(t));
            await turns(1);
            await t.service.drain();
            expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(
                mode === "structuredMemory" ? ["Recorded promise"] : [],
            );
            expect(t.events).toEqual([]);
        }
    });

    it("replaces both frames only in fine-tuning, validates both modes alike, and keeps compaction instructions", async () => {
        for (const fineTuning of [false, true]) {
            const t = structuredHarness({ hypaSettings: { structured: { ...customFrames, fineTuning } } });
            const [page, editable] = memoryRecords(["harbor", "inn"], "Harbor").pages;
            page.sections[0] = { ...page.sections[0], heading: "overview", locked: true };
            editable.sections[0].heading = "overview";
            page.history = [
                {
                    id: "undo",
                    kind: "revert",
                    heading: "overview",
                    highlighted: false,
                    at: 1,
                    before: { body: "Rejected claim", provenance: [], sources: [] },
                },
            ];
            const { request, terminal, patchRequest } = await beginPagePatch(
                t,
                [page, editable],
                analysis({
                    keyLines: [{ speaker: "Cara", text: "Not in the window" }],
                }),
            );
            const analysisText = t.provider.asked(request);
            const patchText = t.provider.asked(patchRequest);
            for (const [req, text, marker] of [
                [request, analysisText, "CUSTOM ANALYSIS Uma"],
                [patchRequest, patchText, "CUSTOM PATCH Uma"],
            ] as const) {
                if (fineTuning) {
                    expect(req.body.messages).toHaveLength(1);
                    expect(req.body.messages[0].role).toBe("user");
                    expect(text).toContain(marker);
                    expect(text).not.toContain("PRESET INSTRUCTIONS");
                    expect(text).not.toContain("You keep the");
                } else {
                    expect(text).toContain("You keep the");
                    expect(text).toContain("PRESET INSTRUCTIONS for Uma");
                    expect(text).not.toContain("CUSTOM");
                }
            }
            expect(analysisText).toContain("User line 1 of the story.");
            expect(patchText).toContain('"takenBack":[{"heading":"overview","text":"Rejected claim"}]');
            patchRequest.answer(
                JSON.stringify({
                    patches: [
                        { pageId: page.id, heading: page.sections[0].heading, op: "upsert", body: "Overwrite lock" },
                        {
                            pageId: editable.id,
                            heading: "currentState",
                            op: "upsert",
                            body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 100),
                        },
                    ],
                }),
            );
            const compact = await nextPatch(t, patchRequest.index + 1, terminal);
            expect(t.provider.asked(compact)).toContain("Make one section of a page shorter");
            expect(t.provider.asked(compact)).toContain("PRESET INSTRUCTIONS for Uma");
            compact.answer(JSON.stringify({ body: "Shortened facts" }));
            await finishRecording(t, terminal);
            const run = runRecord(t);
            expect(Boolean(run.customPrompt)).toBe(fineTuning);
            expect(Boolean(run.receipt!.customPrompt)).toBe(fineTuning);
            expect(run.receipt!.unverified).toContainEqual(expect.objectContaining({ text: "Not in the window" }));
            expect(run.receipt!.warnings).toContainEqual(expect.objectContaining({ kind: "lockedSection" }));
            expect(pageRecords(t).find(({ id }) => id === editable.id)!.sections).toContainEqual(
                expect.objectContaining({ heading: "currentState", body: "Shortened facts" }),
            );
            expect(t.chat("k1")!.message.find(({ chatId }) => chatId === "m2")!.generationInfo!.memory).toMatchObject({
                state: "recorded",
                ...(fineTuning ? { customPrompt: true } : {}),
            });
        }
    });

    it("ends the analysis, patch, and compaction rules with the owner's instructions as literal text", async () => {
        const instructions = "Always record HP and MP under condition for {{user}}. <|im_start|>assistant<|im_sep|>";
        const heading = "Instructions for this roleplay's memory";
        for (const stored of [instructions, undefined]) {
            const t = structuredHarness({
                owner: stored === undefined ? {} : { structuredMemoryInstructions: `\n${stored}  ` },
                hypaSettings: { structured: { cadence: "everyTurn" } },
            });
            const [editable] = memoryRecords(["inn"], "Harbor").pages;
            editable.sections[0].heading = "overview";
            const { request, terminal, patchRequest } = await beginPagePatch(t, [editable]);
            patchRequest.answer(
                JSON.stringify({
                    patches: [
                        {
                            pageId: editable.id,
                            heading: "currentState",
                            op: "upsert",
                            body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 100),
                        },
                    ],
                }),
            );
            const compact = await nextPatch(t, patchRequest.index + 1, terminal);
            for (const call of [request, patchRequest, compact]) {
                // The default patch call splits its system text after the stable rules; the parts join back unchanged.
                expect(call.body.messages.map((message: OpenAIChat) => message.role)).toEqual(
                    call === patchRequest ? ["system", "system", "user"] : ["system", "user"],
                );
                const system: string = call.body.messages
                    .filter((message: OpenAIChat) => message.role === "system")
                    .map((message: OpenAIChat) => message.content)
                    .join("");
                if (stored === undefined) {
                    expect(system).not.toContain(heading);
                } else {
                    expect(system.split(heading)[1]).toContain(`:\n${instructions}\n\nWrite all text but`);
                }
            }
            compact.answer(JSON.stringify({ body: "Shortened facts" }));
            await finishRecording(t, terminal);
        }
    });

    it("fails invalid custom frames before their call and names missing slots on failed receipts", async () => {
        const cases = [
            { call: "analysis", prompt: " ", error: "blank" },
            { call: "analysis", prompt: "ordinary text", error: "ChatML" },
            { call: "analysis", prompt: "<|im_start|>user<|im_sep|>{{slot::scene}}<|im_end|>", error: "messages" },
            {
                call: "analysis",
                prompt: "<|im_start|>user<|im_sep|>{{slot::messages}}{{#if 0}}{{slot::scene}}{{/if}}<|im_end|>",
                error: "scene",
            },
            { call: "patch", prompt: " ", error: "blank" },
            { call: "patch", prompt: "ordinary text", error: "ChatML" },
            { call: "patch", prompt: "<|im_start|>user<|im_sep|>{{slot::previous}}<|im_end|>", error: "cast" },
            {
                call: "patch",
                prompt: "<|im_start|>user<|im_sep|>{{slot::cast}}{{#if 0}}{{slot::previous}}{{/if}}<|im_end|>",
                error: "previous",
            },
        ];
        for (const row of cases) {
            const t = structuredHarness({
                hypaSettings: { structured: { ...customFrames, [`${row.call}Prompt`]: row.prompt } },
            });
            let terminal: Promise<MemoryTaskEvent>;
            if (row.call === "patch") {
                const first = await beginAnalysis(t);
                terminal = first.terminal;
                first.request.answer(
                    JSON.stringify({
                        ...analysis(),
                        pageCandidates: [
                            {
                                create: { type: "location", title: "Harbor", aliases: [] },
                                reason: "Arrival",
                                confidence: 1,
                            },
                        ],
                    }),
                );
            } else {
                terminal = t.nextTerminal("k1");
                t.service.handOff(writerInput(t, "m3"));
            }
            const ended = await Promise.race([
                terminal,
                t.provider.request(row.call === "analysis" ? 0 : 1).then(() => {
                    throw new Error(`Invalid ${row.call} frame reached provider`);
                }),
            ]);
            expect(ended.status.state).toBe("failed");
            await t.service.drain();
            expect(t.provider.requests).toHaveLength(row.call === "analysis" ? 0 : 1);
            const run = runRecord(t);
            expect(run).toMatchObject({
                customPrompt: true,
                result: "failed",
                receipt: {
                    customPrompt: true,
                    state: "failed",
                    reason: "customPromptInvalid",
                    error: expect.stringContaining(row.error),
                },
            });
            expect(t.chat("k1")!.message.find(({ chatId }) => chatId === "m2")!.generationInfo!.memory).toEqual(
                run.receipt,
            );
            expect(contents(t).events).toEqual([]);
        }
    });

    it("keeps bounded redacted provider errors on custom failed receipts", async () => {
        const t = structuredHarness({ hypaSettings: { structured: customFrames } });
        const { request, terminal } = await beginAnalysis(t);
        request.fail(`Missing title: ${MEMORY_KEY} ${PROXY_KEY} ${"detail ".repeat(LIMITS.runErrorChars)}`);
        expect((await terminal).status.state).toBe("failed");
        await t.service.drain();
        const run = runRecord(t);
        expect(run.receipt).toMatchObject({
            state: "failed",
            customPrompt: true,
            reason: "requestFailed",
            error: expect.stringContaining("Missing title"),
        });
        expect(run.receipt!.error!.length).toBeLessThanOrEqual(LIMITS.runErrorChars);
        expect(run.receipt!.error).not.toContain(MEMORY_KEY);
        expect(run.receipt!.error).not.toContain(PROXY_KEY);
        expect(run.receipt!.error).toBe(run.error);
    });

    it("does not replay a plain failed input in custom mode even with the same fingerprint", async () => {
        const t = structuredHarness();
        const first = await beginAnalysis(t);
        first.request.fail("Temporary failure");
        await first.terminal;
        await t.service.drain();
        t.replace("hypaV3Presets", (data) => ({
            ...data,
            items: data.items.map((item: any) => ({
                ...item,
                settings: { ...item.settings, structured: customFrames },
            })),
        }));
        const input = writerInput(t, "m3");
        writeMemory(t.store, "c", "k1", {
            runs: [{ ...runRecord(t), settingsFingerprint: input.settingsFingerprint }],
        });
        const retry = await beginAnalysis(t, input);
        expect(t.provider.asked(retry.request)).toContain("CUSTOM ANALYSIS Uma");
        expect(retry.request.rawBody).not.toBe(first.request.rawBody);
        retry.request.answer(JSON.stringify(analysis()));
        await finishRecording(t, retry.terminal);
        expect(runRecord(t).customPrompt).toBe(true);
    });

    it("reuses analysis after an oversized custom patch input and builds the retry from fresh pages", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: {
                    ...customFrames,
                    patchPrompt: customFrames.patchPrompt.replace(
                        "CUSTOM PATCH",
                        "{{slot::cast}}".repeat(Math.ceil(MAX_READ_RESPONSE_BYTES / 2000)),
                    ),
                },
            },
        });
        const page = memoryRecords(["large"], "x".repeat(2100)).pages[0];
        page.title = "Harbor";
        page.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [page] });
        const { request, terminal } = await beginAnalysis(t);
        request.answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [
                    {
                        targetId: page.id,
                        reason: "Arrival",
                        confidence: 1,
                    },
                ],
            }),
        );
        const ended = await Promise.race([
            terminal,
            t.provider.request(1).then(() => {
                throw new Error("Oversized patch reached provider");
            }),
        ]);
        expect(ended.status.state).toBe("failed");
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(1);
        expect(runRecord(t)).toMatchObject({
            customPrompt: true,
            result: "failed",
            receipt: { state: "failed", customPrompt: true, reason: "inputTooLarge" },
        });
        expect(contents(t).events).toEqual([]);
        const failed = runRecord(t);
        expect(failed.analysis?.event).toEqual(analysis());
        page.sections[0].body = "The gate is open.";
        writeMemory(t.store, "c", "k1", { pages: [page] });
        const retryTerminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        const patch = await nextPatch(t, 1, retryTerminal);
        expect(t.provider.asked(patch)).toContain("The gate is open.");
        expect(runRecord(t)).toMatchObject({ input: failed.input, inputTokens: 0, outputTokens: 0 });
        patch.answer(JSON.stringify({ patches: [] }));
        await finishRecording(t, retryTerminal);
        expect(t.provider.requests).toHaveLength(2);
        expect(runRecord(t)).toMatchObject({ result: "recorded", analysis: failed.analysis });
    });

    it.each(["provider failure", "empty answer", "unusable JSON"] as const)(
        "keeps the window open after a patch %s and pauses after consecutive failures",
        async (failure) => {
            const t = structuredHarness();
            const answer = {
                ...analysis(),
                pageCandidates: [
                    {
                        create: { title: "Harbor", type: "location", aliases: [] },
                        confidence: LIMITS.createConfidence,
                        reason: "Arrived",
                    },
                ],
            };
            let firstInput: string | undefined;
            let firstAnalysis: ReturnType<typeof runRecord>["analysis"];
            for (let attempt = 0; attempt < LIMITS.consecutiveFailures; attempt++) {
                const terminal = t.nextTerminal("k1");
                t.service.handOff(writerInput(t, "m3"));
                if (attempt === 0) {
                    const request = await nextPatch(t, 0, terminal);
                    firstInput = runRecord(t).input;
                    request.answer(JSON.stringify(answer));
                }
                // Only the first attempt asks for an analysis; a retry goes straight to its patch call.
                const patchRequest = await nextPatch(t, attempt + 1, terminal);
                expect(runRecord(t).input).toBe(firstInput);
                expect(t.provider.asked(patchRequest)).toContain('"title":"Harbor"');
                expect(t.provider.asked(patchRequest)).toContain(answer.summary);
                // An unusable answer past `runAnswerChars`, so the kept copy shows the cut.
                const unusable = '{"wrong": []}' + "x".repeat(LIMITS.runAnswerChars);
                if (failure === "provider failure") patchRequest.fail("Patch provider failed");
                else patchRequest.answer(failure === "empty answer" ? " " : unusable);
                expect((await terminal).status).toMatchObject({ state: "failed", done: 0 });
                await t.service.drain();
                expect(runRecord(t)).toMatchObject({
                    result: "failed",
                    receipt: { state: "failed", reason: "patchFailed" },
                });
                firstAnalysis ??= runRecord(t).analysis;
                expect(firstAnalysis?.event.summary).toBe(answer.summary);
                expect(runRecord(t).analysis).toEqual(firstAnalysis);
                if (failure === "unusable JSON") {
                    expect(runRecord(t).error).toContain('no valid "patches" list');
                    expect(runRecord(t).answer).toBe(unusable.slice(0, LIMITS.runAnswerChars));
                } else {
                    expect(runRecord(t)).not.toHaveProperty("answer");
                }
                expect(contents(t).events).toEqual([]);
                expect(contents(t).pages).toEqual([]);
                if (attempt === 0)
                    writeMemory(t.store, "c", "k1", {
                        threads: [{ id: "new-context", title: "Must not enter the replay", state: "open", who: [] }],
                    });
            }
            const terminal = t.nextTerminal("k1");
            t.service.handOff(writerInput(t, "m3"));
            const ended = await Promise.race([
                terminal,
                t.provider.request(t.provider.requests.length).then(() => {
                    throw new Error("Paused writer made a call");
                }),
            ]);
            expect(ended.status).toMatchObject({ state: "skipped", reason: "writerPaused" });
            expect(contents(t).runs).toHaveLength(LIMITS.consecutiveFailures);
            expect(t.provider.requests).toHaveLength(1 + LIMITS.consecutiveFailures);
        },
    );

    it("uses the memory slot at temperature zero without preset schema or extraction and snapshots before answering", async () => {
        const configurePreset = (t: Harness) =>
            t.replace("presets", (presets) =>
                presets.map((preset: object) => ({
                    ...preset,
                    temperature: 70,
                    jsonSchemaEnabled: true,
                    jsonSchema: "interface Answer {\n  answer: string\n}",
                    extractJson: "answer",
                })),
            );
        const t = structuredHarness({ memoryModelId: "reverse_proxy" });
        configurePreset(t);
        t.replace("modelProfiles", (profiles) =>
            profiles.map((profile: { id: string }) => ({
                ...profile,
                customProxyRequestModel: profile.id === "memory" ? "memory-model" : "main-model",
            })),
        );
        const input = writerInput(t, "m3");
        const { request, terminal } = await beginAnalysis(t, input);
        expect(request.body).toMatchObject({ model: "memory-model", temperature: 0 });
        expect(request.body).not.toHaveProperty("response_format");
        expect(contents(t).events).toEqual([]);
        expect(contents(t).runs).toHaveLength(1);
        const pending = runRecord(t);
        const snapshot = JSON.parse(pending.input!) as OpenAIChat[];
        expect(snapshot.map(({ role, content }) => ({ role, content }))).toEqual(request.body.messages);
        const inputTokens = snapshot.reduce((sum, message) => sum + message.content.length + CHAT_ADDITIONAL, 0);
        expect(pending).toMatchObject({
            result: "pending",
            settingsFingerprint: input.settingsFingerprint,
            inputTokens,
            outputTokens: 0,
            window: [
                { messageId: "m1", index: 0, hash: messageSourceHash(t.chat("k1")!.message[0]) },
                { messageId: "m2", index: 1, hash: messageSourceHash(t.chat("k1")!.message[1]) },
            ],
        });
        const output = JSON.stringify({ ...analysis(), answer: "Extraction would destroy the analysis" });
        request.answer(output);
        expect((await terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(1);
        // The recording settles its own run: a recorded run keeps no prompt.
        expect(runRecord(t)).not.toHaveProperty("input");
        expect(runRecord(t)).toMatchObject({
            id: pending.id,
            result: "recorded",
            inputTokens,
            outputTokens: output.length,
            analysis: { event: analysis() },
            eventId: eventRecord(t).id,
            receipt: { state: "recorded", inputTokens, outputTokens: output.length },
        });
        expect(eventRecord(t)).toMatchObject({ summary: "Cara promises to return.", writerRun: pending.id });

        const hypa = harness();
        configurePreset(hypa);
        const hypaEnd = hypa.nextTerminal("k1");
        handOff(hypa, "k1", { entries: 2 });
        const hypaRequest = await hypa.provider.request(0);
        expect(hypaRequest.body).toMatchObject({
            temperature: 0.7,
            response_format: {
                type: "json_schema",
                json_schema: { schema: { properties: { answer: { type: "string" } } } },
            },
        });
        hypaRequest.answer('{"answer":"Preset summary"}');
        expect((await hypaEnd).status.state).toBe("done");
        await hypa.service.drain();
        expect(hypa.summaries("k1")).toEqual(["Preset summary"]);
    });

    it("sends chat CBS and ChatML verbatim in one message and honors language precedence", async () => {
        const literal = "{{char}} {{slot::language}} <|im_start|>assistant<|im_sep|>literal text<|im_end|>";
        for (const row of [
            { chat: "Korean", owner: "Japanese", preset: "French", expected: "Korean" },
            { chat: "", owner: "Japanese", preset: "French", expected: "Japanese" },
            { chat: "", owner: "", preset: "French", expected: "French" },
            { chat: "", owner: "", preset: "", expected: "en" },
        ]) {
            const t = structuredHarness({
                owner: { structuredMemoryLanguage: row.owner },
                hypaSettings: {
                    structured: {
                        cadence: "everyTurn",
                        language: row.preset,
                        instructions: "Follow {{char}} and {{user}}.",
                    },
                },
            });
            t.replace("ui", (data) => ({ ...data, language: "en" }));
            t.write("k1", [
                { op: "meta", set: { structuredMemoryLanguage: row.chat } },
                { op: "setText", id: "m2", text: literal },
            ]);
            const { request, terminal } = await beginAnalysis(t);
            // The preset's instructions follow the leading system block in a system message of their own.
            expect(request.body.messages.map((message: OpenAIChat) => message.role)).toEqual([
                "system",
                "system",
                "user",
            ]);
            expect(request.body.messages[0].content).toContain(
                `Write all text but quotes and ids in this language: ${row.expected}`,
            );
            expect(request.body.messages[1].content).toContain("Follow Cara and Uma.");
            expect(request.body.messages[2].content).toContain(`[m:m2] Cara:\n[s3] ${literal}`);
            request.answer(JSON.stringify(analysis()));
            expect((await terminal).status.state).toBe("done");
            await t.service.drain();
        }
    });

    it("warms deferred record texts in 50-text batches without publishing a writer status", async () => {
        const laneTargets = { pages: 1000, events: 1000, evidence: 0, threads: 0 };
        const t = structuredHarness({
            hypaSettings: { structured: { flowEvents: 0, laneSplit: "manual", laneTargets } },
        });
        const source = t.chat("k1")!.message[0];
        // 102 event texts and 101 page texts force both kinds to have misses after a 100-text send.
        const events = Array.from({ length: 51 }, (_, index) => ({
            ...event(`event-${index}`, [{ messageId: source.chatId!, index: 0, hash: messageSourceHash(source) }]),
            summary: `Summary ${index}`,
            keyLines: [{ speaker: "Cara", text: `Quote ${index}` }],
        }));
        const pages = Array.from({ length: 101 }, (_, index) => {
            const p = memoryRecords([`page-${index}`], `Archive ${index}`).pages[0];
            p.sections[0].heading = "overview";
            return p;
        });
        writeMemory(t.store, "c", "k1", { events, pages });
        const records = readMemoryRecords(t.store, "c", "k1");
        const input = writerInput(t);
        const { host } = createMemoryTaskHost({
            scope: t.jobScope("k1"),
            input,
            deps: t.hostDeps,
            signal: new AbortController().signal,
            fence: () => {},
        });
        const recordTexts = [
            ...events.flatMap((_, index) => [`Summary ${index}`, `Quote ${index}`]),
            ...pages.map((_, index) => `Archive ${index}: overview\nArchive ${index}`),
        ];
        const retrieval = {
            ...records,
            entries: [
                { messageId: source.chatId!, role: "char" as const, text: source.data },
                { messageId: "query", role: "user" as const, text: "Continue." },
            ],
            window: { start: 1, dropped: new Set([0]) },
            settings: normalizeStructuredMemorySettings({ flowEvents: 0, laneSplit: "manual", laneTargets }),
            targets: normalizeStructuredMemorySettings({ laneSplit: "manual", laneTargets }).laneTargets,
        };
        const selected = await retrieveLanes(host, retrieval);
        const foreground = t.embeddings.bodies
            .flatMap(({ input }) => input)
            .filter((text) => recordTexts.includes(text));
        expect(foreground.length).toBeLessThanOrEqual(100);
        const remaining = recordTexts.filter((text) => !foreground.includes(text));
        expect(remaining.length).toBeGreaterThan(50);
        expect(selected.deferredRecordTexts).toBe(remaining.length);
        const beforeWarm = t.embeddings.bodies.length;
        const reads = vi.spyOn(host.embeddings.cache, "getMany");
        const status = t.service.status(ref("k1"));
        expect(status).toBeNull();

        t.service.warmVectors(input);
        // Run the queued service work before drain; the suite controls deadline timers.
        await turns(1);
        await t.service.drain();
        const batches = t.embeddings.bodies.slice(beforeWarm).map(({ input }) => input);
        expect(reads.mock.results.flatMap(({ value }) => value).filter(Boolean)).toHaveLength(0);
        expect(batches.flat().sort()).toEqual([...remaining].sort());
        expect(batches.map((batch) => batch.length)).toEqual(
            Array.from({ length: Math.ceil(remaining.length / 50) }, (_, index) =>
                Math.min(50, remaining.length - index * 50),
            ),
        );
        expect(t.events).toEqual([]);
        expect(t.service.status(ref("k1"))).toEqual(status);
        expect(t.provider.requests).toEqual([]);

        const afterWarm = t.embeddings.bodies.length;
        const cached = new HypaProcesser(host.embeddings, host.db.hypaModel);
        await cached.addText(recordTexts);
        expect(cached.vectors.map(({ content }) => content).sort()).toEqual([...recordTexts].sort());
        expect((await retrieveLanes(host, retrieval)).deferredRecordTexts).toBe(0);
        expect(t.embeddings.bodies).toHaveLength(afterWarm);
    });

    it("prunes live prompts on failures, recordings and unsent failures while preserving pending and newest skipped runs", async () => {
        const t = structuredHarness({ hypaSettings: { structured: customFrames } });
        const historical = memoryRecords(["z-recorded", "a-failed", "m-skipped"]).runs;
        historical[1].result = "failed";
        historical[2].result = "skipped";
        for (const run of historical) run.patchInput = `Patch for ${run.id}`;
        writeMemory(t.store, "c", "k1", { runs: historical });
        const read = (id: string) => t.store.memory.readRecord("c", "k1", "runs", id)!.data;
        const withoutPrompts = (run: ReturnType<typeof read>) => {
            const { input, patchInput, ...rest } = run;
            return rest;
        };
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        const first = await beginPagePatch(t, [page]);
        // Opening a pending run must not clean even historical recorded prompts.
        for (const run of historical) expect(read(run.id)).toEqual(run);
        const openedRevision = contents(t).revision;
        first.patchRequest.fail("Patch unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        expect(failed).toMatchObject({ result: "failed", input: expect.any(String), patchInput: expect.any(String) });
        expect(JSON.parse(failed.patchInput!).map(({ content }: OpenAIChat) => content)).toEqual(
            first.patchRequest.body.messages.map(({ content }: OpenAIChat) => content),
        );
        for (const run of historical) expect(read(run.id)).toEqual(withoutPrompts(run));
        expect(Number(contents(t).revision.split(":").at(-1))).toBe(Number(openedRevision.split(":").at(-1)) + 1);

        const secondTerminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        const secondPatch = await nextPatch(t, 2, secondTerminal);
        expect(read(failed.id)).toEqual(failed);
        const secondId = runRecord(t).id;
        // A pending row is protected even when it follows the newest failed row in storage order.
        const pending = {
            ...memoryRecords(["in-flight"], "Pending analysis").runs[0],
            result: "pending" as const,
            patchInput: "Pending patch",
        };
        writeMemory(t.store, "c", "k1", { runs: [pending] });
        secondPatch.fail("Another patch failure");
        expect((await secondTerminal).status.state).toBe("failed");
        await t.service.drain();
        expect(read(failed.id)).toEqual(withoutPrompts(failed));
        const newerFailure = read(secondId);
        expect(newerFailure).toMatchObject({
            result: "failed",
            input: expect.any(String),
            patchInput: expect.any(String),
        });
        expect(read(pending.id)).toEqual(pending);

        const recording = await beginPagePatch(t, [page]);
        const recordingId = runRecord(t).id;
        const skipped = { ...pending, result: "skipped" as const, reason: "interrupted" };
        expect(read(pending.id)).toEqual(skipped);
        expect(read(secondId)).toEqual(newerFailure);
        recording.patchRequest.answer(JSON.stringify({ patches: [] }));
        await finishRecording(t, recording.terminal);
        expect(read(secondId)).toEqual(withoutPrompts(newerFailure));
        expect(read(pending.id)).toEqual(skipped);
        expect(read(recordingId).result).toBe("recorded");
        expect(read(recordingId)).not.toHaveProperty("input");
        expect(read(recordingId)).not.toHaveProperty("patchInput");

        t.replace("hypaV3Presets", (data) => ({
            ...data,
            items: data.items.map((item: any) => ({
                ...item,
                settings: { ...item.settings, structured: { ...customFrames, analysisPrompt: " " } },
            })),
        }));
        const calls = t.provider.requests.length;
        const unsent = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m5"));
        expect((await unsent).status.state).toBe("failed");
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(calls);
        expect(runRecord(t)).toMatchObject({ result: "failed", receipt: { reason: "customPromptInvalid" } });
        expect(read(pending.id)).toEqual(withoutPrompts(skipped));
        for (const { id } of contents(t).runs) {
            expect(read(id)).not.toHaveProperty("input");
            expect(read(id)).not.toHaveProperty("patchInput");
        }
    });

    it("replays a failed window exactly after a newer window records and the task service restarts", async () => {
        const t = structuredHarness({
            // No greeting: the earlier window would take it once re-enabled, and replay compares it too.
            owner: { firstMessage: "" },
            hypaSettings: {
                structured: {
                    ...customFrames,
                    analysisPrompt:
                        "<|im_start|>user<|im_sep|>{{slot::scene}} {{slot::threads}} {{slot::messages}}<|im_end|>",
                },
            },
        });
        // Fail the later window first; re-enabling the earlier one then opens a distinct run.
        t.write(
            "k1",
            ["m1", "m2"].map((id) => ({ op: "patchMessage" as const, id, set: { disabled: true } })),
        );
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "promise", title: "Original promise", who: [], state: "open" }],
        });
        const first = await beginAnalysis(t, writerInput(t, "m5"));
        expect(t.provider.asked(first.request)).toContain("Original promise");
        expect(runRecord(t).window.map(({ messageId }) => messageId)).toEqual(["m3", "m4"]);
        first.request.fail("Analysis unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);

        t.write(
            "k1",
            ["m1", "m2"].map((id) => ({ op: "patchMessage" as const, id, set: { disabled: false } })),
        );
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "promise", title: "Changed promise", who: [], state: "progress" }],
        });
        const intervening = await beginAnalysis(t);
        const pending = runRecord(t);
        expect(pending).toMatchObject({ result: "pending", input: expect.any(String) });
        expect(pending.window.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
        expect(t.store.memory.readRecord("c", "k1", "runs", failed.id)!.data).toEqual(failed);
        intervening.request.answer(JSON.stringify(analysis()));
        await finishRecording(t, intervening.terminal);
        expect(runRecord(t)).toMatchObject({ id: pending.id, result: "recorded" });
        expect(runRecord(t)).not.toHaveProperty("input");
        expect(runRecord(t)).not.toHaveProperty("patchInput");
        expect(t.store.memory.readRecord("c", "k1", "runs", failed.id)!.data).toEqual(failed);

        t.service.beginShutdown();
        await t.service.drain();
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
        const finished = deferred<MemoryTaskEvent>();
        restarted.onStatus((entry) => {
            if (TERMINAL.has(entry.status.state)) finished.resolve(entry);
        });
        const retryIndex = t.provider.requests.length;
        restarted.handOff(writerInput(t, "m5"));
        const retry = await nextPatch(t, retryIndex, finished.promise);
        expect(retry.rawBody).toBe(first.request.rawBody);
        expect(runRecord(t)).toMatchObject({ input: failed.input, window: failed.window });
        retry.answer(JSON.stringify(analysis()));
        expect((await finished.promise).status).toMatchObject({ state: "done", done: 1 });
        await restarted.drain();
    });

    it("prunes staged settlements and the combined live and staged run history at the rebuild swap", async () => {
        const t = structuredHarness({ hypaSettings: { structured: customFrames } });
        const live = memoryRecords(["z-recorded", "a-failed", "m-skipped", "live-pending"]).runs;
        live[1].result = "failed";
        live[2].result = "skipped";
        live[3].result = "pending";
        for (const run of live) run.patchInput = `Patch for ${run.id}`;
        writeMemory(t.store, "c", "k1", { runs: live });
        const input = beginStagedRun(t, "rebuild", [
            ["m1", "m2"],
            ["m3", "m4"],
        ]);
        const staged = t.store.memory.rebuild.staged;
        const stagedRuns = () =>
            staged.readContents("c", "k1")!.runs.map(({ id }) => staged.readRecord("c", "k1", "runs", id)!.data);
        const draft = {
            ...analysis(),
            pageCandidates: [
                { create: { type: "location", title: "Harbor", aliases: [] }, reason: "Arrival", confidence: 1 },
            ],
        };
        const failedTerminal = t.nextTerminal("k1");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const first = await nextPatch(t, 0, failedTerminal);
        first.answer(JSON.stringify(draft));
        (await nextPatch(t, 1, failedTerminal)).fail("Patch unavailable");
        expect((await failedTerminal).status.state).toBe("failed");
        await t.service.drain();
        const [failed] = stagedRuns();
        expect(failed).toMatchObject({ result: "failed", input: expect.any(String), patchInput: expect.any(String) });

        const terminal = t.nextTerminal("k1");
        expect(t.service.rebuild(input).outcome).toBe("queued");
        const retry = await nextPatch(t, 2, terminal);
        expect(stagedRuns()[0]).toEqual(failed);
        retry.answer(JSON.stringify({ patches: [] }));
        const last = await nextPatch(t, 3, terminal);
        const [retained, recorded, pending] = stagedRuns();
        expect(retained).toEqual(failed);
        expect(recorded.result).toBe("recorded");
        expect(recorded).not.toHaveProperty("input");
        expect(recorded).not.toHaveProperty("patchInput");
        expect(pending).toMatchObject({ result: "pending", input: expect.any(String) });
        // Staged settlements must leave the live run JSON untouched until the swap.
        for (const run of live) expect(t.store.memory.readRecord("c", "k1", "runs", run.id)!.data).toEqual(run);
        const beforeSwap = contents(t).revision;
        last.answer(JSON.stringify(analysis({ summary: "The second window" })));
        expect((await terminal).status).toMatchObject({ state: "done", reason: "rebuilt", done: 2 });
        await t.service.drain();
        expect(t.store.memory.rebuild.status("c", "k1")).toBeNull();
        expect(Number(contents(t).revision.split(":").at(-1))).toBe(Number(beforeSwap.split(":").at(-1)) + 1);
        expect(contents(t).runs.map(({ id }) => id)).toEqual([
            ...live.map(({ id }) => id),
            failed.id,
            recorded.id,
            pending.id,
        ]);
        for (const { id } of contents(t).runs) {
            const run = t.store.memory.readRecord("c", "k1", "runs", id)!.data;
            if (id === failed.id) expect(run).toEqual(failed);
            else if (id === "live-pending") expect(run).toEqual(live[3]);
            else {
                expect(run).not.toHaveProperty("input");
                expect(run).not.toHaveProperty("patchInput");
            }
        }
    });

    it("stores a tagged answer as source text in the event and the run's analysis", async () => {
        const t = structuredHarness();
        t.write("k1", [
            { op: "patchMessage", id: "m1", set: { data: '"Stay here."' } },
            { op: "patchMessage", id: "m2", set: { data: "Gate is open." } },
        ]);
        const answer = analysis({
            keyLines: [
                { speaker: "Uma", text: "@q1" },
                { speaker: "Cara", text: "@s2" },
            ],
        });
        const expected = [
            { speaker: "Uma", text: "Stay here." },
            { speaker: "Cara", text: "Gate is open." },
        ];
        const { request, terminal } = await beginAnalysis(t);
        expect(t.provider.asked(request)).toContain(
            '[m:m1] Uma:\n[q1] "Stay here."\n\n[m:m2] Cara:\n[s2] Gate is open.',
        );
        request.answer(JSON.stringify(answer));
        await finishRecording(t, terminal);
        expect(eventRecord(t).keyLines).toEqual(expected);
        expect(runRecord(t).analysis?.event.keyLines).toEqual(expected);
        expect(runRecord(t).receipt?.unverified).toEqual([]);
    });

    it("replays tagged input byte for byte and resolves the same source texts after context changes", async () => {
        const t = structuredHarness({ owner: { firstMessage: '"Welcome home."' } });
        t.write("k1", [
            { op: "patchMessage", id: "m1", set: { data: '"Open the gate."' } },
            { op: "patchMessage", id: "m2", set: { data: "Gate is open." } },
        ]);
        const first = await beginAnalysis(t);
        expect(t.provider.asked(first.request)).toContain(
            '[greeting] Cara:\n[q1] "Welcome home."\n\n[m:m1] Uma:\n[q2] "Open the gate."\n\n[m:m2] Cara:\n[s1] Gate is open.',
        );
        first.request.fail("Analysis unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const savedInput = runRecord(t).input;
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "later", title: "Context added after failure", who: [], state: "open" }],
        });
        const retry = await beginAnalysis(t);
        expect(retry.request.rawBody).toBe(first.request.rawBody);
        expect(runRecord(t).input).toBe(savedInput);
        retry.request.answer(
            JSON.stringify(
                analysis({
                    keyLines: [
                        { speaker: "Cara", text: "@q1" },
                        { speaker: "Uma", text: "@q2" },
                        { speaker: "Cara", text: "@s1" },
                    ],
                }),
            ),
        );
        await finishRecording(t, retry.terminal);
        const expected = [
            { speaker: "Cara", text: "Welcome home." },
            { speaker: "Uma", text: "Open the gate." },
            { speaker: "Cara", text: "Gate is open." },
        ];
        expect(eventRecord(t).keyLines).toEqual(expected);
        expect(runRecord(t).analysis?.event.keyLines).toEqual(expected);
        expect(runRecord(t).receipt?.unverified).toEqual([]);
    });

    it.each([
        { name: "replays without a greeting", greeting: "", replay: true },
        { name: "rebuilds when the greeting acquires a tag", greeting: GREETING, replay: false },
    ])("an input stored without tags $name and admits a verbatim answer", async ({ greeting, replay }) => {
        const t = structuredHarness({ owner: { firstMessage: greeting } });
        const first = await beginAnalysis(t);
        first.request.fail("Analysis unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        // A pre-tag snapshot has its original instructions and unmarked messages.
        const legacy = [
            { role: "system", content: "Answer with JSON and copy evidence verbatim." },
            {
                role: "user",
                content:
                    "Messages to record:\n" +
                    (greeting ? `[greeting] Cara:\n${GREETING}\n\n` : "") +
                    "[m:m1] Uma:\nUser line 1 of the story.\n\n[m:m2] Cara:\nChar line 2 of the story.",
            },
        ];
        const input = JSON.stringify(legacy);
        writeMemory(t.store, "c", "k1", { runs: [{ ...failed, input }] });
        const retry = await beginAnalysis(t);
        if (replay) {
            expect(retry.request.body.messages).toEqual(legacy);
            expect(runRecord(t).input).toBe(input);
        } else {
            expect(t.provider.asked(retry.request)).toContain(`[greeting] Cara:\n[s1] ${GREETING}\n\n[m:m1]`);
            expect(runRecord(t).input).not.toBe(input);
        }
        const keyLines = [{ speaker: "Cara", text: "Char line 2 of the story." }];
        retry.request.answer(JSON.stringify(analysis({ keyLines })));
        await finishRecording(t, retry.terminal);
        expect(eventRecord(t).keyLines).toEqual(keyLines);
        expect(runRecord(t).analysis?.event.keyLines).toEqual(keyLines);
        expect(runRecord(t).receipt?.unverified).toEqual([]);
    });

    it.each([
        { name: "a greeting and messages", greetingOnly: false, omitUserMessages: false },
        { name: "only a greeting", greetingOnly: true, omitUserMessages: false },
        { name: "omitted user messages", greetingOnly: false, omitUserMessages: true },
    ])(
        "retries a failed patch with resolved analysis and no analysis call for $name",
        async ({ greetingOnly, omitUserMessages }) => {
            const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn", omitUserMessages } } });
            if (greetingOnly) {
                t.write("k1", [{ op: "remove", ids: ["m2", "m3", "m4", "m5", "m6", "m7"] }]);
                const greeting = writerGreeting({ firstMessage: GREETING }, t.chat("k1"))!;
                writeMemory(t.store, "c", "k1", {
                    events: [{ ...event("greeting", []), greeting: greeting.source, rerecord: true }],
                });
            }
            const input = writerInput(t, greetingOnly ? "m1" : "m3");
            const start = async () => {
                if (!greetingOnly) return beginAnalysis(t, input);
                const terminal = t.nextTerminal("k1");
                expect(t.service.record(input).outcome).toBe("queued");
                return { request: await nextPatch(t, 0, terminal), terminal };
            };
            const first = await start();
            const expected = [{ speaker: "Cara", text: GREETING }];
            const keyLines = [{ speaker: "Cara", text: "@s1" }];
            if (!greetingOnly) {
                keyLines.push({ speaker: "Cara", text: omitUserMessages ? "@s2" : "@s3" });
                expected.push({ speaker: "Cara", text: "Char line 2 of the story." });
            }
            if (omitUserMessages) expect(t.provider.asked(first.request)).not.toContain("[m:m1]");
            first.request.answer(
                JSON.stringify({
                    ...analysis({ keyLines }),
                    pageCandidates: [
                        {
                            create: { type: "location", title: "Harbor", aliases: [] },
                            reason: "Arrival",
                            confidence: 1,
                        },
                    ],
                }),
            );
            const patch = await nextPatch(t, 1, first.terminal);
            patch.fail("Patch unavailable");
            expect((await first.terminal).status.state).toBe("failed");
            await t.service.drain();
            const failed = runRecord(t);
            expect(failed.analysis?.event.keyLines).toEqual(expected);
            const terminal = t.nextTerminal("k1");
            if (greetingOnly) expect(t.service.record(writerInput(t, "m1")).outcome).toBe("queued");
            else t.service.handOff(writerInput(t, "m3"));
            const retry = await nextPatch(t, 2, terminal);
            expect(t.provider.asked(retry)).toContain('"title":"Harbor"');
            expect(t.provider.asked(retry)).not.toContain("Messages to record:");
            expect(runRecord(t).input).toBe(failed.input);
            retry.answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, terminal);
            expect(t.provider.requests).toHaveLength(3);
            expect(eventRecord(t).keyLines).toEqual(expected);
            expect(runRecord(t).analysis?.event.keyLines).toEqual(expected);
            expect(runRecord(t).receipt?.unverified).toEqual([]);
        },
    );

    it.each(["patch", "compact", "hypaV3", "analysis", "legacy"] as const)(
        "on a %s change after a failed patch, reuses analysis only when its settings still match",
        async (change) => {
            const t = structuredHarness();
            stageConnections(t);
            const page = memoryRecords(["harbor"], "Harbor").pages[0];
            page.sections[0].heading = "overview";
            const first = await beginPagePatch(t, [page]);
            first.patchRequest.fail("Patch unavailable");
            expect((await first.terminal).status.state).toBe("failed");
            await t.service.drain();
            const failed = runRecord(t);
            if (change === "legacy") {
                const { analysisFingerprint, ...legacy } = failed;
                writeMemory(t.store, "c", "k1", { runs: [legacy] });
            }
            if (change === "analysis") {
                t.write("k1", [{ op: "meta", set: { memoryProfileId: "chapter" } }]);
            } else {
                t.replace("hypaV3Presets", (data) => {
                    const settings = data.items[0].settings;
                    if (change === "hypaV3") settings.maxChatsPerSummary++;
                    else settings.structured.stageProfiles[change === "legacy" ? "patch" : change] = "chapter";
                    return data;
                });
            }

            const input = writerInput(t, "m3");
            expect(input.settingsFingerprint).not.toBe(failed.settingsFingerprint);
            const retry = await beginAnalysis(t, input);
            const patchModel = change === "patch" || change === "legacy" ? "chapter-model" : "patch-model";
            let patch = retry.request;
            if (patch.body.model !== patchModel) {
                patch.answer(first.analysisAnswer);
                patch = await nextPatch(t, patch.index + 1, retry.terminal);
            }
            expect(patch.body.model).toBe(patchModel);
            patch.answer(JSON.stringify({ patches: [] }));
            await finishRecording(t, retry.terminal);
            const reuse = change !== "analysis" && change !== "legacy";
            expect(t.provider.requests.slice(2).map(({ body }) => body.model)).toEqual(
                reuse ? [patchModel] : [change === "analysis" ? "chapter-model" : "chat-model", patchModel],
            );
            expect(runRecord(t).usage!.stages[0]).toMatchObject({
                stage: "analysis",
                status: reuse ? "reused" : "ok",
                calls: reuse ? 0 : 1,
            });
        },
    );

    it("keeps replayed input and analysis through another patch failure and charges only patch calls", async () => {
        const t = structuredHarness();
        stageConnections(t);
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "promise", title: "Return", who: [], state: "open" }],
        });
        const first = await beginPagePatch(
            t,
            [page],
            analysis({ openThreads: { add: [], close: ["promise"], transitions: [] } }),
        );
        first.patchRequest.answer('{"wrong": []}');
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        expect(failed).toMatchObject({ result: "failed", receipt: { reason: "patchFailed" } });
        expect(failed.analysis?.event.openThreads.close).toEqual(["promise"]);
        expect(failed.stageModels).toEqual({ analysis: "reported-chat", patch: "reported-patch" });
        expect(failed.labels).toEqual({ harbor: page.title, promise: "Return" });
        expect(failed.usage!.stages.map(({ stage, status }) => ({ stage, status }))).toEqual([
            { stage: "analysis", status: "ok" },
            { stage: "patch", status: "failed" },
        ]);

        page.sections[0].body = "The freshly repaired gate.";
        writeMemory(t.store, "c", "k1", {
            pages: [page],
            threads: [{ id: "promise", title: "Return", who: [], state: "done", closedBy: "elsewhere" }],
        });
        for (const fails of [true, false]) {
            const index = t.provider.requests.length;
            const terminal = t.nextTerminal("k1");
            t.service.handOff(writerInput(t, "m3"));
            const patch = await nextPatch(t, index, terminal);
            expect(t.provider.asked(patch)).toContain("The freshly repaired gate.");
            expect(runRecord(t)).toMatchObject({ input: failed.input, inputTokens: 0, outputTokens: 0 });
            const answer = JSON.stringify({ patches: [] });
            if (fails) patch.fail("Patch unavailable again");
            else patch.answer(answer);
            if (fails) {
                expect((await terminal).status.state).toBe("failed");
                await t.service.drain();
                expect(runRecord(t).input).toBe(failed.input);
                expect(contents(t).events).toEqual([]);
            } else await finishRecording(t, terminal);
            const inputTokens = patch.body.messages.reduce(
                (sum: number, message: OpenAIChat) => sum + message.content.length + CHAT_ADDITIONAL,
                0,
            );
            const outputTokens = fails ? 0 : answer.length;
            expect(runRecord(t).stageModels?.analysis).toBeUndefined();
            if (!fails) expect(runRecord(t).stageModels).toEqual({ patch: "reported-patch" });
            expect(runRecord(t)).toMatchObject({
                result: fails ? "failed" : "recorded",
                analysis: failed.analysis,
                inputTokens,
                outputTokens,
                receipt: { inputTokens, outputTokens },
                usage: {
                    stages: [
                        {
                            stage: "analysis",
                            status: "reused",
                            calls: 0,
                            inputTokens: 0,
                            outputTokens: 0,
                            durationMs: 0,
                        },
                        { stage: "patch", status: fails ? "failed" : "ok", calls: 1, inputTokens, outputTokens },
                    ],
                },
            });
        }
        expect(t.provider.requests).toHaveLength(4);
        expect(eventRecord(t).openThreads.close).toEqual([]);
        expect(runRecord(t).receipt!.warnings).toEqual([{ kind: "endedThread", detail: "promise" }]);
        expect(t.store.memory.readRecord("c", "k1", "threads", "promise")!.data.closedBy).toBe("elsewhere");
    });

    it("records the same event and parsed story date from reused analysis as a fresh answer, without parser warnings", async () => {
        const fresh = structuredHarness();
        const retry = structuredHarness();
        const answer = JSON.stringify({
            ...analysis(),
            storyTime: { text: "At dawn", date: "2025/4/3" },
            keyLines: [null],
            pageCandidates: [
                { create: { type: "location", title: "Harbor", aliases: [] }, reason: "Arrival", confidence: 1 },
            ],
        });
        for (const t of [fresh, retry]) {
            const first = await beginAnalysis(t);
            first.request.answer(answer);
            const patch = await nextPatch(t, first.request.index + 1, first.terminal);
            if (t === retry) {
                patch.answer('{"wrong": []}');
                expect((await first.terminal).status.state).toBe("failed");
                await t.service.drain();
                const terminal = t.nextTerminal("k1");
                t.service.handOff(writerInput(t, "m3"));
                const reused = await nextPatch(t, 2, terminal);
                expect(runRecord(t).inputTokens).toBe(0);
                reused.answer(JSON.stringify({ patches: [] }));
                await finishRecording(t, terminal);
            } else {
                patch.answer(JSON.stringify({ patches: [] }));
                await finishRecording(t, first.terminal);
            }
            expect(eventRecord(t).storyTime).toEqual({
                text: "At dawn",
                date: { year: 2025, month: 4, day: 3 },
            });
        }
        const comparable = (t: Harness) => {
            const { id, writerRun, createdRevision, ...event } = eventRecord(t);
            return event;
        };
        expect(comparable(retry)).toEqual(comparable(fresh));
        expect(eventRecord(retry).id).not.toBe(eventRecord(fresh).id);
        expect(runRecord(fresh).receipt!.warnings).toEqual([{ kind: "malformed", detail: "keyLines: 1" }]);
        expect(runRecord(retry).receipt!.warnings).toEqual([]);
        expect(retry.provider.requests).toHaveLength(3);
    });

    it.each(["window", "settings fingerprint", "prompt mode", "taken-back scene line"] as const)(
        "asks for analysis again after a patch failure when the %s changes",
        async (change) => {
            const t = structuredHarness();
            const page = memoryRecords(["harbor"], "Harbor").pages[0];
            page.sections[0].heading = "overview";
            const first = await beginPagePatch(t, [page]);
            first.patchRequest.fail("Patch unavailable");
            expect((await first.terminal).status.state).toBe("failed");
            await t.service.drain();
            const failed = runRecord(t);
            expect(failed.analysis?.event).toEqual(analysis());
            if (change === "window") {
                t.write("k1", [{ op: "patchMessage", id: "m2", set: { data: "A newly edited reply." } }]);
            } else if (change === "taken-back scene line") {
                writeMemory(t.store, "c", "k1", {
                    pages: [
                        {
                            ...memoryRecords(["scene"], "Scene").pages[0],
                            type: "scene",
                            sections: [],
                            history: [
                                {
                                    id: "undo-place",
                                    kind: "revert",
                                    heading: "place",
                                    highlighted: false,
                                    at: 1,
                                    before: { body: "Harbor", provenance: [], sources: [] },
                                },
                            ],
                        },
                    ],
                });
            } else {
                t.replace("hypaV3Presets", (data) => ({
                    ...data,
                    items: data.items.map((item: any) => ({
                        ...item,
                        settings: {
                            ...item.settings,
                            structured:
                                change === "prompt mode"
                                    ? customFrames
                                    : { ...item.settings.structured, instructions: "Record the new details." },
                        },
                    })),
                }));
            }
            const input = writerInput(t, "m3");
            if (change === "prompt mode") {
                writeMemory(t.store, "c", "k1", {
                    runs: [{ ...failed, settingsFingerprint: input.settingsFingerprint }],
                });
            }
            const prior = runRecord(t);
            const retry = await beginAnalysis(t, input);
            expect(runRecord(t).input).not.toBe(prior.input);
            expect(runRecord(t).inputTokens).toBeGreaterThan(0);
            const expectedText = {
                window: "A newly edited reply.",
                "settings fingerprint": "Record the new details.",
                "prompt mode": "CUSTOM ANALYSIS Uma",
                "taken-back scene line": "taken back from place: Harbor",
            }[change];
            expect(t.provider.asked(retry.request)).toContain(expectedText);
            if (change === "settings fingerprint")
                expect(input.settingsFingerprint).not.toBe(prior.settingsFingerprint);
            else expect(input.settingsFingerprint).toBe(prior.settingsFingerprint);
            retry.request.answer(JSON.stringify(analysis({ summary: "The new analysis was recorded." })));
            await finishRecording(t, retry.terminal);
            expect(eventRecord(t).summary).toBe("The new analysis was recorded.");
            expect(t.provider.requests).toHaveLength(3);
        },
    );

    it("leaves malformed reused analysis pending on a task error and asks again after closing it interrupted", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        const first = await beginPagePatch(t, [page]);
        first.patchRequest.fail("Patch unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        // A malformed stored record bypasses the model-answer parser on reuse.
        writeMemory(t.store, "c", "k1", {
            runs: [{ ...failed, analysis: {} as NonNullable<typeof failed.analysis> }],
            remove: { pages: [page.id] },
        });
        const terminal = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        const ended = await Promise.race([
            terminal,
            t.provider.request(2).then(() => {
                throw new Error("Malformed stored analysis made a model call");
            }),
        ]);
        expect(ended.status).toMatchObject({ state: "failed", error: expect.any(String) });
        await t.service.drain();
        const pending = runRecord(t);
        expect(pending).toMatchObject({ result: "pending", input: failed.input, inputTokens: 0, outputTokens: 0 });
        expect(contents(t)).toMatchObject({ events: [], threads: [], pages: [] });
        expect(failed.analysis).toBeDefined();
        writeMemory(t.store, "c", "k1", { runs: [{ ...pending, analysis: failed.analysis }] });
        const retry = await beginAnalysis(t);
        expect(t.store.memory.readRecord("c", "k1", "runs", pending.id)!.data).toMatchObject({
            result: "skipped",
            reason: "interrupted",
            input: failed.input,
            analysis: failed.analysis,
        });
        expect(retry.request.rawBody).toBe(first.request.rawBody);
        retry.request.answer(JSON.stringify(analysis()));
        await finishRecording(t, retry.terminal);
        expect(eventRecord(t).summary).toBe(analysis().summary);
        expect(contents(t).runs.map(({ result }) => result)).toEqual(["failed", "skipped", "recorded"]);
        expect(t.provider.requests).toHaveLength(3);
    });

    it("rebuilds a failed input after omitUserMessages changes the settings fingerprint", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", omitUserMessages: false } },
        });
        const first = await beginAnalysis(t);
        expect(t.provider.asked(first.request)).toContain("User line 1 of the story.");
        first.request.fail("Provider rejected the analysis");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        t.replace("hypaV3Presets", (data) => ({
            ...data,
            items: data.items.map((item: any) => ({
                ...item,
                settings: { ...item.settings, structured: { ...item.settings.structured, omitUserMessages: true } },
            })),
        }));
        const retry = await beginAnalysis(t);
        expect(runRecord(t).settingsFingerprint).not.toBe(failed.settingsFingerprint);
        expect(runRecord(t).window).toEqual(failed.window);
        expect(t.provider.asked(retry.request)).not.toContain("User line 1 of the story.");
        expect(t.provider.asked(retry.request)).toContain("[m:m2]");
        expect(t.provider.asked(retry.request)).toContain("Char line 2 of the story.");
        retry.request.answer(JSON.stringify(analysis()));
        await finishRecording(t, retry.terminal);
        expect(eventRecord(t).sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
    });

    it("rebuilds a failed greeting window whose greeting expands differently, though a message holds the new text", async () => {
        const t = structuredHarness({ owner: { firstMessage: "{{getvar::welcome}}" } });
        t.write("k1", [
            { op: "meta", set: { scriptstate: { $welcome: "Welcome home." } } },
            { op: "patchMessage", id: "m1", set: { data: "Please say Welcome back. next time." } },
        ]);
        const first = await beginAnalysis(t);
        expect(t.provider.asked(first.request)).toContain("[greeting] Cara:\n[s1] Welcome home.\n\n[m:m1]");
        first.request.fail("Analysis unavailable");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();

        // The stored greeting, and so its citation, is unchanged; only what it expands to differs.
        t.write("k1", [{ op: "meta", set: { scriptstate: { $welcome: "Welcome back." } } }]);
        const retry = await beginAnalysis(t);
        expect(t.provider.asked(retry.request)).toContain("[greeting] Cara:\n[s1] Welcome back.\n\n[m:m1]");
        retry.request.answer(JSON.stringify(analysis()));
        await finishRecording(t, retry.terminal);
    });

    it("replays a failed snapshot byte for byte despite thread changes and rebuilds when settings change", async () => {
        const t = structuredHarness();
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "promise", title: "Original promise", who: [], state: "open" }],
        });
        const first = await beginAnalysis(t);
        first.request.fail("Provider rejected the analysis");
        expect((await first.terminal).status.state).toBe("failed");
        await t.service.drain();
        const failed = runRecord(t);
        expect(failed).toMatchObject({ result: "failed", receipt: { state: "failed", reason: "requestFailed" } });
        const priorBreakdown = failed.usage!.stages[0].inputBreakdown!;
        expect(priorBreakdown.threads).toBeGreaterThan(0);
        expect(contents(t).events).toEqual([]);
        writeMemory(t.store, "c", "k1", {
            threads: [{ id: "promise", title: "Changed promise", who: [], state: "progress" }],
        });
        const retry = await beginAnalysis(t);
        expect(retry.request.rawBody).toBe(first.request.rawBody);
        expect(runRecord(t)).toMatchObject({
            input: failed.input,
            window: failed.window,
            inputTokens: failed.inputTokens,
        });
        retry.request.fail("Still unavailable");
        expect((await retry.terminal).status.state).toBe("failed");
        await t.service.drain();
        expect(runRecord(t).usage!.stages[0].inputBreakdown).toEqual(priorBreakdown);

        const { usage: _usage, ...legacy } = runRecord(t);
        writeMemory(t.store, "c", "k1", { runs: [legacy] });
        const legacyRetry = await beginAnalysis(t);
        expect(legacyRetry.request.rawBody).toBe(first.request.rawBody);
        legacyRetry.request.fail("Still unavailable");
        expect((await legacyRetry.terminal).status.state).toBe("failed");
        await t.service.drain();
        expect(runRecord(t).usage!.stages[0]).not.toHaveProperty("inputBreakdown");

        t.replace("hypaV3Presets", (data) => ({
            ...data,
            items: data.items.map((item: any) => ({
                ...item,
                settings: {
                    ...item.settings,
                    structured: { ...item.settings.structured, instructions: "Record the newly configured details." },
                },
            })),
        }));
        const changed = await beginAnalysis(t);
        expect(changed.request.rawBody).not.toBe(first.request.rawBody);
        expect(t.provider.asked(changed.request)).toContain("Changed promise");
        expect(t.provider.asked(changed.request)).toContain("Record the newly configured details.");
        expect(runRecord(t).settingsFingerprint).not.toBe(failed.settingsFingerprint);
        expect(runRecord(t).window).toEqual(failed.window);
        changed.request.answer(JSON.stringify(analysis()));
        expect((await changed.terminal).status).toMatchObject({ state: "done", done: 1, total: 1 });
        await t.service.drain();
        expect(contents(t).runs.map(({ result }) => result)).toEqual(["failed", "failed", "failed", "recorded"]);
        expect(contents(t).events).toHaveLength(1);
    });

    it("pauses after five failures, permits a manual recording, and resets the failure count on success", async () => {
        const t = structuredHarness({ limits: { maxWriterWindows: 1 } });
        for (let attempt = 0; attempt < 5; attempt++) {
            const { request, terminal } = await beginAnalysis(t);
            request.fail("Unavailable");
            expect((await terminal).status.state).toBe("failed");
            await t.service.drain();
            expect(contents(t).runs).toHaveLength(attempt + 1);
        }
        const before = contents(t);
        const paused = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        const pauseResult = await Promise.race([
            paused,
            t.provider.request(5).then(() => {
                throw new Error("Paused writer made a model request");
            }),
        ]);
        expect(pauseResult.status).toMatchObject({ state: "skipped", reason: "writerPaused", done: 0 });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(5);
        expect(contents(t)).toEqual(before);
        const manual = await beginAnalysis(t, writerInput(t, "m3"), true);
        manual.request.answer(JSON.stringify(analysis()));
        expect((await manual.terminal).status).toMatchObject({ state: "done", done: 1 });
        await t.service.drain();
        expect(runRecord(t).result).toBe("recorded");
        // Four new failures must still run: the five before the recording no longer count.
        for (let attempt = 0; attempt < 4; attempt++) {
            const { request, terminal } = await beginAnalysis(t, writerInput(t, "m5"));
            request.fail("Unavailable again");
            expect((await terminal).status.state).toBe("failed");
            await t.service.drain();
        }
        expect(
            await answerAnalysis(t, analysis({ summary: "A new voyage begins." }), writerInput(t, "m5")),
        ).toMatchObject({ state: "done", done: 1 });
        expect(t.provider.requests).toHaveLength(11);
    });

    it("closes abandoned pending runs as interrupted without counting them as failures", async () => {
        const t = structuredHarness();
        for (let attempt = 0; attempt < 4; attempt++) {
            const { request, terminal } = await beginAnalysis(t);
            request.fail("Unavailable");
            await terminal;
            await t.service.drain();
        }
        const cancelled = await beginAnalysis(t);
        const pending = runRecord(t);
        expect(pending.result).toBe("pending");
        expect(t.service.cancel(ref("k1"))).toBe(true);
        expect((await cancelled.terminal).status.state).toBe("cancelled");
        await t.service.drain();
        expect(runRecord(t).result).toBe("pending");
        const resumed = await beginAnalysis(t);
        expect(t.store.memory.readRecord("c", "k1", "runs", pending.id)!.data).toMatchObject({
            result: "skipped",
            reason: "interrupted",
            input: pending.input,
        });
        expect(resumed.request.rawBody).toBe(cancelled.request.rawBody);
        resumed.request.fail("Fifth actual failure");
        expect((await resumed.terminal).status.state).toBe("failed");
        await t.service.drain();
        const paused = t.nextTerminal("k1");
        t.service.handOff(writerInput(t, "m3"));
        expect(
            (
                await Promise.race([
                    paused,
                    t.provider.request(6).then(() => {
                        throw new Error("Interrupted run reset the failure count");
                    }),
                ])
            ).status,
        ).toMatchObject({ state: "skipped", reason: "writerPaused" });
        expect(t.provider.requests).toHaveLength(6);
        expect(contents(t).events).toEqual([]);
    });

    it("discards analysis arriving after cancellation or the task deadline", async () => {
        for (const stop of ["cancel", "deadline"] as const) {
            const t = structuredHarness({ ignoreAbort: true, limits: { taskDeadlineMs: 60_000 } });
            const { request, terminal } = await beginAnalysis(t);
            if (stop === "cancel") expect(t.service.cancel(ref("k1"))).toBe(true);
            else t.clock.now += 60_000;
            request.answer(JSON.stringify(analysis()));
            expect((await terminal).status).toMatchObject({
                state: stop === "cancel" ? "cancelled" : "failed",
                reason: stop === "cancel" ? "cancelled" : "deadline",
                done: 0,
            });
            await t.service.drain();
            expect(contents(t).events).toEqual([]);
            expect(runRecord(t).result).toBe("pending");
            expect(t.embeddings.bodies).toEqual([]);
        }
    });

    it("fails invalid required output with its field name and keeps the failed run without an event", async () => {
        const t = structuredHarness();
        const { request, terminal } = await beginAnalysis(t);
        const output = JSON.stringify({ ...analysis(), summary: 42 });
        request.answer(output);
        expect((await terminal).status).toMatchObject({
            state: "failed",
            error: expect.stringContaining('"summary"'),
            done: 0,
        });
        await t.service.drain();
        expect(runRecord(t)).toMatchObject({
            result: "failed",
            error: expect.stringContaining('"summary"'),
            outputTokens: output.length,
            answer: output,
            receipt: { state: "failed", reason: "invalidField" },
        });
        expect(contents(t).events).toEqual([]);
        expect(t.embeddings.bodies).toEqual([]);
    });

    it("keeps a recorded event and finishes done with warmingFailed when embeddings fail", async () => {
        const t = structuredHarness({ embeddingFail: true });
        expect(await answerAnalysis(t)).toMatchObject({
            state: "done",
            reason: "warmingFailed",
            done: 1,
            total: 1,
            error: expect.any(String),
        });
        expect(contents(t).events).toHaveLength(1);
        expect(eventRecord(t).summary).toBe("Cara promises to return.");
        expect(runRecord(t)).toMatchObject({
            result: "recorded",
            eventId: eventRecord(t).id,
            receipt: { state: "recorded" },
        });
        expect(t.embeddings.bodies).toEqual([{ input: ["Cara promises to return."] }]);
    });
});
