// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { JobRequestSpec } from "../../../llm/requests.ts";
import { NO_GENERATION_HOOKS } from "../../../../../shared/jobs.ts";
import { LLMFormat, LLMTokenizer } from "../../../../../shared/llm.ts";
import type { RunningJob } from "../../../jobs/generationJobs.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { UNHURRIED_CBS } from "../../../tests/unhurriedLimits.ts";
import type { ChatOp } from "../../../../../shared/chats.ts";
import { memoryChapterMark, type MemoryChapter } from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash, type MemoryEventWrite } from "../../../data/memoryStore.ts";
import { ResourceConflictError, ResourceValidationError } from "../../../data/resourceStore.ts";
import { memoryTokenPolicy, resolveScopeMemoryModel } from "../../../jobs/jobScope.ts";
import { createFixture } from "../../../tests/fixtures/memory/structured/harness.ts";
import { generateStory } from "../../../tests/fixtures/memory/structured/story.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import type { MemoryHost } from "../host.ts";
import { MemoryHostFailure } from "../memoryTaskHost.ts";
import { makeChapters, remakeChapter, runMemoryChapters } from "./chapters.ts";

const story = generateStory({ language: "en", turns: 30, seed: 17 });
const text = { title: "At the harbor", synopsis: "The crew reached the harbor." };
const reply = { type: "success" as const, result: JSON.stringify(text) };
const members = (events: MemoryEventWrite[]) =>
    events.map(({ id, title, summary, storyTime }) => ({
        id,
        mark: memoryChapterMark(title, summary, storyTime.date),
    }));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => vi.useRealTimers());

