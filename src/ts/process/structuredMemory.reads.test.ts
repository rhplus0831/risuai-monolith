// @vitest-environment node
import { LLMFormat, LLMProvider, LLMTokenizer, type LLMModel } from "../../../shared/llm.ts";
import { strFromU8 } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { storyTimeText } from "src/lib/Others/StructuredMemory/memoryText";
import { changeLanguage, language } from "src/lang";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { setEpochMismatchListener, setResourceEpoch } from "../storage/resourceClient";
import {
    CHAT_MEMORY_WRITE_DEADLINE_MS,
    abandonStructuredMemoryRebuild,
    buildStructuredMemoryLog,
    findStructuredMemory,
    memoryEventView,
    readStructuredMemoryChapters,
    readStructuredMemoryContents,
    readStructuredMemoryCost,
    readStructuredMemoryCoverage,
    readStructuredMemoryFile,
    readStructuredMemoryHealth,
    readStructuredMemoryRecord,
    readStructuredMemoryRuns,
    readStructuredMemorySceneBudget,
    readStructuredMemoryStoryByIds,
    removeStructuredMemoryChapters,
    structuredMemoryPageTool,
} from "./structuredMemory.svelte";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>() }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));

const ref = { chaId: "character/문", chatId: "chat/one" };
const base = "/api/memory/structured/character%2F%EB%AC%B8/chat%2Fone";
beforeEach(() => {
    authFetch.mockReset();
    setResourceEpoch("epoch");
});
afterEach(() => {
    vi.useRealTimers();
    setEpochMismatchListener(null);
    setResourceEpoch("");
});

function deferredResponse() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const contentsAnswer = (revision: string) =>
    Response.json({ revision, pages: [], events: [], threads: [], facts: [], runs: [] });

it("accepts well-formed run summaries on the first round and keeps the runs when an optional summary is malformed", async () => {
    const summary = {
        totalRuns: 2,
        inputTokens: 30,
        outputTokens: 10,
        durationMs: 3.5,
        failedRuns: 1,
        deferredRuns: 0,
        detailedRuns: 1,
        byKind: { record: { runs: 1, inputTokens: 20, outputTokens: 10 } },
        byStage: { analysis: { calls: 1, inputTokens: 20, outputTokens: 10 } },
    };
    const round = { revision: "r", total: 2, runs: [{ id: "a" }], next: null };
    for (const accepted of [summary, "unavailable"]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...round, summary: accepted }));
        expect(await readStructuredMemoryRuns(ref)).toEqual({ outcome: "ok", value: { ...round, summary: accepted } });
    }
    for (const invalid of [
        undefined,
        null,
        "busy",
        { ...summary, failedRuns: -1 },
        { ...summary, inputTokens: "30" },
        { ...summary, byKind: { record: { runs: 1 } } },
        { ...summary, byStage: { analysis: { calls: -1, inputTokens: 10, outputTokens: 0 } } },
        { ...summary, byStage: [] },
    ]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...round, summary: invalid }));
        expect(await readStructuredMemoryRuns(ref)).toEqual({ outcome: "ok", value: round });
    }
    authFetch.mockResolvedValueOnce(Response.json({ ...round, summary }));
    expect(await readStructuredMemoryRuns(ref, 2, "r")).toEqual({ outcome: "ok", value: round });
});

