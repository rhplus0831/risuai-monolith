// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { NO_GENERATION_HOOKS } from "../../../../../shared/jobs.ts";
import { LLMFormat } from "../../../../../shared/llm.ts";
import { memoryChapterMark, STRUCTURED_MEMORY_LIMITS as LIMITS } from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import type { RunningJob } from "../../../jobs/generationJobs.ts";
import { memoryTokenPolicy, resolveScopeMemoryModel } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { createFixture } from "../../../tests/fixtures/memory/structured/harness.ts";
import { generateStory } from "../../../tests/fixtures/memory/structured/story.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import {
    analysis,
    beginAnalysis,
    contents,
    eventRecord,
    nextPatch,
    pageRecords,
    runRecord,
    structuredHarness,
    writerInput,
} from "../../../tests/memoryTasksHarness.ts";
import { UNHURRIED_CBS } from "../../../tests/unhurriedLimits.ts";
import type { MemoryHost } from "../host.ts";
import { makeChapters } from "./chapters.ts";
import { runMemoryCompactPreview } from "./compactPreview.ts";
import { runMemoryThreadReview } from "./threadReview.ts";

const story = generateStory({ language: "en", turns: 30, seed: 29 });

describe("structured memory fallback", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    });
    afterEach(() => vi.useRealTimers());

    function configureFallback(
        t: ReturnType<typeof structuredHarness>,
        options: {
            fallbackModel?: string;
            subFallback?: string;
            memoryFallback?: string | { none: true };
            seperateModelsForAxModels?: boolean;
            chatMemoryProfileId?: string;
        } = {},
    ) {
        const profilesKind = t.kinds.get("modelProfiles")!;
        const profilesRow = t.store.get(profilesKind, "main")!;
        const profiles = profilesRow.data as Record<string, unknown>[];
        const primary = profiles[0];
        t.store.put(
            profilesKind,
            "main",
            [
                { ...primary, customProxyRequestModel: "primary-model" },
                {
                    ...primary,
                    id: "chat-custom",
                    name: "Chat Custom",
                    customProxyRequestModel: "chat-custom-model",
                },
                {
                    ...primary,
                    id: "fb-mem",
                    name: "Fallback Memory",
                    customProxyRequestModel: options.fallbackModel ?? "fallback-model",
                },
            ],
            profilesRow.revision,
        );
        const presetsKind = t.kinds.get("modelPresets")!;
        const presetsRow = t.store.get(presetsKind, "main")!;
        const presets = presetsRow.data as Record<string, unknown>[];
        const auxFallbackSlots: Record<string, unknown> = {};
        if (options.memoryFallback !== undefined) {
            auxFallbackSlots.memory =
                typeof options.memoryFallback === "string"
                    ? { profileId: options.memoryFallback }
                    : options.memoryFallback;
        }
        t.store.put(
            presetsKind,
            "main",
            [
                {
                    ...presets[0],
                    seperateModelsForAxModels: options.seperateModelsForAxModels ?? true,
                    ...(options.subFallback ? { subFallbackSlot: { profileId: options.subFallback } } : {}),
                    auxFallbackSlots,
                },
            ],
            presetsRow.revision,
        );
        if (options.chatMemoryProfileId) {
            t.write("k1", [{ op: "meta", set: { memoryProfileId: options.chatMemoryProfileId } }]);
        }
    }

    it("falls back immediately on analysis invalidJson, invalidField, and provider HTTP failure, recording stage usage", async () => {
        const validAnalysis = JSON.stringify(
            analysis({
                title: "Recovered event",
                summary: "Fallback parsed cleanly.",
            }),
        );
        for (const mode of ["invalidJson", "invalidField", "providerFail"] as const) {
            const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn" } } });
            configureFallback(t, { memoryFallback: "fb-mem" });

            const { request: first, terminal } = await beginAnalysis(t, writerInput(t, "m3"));
            if (mode === "providerFail") first.fail("quota exceeded");
            else if (mode === "invalidJson") first.answer("not valid json at all");
            else first.answer(JSON.stringify({ event: { title: 123 } }));

            const second = await nextPatch(t, 1, terminal);
            second.answer(validAnalysis);

            const ended = await terminal;
            await t.service.drain();

            expect(ended.status, mode).toMatchObject({ state: "done", done: 1 });
            expect(
                t.provider.requests.map((req) => (req.body as { model?: string }).model),
                mode,
            ).toEqual(["primary-model", "fallback-model"]);
            expect(contents(t).events, mode).toHaveLength(1);
            expect(eventRecord(t).title, mode).toBe("Recovered event");
            const run = runRecord(t);
            expect(run.result, mode).toBe("recorded");
            expect(run.usage?.stages.find((stage) => stage.stage === "analysis")?.calls, mode).toBe(2);
            expect(run.stageModels?.analysis, mode).toBe("reverse_proxy");
        }
    });

    it("falls back on patch invalidJson and inherits memory fallback for chat.memoryProfileId overrides", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", patchBatchEvents: 1 } },
        });
        configureFallback(t, {
            subFallback: "fb-mem",
            seperateModelsForAxModels: false,
            chatMemoryProfileId: "chat-custom",
        });

        const harborPage = {
            ...memoryRecords(["p-harbor"], "Harbor").pages[0],
            type: "location" as const,
            contextMode: "always" as const,
            sections: [
                {
                    heading: "overview",
                    body: "Initial notes.",
                    locked: false,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                },
            ],
        };
        writeMemory(t.store, "c", "k1", { pages: [harborPage] });

        const firstText = t.chat("k1")!.message[0].data;
        const validAnalysis = JSON.stringify({
            ...analysis({
                title: "Reached Harbor",
                summary: "Uma arrived at the harbor.",
                participants: ["p-harbor"],
                stateChanges: [
                    {
                        pageId: "p-harbor",
                        section: "overview",
                        before: "Initial notes.",
                        after: "The harbor gate opened.",
                        quote: firstText,
                    },
                ],
            }),
            pageCandidates: [{ targetId: "p-harbor", reason: "Gate opened", confidence: 1 }],
        });
        const validPatch = JSON.stringify({
            patches: [
                {
                    pageId: "p-harbor",
                    op: "upsert",
                    heading: "overview",
                    body: "The harbor gate opened.",
                },
            ],
        });

        const { request: first, terminal } = await beginAnalysis(t, writerInput(t, "m3"));
        first.answer(validAnalysis);
        // Primary patch returns malformed JSON; fallback patch returns valid JSON.
        (await nextPatch(t, 1, terminal)).answer("{broken patch");
        (await nextPatch(t, 2, terminal)).answer(validPatch);

        const ended = await terminal;
        await t.service.drain();

        expect(ended.status).toMatchObject({ state: "done", done: 1 });
        expect(t.provider.requests.map((req) => (req.body as { model?: string }).model)).toEqual([
            "chat-custom-model",
            "chat-custom-model",
            "fallback-model",
        ]);
        const harbor = pageRecords(t).find((page) => page.id === "p-harbor");
        expect(harbor?.sections.find((s) => s.heading === "overview")?.body).toBe("The harbor gate opened.");
        const run = runRecord(t);
        expect(run.usage?.stages.find((stage) => stage.stage === "patch")?.calls).toBe(2);
    });

    it("respects explicit auxFallbackSlots.memory none opt-out even when subFallbackSlot is configured", async () => {
        const t = structuredHarness({ hypaSettings: { structured: { cadence: "everyTurn" } } });
        configureFallback(t, {
            subFallback: "fb-mem",
            memoryFallback: { none: true },
            seperateModelsForAxModels: true,
        });

        const { request: first, terminal } = await beginAnalysis(t, writerInput(t, "m3"));
        first.answer("not json");

        const ended = await terminal;
        await t.service.drain();

        expect(ended.status).toMatchObject({ state: "failed" });
        expect(t.provider.requests).toHaveLength(1);
        expect((t.provider.requests[0].body as { model?: string }).model).toBe("primary-model");
    });

    it("falls back for chapters, thread review, and compact preview on JSON failure, but not on compactionNotSmaller or browser-only fallback", async () => {
        const fixture = createFixture({ story, algorithm: "structuredMemory" });
        onTestFinished(() => fixture.dispose());
        const { store, kinds, chatRef } = fixture;
        const { chaId, chatId } = chatRef;

        const initial = fixture.jobScope();
        const profilesKind = kinds.get("modelProfiles")!;
        store.put(
            profilesKind,
            "main",
            [
                ...initial.modelProfiles,
                { ...initial.modelProfiles[0], id: "fb-aux", name: "Aux Fallback", modelId: "gpt-5.5" },
            ],
            store.get(profilesKind, "main")!.revision,
        );
        const presetsKind = kinds.get("modelPresets")!;
        const presetsRow = store.get(presetsKind, "main")!;
        const presets = presetsRow.data as Record<string, unknown>[];
        store.put(
            presetsKind,
            "main",
            [{ ...presets[0], subFallbackSlot: { profileId: "fb-aux" }, auxFallbackSlots: {} }],
            presetsRow.revision,
        );

        const messages = fixture.messages().slice(0, 26);
        const events = memoryRecords(messages.map((_, i) => `e${i}`)).events.map((entry, i) => ({
            ...entry,
            title: `Entry ${i}`,
            summary: `Summary ${i}.`,
            sources: [{ messageId: messages[i].chatId!, index: i, hash: messageSourceHash(messages[i]) }],
        }));
        const longBody = "A".repeat(LIMITS.sectionBodyChars + 80);
        writeMemory(store, chaId, chatId, {
            events,
            threads: [{ id: "t1", title: "Open quest", state: "open", who: [] }],
            pages: [
                {
                    id: "p1",
                    type: "character",
                    title: "Ada",
                    aliases: [],
                    contextMode: "auto",
                    sections: [
                        { heading: "Notes", body: longBody, locked: false, updatedAt: 1, provenance: [], sources: [] },
                    ],
                    links: [],
                    history: [],
                },
            ],
        });

        // 1) Chapters: invalid JSON on primary triggers fallback once and saves the chapter.
        const scope = fixture.jobScope();
        const { host: baseHost, tokenizer } = fixture.hostOf(scope);
        const chapterProfiles: (string | undefined)[] = [];
        const chapterHost: MemoryHost = {
            ...baseHost,
            request: vi.fn(async (_messages, options) => {
                chapterProfiles.push(options?.profileId);
                if (chapterProfiles.length === 1) {
                    return { type: "success" as const, result: "broken chapter json" };
                }
                return {
                    type: "success" as const,
                    result: JSON.stringify({ title: "Harbor Arrival", synopsis: "They docked safely." }),
                    model: "gpt-5.5",
                };
            }),
        };
        const chapterResult = await makeChapters({
            store,
            host: chapterHost,
            tokenizer,
            scope,
            chatRef,
            epoch: store.epoch(),
            trigger: "manual",
            limit: 1,
            guard: () => {},
            tokenPolicy: memoryTokenPolicy(scope, 3),
        });
        expect(chapterResult).toMatchObject({ made: 1, failed: 0 });
        expect(chapterProfiles).toEqual(["", "fb-aux"]);
        const chapterList = store.memory.chapters.list(chaId, chatId);
        expect(chapterList && chapterList !== "tooLarge" ? chapterList.chapters[0]?.title : undefined).toBe(
            "Harbor Arrival",
        );
        expect(memoryChapterMark(events[0].title, events[0].summary, events[0].storyTime.date)).toBeTruthy();
        expect(resolveScopeMemoryModel(scope).kind).toBe("resolved");

        // 2) Thread review: invalid JSON on primary triggers fallback to fb-aux.
        const reviewProfiles: (string | undefined)[] = [];
        const runInJobReview = vi.fn<GenerationRunnerDeps["llm"]["runInJob"]>(async (spec) => {
            reviewProfiles.push(spec.arg.profileId);
            if (reviewProfiles.length === 1) {
                return { type: "success", result: "not json" };
            }
            return {
                type: "success",
                result: JSON.stringify({ reviews: [{ threadId: "t1", verdict: "done", reason: "Resolved." }] }),
                model: "gpt-5.5",
            };
        });
        const reviewEmit = vi.fn<RunningJob["emit"]>();
        await runMemoryThreadReview(
            {
                id: "rev-job",
                kind: "command",
                epoch: store.epoch(),
                signal: new AbortController().signal,
                hooks: NO_GENERATION_HOOKS,
                context: {
                    characterId: chaId,
                    chatId,
                    presetId: scope.promptPreset.id,
                    modelPresetId: scope.modelPreset.id,
                    personaId: scope.effectivePersona.id,
                },
                command: { type: "memoryThreadReview", threadIds: ["t1"] },
                emit: reviewEmit,
            } as unknown as RunningJob,
            {
                store,
                kinds,
                rootDir: fixture.dir,
                llm: { runInJob: runInJobReview },
                embeddings: { forJob: () => baseHost.embeddings },
                tokens: { count: async (text: string) => text.length },
                cbsTimeLimits: UNHURRIED_CBS,
            } as unknown as GenerationRunnerDeps,
        );
        expect(reviewProfiles).toEqual([undefined, "fb-aux"]);
        expect(reviewEmit).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "done",
                result: { reviews: [{ threadId: "t1", verdict: "done", reason: "Resolved." }] },
            }),
        );

        // 3) Compact preview: invalid JSON triggers fallback, whereas compactionNotSmaller does NOT.
        const previewProfiles: (string | undefined)[] = [];
        const runInJobPreview = vi.fn<GenerationRunnerDeps["llm"]["runInJob"]>(async (spec) => {
            previewProfiles.push(spec.arg.profileId);
            if (previewProfiles.length === 1) {
                return { type: "success", result: "unreadable json" };
            }
            return { type: "success", result: JSON.stringify({ body: "Shorter body." }), model: "gpt-5.5" };
        });
        const previewEmit = vi.fn<RunningJob["emit"]>();
        await runMemoryCompactPreview(
            {
                id: "cmp-job-1",
                kind: "command",
                epoch: store.epoch(),
                signal: new AbortController().signal,
                hooks: NO_GENERATION_HOOKS,
                context: {
                    characterId: chaId,
                    chatId,
                    presetId: scope.promptPreset.id,
                    modelPresetId: scope.modelPreset.id,
                    personaId: scope.effectivePersona.id,
                },
                command: { type: "memoryCompactPreview", pageId: "p1", heading: "Notes" },
                emit: previewEmit,
            } as unknown as RunningJob,
            {
                store,
                kinds,
                rootDir: fixture.dir,
                llm: { runInJob: runInJobPreview },
                embeddings: { forJob: () => baseHost.embeddings },
                tokens: { count: async (text: string) => text.length },
                cbsTimeLimits: UNHURRIED_CBS,
            } as unknown as GenerationRunnerDeps,
        );
        expect(previewProfiles).toEqual([undefined, "fb-aux"]);
        expect(previewEmit).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "done",
                result: expect.objectContaining({ body: "Shorter body." }),
            }),
        );

        // compactionNotSmaller must NOT call fallback.
        const notSmallerProfiles: (string | undefined)[] = [];
        const runInJobNotSmaller = vi.fn<GenerationRunnerDeps["llm"]["runInJob"]>(async (spec) => {
            notSmallerProfiles.push(spec.arg.profileId);
            return { type: "success", result: JSON.stringify({ body: `${longBody} extra` }) };
        });
        const notSmallerEmit = vi.fn<RunningJob["emit"]>();
        await runMemoryCompactPreview(
            {
                id: "cmp-job-2",
                kind: "command",
                epoch: store.epoch(),
                signal: new AbortController().signal,
                hooks: NO_GENERATION_HOOKS,
                context: {
                    characterId: chaId,
                    chatId,
                    presetId: scope.promptPreset.id,
                    modelPresetId: scope.modelPreset.id,
                    personaId: scope.effectivePersona.id,
                },
                command: { type: "memoryCompactPreview", pageId: "p1", heading: "Notes" },
                emit: notSmallerEmit,
            } as unknown as RunningJob,
            {
                store,
                kinds,
                rootDir: fixture.dir,
                llm: { runInJob: runInJobNotSmaller },
                embeddings: { forJob: () => baseHost.embeddings },
                tokens: { count: async (text: string) => text.length },
                cbsTimeLimits: UNHURRIED_CBS,
            } as unknown as GenerationRunnerDeps,
        );
        expect(notSmallerProfiles).toEqual([undefined]);
        expect(notSmallerEmit).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "done",
                result: expect.objectContaining({ outcome: "notSmaller" }),
            }),
        );

        // Plugin fallback configured directly in store is skipped at runtime.
        store.put(
            profilesKind,
            "main",
            [
                ...initial.modelProfiles,
                {
                    ...initial.modelProfiles[0],
                    id: "fb-aux",
                    name: "Now Plugin",
                    modelId: "reverse_proxy",
                    customAPIFormat: LLMFormat.Plugin,
                },
            ],
            store.get(profilesKind, "main")!.revision,
        );
        const pluginScope = fixture.jobScope();
        const pluginSkipProfiles: (string | undefined)[] = [];
        const runInJobPluginSkip = vi.fn<GenerationRunnerDeps["llm"]["runInJob"]>(async (spec) => {
            pluginSkipProfiles.push(spec.arg.profileId);
            return { type: "success", result: "broken json" };
        });
        await expect(
            runMemoryThreadReview(
                {
                    id: "rev-job-plugin-skip",
                    kind: "command",
                    epoch: store.epoch(),
                    signal: new AbortController().signal,
                    hooks: NO_GENERATION_HOOKS,
                    context: {
                        characterId: chaId,
                        chatId,
                        presetId: pluginScope.promptPreset.id,
                        modelPresetId: pluginScope.modelPreset.id,
                        personaId: pluginScope.effectivePersona.id,
                    },
                    command: { type: "memoryThreadReview", threadIds: ["t1"] },
                    emit: vi.fn(),
                } as unknown as RunningJob,
                {
                    store,
                    kinds,
                    rootDir: fixture.dir,
                    llm: { runInJob: runInJobPluginSkip },
                    embeddings: { forJob: () => baseHost.embeddings },
                    tokens: { count: async (text: string) => text.length },
                    cbsTimeLimits: UNHURRIED_CBS,
                } as unknown as GenerationRunnerDeps,
            ),
        ).rejects.toThrow("The thread review answer needs a reviews list");
        expect(pluginSkipProfiles).toEqual([undefined]);
    });
});
