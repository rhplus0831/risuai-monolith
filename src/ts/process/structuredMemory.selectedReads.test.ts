// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setResourceEpoch } from "../storage/resourceClient";
import {
    readStructuredMemoryCoverageWindow,
    readStructuredMemoryFacts,
    readStructuredMemoryRelationships,
    readStructuredMemoryStoryByIds,
    readThreads,
} from "./structuredMemory.svelte";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>() }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));

const ref = { chaId: "character", chatId: "chat" };
const base = "/api/memory/structured/character/chat";
const ids = ["first", "last"];
const revision = "r1";

beforeEach(() => {
    authFetch.mockReset();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setResourceEpoch("epoch");
});
afterEach(() => {
    setResourceEpoch("");
    vi.useRealTimers();
});

const reads = [
    { route: "story", key: "events", read: () => readStructuredMemoryStoryByIds(ref, ids, { revision }) },
    { route: "threads", key: "threads", read: () => readThreads(ref, { ids, revision }) },
    { route: "facts", key: "facts", read: () => readStructuredMemoryFacts(ref, { revision }) },
] as const;

it.each(reads)("continues $route reads at the requested revision", async ({ route, key, read }) => {
    authFetch
        .mockResolvedValueOnce(Response.json({ revision, [key]: [{ id: ids[0] }], next: 1 }))
        .mockResolvedValueOnce(Response.json({ revision, [key]: [{ id: ids[1] }], next: null }));

    const result = await read();
    expect(result).toMatchObject({ outcome: "ok", value: { revision, [key]: ids.map((id) => ({ id })) } });
    const path = `${base}/${route}?${route === "facts" ? "" : "ids=first%2Clast&"}`;
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${path}cursor=0&revision=r1`,
        `${path}cursor=1&revision=r1`,
    ]);
});

it.each(reads)("rejects a different revision in a $route continuation", async ({ key, read }) => {
    authFetch
        .mockResolvedValueOnce(Response.json({ revision, [key]: [{ id: ids[0] }], next: 1 }))
        .mockResolvedValueOnce(Response.json({ revision: "r2", [key]: [{ id: ids[1] }], next: null }));

    expect(await read()).toEqual({ outcome: "refused", reason: "changed" });
    expect(authFetch).toHaveBeenCalledTimes(2);
});

it("keeps the first fact round's scene participants through continuations", async () => {
    authFetch
        .mockResolvedValueOnce(
            Response.json({ revision, facts: [{ id: "first" }], sceneParticipants: ["ada"], next: 2 }),
        )
        .mockResolvedValueOnce(Response.json({ revision, facts: [{ id: "last" }], next: null }));

    expect(await readStructuredMemoryFacts(ref, { revision, includeSceneParticipants: true })).toMatchObject({
        outcome: "ok",
        value: { revision, facts: [{ id: "first" }, { id: "last" }], sceneParticipants: ["ada"] },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/facts?sceneParticipants=1&cursor=0&revision=r1`,
        `${base}/facts?sceneParticipants=1&cursor=2&revision=r1`,
    ]);
});

it("limits selected story rounds to the number of requested IDs", async () => {
    authFetch.mockResolvedValueOnce(Response.json({ revision, events: [{ id: ids[0] }], next: 1 }));

    expect(await readStructuredMemoryStoryByIds(ref, [ids[0]], { revision })).toEqual({
        outcome: "refused",
        reason: "tooLarge",
    });
    expect(authFetch).toHaveBeenCalledOnce();
});

const initialCoverage = { revision, events: [{ id: "newest" }], runs: [], next: 7, runsNext: 0 };

it("discards runs supplied by an older server and keeps only the Timeline event window", async () => {
    const run = { id: "unrecorded", result: "failed", messageIds: ["m1"] };
    authFetch.mockResolvedValueOnce(Response.json({ ...initialCoverage, runs: [run], runsNext: 1 }));

    const result = await readStructuredMemoryCoverageWindow(ref, { direction: "desc", limit: 1, eventsOnly: true });
    expect(authFetch).toHaveBeenCalledOnce();
    expect(result).toEqual({ outcome: "ok", value: { ...initialCoverage, runsNext: null } });
});