it("reads well-shaped chapters with their revision and posts the selected chapter ids for removal", async () => {
    const first = { id: "arrival", title: "Arrival", synopsis: "They dock.", events: [{ id: "boat", mark: "a" }] };
    const last = { id: "departure", title: "Departure", synopsis: "They sail.", events: [{ id: "sail", mark: "b" }] };
    authFetch.mockResolvedValueOnce(
        Response.json({
            revision: "r4",
            chapters: [
                first,
                { ...first, id: "bad-title", title: null },
                { ...first, id: "long-synopsis", synopsis: "x".repeat(1201) },
                { ...first, id: "bad-member", events: [...first.events, { id: "other" }] },
                last,
            ],
        }),
    );
    expect(await readStructuredMemoryChapters(ref)).toEqual({
        outcome: "ok",
        value: { revision: "r4", chapters: [first, last] },
    });
    const [readUrl, readInit] = authFetch.mock.calls[0];
    expect(readUrl).toBe(`${base}/chapters`);
    expect(readInit?.method ?? "GET").toBe("GET");
    expect(new Headers(readInit?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");

    authFetch.mockResolvedValueOnce(Response.json({ removed: 2 }));
    expect(await removeStructuredMemoryChapters(ref, [first.id, last.id])).toEqual({
        outcome: "ok",
        value: { removed: 2 },
    });
    const [removeUrl, removeInit] = authFetch.mock.calls[1];
    expect(removeUrl).toBe(`${base}/chapters/remove`);
    expect(removeInit?.method).toBe("POST");
    expect(new Headers(removeInit?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    expect(JSON.parse(removeInit!.body as string)).toEqual({ ids: ["arrival", "departure"] });

    authFetch.mockResolvedValueOnce(Response.json({ chapters: [first] }));
    expect((await readStructuredMemoryChapters(ref)).outcome).toBe("failed");
});

it("shares pending contents only for the same chat and epoch before a memory write answer settles", async () => {
    const pending: { resolve: (response: Response) => void; promise: Promise<Response> }[] = [];
    authFetch.mockImplementation(() => {
        let resolve!: (response: Response) => void;
        const promise = new Promise<Response>((done) => {
            resolve = done;
        });
        pending.push({ resolve, promise });
        return promise;
    });
    const reads: ReturnType<typeof readStructuredMemoryContents>[] = [];
    const read = (chat = ref) => {
        const answer = readStructuredMemoryContents(chat);
        reads.push(answer);
        return answer;
    };
    const contents = (revision: string) => Response.json({ revision, pages: [], events: [], threads: [], runs: [] });
    try {
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(1);
        read({ ...ref, chatId: "other" });
        expect(authFetch).toHaveBeenCalledTimes(2);
        setResourceEpoch("replacement");
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(3);
        const write = structuredMemoryPageTool(ref, "seen", { kind: "merge", sourceId: "a", targetId: "b" });
        read();
        expect(authFetch).toHaveBeenCalledTimes(4);
        // A refusal is also a settled write answer: it can reveal a newer server revision.
        pending[3].resolve(Response.json({ revision: "changed" }, { status: 409 }));
        expect(await write).toEqual({ outcome: "refused", reason: "changed" });
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(5);
        // Settling an older read must leave the newer in-flight read available to share.
        pending[2].resolve(contents("before-write"));
        expect(await reads[3]).toMatchObject({ outcome: "ok", value: { revision: "before-write" } });
        read();
        expect(authFetch).toHaveBeenCalledTimes(5);
        pending[4].resolve(contents("after-write"));
        expect(await reads.at(-1)).toMatchObject({ outcome: "ok", value: { revision: "after-write" } });
        read();
        expect(authFetch).toHaveBeenCalledTimes(6);
    } finally {
        pending.forEach(({ resolve }) => resolve(contents("cleanup")));
        await Promise.all(reads);
    }
});

it("lets one contents consumer abort without cancelling the shared read", async () => {
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise);
    const first = new AbortController();
    const second = new AbortController();
    const stopped = vi.fn();
    const remaining = vi.fn();
    const reads = [
        readStructuredMemoryContents(ref, first.signal).then(stopped),
        readStructuredMemoryContents(ref, second.signal).then(remaining),
    ];
    try {
        expect(authFetch).toHaveBeenCalledTimes(1);
        const signal = authFetch.mock.calls[0][1]!.signal!;
        first.abort(new Error("First consumer left"));
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", error: "First consumer left" });
        expect(signal.aborted).toBe(false);
        expect(remaining).not.toHaveBeenCalled();

        transport.resolve(contentsAnswer("shared"));
        await Promise.all(reads);
        expect(remaining).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ outcome: "ok", value: expect.objectContaining({ revision: "shared" }) }),
        );
    } finally {
        transport.resolve(contentsAnswer("cleanup"));
        await Promise.all(reads);
    }
});

