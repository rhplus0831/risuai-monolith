// @vitest-environment node
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { LLMFormat } from "../../../../../shared/llm.ts";
import { NO_GENERATION_HOOKS } from "../../../../../shared/jobs.ts";
import { STRUCTURED_MEMORY_LIMITS as LIMITS, type MemoryThreadState } from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash, type MemoryChanges } from "../../../data/memoryStore.ts";
import { ResourceConflictError } from "../../../data/resourceStore.ts";
import type { RunningJob } from "../../../jobs/generationJobs.ts";
import { resolveScopeMemoryModel } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { createFixture } from "../../../tests/fixtures/memory/structured/harness.ts";
import { generateStory } from "../../../tests/fixtures/memory/structured/story.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import { UNHURRIED_CBS } from "../../../tests/unhurriedLimits.ts";
import { runMemoryThreadReview } from "./threadReview.ts";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

const story = generateStory({ language: "en", turns: 20, seed: 17 });
const thread = (id: string, state: MemoryThreadState) => ({ id, title: id, state, who: [] });

function reviewChat(reviewProfile = "", remote = false) {
    const fixture = createFixture({ story, algorithm: "structuredMemory" });
    onTestFinished(() => fixture.dispose());
    const {
        store,
        kinds,
        chatRef: { chaId, chatId },
    } = fixture;
    store.applyChanges({
        chats: [
            {
                characterId: chaId,
                chatId,
                baseRevision: store.chatRevision(chaId, chatId),
                ops: [{ op: "meta", set: { structuredMemoryLanguage: "Italian" } }],
            },
        ],
    });
    const initial = fixture.jobScope();
    if (reviewProfile || remote) {
        const kind = kinds.get("hypaV3Presets")!;
        store.put(
            kind,
            "main",
            {
                selectedId: initial.db.hypaV3PresetId,
                items: initial.db.hypaV3Presets.map((preset) => ({
                    ...preset,
                    settings: {
                        ...preset.settings,
                        structured: {
                            ...preset.settings.structured,
                            stageProfiles: {
                                patch: "plugin",
                                compact: "plugin",
                                chapter: "plugin",
                                review: reviewProfile,
                            },
                        },
                    },
                })),
            },
            store.get(kind, "main")!.revision,
        );
        const profiles = kinds.get("modelProfiles")!;
        store.put(
            profiles,
            "main",
            [
                ...initial.modelProfiles.map((profile, i) =>
                    remote && i === 0 ? { ...profile, modelId: "dynamic_google_gemini-test" } : profile,
                ),
                { ...initial.modelProfiles[0], id: "review", name: "Review" },
                {
                    ...initial.modelProfiles[0],
                    id: "plugin",
                    name: "Plugin",
                    customAPIFormat: LLMFormat.Plugin,
                    currentPluginProvider: "prov",
                },
            ],
            store.get(profiles, "main")!.revision,
        );
    }
    if (remote) {
        const providers = kinds.get("providers")!;
        const stored = store.get(providers, "main")!;
        store.put(providers, "main", { ...(stored.data as object), googleClaudeTokenizing: true }, stored.revision);
    }
    const scope = fixture.jobScope();
    const { host } = fixture.hostOf(scope);
    const request = vi
        .fn<GenerationRunnerDeps["llm"]["runInJob"]>()
        .mockResolvedValue({ type: "success", result: '{"reviews":[]}' });
    if (reviewProfile === "deleted")
        request.mockImplementation((spec) => host.request(spec.arg.formated, { profileId: spec.arg.profileId }));
    const emit = vi.fn<RunningJob["emit"]>();
    const count = vi.fn(async (text: string) => text.length);
    const deps = {
        store,
        kinds,
        rootDir: fixture.dir,
        llm: { runInJob: request },
        embeddings: { forJob: () => host.embeddings },
        tokens: { count },
        cbsTimeLimits: UNHURRIED_CBS,
    } as unknown as GenerationRunnerDeps;
    const review = (threadIds: string[]) =>
        runMemoryThreadReview(
            {
                id: "review",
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
                    input: "",
                    chatRevision: scope.chatRevision,
                },
                command: { type: "memoryThreadReview", threadIds },
                emit: (event) => emit(event),
            } as RunningJob,
            deps,
        );
    return {
        review,
        request,
        emit,
        store,
        count,
        model: resolveScopeMemoryModel(scope, reviewProfile || undefined),
        contents: () => store.memory.readContents(chaId, chatId)!,
        runs: () =>
            store.memory
                .readContents(chaId, chatId)!
                .runs.map(({ id }) => store.memory.readRecord(chaId, chatId, "runs", id)!.data),
        messages: fixture.messages(),
        write: (changes: MemoryChanges) => writeMemory(store, chaId, chatId, changes),
    };
}