function timeline(count: number, chapterProfile = "") {
    const fixture = createFixture({ story, algorithm: "structuredMemory" });
    onTestFinished(() => fixture.dispose());
    const { store, chatRef } = fixture;
    const { chaId, chatId } = chatRef;
    const messages = fixture.messages().slice(0, count);
    const events = memoryRecords(messages.map((_, i) => `e${i}`)).events.map((event, i) => ({
        ...event,
        title: `Entry [${i}]`,
        summary: `Story detail ${i}.`,
        sources: [{ messageId: messages[i].chatId!, index: i, hash: messageSourceHash(messages[i]) }],
    }));
    const write = (...changed: MemoryEventWrite[]) => writeMemory(store, chaId, chatId, { events: changed });
    write(...events);
    const changeChat = (...ops: ChatOp[]) =>
        store.applyChanges({
            chats: [{ characterId: chaId, chatId, baseRevision: store.chatRevision(chaId, chatId), ops }],
        });

    const initial = fixture.jobScope();
    if (chapterProfile) {
        const kind = fixture.kinds.get("hypaV3Presets")!;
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
                                chapter: chapterProfile,
                                review: "plugin",
                            },
                        },
                    },
                })),
            },
            store.get(kind, "main")!.revision,
        );
        const profiles = fixture.kinds.get("modelProfiles")!;
        store.put(
            profiles,
            "main",
            [
                ...initial.modelProfiles,
                { ...initial.modelProfiles[0], id: "chapter", name: "Chapter" },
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
    const scope = fixture.jobScope();
    const { host } = fixture.hostOf(scope);
    const tokenize = vi.spyOn(host, "tokenize").mockImplementation(async (text) => text.length);
    const tokenizer = { tokenizeChat: vi.fn(async ({ content }: { content: string }) => content.length + 4) };
    const tokenPolicy = memoryTokenPolicy(scope, 0);
    const request = vi.spyOn(host, "request").mockResolvedValue(reply);
    const controller = new AbortController();
    const epoch = store.epoch();
    const generation = store.chatSourceGeneration(chaId, chatId);
    const guard = () => {
        controller.signal.throwIfAborted();
        store.assertEpoch(epoch);
        if (store.chatSourceGeneration(chaId, chatId) !== generation) throw new Error("Chat was replaced");
    };
    const arg = { store, chatRef, scope, host, tokenizer, tokenPolicy, trigger: "manual" as const, epoch, guard };
    const contents = () => store.memory.readContents(chaId, chatId)!;
    const runs = () => contents().runs.map(({ id }) => store.memory.readRecord(chaId, chatId, "runs", id)!.data);
    const emit = vi.fn<RunningJob["emit"]>();
    const chapters = () => {
        const list = store.memory.chapters.list(chaId, chatId);
        if (!list || list === "tooLarge") throw new Error("Expected the fixture chat's chapters");
        return list.chapters;
    };
    const add = (id: string, ...events: MemoryEventWrite[]) => {
        const old: MemoryChapter = {
            id,
            title: "Previous chapter",
            synopsis: "Previous synopsis.",
            events: members(events),
        };
        store.memory.chapters.add(chaId, chatId, epoch, old);
        return old;
    };
    const sent = () =>
        request.mock.calls.map(([prompt]) =>
            prompt.flatMap(({ content }) =>
                Array.from(content.matchAll(/Entry \[(\d+)\]/g), (match) => `e${match[1]}`),
            ),
        );
    return {
        command: (command: { type: "memoryChapters"; limit: number } | { type: "memoryChapters"; remake: string }) =>
            runMemoryChapters(
                {
                    id: "chapters",
                    kind: "command",
                    epoch,
                    signal: controller.signal,
                    hooks: NO_GENERATION_HOOKS,
                    context: {
                        characterId: chaId,
                        chatId,
                        presetId: scope.promptPreset.id,
                        modelPresetId: scope.modelPreset.id,
                        personaId: scope.effectivePersona.id,
                        mode: "manual",
                        input: "",
                        chatRevision: scope.chatRevision,
                    },
                    command,
                    emit: (event) => emit(event),
                } as RunningJob,
                {
                    store,
                    kinds: fixture.kinds,
                    rootDir: fixture.dir,
                    cbsTimeLimits: UNHURRIED_CBS,
                    llm: {
                        runInJob: (spec: JobRequestSpec) =>
                            host.request(spec.arg.formated, { profileId: spec.arg.profileId }),
                    },
                    embeddings: { forJob: () => host.embeddings },
                    tokens: { count: async (text: string) => text.length },
                } as unknown as GenerationRunnerDeps,
            ),
        host,
        dir: fixture.dir,
        events,
        messages,
        write,
        changeChat,
        chapters,
        add,
        store,
        request,
        contents,
        runs,
        emit,
        tokenize,
        tokenizer,
        tokenPolicy,
        model: resolveScopeMemoryModel(scope, chapterProfile || undefined),
        controller,
        sent,
        make: (limit: number) => makeChapters({ ...arg, limit }),
        remake: (chapterId: string) => remakeChapter({ ...arg, chapterId }),
    };
}

it.each(["named", "deleted", "plugin"])(
    "uses the %s chapter connection for the command and remake",
    async (connection) => {
        const profile = connection === "named" ? "chapter" : connection;
        const t = timeline(20, profile);
        if (profile === "plugin") {
            await expect(t.command({ type: "memoryChapters", limit: 1 })).rejects.toThrow("plugin model");
            expect(t.request).not.toHaveBeenCalled();
            expect(t.chapters()).toEqual([]);
            expect(t.runs()).toEqual([]);
            return;
        }
        if (profile === "deleted") t.request.mockRestore();
        const request = profile === "deleted" ? vi.spyOn(t.host, "request") : t.request;
        await t.command({ type: "memoryChapters", limit: 1 });
        if (profile === "deleted") {
            expect(t.chapters()).toEqual([]);
            const old = t.add("old", ...t.events.slice(0, 10));
            await t.command({ type: "memoryChapters", remake: old.id });
            expect(t.chapters()).toEqual([old]);
            expect(request).toHaveBeenCalledTimes(2);
            for (const result of request.mock.results)
                await expect(result.value).resolves.toMatchObject({
                    type: "fail",
                    result: "Cannot send the request: the connection it names no longer exists.",
                });
        } else {
            const [first] = t.chapters();
            expect(first).toMatchObject(text);
            await t.command({ type: "memoryChapters", remake: first.id });
            expect(t.chapters()).toHaveLength(1);
            expect(t.chapters()[0].id).not.toBe(first.id);
            expect(t.request.mock.calls.map(([, options]) => options)).toEqual([
                { profileId: "chapter" },
                { profileId: "chapter" },
            ]);
        }
        const result = profile === "deleted" ? "failed" : "recorded";
        expect(t.runs()).toMatchObject([
            { kind: "chapter", result, subject: { events: 10 } },
            { kind: "chapter", result, subject: { events: 10, remake: true } },
        ]);
    },
);

it("re-reads the oldest unit after each add, stores the marks sent and leaves the rest at the limit", async () => {
    const t = timeline(50);
    // Forty old events on one day initially divide into four tens. After the first ten,
    // two undated events precede the next explicit date. Its 28 events divide 10/9/9,
    // so the next whole unit contains twelve. The newest ten never enter a request.
    for (const i of [0, 12]) {
        t.events[i].storyTime = { text: "Festival day", date: { year: 2026, month: 4, day: 3 } };
        t.write(t.events[i]);
    }
    expect(await t.make(2)).toEqual({ made: 2, failed: 0, left: 1 });
    const units = [t.events.slice(0, 10), t.events.slice(10, 22)];
    expect(t.sent()).toEqual(units.map((events) => events.map(({ id }) => id)));
    expect(t.chapters()).toEqual(units.map((events) => ({ id: expect.any(String), ...text, events: members(events) })));
    expect(t.runs()).toMatchObject(
        units.map((unit) => ({
            kind: "chapter",
            result: "recorded",
            subject: { title: text.title, events: unit.length },
        })),
    );
});

it("skips a unit claimed by a malformed chapter without requesting a synopsis or changing the row", async () => {
    const t = timeline(20);
    const old = t.add("old", t.events[0]);
    const data = JSON.stringify({ ...old, synopsis: null }, null, 2);
    const db = new DatabaseSync(path.join(t.dir, "resources.sqlite"));
    try {
        db.prepare("UPDATE memory_chapters SET data = ? WHERE id = ?").run(data, old.id);

        const result = await t.make(1);

        expect(t.request).not.toHaveBeenCalled();
        expect(result).toEqual({ made: 0, failed: 0, left: 0 });
        expect(t.chapters()).toEqual([]);
        expect(db.prepare("SELECT data FROM memory_chapters WHERE id = ?").get(old.id)).toEqual({ data });
    } finally {
        db.close();
    }
});

it("counts each unusable reply once and leaves its unit unwritten", async () => {
    const t = timeline(60);
    const responses: Awaited<ReturnType<MemoryHost["request"]>>[] = [
        { type: "success", result: "  \n " },
        { type: "success", result: "Here is a story without JSON." },
        { type: "success", result: JSON.stringify({ ...text, synopsis: " " }) },
        { type: "fail", result: JSON.stringify(text) },
        { type: "multiline", result: [["char", JSON.stringify(text)]] },
    ];
    for (const response of responses) t.request.mockResolvedValueOnce(response);
    const { revision } = t.contents();
    expect(await t.make(20)).toEqual({ made: 0, failed: 5, left: 5 });
    expect(t.sent()).toEqual(responses.map((_, i) => t.events.slice(i * 10, i * 10 + 10).map(({ id }) => id)));
    expect(t.chapters()).toEqual([]);
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject(
        responses.map(() => ({
            kind: "chapter",
            result: "failed",
            error: expect.any(String),
            usage: { stages: [{ calls: 1, status: "failed" }] },
        })),
    );
});

it.each(["local", "googleCloud"])("records chapter usage with the %s tokenizer", async (kind) => {
    const t = timeline(20, "chapter");
    const startedAt = Date.now();
    const { revision } = t.contents();
    if (kind === "googleCloud") {
        Object.assign(t.tokenPolicy.tokenizer, {
            aiModel: "gemini-test",
            googleClaudeTokenizing: true,
            model: { tokenizer: LLMTokenizer.GoogleCloud },
        });
    }
    t.request.mockImplementationOnce(async () => {
        vi.setSystemTime(startedAt + 17);
        return reply;
    });

    expect(await t.make(1)).toMatchObject({ made: 1 });
    expect(t.contents().revision).toBe(revision);
    const [messages] = t.request.mock.calls[0];
    expect(t.tokenizer.tokenizeChat.mock.calls.map(([message]) => message)).toEqual(messages);
    const inputTokens = messages.reduce((total, { content }) => total + content.length + 4, 0);
    const calls = t.tokenize.mock.calls.map(([text]) => text);
    const events = kind === "local" ? calls[0].length : expect.any(Number);
    expect(calls).toEqual(kind === "local" ? [expect.stringContaining("Entry [0]"), reply.result] : [reply.result]);
    if (t.model.kind !== "resolved") throw new Error("Expected a chapter model");
    const model = t.model.aiModel;
    const modelName = t.model.modelInfo.name;
    expect(t.runs()).toMatchObject([
        {
            kind: "chapter",
            trigger: "manual",
            result: "recorded",
            window: [],
            subject: { kind: "chapter", title: text.title, events: 10 },
            model,
            modelName,
            startedAt,
            durationMs: 17,
            inputTokens,
            outputTokens: reply.result.length,
            usage: {
                stages: [
                    {
                        stage: "chapter",
                        calls: 1,
                        status: "ok",
                        durationMs: 17,
                        model,
                        modelName,
                        inputTokens,
                        outputTokens: reply.result.length,
                        inputBreakdown: {
                            system: expect.any(Number),
                            events,
                            ...(kind === "googleCloud" ? { estimated: true } : {}),
                        },
                    },
                ],
            },
        },
    ]);
    const [run] = t.runs();
    const breakdown = run.usage!.stages[0].inputBreakdown!;
    expect(breakdown.system! + breakdown.events!).toBe(inputTokens);
    expect(run).not.toHaveProperty("input");
});

it("records a redacted validation error when the chapter cannot be saved", async () => {
    const t = timeline(20);
    const { revision } = t.contents();
    vi.spyOn(t.host, "redact").mockImplementation((text) => text.replace("private", "[redacted]"));
    vi.spyOn(t.store.memory.chapters, "add").mockImplementationOnce(() => {
        throw new ResourceValidationError("Invalid private record");
    });

    expect(await t.make(1)).toMatchObject({ made: 0, failed: 1 });
    expect(t.chapters()).toEqual([]);
    expect(t.contents().revision).toBe(revision);
    expect(t.runs()).toMatchObject([{ kind: "chapter", result: "failed", error: "Invalid [redacted] record" }]);
});

it.each(["make", "remake", "command make", "command remake"] as const)(
    "%s preserves the chapter and reports a redacted usage-log append failure",
    async (operation) => {
        const t = timeline(20);
        if (operation.includes("remake")) t.add("old", ...t.events.slice(0, 10));
        vi.spyOn(t.host, "redact").mockImplementation((text) => text.replace("private", "[redacted]"));
        const append = vi.spyOn(t.store.memory, "appendRun").mockImplementationOnce(() => {
            throw new ResourceValidationError("Invalid private log");
        });
        onTestFinished(() => append.mockRestore());
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());
        const expected = { usageLogFailures: 1, warning: expect.stringContaining("Memory log is incomplete") };
        if (operation.startsWith("command")) {
            await t.command(
                operation === "command make"
                    ? { type: "memoryChapters", limit: 1 }
                    : { type: "memoryChapters", remake: "old" },
            );
            expect(t.emit).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    type: "done",
                    result: {
                        kind: "memoryChapters",
                        ...expected,
                        ...(operation === "command make" ? { made: 1, failed: 0, left: 0 } : { remade: "replaced" }),
                    },
                }),
            );
        } else {
            expect(await (operation === "make" ? t.make(1) : t.remake("old"))).toMatchObject({
                ...expected,
                ...(operation === "make" ? { made: 1, failed: 0 } : { remade: "replaced" }),
            });
        }
        expect(append).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledExactlyOnceWith("Could not append chapter run", {
            chaId: "c",
            chatId: "k",
            error: operation.startsWith("command") ? "Invalid private log" : "Invalid [redacted] log",
        });
        expect(t.chapters()).toMatchObject([text]);
        expect(t.runs()).toEqual([]);
    },
);