it("aborts transport for the last contents consumer and starts a fresh read", async () => {
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise).mockResolvedValueOnce(contentsAnswer("fresh"));
    const consumer = new AbortController();
    const pending = readStructuredMemoryContents(ref, consumer.signal);
    const signal = authFetch.mock.calls[0][1]!.signal!;
    consumer.abort(new Error("Panel closed"));
    try {
        expect(signal.aborted).toBe(true);
        expect(await pending).toEqual({ outcome: "failed", error: "Panel closed" });
        const next = readStructuredMemoryContents(ref);
        expect(authFetch).toHaveBeenCalledTimes(2);
        expect(authFetch.mock.calls[1][1]!.signal!.aborted).toBe(false);
        expect(await next).toMatchObject({ outcome: "ok", value: { revision: "fresh" } });
    } finally {
        transport.resolve(contentsAnswer("old"));
        await pending;
    }
});

it("aborts stalled contents at the read deadline even if transport ignores abort", async () => {
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise);
    const settled = vi.fn();
    const pending = readStructuredMemoryContents(ref).then(settled);
    try {
        const signal = authFetch.mock.calls[0][1]!.signal!;
        await vi.advanceTimersByTimeAsync(CHAT_MEMORY_WRITE_DEADLINE_MS - 1);
        expect(signal.aborted).toBe(false);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(signal.aborted).toBe(true);
        expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", error: "The memory read timed out" });
    } finally {
        transport.resolve(contentsAnswer("late"));
        await pending;
    }
});

it("uses the selected language for memory read, write, contents and file deadlines", async () => {
    await changeLanguage("ko");
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValue(transport.promise);
    try {
        const pending = Promise.all([
            readStructuredMemoryChapters(ref),
            removeStructuredMemoryChapters(ref, ["chapter"]),
            readStructuredMemoryContents(ref),
            readStructuredMemoryFile(ref),
        ]);
        await vi.runAllTimersAsync();
        const { readTimedOut, writeTimedOut } = language.structuredMemory.panel;
        expect(await pending).toEqual(
            [readTimedOut, writeTimedOut, readTimedOut, readTimedOut].map((error) => ({ outcome: "failed", error })),
        );
    } finally {
        transport.resolve(contentsAnswer("late"));
        await changeLanguage("en");
    }
});

it("accepts absent or integer pending patch counts and refuses malformed counts in contents and health answers", async () => {
    const facts = {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 0,
        unsupportedSections: 0,
        overBudgetSections: 0,
    };
    for (const pendingPatches of [undefined, 0, 2, -1, 1.5, "2", null]) {
        const health = { ...facts, ...(pendingPatches === undefined ? {} : { pendingPatches }) };
        authFetch.mockResolvedValueOnce(
            Response.json({ revision: "r", pages: [], events: [], threads: [], runs: [], health }),
        );
        const contents = await readStructuredMemoryContents(ref);
        authFetch.mockResolvedValueOnce(Response.json({ health: [health] }));
        const batch = await readStructuredMemoryHealth([ref]);
        if (pendingPatches === undefined || pendingPatches === 0 || pendingPatches === 2) {
            expect(contents).toMatchObject({ outcome: "ok", value: { health } });
            expect(batch).toStrictEqual({ outcome: "ok", value: { health: [health] } });
        } else {
            expect(contents, JSON.stringify(pendingPatches)).toMatchObject({ outcome: "failed" });
            expect(batch, JSON.stringify(pendingPatches)).toMatchObject({ outcome: "failed" });
        }
    }
});