it.each(["named", "deleted", "plugin"])("uses the %s review connection without falling back", async (connection) => {
    const profile = connection === "named" ? "review" : connection;
    const t = reviewChat(profile);
    t.write({ threads: [thread("gate", "open")] });
    const { revision } = t.contents();
    if (profile === "review") {
        await t.review(["gate"]);
        expect(t.request).toHaveBeenCalledTimes(1);
        expect(t.request.mock.calls[0][0].arg.profileId).toBe("review");
        expect(t.emit).toHaveBeenCalledWith(expect.objectContaining({ type: "done", result: { reviews: [] } }));
    } else {
        await expect(t.review(["gate"])).rejects.toThrow(
            profile === "plugin" ? "plugin model" : "the connection it names no longer exists",
        );
        expect(t.request).toHaveBeenCalledTimes(profile === "plugin" ? 0 : 1);
        expect(t.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "done" }));
    }
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject(
        profile === "plugin"
            ? []
            : [
                  {
                      kind: "threadReview",
                      trigger: "manual",
                      result: profile === "review" ? "recorded" : "failed",
                  },
              ],
    );
});

it("asks once about the unresolved threads with bounded titles and the last twenty placed events in story order", async () => {
    const t = reviewChat();
    const pages = memoryRecords(Array.from({ length: LIMITS.pageRefsPerItem + 1 }, (_, i) => "p" + i)).pages;
    pages.forEach((page, i) => {
        page.title = i ? "Person " + i : "P".repeat(LIMITS.labelChars) + " excess";
    });
    const events = memoryRecords(Array.from({ length: 22 }, (_, i) => "e" + i)).events.map((event, i) => ({
        ...event,
        title: "Arrival " + i,
        summary: "Detail " + i,
        sources: [{ messageId: t.messages[i].chatId!, index: i, hash: messageSourceHash(t.messages[i]) }],
    }));
    const early = events[3];
    early.title = "E".repeat(LIMITS.eventTitleChars) + " excess";
    early.summary = "S".repeat(LIMITS.eventSummaryChars) + " excess";
    early.storyTime = { text: "At dawn", date: { year: 2026, month: 4, day: 3 } };
    const missing = { ...early.sources[0], messageId: "removed" };
    // The replacement was written last. Its first listed source is gone, its second is late in the chat.
    early.sources = [missing, ...events[21].sources, ...early.sources];
    t.write({
        pages,
        threads: [
            {
                ...thread("gate", "open"),
                title: "T".repeat(LIMITS.threadTitleChars) + " excess",
                who: pages.map((p) => p.id),
                openedBy: early.id,
            },
            { ...thread("ferry", "progress"), openedBy: "e0" },
            thread("crew", "partial"),
            thread("paused", "paused"),
            thread("done", "done"),
            thread("cancelled", "cancelled"),
        ],
        events: [
            ...events.filter((e) => e !== early),
            { ...early, id: "old", title: "Withdrawn arrival", status: "retracted" },
            { ...early, id: "unplaced", title: "Removed arrival", sources: [missing] },
        ],
    });
    t.write({ events: [early] });
    const { revision } = t.contents();
    await t.review(["gate", "unknown", "paused", "done", "cancelled", "ferry", "crew"]);
    expect(t.request).toHaveBeenCalledTimes(1);
    const [{ mode, arg }] = t.request.mock.calls[0];
    expect(mode).toBe("memory");
    expect(arg.formated.map((m) => m.content).join("\n")).toMatch(/reason[^.\n]*Italian/i);
    const rows = arg.formated
        .filter((m) => m.role === "user")
        .flatMap((m) =>
            m.content
                .split("\n")
                .filter((line) => line.trimStart().startsWith("{"))
                .map((line) => JSON.parse(line)),
        );
    const threadRows = rows.filter((row) => "id" in row);
    expect(threadRows).toHaveLength(3);
    const byId = Object.fromEntries(threadRows.map((row) => [row.id, row]));
    expect(byId).toMatchObject({
        gate: {
            id: "gate",
            title: "T".repeat(LIMITS.threadTitleChars),
            state: "open",
            who: ["P".repeat(LIMITS.labelChars), ...pages.slice(1, LIMITS.pageRefsPerItem).map((p) => p.title)],
        },
        ferry: thread("ferry", "progress"),
        crew: thread("crew", "partial"),
    });
    expect(Object.values(byId.gate)).toContain("E".repeat(LIMITS.eventTitleChars));
    expect(Object.values(byId.ferry)).toContain("Arrival 0");
    expect(rows.filter((row) => "summary" in row)).toEqual(
        Array.from({ length: 20 }, (_, offset) => {
            const i = offset + 2;
            return i === 3
                ? {
                      date: "2026-04-03",
                      title: "E".repeat(LIMITS.eventTitleChars),
                      summary: "S".repeat(LIMITS.eventSummaryChars),
                  }
                : { date: null, title: "Arrival " + i, summary: "Detail " + i };
        }),
    );
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject([{ kind: "threadReview", result: "recorded", subject: { threads: 3 } }]);
});

