// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { packedMemory } from "./tests/structuredMemoryPackage";
import { setEpochMismatchListener, setResourceEpoch } from "../storage/resourceClient";
import {
    readStructuredMemoryContents,
    readStructuredMemoryCoverage,
    editStructuredMemory,
    memoryPageHistoryView,
    memoryReceiptView,
    memoryRunView,
    readStructuredMemoryRelationshipStandings,
} from "./structuredMemory.svelte";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>() }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));

const ref = { chaId: "c", chatId: "k" };
const base = "/api/memory/structured/c/k";

beforeEach(() => {
    authFetch.mockReset();
    setResourceEpoch("epoch");
});

afterEach(() => {
    setEpochMismatchListener(null);
    setResourceEpoch("");
});

it("reads relationship standings across rounds at one revision, retries on change, and filters malformed entries", async () => {
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                standings: [
                    {
                        from: "alice",
                        id: "rel-old",
                        target: { kind: "page", pageId: "bob" },
                        standing: "Stale round",
                        updatedAt: 1,
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(Response.json({ reason: "changed" }, { status: 409 }))
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                standings: [
                    {
                        from: "alice",
                        id: "rel-1",
                        target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                        standing: "Trusted partner",
                        updatedAt: 10,
                        locked: true,
                        userCorrected: true,
                    },
                    {
                        from: "alice",
                        id: "bad-target",
                        target: { kind: "page", pageId: "" },
                        standing: "x",
                        updatedAt: 1,
                    },
                    {
                        from: "alice",
                        id: "bad-time",
                        target: { kind: "name", name: "Carol" },
                        standing: "x",
                        updatedAt: -1,
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                standings: [
                    {
                        from: "bob",
                        id: "legacy:bob:0",
                        target: { kind: "name", name: "Guard Captain" },
                        standing: "Wary ally",
                        updatedAt: 20,
                        disputed: true,
                        unsupported: true,
                        legacy: true,
                    },
                ],
                next: null,
            }),
        );

    const result = await readStructuredMemoryRelationshipStandings(ref);
    expect(result).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r2",
            standings: [
                {
                    from: "alice",
                    id: "rel-1",
                    target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                    standing: "Trusted partner",
                    updatedAt: 10,
                    locked: true,
                    userCorrected: true,
                },
                {
                    from: "bob",
                    id: "legacy:bob:0",
                    target: { kind: "name", name: "Guard Captain" },
                    standing: "Wary ally",
                    updatedAt: 20,
                    disputed: true,
                    unsupported: true,
                    legacy: true,
                },
            ],
        },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/relationship-standings`,
        `${base}/relationship-standings?cursor=1&revision=r1`,
        `${base}/relationship-standings`,
        `${base}/relationship-standings?cursor=1&revision=r2`,
    ]);
});

it("carries relationshipId and relationshipTarget on receipt and run views", () => {
    const pages = [
        {
            pageId: "alice",
            title: "Alice",
            created: false,
            sections: [
                {
                    heading: "relationships",
                    relationshipId: "rel-1",
                    relationshipTarget: "Bob",
                    historyId: "h1",
                    highlighted: "change",
                },
                {
                    heading: "currentState",
                    historyId: "h2",
                },
            ],
        },
    ];
    const receipt = memoryReceiptView({ state: "recorded", eventId: "e1", pages }, { newest: false, taskLive: false });
    expect(receipt.changes).toEqual([
        {
            pageId: "alice",
            title: "Alice",
            heading: "relationships",
            relationshipId: "rel-1",
            relationshipTarget: "Bob",
            historyId: "h1",
            kind: "change",
        },
        {
            pageId: "alice",
            title: "Alice",
            heading: "currentState",
            historyId: "h2",
        },
    ]);
    const run = memoryRunView({
        id: "run-1",
        result: "recorded",
        receipt: { pages, warnings: [], unverified: [], refused: [] },
    });
    expect(run.changes[0].sections).toEqual([
        {
            heading: "relationships",
            relationshipId: "rel-1",
            relationshipTarget: "Bob",
            historyId: "h1",
            kind: "change",
        },
        {
            heading: "currentState",
            historyId: "h2",
        },
    ]);
});

it("computes per-relationship history diffs independently without colliding across relationships", () => {
    const page: Pick<MemoryPage, "sections" | "relationships" | "history"> = {
        sections: [{ heading: "identity", body: "Scout", provenance: [], sources: [], locked: false, updatedAt: 1 }],
        relationships: [
            {
                id: "rel-bob",
                target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                standing: "Trusted ally",
                provenance: ["e2"],
                sources: [],
                locked: false,
                updatedAt: 20,
            },
        ],
        history: [
            {
                id: "h-bob-1",
                heading: "relationships",
                before: null,
                relationshipId: "rel-bob",
                relationshipBefore: null,
                kind: "create",
                highlighted: true,
                eventId: "e1",
                at: 10,
            },
            {
                id: "h-carol-1",
                heading: "relationships",
                before: null,
                relationshipId: "rel-carol",
                relationshipBefore: null,
                kind: "create",
                highlighted: false,
                eventId: "e1",
                at: 11,
            },
            {
                id: "h-bob-2",
                heading: "relationships",
                before: null,
                relationshipId: "rel-bob",
                relationshipBefore: {
                    target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                    standing: "Acquaintance",
                    provenance: ["e1"],
                    sources: [],
                },
                kind: "change",
                highlighted: true,
                eventId: "e2",
                at: 20,
            },
            {
                id: "h-carol-del",
                heading: "relationships",
                before: null,
                relationshipId: "rel-carol",
                relationshipBefore: {
                    target: { kind: "name", name: "Carol" },
                    standing: "Rival",
                    provenance: ["e1"],
                    sources: [],
                },
                kind: "delete",
                highlighted: false,
                eventId: "e3",
                at: 30,
            },
        ],
    };

    const rows = memoryPageHistoryView(page);
    expect(rows.map((r) => [r.id, r.relationshipId, r.before, r.after, r.revertable])).toEqual([
        ["h-carol-del", "rel-carol", "Rival", null, true],
        ["h-bob-2", "rel-bob", "Acquaintance", "Trusted ally", true],
        ["h-carol-1", "rel-carol", null, "Rival", true],
        ["h-bob-1", "rel-bob", null, "Acquaintance", true],
    ]);
    expect(rows[0].relationshipTarget).toEqual({ kind: "name", name: "Carol" });
    expect(rows[1].relationshipTarget).toEqual({ kind: "page", pageId: "bob", fallbackName: "Bob" });
});

it("serializes structured relationships in page frontmatter without duplicating sections", async () => {
    const page: MemoryPage = {
        id: "alice",
        type: "character",
        title: "Alice",
        aliases: [],
        contextMode: "auto",
        sections: [{ heading: "identity", body: "Scout", provenance: [], sources: [], locked: false, updatedAt: 1 }],
        relationships: [
            {
                id: "rel-1",
                target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                standing: "Partner",
                provenance: ["e1"],
                sources: [],
                locked: false,
                updatedAt: 2,
            },
        ],
        links: ["bob"],
        history: [],
    };
    const markdown = (await packedMemory({ pages: [page] }))["pages/character/Alice [alice].md"];
    expect(markdown).toContain('relationships: [{"id":"rel-1"');
    expect(markdown).not.toContain("## relationships");
});

it("shares a pending panel read with title readers and obtains the writer rule when titles start first", async () => {
    const titles = () => readStructuredMemoryContents(ref, undefined, { omitWriter: true });
    const body = { revision: "r1", pages: [], events: [], threads: [], runs: [] };
    authFetch.mockImplementation(async (url) =>
        Response.json(url === base ? { ...body, writerBlockingReason: "requestTrigger" } : body),
    );
    await Promise.all([readStructuredMemoryContents(ref), titles()]);
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([base]);
    const [, , panel] = await Promise.all([titles(), titles(), readStructuredMemoryContents(ref)]);
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([base, base + "?writer=omit", base]);
    expect(panel).toMatchObject({ outcome: "ok", value: { writerBlockingReason: "requestTrigger" } });
});

it("keeps deleted-version refusals distinct from changed memory for reads, rounds, and edits", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
        authFetch.mockImplementation(async () =>
            Response.json({ error: "characterVersionGone", versionId: "v1" }, { status: 409 }),
        );
        const calls = [
            () => readStructuredMemoryContents(ref),
            () => readStructuredMemoryCoverage(ref),
            () => editStructuredMemory(ref, "revision", { kind: "sectionDelete", pageId: "p", heading: "Facts" }),
        ];
        for (const call of calls) expect(await call()).toEqual({ outcome: "refused", reason: "characterVersionGone" });
        expect(authFetch).toHaveBeenCalledTimes(3);
    } finally {
        vi.useRealTimers();
    }
});