it("exports every Log round using decreasing inclusive seq cursors", async () => {
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "newest" }], next: 73 }))
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "middle" }], next: 12 }))
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "oldest" }], next: null }));
    const result = await buildStructuredMemoryLog(ref);
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(JSON.parse(strFromU8(result.value.bytes))).toMatchObject({
        revision: "r",
        runs: [{ id: "newest" }, { id: "middle" }, { id: "oldest" }],
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/runs`,
        `${base}/runs?cursor=73&revision=r`,
        `${base}/runs?cursor=12&revision=r`,
    ]);
});

it("restarts a Log export after receipt eviction changes the generation within one revision", async () => {
    const round = (id: string, logGeneration: number, next: number | null) =>
        Response.json({ revision: "r", total: 2, logGeneration, runs: [{ id }], next });
    let starts = 0;
    authFetch.mockImplementation(async (url) => {
        const query = new URL(String(url), "https://risu.test").searchParams;
        if (!query.has("cursor")) {
            starts++;
            return starts === 1 ? round("discarded", 1, 8) : round("current-first", 2, 7);
        }
        if (query.get("logGeneration") === "1") return Response.json({ reason: "changed" }, { status: 409 });
        return round("current-last", 2, null);
    });

    const result = await buildStructuredMemoryLog(ref);
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(JSON.parse(strFromU8(result.value.bytes))).toEqual({
        logVersion: expect.any(Number),
        revision: "r",
        runs: [{ id: "current-first" }, { id: "current-last" }],
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/runs`,
        `${base}/runs?cursor=8&revision=r&logGeneration=1`,
        `${base}/runs`,
        `${base}/runs?cursor=7&revision=r&logGeneration=2`,
    ]);
});

it("accepts string overBudgetPages and rejects malformed overBudgetPages in contents answers", async () => {
    const revision = "epoch:1:1";
    const baseBody = {
        revision,
        pages: [{ id: "p1", type: "location", title: "Harbor" }],
        events: [],
        threads: [],
        runs: [],
    };
    authFetch
        .mockResolvedValueOnce(Response.json({ ...baseBody, overBudgetPages: ["p1"] }))
        .mockResolvedValueOnce(Response.json({ ...baseBody, overBudgetPages: [42] }));
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "ok",
        value: { revision, overBudgetPages: ["p1"] },
    });
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "failed",
    });
});

it("reads only a page's scene budget through authenticated fetch with an optional plugin model", async () => {
    const revision = "epoch:1:2";
    const sceneBudget = { tokens: 0, requiredTokens: 24, limit: 1500 };
    const pluginModel: LLMModel = {
        id: "pluginmodel:::Budget counter",
        name: "Budget counter",
        provider: LLMProvider.AsIs,
        format: LLMFormat.Plugin,
        tokenizer: LLMTokenizer.tiktokenCl100kBase,
        flags: [],
        parameters: [],
    };
    for (const model of [undefined, pluginModel]) {
        authFetch.mockResolvedValueOnce(Response.json({ revision, sceneBudget }));
        expect(await readStructuredMemorySceneBudget(ref, "scene/문", { pluginModel: model })).toEqual({
            outcome: "ok",
            value: { revision, sceneBudget },
        });
        const [url, init] = authFetch.mock.lastCall!;
        const expectedQuery = new URLSearchParams({ sceneBudget: "only" });
        if (model) expectedQuery.set("pluginModel", JSON.stringify(model));
        expect(url).toBe(`${base}/records/pages/scene%2F%EB%AC%B8?${expectedQuery}`);
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    }
    expect(authFetch).toHaveBeenCalledTimes(2);
});

it("accepts a null scene budget as a successful read without a page body", async () => {
    authFetch.mockResolvedValueOnce(Response.json({ revision: "epoch:1:3", sceneBudget: null }));
    expect(await readStructuredMemorySceneBudget(ref, "scene")).toEqual({
        outcome: "ok",
        value: { revision: "epoch:1:3", sceneBudget: null },
    });
});

it("fails scene budget reads with a malformed budget or a non-string revision", async () => {
    // 1e400 is valid JSON but parses as Infinity: counts must be finite as well as nonnegative.
    for (const body of [
        '{"revision":"r","sceneBudget":{"tokens":-1,"requiredTokens":24,"limit":1500}}',
        '{"revision":"r","sceneBudget":{"tokens":1,"requiredTokens":"24","limit":1500}}',
        '{"revision":"r","sceneBudget":{"tokens":1,"requiredTokens":24,"limit":1e400}}',
        '{"revision":1,"sceneBudget":null}',
    ]) {
        authFetch.mockResolvedValueOnce(new Response(body, { headers: { "Content-Type": "application/json" } }));
        expect(await readStructuredMemorySceneBudget(ref, "scene"), body).toMatchObject({ outcome: "failed" });
    }
});