it("collects windowed coverage run pages and preserves the first event cursor", async () => {
    const first = { id: "first-run", result: "failed", messageIds: ["m1"] };
    const last = { id: "last-run", result: "failed", messageIds: ["m2"] };
    authFetch
        .mockResolvedValueOnce(Response.json(initialCoverage))
        .mockResolvedValueOnce(Response.json({ revision, events: [], runs: [first], next: null, runsNext: 1 }))
        .mockResolvedValueOnce(Response.json({ revision, events: [], runs: [last], next: null, runsNext: null }));

    expect(await readStructuredMemoryCoverageWindow(ref, { direction: "desc", limit: 1 })).toEqual({
        outcome: "ok",
        value: { ...initialCoverage, runs: [first, last], runsNext: null },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/coverage?direction=desc&limit=1`,
        `${base}/coverage?direction=desc&limit=1&revision=r1&runsCursor=0`,
        `${base}/coverage?direction=desc&limit=1&revision=r1&runsCursor=1`,
    ]);
});

it("discards a coverage window when a run continuation changes revision", async () => {
    authFetch
        .mockResolvedValueOnce(Response.json(initialCoverage))
        .mockResolvedValueOnce(Response.json({ revision: "r2", events: [], runs: [], next: null, runsNext: null }));

    expect(await readStructuredMemoryCoverageWindow(ref)).toEqual({ outcome: "refused", reason: "changed" });
});

it("forwards cancellation to an in-flight coverage continuation and stops reading", async () => {
    const controller = new AbortController();
    const reason = new Error("Left Timeline");
    let continuationSignal: AbortSignal | null | undefined;
    authFetch.mockResolvedValueOnce(Response.json(initialCoverage)).mockImplementationOnce(async (_url, init) => {
        continuationSignal = init?.signal;
        controller.abort(reason);
        return Response.json({ revision, events: [], runs: [], next: null, runsNext: 1 });
    });

    expect(await readStructuredMemoryCoverageWindow(ref, { signal: controller.signal })).toEqual({
        outcome: "failed",
        error: reason.message,
    });
    expect(continuationSignal?.reason).toBe(reason);
    expect(authFetch).toHaveBeenCalledTimes(2);
});

it("collects relationship rounds newest-first with unanchored events last and restarts on 409", async () => {
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    {
                        id: "stale-round",
                        title: "Old",
                        sourceIndex: 0,
                        storyTime: "",
                        grade: null,
                        shifts: [{ from: "a", to: "b", direction: "wary", note: "" }],
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(Response.json({ reason: "changed" }, { status: 409 }))
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    {
                        id: "unanchored",
                        title: "Undated",
                        sourceIndex: null,
                        storyTime: "",
                        grade: null,
                        shifts: [{ from: "a", to: "b", direction: "distant", note: "" }],
                    },
                    {
                        id: "tied-earlier",
                        title: "Tied earlier",
                        sourceIndex: 2,
                        storyTime: "Day 1",
                        grade: 3,
                        shifts: [{ from: "a", to: "b", direction: "cautious", note: "Note 1" }],
                    },
                ],
                next: 2,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    {
                        id: "tied-later",
                        title: "Tied later",
                        sourceIndex: 2,
                        storyTime: "Day 1 night",
                        grade: 4,
                        shifts: [{ from: "b", to: "a", direction: "warmer", note: "Note 2" }],
                    },
                    {
                        id: "newest",
                        title: "Newest",
                        sourceIndex: 5,
                        storyTime: "Day 2",
                        grade: 5,
                        shifts: [{ from: "a", to: "c", direction: "ally", note: "" }],
                    },
                ],
                next: null,
            }),
        );

    const result = await readStructuredMemoryRelationships(ref);
    expect(result).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r2",
            events: [
                {
                    id: "newest",
                    title: "Newest",
                    sourceIndex: 5,
                    storyTime: "Day 2",
                    grade: 5,
                    shifts: [{ from: "a", to: "c", direction: "ally", note: "" }],
                },
                {
                    id: "tied-later",
                    title: "Tied later",
                    sourceIndex: 2,
                    storyTime: "Day 1 night",
                    grade: 4,
                    shifts: [{ from: "b", to: "a", direction: "warmer", note: "Note 2" }],
                },
                {
                    id: "tied-earlier",
                    title: "Tied earlier",
                    sourceIndex: 2,
                    storyTime: "Day 1",
                    grade: 3,
                    shifts: [{ from: "a", to: "b", direction: "cautious", note: "Note 1" }],
                },
                {
                    id: "unanchored",
                    title: "Undated",
                    sourceIndex: null,
                    storyTime: "",
                    grade: null,
                    shifts: [{ from: "a", to: "b", direction: "distant", note: "" }],
                },
            ],
        },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/relationships`,
        `${base}/relationships?cursor=1&revision=r1`,
        `${base}/relationships`,
        `${base}/relationships?cursor=2&revision=r2`,
    ]);
});