it.each(["a member is edited", "a member is retracted", "a newest-ten event is retracted"] as const)(
    "discards a chapter answer when %s during the request",
    async (change) => {
        const t = timeline(20);
        t.request.mockImplementationOnce(async () => {
            const event = t.events[change === "a newest-ten event is retracted" ? 19 : 0];
            t.write(
                change === "a member is edited"
                    ? { ...event, summary: "A different ending." }
                    : { ...event, status: "retracted" },
            );
            return reply;
        });
        expect(await t.make(1)).toEqual({ made: 0, failed: 1, left: change === "a member is edited" ? 1 : 0 });
        expect(t.sent()).toEqual([t.events.slice(0, 10).map(({ id }) => id)]);
        expect(t.chapters()).toEqual([]);
        expect(t.runs()).toMatchObject([
            { kind: "chapter", result: "failed", error: expect.stringContaining("events changed") },
        ]);
    },
);

it.each(["make", "remake"] as const)(
    "refuses a %s answer after a whole-chat replacement with identical messages",
    async (operation) => {
        const t = timeline(20);
        const before = operation === "remake" ? [t.add("old", t.events[0])] : [];
        t.request.mockImplementationOnce(async () => {
            t.changeChat({ op: "replace", chat: t.store.readChatSource("c", "k").data! });
            return reply;
        });
        await expect(operation === "make" ? t.make(1) : t.remake("old")).rejects.toThrow("Chat was replaced");
        expect(t.request).toHaveBeenCalledTimes(1);
        expect(t.chapters()).toEqual(before);
        expect(t.runs()).toMatchObject([{ kind: "chapter", result: "failed", error: "Chat was replaced" }]);
    },
);