it("discards partial stories on a revision conflict, then normalizes only rows requested at the new revision", async () => {
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    {
                        id: "discarded",
                        summary: "This version must not survive.",
                        storyTime: { text: "Yesterday" },
                        participants: ["old"],
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(Response.json({ revision: "r2" }, { status: 409 }))
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    {
                        id: "current",
                        summary: "Mira arrived.",
                        storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                        participants: ["mira"],
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    { id: "restored" },
                    { id: "malformed-date", storyTime: { text: "Night", ordinal: 4, date: { month: 2, day: 30 } } },
                    { id: "outside-window" },
                ],
                next: null,
            }),
        );

    expect(await readStructuredMemoryStoryByIds(ref, ["discarded", "current"], { revision: "r1" })).toStrictEqual({
        outcome: "refused",
        reason: "changed",
    });
    const ids = ["current", "restored", "malformed-date"];
    expect(await readStructuredMemoryStoryByIds(ref, ids, { revision: "r2" })).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r2",
            events: [
                {
                    id: "current",
                    summary: "Mira arrived.",
                    storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                    participants: ["mira"],
                },
                { id: "restored", summary: "", storyTime: { text: "" }, participants: [] },
                { id: "malformed-date", summary: "", storyTime: { text: "Night", ordinal: 4 }, participants: [] },
            ],
        },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/story?ids=discarded%2Ccurrent&cursor=0&revision=r1`,
        `${base}/story?ids=discarded%2Ccurrent&cursor=1&revision=r1`,
        `${base}/story?ids=current%2Crestored%2Cmalformed-date&cursor=0&revision=r2`,
        `${base}/story?ids=current%2Crestored%2Cmalformed-date&cursor=1&revision=r2`,
    ]);
});

it("keeps valid Timeline dates and grades on partial rows and drops malformed values", async () => {
    const date = { year: 2025, month: 4, day: 3 };
    const emptyFields = { summary: "", storyTime: { text: "" }, participants: [] };
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    { id: "dated", storyTime: { date } },
                    { id: "malformed-date", storyTime: { date: { month: 2, day: 30 } } },
                ],
                next: 2,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    { id: "zero-grade", grade: 0 },
                    { id: "max-grade", grade: 9 },
                    { id: "string-grade", grade: "5" },
                    { id: "fractional-grade", grade: 1.5 },
                    { id: "above-max-grade", grade: 10 },
                ],
                next: null,
            }),
        );

    const ids = [
        "dated",
        "malformed-date",
        "zero-grade",
        "max-grade",
        "string-grade",
        "fractional-grade",
        "above-max-grade",
    ];
    expect(await readStructuredMemoryStoryByIds(ref, ids, { revision: "r1" })).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r1",
            events: [
                { id: "dated", summary: "", storyTime: { text: "", date }, participants: [] },
                { id: "malformed-date", summary: "", storyTime: { text: "" }, participants: [] },
                { id: "zero-grade", ...emptyFields, grade: 0 },
                { id: "max-grade", ...emptyFields, grade: 9 },
                { id: "string-grade", ...emptyFields },
                { id: "fractional-grade", ...emptyFields },
                { id: "above-max-grade", ...emptyFields },
            ],
        },
    });
});

it("formats the ordinal alike for a story row and an opened record when story-time text is missing", async () => {
    const stored = { id: "dated", storyTime: { date: { year: 2025, month: 4, day: 3 }, ordinal: 7 } };
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", events: [stored], next: null }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", data: stored }));

    const story = await readStructuredMemoryStoryByIds(ref, [stored.id], { revision: "r1" });
    if (story.outcome !== "ok") throw new Error(JSON.stringify(story));
    const opened = await readStructuredMemoryRecord(ref, "events", stored.id);
    if (opened.outcome !== "ok") throw new Error(JSON.stringify(opened));

    expect({
        row: storyTimeText(story.value.events[0].storyTime),
        opened: storyTimeText(memoryEventView(opened.value.data).storyTime),
    }).toEqual({ row: "2025-04-03 (7)", opened: "2025-04-03 (7)" });
});

it("stops collecting find rounds at 200 hits and reports more", async () => {
    const hits = Array.from({ length: 201 }, (_, index) => ({
        kind: "event" as const,
        id: `event-${index}`,
        title: `Event ${index}`,
        sourceIndex: index,
        excerpt: "The gate & door opened.",
    }));
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: hits.slice(0, 199), next: 310 }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: hits.slice(199), next: 500 }))
        .mockImplementation(async () => {
            throw new Error("Read beyond the hit cap");
        });

    expect(await findStructuredMemory(ref, { q: "gate & door" })).toEqual({
        outcome: "ok",
        value: { revision: "r1", hits: hits.slice(0, 200), more: true },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/find?q=gate%20%26%20door`,
        `${base}/find?q=gate%20%26%20door&cursor=310&revision=r1`,
    ]);
});