it("keeps a sent thread's first verdict only if valid and cuts its reason to 200 UTF-16 units", async () => {
    const t = reviewChat();
    const ids = ["gate", "ferry", "crew", "map", "key"];
    t.write({ threads: [...ids, "unsent"].map((id) => thread(id, "open")) });
    const kept = [
        { threadId: "gate", verdict: "done", reason: "🌊".repeat(100) },
        { threadId: "ferry", verdict: "cancelled", reason: "The river dried up." },
        { threadId: "crew", verdict: "keep", reason: "Still at sea." },
    ];
    const reviews = [
        { ...kept[0], threadId: "unsent" },
        { ...kept[0], reason: kept[0].reason + " extra" },
        { ...kept[0], verdict: "keep" },
        { ...kept[0], threadId: "map", verdict: "maybe" },
        { ...kept[0], threadId: "map" },
        { ...kept[0], threadId: "key", reason: 5 },
        ...kept.slice(1),
    ];
    t.request.mockResolvedValueOnce({
        type: "success",
        result: "Answer:\n```json\n" + JSON.stringify({ reviews }) + "\n```",
    });
    const { revision } = t.contents();
    await t.review(ids);
    expect(t.emit).toHaveBeenCalledWith(expect.objectContaining({ type: "done", result: { reviews: kept } }));
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject([
        {
            kind: "threadReview",
            result: "recorded",
            subject: { threads: 5, verdicts: { done: 1, cancelled: 1, keep: 1 } },
        },
    ]);
});

it("finishes with an empty review without contacting the model when no requested thread is unresolved", async () => {
    const t = reviewChat();
    t.write({
        threads: [
            thread("paused", "paused"),
            thread("done", "done"),
            thread("cancelled", "cancelled"),
            thread("unsent", "open"),
        ],
    });
    const writes = t.store.writeCount();
    await t.review(["missing", "paused", "done", "cancelled"]);
    expect(t.request).not.toHaveBeenCalled();
    expect(t.emit).toHaveBeenCalledWith(expect.objectContaining({ type: "done", result: { reviews: [] } }));
    expect(t.store.writeCount()).toBe(writes);
    expect(t.runs()).toEqual([]);
});

it("fails a review when the extracted object has no reviews list", async () => {
    const t = reviewChat();
    t.write({ threads: [thread("gate", "open")] });
    const { revision } = t.contents();
    for (const answer of [{}, { reviews: {} }]) {
        t.request.mockResolvedValueOnce({ type: "success", result: JSON.stringify(answer) });
        await expect(t.review(["gate"])).rejects.toThrow();
    }
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(t.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "done" }));
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject(
        Array.from({ length: 2 }, () => ({
            kind: "threadReview",
            result: "failed",
            error: "The thread review answer needs a reviews list",
            usage: {
                stages: [{ stage: "threadReview", calls: 1, status: "failed", outputTokens: expect.any(Number) }],
            },
        })),
    );
});

