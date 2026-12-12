// @vitest-environment node
import { expect, it, onTestFinished, vi } from "vitest";
import type { StructuredMemoryFindHit } from "../../../shared/structuredMemory.ts";
import {
    answer,
    base,
    bindChat,
    characterId,
    chatId,
    event,
    page,
    run,
    server,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

const { fetchMemory } = vi.hoisted(() => ({
    fetchMemory: vi.fn<(url: string) => Promise<Response>>(),
}));
vi.mock("../../../src/ts/storage/serverAuth.ts", async () => {
    // Computed imports keep the browser module graph out of the server's NodeNext type check.
    const factory = "../../../src/ts/storage/tests/serverAuthMock.ts";
    return (await import(/* @vite-ignore */ factory)).createServerAuthMock({ authFetch: fetchMemory });
});

setupStructuredMemoryRoutes();

const ref = { chaId: characterId, chatId };
async function tab(s: Awaited<ReturnType<typeof server>>) {
    const client = "../../../src/ts/process/structuredMemory.svelte.ts";
    const epoch = "../../../src/ts/storage/resourceClient.ts";
    const { setResourceEpoch } = await import(/* @vite-ignore */ epoch);
    const reads = await import(/* @vite-ignore */ client);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setResourceEpoch(s.epoch);
    fetchMemory.mockImplementation((url) => s.request(url));
    onTestFinished(() => {
        setResourceEpoch("");
        fetchMemory.mockReset();
    });
    return { reads };
}

it("returns only the newest page events in one byte-bounded request and keeps storage order on ties", async () => {
    const s = await server();
    bindChat(s);
    const events = Array.from({ length: 401 }, (_, i) => ({
        ...event(String(i)),
        participants: ["p"],
        sources: [{ messageId: i === 400 ? "next" : i === 0 ? "gone" : "u", hash: "h", index: 400 - i }],
    }));
    s.write({ events });
    const { reads } = await tab(s);
    const result = await reads.findStructuredMemory(ref, { page: "p" });
    expect(result).toMatchObject({ outcome: "ok", value: { more: true } });
    expect(result.value.hits.map(({ id }: StructuredMemoryFindHit) => id)).toEqual([
        "400",
        ...Array.from({ length: 199 }, (_, i) => String(i + 1)),
    ]);
    expect(fetchMemory).toHaveBeenCalledTimes(1);
});

it("limits page threads and facts separately in storage order without reporting omitted events", async () => {
    const s = await server();
    const ids = Array.from({ length: 201 }, (_, index) => String(index));
    s.write({
        threads: ids.map((id) => ({ id: "t" + id, who: ["p"], state: "open", title: id })),
        facts: ids.map((id) => ({
            id: "f" + id,
            subjectPageId: "p",
            fact: id,
            visibility: "common",
            holders: [],
            quote: id,
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: 1,
        })),
    });
    const { reads } = await tab(s);
    const result = await reads.findStructuredMemory(ref, { page: "p" });
    expect(result).toMatchObject({ outcome: "ok", value: { more: false } });
    expect(result.value.hits.map(({ id }: StructuredMemoryFindHit) => id)).toEqual(
        ["t", "f"].flatMap((prefix) => ids.slice(1).map((id) => prefix + id)),
    );
    expect(fetchMemory).toHaveBeenCalledTimes(2);
});

it("reads a Timeline window without returning unrecorded writer runs when eventsOnly is set", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 512 } });
    const revision = s.write({
        events: [event("older"), event("newer")],
        runs: ["failed", "pending"].map((id) => ({ ...run(id), input: "x".repeat(512) })),
    });
    const { reads } = await tab(s);
    const options = { direction: "desc", limit: 1, eventsOnly: true } as const;
    const result = await reads.readStructuredMemoryCoverageWindow(ref, options);
    expect(result).toMatchObject({
        outcome: "ok",
        value: { revision, events: [{ id: "newer" }], next: expect.any(Number) },
    });
    expect(fetchMemory).toHaveBeenCalledTimes(1);
    expect(result.value).toMatchObject({ runs: [], runsNext: null });

    // The tab strips run continuations even if the server ignores eventsOnly. Check its actual URL at the route.
    const [url] = fetchMemory.mock.calls[0];
    expect(await answer(await s.request(url))).toMatchObject({ revision, runs: [], runsNext: null });
    const ordinary = await answer(await s.request(`${base}/coverage?direction=desc&limit=1`));
    expect(ordinary).toMatchObject({ revision, events: [{ id: "newer" }], runsNext: 0 });

    // An older server returns ordinary coverage. The tab still must not request its next run page.
    fetchMemory.mockResolvedValueOnce(Response.json(ordinary));
    expect(await reads.readStructuredMemoryCoverageWindow(ref, options)).toEqual(result);
    expect(fetchMemory).toHaveBeenCalledTimes(2);
});

it("probes chat-file records via view=export and includes trashed pages", async () => {
    const s = await server();
    bindChat(s);
    s.write({ runs: [run("last", "recorded")] });
    const { reads } = await tab(s);
    expect(await reads.readStructuredMemoryFile(ref)).toEqual({
        outcome: "ok",
        value: { rows: true, pages: [], events: [], threads: [], facts: [] },
    });
    expect(fetchMemory).toHaveBeenCalledTimes(1);
    expect(fetchMemory.mock.calls[0][0]).toBe(`${base}?view=export`);
    const trashed = { ...page("deleted"), trashedAt: 1 };
    s.write({ pages: [trashed] });
    expect(await reads.readStructuredMemoryFile(ref)).toMatchObject({
        outcome: "ok",
        value: { rows: true, pages: [trashed] },
    });
});