it("reads every round of a page lookup and keeps its newest 200 events, then its threads", async () => {
    const mention = {
        grade: 7,
        storyTime: "Dawn",
        knowledge: [
            { fact: "The gate is weak", stance: "believes", secret: true },
            { fact: "No stance", stance: "guesses" },
        ],
        shifts: [{ from: "p", to: "other", direction: "closer" }, { from: "p" }],
    };
    // Storage order is oldest first, so a cap that stopped reading would keep the oldest events.
    const events = Array.from({ length: 201 }, (_, index) => ({
        kind: "event" as const,
        id: `event-${index}`,
        title: `Event ${index}`,
        sourceIndex: index === 150 ? null : index,
        excerpt: "",
        ...(index === 200 ? { mention } : {}),
    }));
    const threads = [
        { kind: "thread", id: "t", title: "A promise", state: "open" },
        { kind: "thread", id: "odd", title: "Unknown state", state: "lost" },
    ];
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: events.slice(0, 200), next: 310 }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: [events[200], ...threads], next: null }));

    const result = await findStructuredMemory(ref, { page: "p" });
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    const { hits, more } = result.value;
    expect(more).toBe(true);
    // The one event with no known position sorts last, so it is the one the cap drops.
    expect(hits.map(({ id }) => id)).toEqual([
        ...Array.from({ length: 201 }, (_, index) => `event-${200 - index}`).filter((id) => id !== "event-150"),
        "t",
    ]);
    expect(hits[0]).toEqual({
        ...events[200],
        mention: {
            grade: 7,
            storyTime: "Dawn",
            knowledge: [{ fact: "The gate is weak", stance: "believes", secret: true }],
            shifts: [{ from: "p", to: "other", direction: "closer", note: "" }],
        },
    });
    expect(hits[1]).not.toHaveProperty("mention");
    expect(hits.at(-1)).toEqual(threads[0]);
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/find?page=p&view=recent`,
        `${base}/find?page=p&view=recent&cursor=310&revision=r1`,
    ]);
});

it("caps a page lookup's fact hits without reporting missing events", async () => {
    const event = { kind: "event", id: "e", title: "Arrived", sourceIndex: 0 };
    const facts = Array.from({ length: 201 }, (_, i) => ({
        kind: "fact",
        id: `fact-${i}`,
        fact: "Lives at the port",
        subjectPageId: "p",
        visibility: "common",
        holders: [],
    }));
    authFetch.mockResolvedValueOnce(Response.json({ revision: "r", hits: [event, ...facts], next: null }));
    const result = await findStructuredMemory(ref, { page: "p" });
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(result.value.hits.map(({ id }) => id)).toEqual([event.id, ...facts.slice(1).map(({ id }) => id)]);
    expect(result.value.more).toBe(false);
});

it.each(["coverage", "log"])(
    "restarts the %s read from nothing and exports only the successful revision",
    async (kind) => {
        const response = (revision: string, id: string, next: number | null) =>
            Response.json({ revision, events: [{ id }], runs: [{ id }], total: 2, next });
        authFetch
            .mockResolvedValueOnce(response("r1", "discarded-first", 1))
            .mockResolvedValueOnce(Response.json({ revision: "r2" }, { status: 409 }))
            .mockResolvedValueOnce(response("r2", "discarded-second", 1))
            .mockResolvedValueOnce(Response.json({ revision: "r3" }, { status: 409 }))
            .mockResolvedValueOnce(response("r3", "current-first", 1))
            .mockResolvedValueOnce(response("r3", "current-last", null));
        const result =
            kind === "coverage" ? await readStructuredMemoryCoverage(ref) : await buildStructuredMemoryLog(ref);
        expect(result.outcome).toBe("ok");
        if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
        const value = "bytes" in result.value ? JSON.parse(strFromU8(result.value.bytes)) : result.value;
        expect(value).toEqual(
            kind === "coverage"
                ? {
                      revision: "r3",
                      events: [{ id: "current-first" }, { id: "current-last" }],
                      runs: [{ id: "current-first" }, { id: "current-last" }],
                  }
                : {
                      logVersion: expect.any(Number),
                      revision: "r3",
                      runs: [{ id: "current-first" }, { id: "current-last" }],
                  },
        );
        if ("name" in result.value) expect(result.value.name).toMatch(/\.json$/);
        const route = kind === "coverage" ? "coverage" : "runs";
        expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r1`,
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r2`,
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r3`,
        ]);
        for (const [, init] of authFetch.mock.calls)
            expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    },
);