it("names the setting to raise when a token limit cut the review off, and takes a complete one whatever its end", async () => {
    const t = reviewChat();
    t.write({ threads: [thread("gate", "open")] });
    const reviews = [{ threadId: "gate", verdict: "keep", reason: "Still closed." }];
    const answer = JSON.stringify({ reviews });
    const error =
        'The model\'s answer was cut off at the output limit, so it was not used. Raise "Max Response Size" in the prompt preset.';
    t.request.mockResolvedValueOnce({ type: "success", result: answer.slice(0, -4), endReason: "length" });
    await expect(t.review(["gate"])).rejects.toThrow(error);
    expect(t.runs()).toMatchObject([{ kind: "threadReview", result: "failed", error }]);

    t.request.mockResolvedValueOnce({ type: "success", result: answer, endReason: "length" });
    await t.review(["gate"]);
    expect(t.emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "done", result: { reviews } }));
});

it.each([false, true])("records review timing and token usage with remote counting %s", async (remote) => {
    const t = reviewChat("review", remote);
    const event = memoryRecords(["arrival"]).events[0];
    t.write({
        threads: [thread("gate", "open")],
        events: [
            {
                ...event,
                sources: [{ messageId: t.messages[0].chatId!, index: 0, hash: messageSourceHash(t.messages[0]) }],
            },
        ],
    });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const startedAt = Date.now();
    const answer = '{"reviews":[]}';
    t.request.mockImplementationOnce(async () => {
        vi.setSystemTime(startedAt + 27);
        return { type: "success", result: answer };
    });
    await t.review(["gate"]);

    const [system, user] = t.request.mock.calls[0][0].arg.formated.map(({ content }) => content);
    expect(t.count.mock.calls.map(([text]) => text)).toEqual(
        remote
            ? [system, user, answer]
            : [system, user, expect.stringContaining("gate"), expect.stringContaining(event.title), answer],
    );
    if (t.model.kind !== "resolved") throw new Error("Expected a review model");
    const {
        aiModel: model,
        modelInfo: { name: modelName },
    } = t.model;
    const [run] = t.runs();
    expect(run).toMatchObject({
        kind: "threadReview",
        result: "recorded",
        startedAt,
        durationMs: 27,
        model,
        modelName,
        window: [],
        subject: { kind: "threadReview", threads: 1, verdicts: { done: 0, cancelled: 0, keep: 0 } },
        usage: {
            stages: [
                {
                    stage: "threadReview",
                    calls: 1,
                    status: "ok",
                    durationMs: 27,
                    model,
                    modelName,
                    outputTokens: answer.length,
                    inputBreakdown: {
                        system: expect.any(Number),
                        threads: expect.any(Number),
                        events: expect.any(Number),
                        ...(remote ? { estimated: true } : {}),
                    },
                },
            ],
        },
    });
    const { system: rules, threads, events } = run.usage!.stages[0].inputBreakdown!;
    expect(rules! + threads! + events!).toBe(run.inputTokens);
});

it("logs a thrown host error and preserves a later review when its append conflicts", async () => {
    const t = reviewChat();
    t.write({ threads: [thread("gate", "open")] });
    const { revision } = t.contents();
    t.request.mockImplementationOnce(async (spec) => {
        spec.endJob("Host stopped");
        return { type: "success", result: '{"reviews":[]}' };
    });
    await expect(t.review(["gate"])).rejects.toThrow("Host stopped");
    expect(t.runs()).toMatchObject([{ kind: "threadReview", result: "failed", error: "Host stopped" }]);

    const append = vi.spyOn(t.store.memory, "appendRun").mockImplementationOnce(() => {
        throw new ResourceConflictError(null);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const reviews = [{ threadId: "gate", verdict: "keep", reason: "Still open" }];
    t.request.mockResolvedValueOnce({ type: "success", result: JSON.stringify({ reviews }) });
    await t.review(["gate"]);
    expect(t.emit).toHaveBeenCalledWith(expect.objectContaining({ type: "done", result: { reviews } }));
    expect(append).toHaveBeenCalledTimes(1);
    expect(t.runs()).toHaveLength(1);
    expect(t.contents().revision).toBe(revision);
});