it("retains stale and orphaned chapters and preserves earlier work when the host throws", async () => {
    const t = timeline(33);
    const [unplaced, retracted, gone] = t.events.slice(30);
    const kept = t.add("kept", unplaced, retracted);
    const orphan = t.add("orphan", gone);
    t.changeChat({ op: "remove", ids: [unplaced.sources[0].messageId] });
    t.write({ ...retracted, status: "retracted" }, { ...gone, status: "retracted" });

    let atFirstRequest: string[] = [];
    t.request
        .mockImplementationOnce(async () => {
            atFirstRequest = t.chapters().map(({ id }) => id);
            return reply;
        })
        .mockRejectedValueOnce(new MemoryHostFailure("Host stopped"));
    await expect(t.make(3)).rejects.toThrow("Host stopped");
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(atFirstRequest).toEqual([kept.id, orphan.id]);
    expect(t.chapters()).toEqual([
        kept,
        orphan,
        { ...text, id: expect.any(String), events: members(t.events.slice(0, 10)) },
    ]);
    expect(t.runs()).toMatchObject([{ result: "recorded" }, { result: "failed", error: "Host stopped" }]);
});

it("stops before writing an answer received after cancellation", async () => {
    const t = timeline(30);
    t.request.mockImplementationOnce(async () => {
        t.controller.abort(new Error("Cancelled in request"));
        return reply;
    });
    await expect(t.make(2)).rejects.toThrow("Cancelled in request");
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.chapters()).toEqual([]);
});