it.each(["coverage", "log"])(
    "refuses the %s read after three revision changes and returns I/O failures",
    async (kind) => {
        const read = kind === "coverage" ? readStructuredMemoryCoverage : buildStructuredMemoryLog;
        authFetch.mockResolvedValue(Response.json({ revision: "new" }, { status: 409 }));
        expect(await read(ref)).toEqual({ outcome: "refused", reason: "changed" });
        expect(authFetch).toHaveBeenCalledTimes(3);
        authFetch.mockReset().mockRejectedValue(new Error("offline"));
        expect(await read(ref)).toEqual({ outcome: "failed", error: "offline" });
        expect(authFetch).toHaveBeenCalledTimes(1);
    },
);

it("preserves a cost preview's fold count and leaves an absent count absent", async () => {
    const cost = { calls: 0, messages: 0, estimatedTokens: 0 };
    for (const value of [{ ...cost, folds: 3 }, { ...cost, folds: 0 }, cost]) {
        authFetch.mockResolvedValueOnce(Response.json(value));
        expect(await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).toEqual({ outcome: "ok", value });
    }
});

it("reads malformed fold counts as zero without discarding the cost preview", async () => {
    const cost = { calls: 1, messages: 2, estimatedTokens: 3000 };
    for (const folds of [null, "3", -1, 1.5, true, {}, Number.MAX_SAFE_INTEGER + 1]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...cost, folds }));
        expect(await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).toEqual({
            outcome: "ok",
            value: { ...cost, folds: 0 },
        });
    }
});

it("reads cost previews and durable run metadata and abandons through the epoch-bound chat endpoint", async () => {
    authFetch.mockImplementation(async (url, init) => {
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
        if (url === `${base}/cost?mode=record&turns=2&through=reply%2F%EB%AC%B8`) {
            expect(init?.method ?? "GET").toBe("GET");
            return Response.json({ calls: 2, messages: 3, estimatedTokens: 4000 });
        }
        if (url === base)
            return Response.json({
                revision: "r1",
                pages: [],
                events: [],
                threads: [],
                runs: [],
                rebuild: {
                    runId: "run",
                    mode: "backfill",
                    done: 2,
                    total: 5,
                    resumable: false,
                    reason: "sourceReplaced",
                },
                recordedLanguage: "Korean",
            });
        if (url === `${base}/rebuild/abandon`) {
            expect(init?.method).toBe("POST");
            expect(JSON.parse(String(init?.body))).toEqual({ runId: "run" });
            return Response.json({ revision: "r1", abandoned: true });
        }
        throw new Error(`Unexpected request: ${url}`);
    });
    expect(await readStructuredMemoryCost(ref, { mode: "record", turns: 2, through: "reply/문" })).toEqual({
        outcome: "ok",
        value: { calls: 2, messages: 3, estimatedTokens: 4000 },
    });
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "ok",
        value: {
            recordedLanguage: "Korean",
            rebuild: { runId: "run", mode: "backfill", done: 2, total: 5, resumable: false },
        },
    });
    expect(await abandonStructuredMemoryRebuild(ref, "run")).toEqual({
        outcome: "ok",
        value: { revision: "r1", abandoned: true },
    });
    authFetch.mockResolvedValue(Response.json({ calls: 2, messages: 3 }));
    expect((await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).outcome).toBe("failed");
});