it.each([1, 2])("reports the saved chapter when the chat changes after a commit (limit %s)", async (limit) => {
    const t = timeline(30);
    const add = t.store.memory.chapters.add.bind(t.store.memory.chapters);
    vi.spyOn(t.store.memory.chapters, "add").mockImplementationOnce((...args) => {
        add(...args);
        t.changeChat({
            op: "replace",
            chat: { ...t.store.readChatSource("c", "k").data!, note: "Replaced after add" },
        });
    });
    await t.command({ type: "memoryChapters", limit });
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.chapters()).toEqual([{ ...text, id: expect.any(String), events: members(t.events.slice(0, 10)) }]);
    expect(t.emit).toHaveBeenLastCalledWith({
        type: "done",
        revision: t.store.chatRevision("c", "k"),
        result: { kind: "memoryChapters", made: 1, failed: 0, left: 1 },
    });
});

it("reports the replacement when the chat changes after a remake commits", async () => {
    const t = timeline(20);
    const old = t.add("old", t.events[0]);
    const replace = t.store.memory.chapters.replace.bind(t.store.memory.chapters);
    vi.spyOn(t.store.memory.chapters, "replace").mockImplementationOnce((...args) => {
        replace(...args);
        t.changeChat({
            op: "replace",
            chat: { ...t.store.readChatSource("c", "k").data!, note: "Replaced after remake" },
        });
    });
    await t.command({ type: "memoryChapters", remake: old.id });
    expect(t.chapters()).toEqual([{ ...text, id: expect.any(String), events: old.events }]);
    expect(t.chapters()[0].id).not.toBe(old.id);
    expect(t.emit).toHaveBeenLastCalledWith({
        type: "done",
        revision: t.store.chatRevision("c", "k"),
        result: { kind: "memoryChapters", remade: "replaced" },
    });
});

it("stops before the next request when cancelled after a chapter commits", async () => {
    const t = timeline(30);
    const add = t.store.memory.chapters.add.bind(t.store.memory.chapters);
    vi.spyOn(t.store.memory.chapters, "add").mockImplementationOnce((...args) => {
        add(...args);
        t.controller.abort(new Error("Cancelled after commit"));
    });
    await expect(t.make(2)).rejects.toThrow("Cancelled after commit");
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.chapters()).toEqual([{ ...text, id: expect.any(String), events: members(t.events.slice(0, 10)) }]);
});

it("remakes only listed, placed survivors in current order even if their absolute positions shift", async () => {
    const t = timeline(6);
    const [first, , third, unplaced, retracted] = t.events;
    const old = t.add("old", third, unplaced, retracted, first);
    t.write({ ...retracted, status: "retracted" });
    t.changeChat({ op: "remove", ids: [unplaced.sources[0].messageId] });
    t.request.mockImplementationOnce(async () => {
        t.changeChat({
            op: "append",
            anchor: { start: true },
            messages: [{ chatId: "earlier", role: "user", data: "Earlier scene" }],
        });
        return reply;
    });
    expect(await t.remake(old.id)).toBe("replaced");
    expect(t.sent()).toEqual([[first.id, third.id]]);
    expect(t.chapters()).toEqual([{ ...text, id: expect.any(String), events: members([first, third]) }]);
    expect(t.chapters()[0].id).not.toBe(old.id);
});

it.each(["failed reply", "no placed member", "lost placement", "changed member order", "edited member"] as const)(
    "keeps the old chapter on remake with %s",
    async (change) => {
        const t = timeline(3);
        const old = t.add("old", t.events[0], t.events[1]);
        const first = t.messages[0];
        if (change === "no placed member") {
            t.changeChat({ op: "remove", ids: [first.chatId!, t.messages[1].chatId!] });
        }
        t.request.mockImplementationOnce(async () => {
            if (change === "failed reply") return { type: "fail", result: "Provider unavailable" };
            if (change === "lost placement") t.changeChat({ op: "remove", ids: [first.chatId!] });
            if (change === "changed member order") {
                t.changeChat(
                    { op: "remove", ids: [first.chatId!] },
                    { op: "append", anchor: { end: true }, messages: [first] },
                );
            }
            if (change === "edited member") t.write({ ...t.events[0], title: "Renamed" });
            return reply;
        });
        expect(await t.remake(old.id)).toBe("kept");
        expect(t.sent()).toEqual(change === "no placed member" ? [] : [["e0", "e1"]]);
        expect(t.chapters()).toEqual([old]);
        expect(t.runs()).toMatchObject(
            change === "no placed member"
                ? []
                : [{ kind: "chapter", result: "failed", subject: { remake: true, events: 2 } }],
        );
    },
);

it("removes a remake with no surviving member and repeats without a write or request", async () => {
    const t = timeline(2);
    const old = t.add("old", ...t.events);
    t.write(...t.events.map((event) => ({ ...event, status: "retracted" as const })));
    expect(await t.remake(old.id)).toBe("removed");
    expect(t.chapters()).toEqual([]);
    const writes = t.store.writeCount();
    expect(await t.remake(old.id)).toBe("removed");
    expect(t.store.writeCount()).toBe(writes);
    expect(t.request).not.toHaveBeenCalled();
});
