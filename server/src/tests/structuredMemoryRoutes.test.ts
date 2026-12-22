// @vitest-environment node
import path from "node:path";
import { DatabaseSync, StatementSync, type SQLOutputValue } from "node:sqlite";
import { ROUTE_TEMPLATES } from "../../../shared/diagnostics.ts";
import {
    sealedHypaV3DataIntact,
    CHARACTER_SECTION_SLOTS,
    MEMORY_FIND_EXCERPT_CHARS,
    MEMORY_RUNS_ROUND_ROWS,
    MEMORY_HEALTH_CHATS_MAX,
    MEMORY_HEALTH_ROUND_BYTES,
    MEMORY_SECTION_BUDGETS,
    MEMORY_REVISION_CHATS_MAX,
    STRUCTURED_MEMORY_LIMITS,
    type StructuredMemoryFindHit,
} from "../../../shared/structuredMemory.ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadJobScope } from "../jobs/jobScope.ts";
import type { Message } from "../../../shared/database.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import type { MemoryEvent, MemoryFact, MemoryPage, MemoryRun, MemoryThread } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { greetingSourceHash, messageSourceHash } from "../data/memoryStore.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import { projectionHistory, writeMemory } from "./memoryFixtures.ts";
import {
    cleanups,
    characterId,
    chatId,
    base,
    chat,
    bytes,
    page,
    event,
    answer,
    server,
    memorySnapshot,
    run,
    observeMemoryRows,
    bindChat,
    deferred,
    stageRun,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

const { pageLookupFetch } = vi.hoisted(() => ({
    pageLookupFetch: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));
vi.mock("../../../src/ts/storage/serverAuth.ts", async () => {
    // Computed imports keep the browser module graph out of the server's NodeNext type check.
    const factoryPath = "../../../src/ts/storage/tests/serverAuthMock.ts";
    return (await import(/* @vite-ignore */ factoryPath)).createServerAuthMock({
        authFetch: pageLookupFetch,
    });
});

setupStructuredMemoryRoutes();

const writerSummary = (runs: number, failedRuns = 0) => ({
    totalRuns: runs,
    inputTokens: runs * 11,
    outputTokens: runs * 7,
    durationMs: runs * 123,
    failedRuns,
    deferredRuns: 0,
    detailedRuns: 0,
    byKind: runs ? { record: { runs, inputTokens: runs * 11, outputTokens: runs * 7 } } : {},
    byStage: {},
});

it("sweeps only retracted events with no stored message or available greeting citation", async () => {
    const s = await server();
    const kind = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("characters")!;
    const owner = s.store.get(kind, characterId)!;
    s.store.put(
        kind,
        characterId,
        { ...(owner.data as object), type: "character", firstMessage: "Current greeting" },
        owner.revision,
    );
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "replace",
                        chat: {
                            ...chat,
                            fmIndex: -1,
                            message: [
                                { chatId: "stored", role: "user", data: "Still stored" },
                                { chatId: "disabled", role: "char", data: "Disabled but still stored", disabled: true },
                            ],
                        },
                    },
                ],
            },
        ],
    });
    const source = (messageId: string, index: number) => ({
        messageId,
        index,
        hash: messageSourceHash({ role: "user", data: "Earlier text" }),
    });
    const events: MemoryEvent[] = [
        { ...event("mixed"), status: "retracted", sources: [source("gone", 0), source("stored", 1)] },
        { ...event("disabled"), status: "retracted", sources: [source("disabled", 2)] },
        {
            ...event("greeting"),
            status: "retracted",
            greeting: { fmIndex: -1, hash: greetingSourceHash("Earlier greeting") },
        },
        { ...event("orphan"), status: "retracted", sources: [source("gone", 3)] },
    ];
    const revision = s.write({ events });
    const response = await answer(
        await s.json(`${base}/events/remove`, { revision, ids: events.map(({ id }) => id), orphans: true }),
    );
    expect(response.removed).toBe(1);
    expect(response.revision).not.toBe(revision);
    const stored = memorySnapshot(s, chatId);
    expect(stored.contents.revision).toBe(response.revision);
    expect(stored.records.events).toEqual(events.slice(0, 3));
});

it("rejects a non-boolean orphan sweep flag without removing events", async () => {
    const s = await server();
    const retracted = { ...event("orphan"), status: "retracted" as const };
    const revision = s.write({ events: [retracted] });
    await answer(await s.json(`${base}/events/remove`, { revision, ids: [retracted.id], orphans: "true" }), 400);
    const stored = memorySnapshot(s, chatId);
    expect(stored.contents.revision).toBe(revision);
    expect(stored.records.events).toEqual([retracted]);
});

it("explicitly removes a retracted event citing a stored message when the orphan flag is absent", async () => {
    const s = await server();
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "append",
                        anchor: { end: true },
                        messages: [{ chatId: "stored", role: "user", data: "Still stored" }],
                    },
                ],
            },
        ],
    });
    const retracted: MemoryEvent = {
        ...event("cited"),
        status: "retracted",
        sources: [{ messageId: "stored", index: 0, hash: messageSourceHash({ role: "user", data: "Still stored" }) }],
    };
    const revision = s.write({ events: [retracted] });
    const response = await answer(await s.json(`${base}/events/remove`, { revision, ids: [retracted.id] }));
    expect(response.removed).toBe(1);
    expect(response.revision).not.toBe(revision);
    expect(memorySnapshot(s, chatId).records.events).toEqual([]);
    expect(s.store.readChatSource(characterId, chatId).data?.message).toEqual([
        { chatId: "stored", role: "user", data: "Still stored" },
    ]);
});

it("lists only this chat's metadata and reads every record kind exactly as stored", async () => {
    const s = await server();
    const p = page("page/one");
    const e = event("event/one");
    const thread: MemoryThread = { id: "thread/one", title: "Question", who: [p.id], state: "open" };
    const run: MemoryRun = {
        id: "run/one",
        window: [],
        model: "writer",
        inputTokens: 1,
        outputTokens: 2,
        durationMs: 3,
        result: "recorded",
        input: "Private writer input",
    };
    const revision = s.write({ pages: [p], events: [e], threads: [thread], runs: [run] });
    s.store.memory.write(
        characterId,
        "other",
        { epoch: s.epoch, baseRevision: s.store.memory.readContents(characterId, "other")!.revision },
        { pages: [page("foreign", "Other chat's body")] },
    );
    expect(await answer(await s.request(base))).toEqual({
        revision,
        heldCandidates: [],
        pages: [{ id: p.id, type: p.type, title: p.title }],
        trash: [],
        trashBytes: 0,
        events: [{ id: e.id, title: e.title, status: e.status }],
        threads: [{ id: thread.id, title: thread.title, state: thread.state }],
        facts: [],
        runs: [{ id: run.id, result: run.result }],
        adoption: { adoptable: 0, declined: false, resettable: false },
        rebuild: null,
        recordedLanguage: null,
        health: {
            paused: false,
            lastRunFailed: false,
            storedStale: 0,
            pendingRepairs: 0,
            unsupportedSections: 0,
            overBudgetSections: 0,
        },
        unsupportedPages: [],
        pendingPatchStatus: { actionable: 0, held: 0 },
    });
    for (const [kind, record] of [
        ["pages", p],
        ["events", e],
        ["threads", thread],
        ["runs", run],
    ] as const) {
        expect(await answer(await s.request(`${base}/records/${kind}/${encodeURIComponent(record.id)}`))).toEqual({
            revision,
            data: record,
        });
    }
    expect(await answer(await s.request(`${base}/records/pages/foreign`), 404)).toMatchObject({ reason: "recordGone" });
});

it("budgets rounds by stored UTF-8 bytes, includes the first oversized record and sends pages before events", async () => {
    const pages = [page("a", "문😀".repeat(80)), page("b", "문😀".repeat(80)), page("large", "x".repeat(5000))];
    const budget = bytes(pages[0]) + bytes(pages[1]);
    const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
    const events = [event("a"), event("b", "stale summary")];
    events[1].status = "stale";
    const revision = s.write({
        pages,
        events,
        threads: [{ id: "not-packaged", title: "Thread", who: [], state: "open" }],
        runs: [
            {
                id: "not-packaged",
                window: [],
                model: "writer",
                inputTokens: 0,
                outputTokens: 0,
                durationMs: 0,
                result: "failed",
            },
        ],
    });
    const round = (cursor?: number) =>
        s.request(
            `${base}/package${cursor === undefined ? "" : `?${new URLSearchParams({ cursor: String(cursor), revision })}`}`,
        );
    expect(await answer(await round())).toEqual({ revision, pages: pages.slice(0, 2), events: [], next: 2 });
    expect(await answer(await round(2))).toEqual({ revision, pages: [pages[2]], events: [], next: 3 });
    expect(await answer(await round(3))).toEqual({ revision, pages: [], events, next: null });
    expect(await answer(await round(100))).toEqual({ revision, pages: [], events: [], next: null });
    // One byte below the two-record boundary must leave the second page for the next round.
    const below = await server({ routeLimits: { memoryPackageRoundBytes: budget - 1 } });
    const belowRevision = below.write({ pages: pages.slice(0, 2) });
    expect(await answer(await below.request(`${base}/package`))).toEqual({
        revision: belowRevision,
        pages: [pages[0]],
        events: [],
        next: 1,
    });
});

it("rejects stale revisions, missing chats and records, invalid inputs and another or missing epoch without caching", async () => {
    const s = await server();
    const initial = s.store.memory.readContents(characterId, chatId)!.revision;
    expect(await answer(await s.request(`${base}/package`))).toEqual({
        revision: initial,
        pages: [],
        events: [],
        next: null,
    });
    const revision = s.write({ pages: [page("p")] });
    expect(
        await answer(
            await s.request(`${base}/package?${new URLSearchParams({ cursor: "0", revision: initial })}`),
            409,
        ),
    ).toMatchObject({ revision });
    const paths = [base, `${base}/records/pages/p`, `${base}/package`];
    for (const url of paths) {
        for (const epoch of ["another-epoch", null]) {
            expect(await answer(await s.request(url, {}, epoch), 412)).toEqual({
                error: "EpochMismatch",
                epoch: s.epoch,
            });
        }
        expect(await answer(await s.request(url.replace(encodeURIComponent(chatId), "absent")), 404)).toMatchObject({
            reason: "chatGone",
        });
        for (const id of [characterId, chatId]) {
            await answer(await s.request(url.replace(encodeURIComponent(id), "%00")), 400);
        }
    }
    expect(await answer(await s.request(`${base}/records/pages/absent`), 404)).toMatchObject({ reason: "recordGone" });
    await answer(await s.request(`${base}/records/pages/%00`), 400);
    await answer(await s.request(`${base}/records/unknown/p`), 400);
    for (const cursor of ["", "-1", "1.5", "NaN", "9007199254740992"]) {
        await answer(await s.request(`${base}/package?${new URLSearchParams({ cursor })}`), 400);
    }
});

it("authenticates and rate-limits all three read routes with no-store on refusals", async () => {
    // Reading the epoch uses the first of four requests in this frozen window.
    const s = await server({ routeLimits: { requestsPerMinute: 4 } });
    s.write({ pages: [page("p")] });
    const paths = [base, `${base}/records/pages/p`, `${base}/package`];
    for (const url of paths) {
        const response = await s.app.request(url, { headers: { "x-resource-epoch": s.epoch } });
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
        expect(response.status).not.toBe(429);
    }
    for (const url of paths) {
        await answer(await s.request(url), 429);
    }
});

it("refuses all structured memory reads with no-store and 503 during shutdown", async () => {
    const s = await server();
    s.write({ pages: [page("p")] });
    s.context.beginShutdown();
    for (const url of [base, `${base}/records/pages/p`, `${base}/package`]) {
        await answer(await s.request(url), 503);
    }
});

/** What a budget test reads of a `/coverage` or `/runs` round. */
type RoundIds = { events: { id: string }[]; runs: { id: string }[]; next: number | null };

it("reads at most one Log page of metadata per round and serves every run newest first exactly once", async () => {
    const s = await server();
    const runs = Array.from({ length: MEMORY_RUNS_ROUND_ROWS * 4 + 3 }, (_, i) => run(`run-${i}`, "recorded"));
    // Another chat consumes seq values, so a positional continuation cannot accidentally work.
    writeMemory(s.store, characterId, "other", { runs: [run("foreign-a"), run("foreign-b")] });
    const revision = s.write({ runs, events: runs.map(({ id }) => event(id)) });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
    cleanups.push(() => db.close());
    const seqs = new Map(
        (db.prepare("SELECT id, seq FROM memory_runs").all() as { id: string; seq: number }[]).map(({ id, seq }) => [
            id,
            seq,
        ]),
    );
    const newest = [...runs].reverse().map(({ input, settingsFingerprint, ...logged }) => logged);
    const served: string[] = [];
    let cursor = 0;
    let materialized = 0;
    for (let offset = 0; offset < newest.length; offset += MEMORY_RUNS_ROUND_ROWS) {
        const observed = observeMemoryRows();
        try {
            const round = await answer(
                await s.request(`${base}/runs?${new URLSearchParams({ cursor: String(cursor), revision })}`),
            );
            const expected = newest.slice(offset, offset + MEMORY_RUNS_ROUND_ROWS);
            const older = newest[offset + expected.length];
            const next = older ? seqs.get(older.id)! : null;
            expect(round).toEqual({
                revision,
                logGeneration: 0,
                total: runs.length,
                runs: expected,
                next,
                ...(cursor === 0 ? { summary: writerSummary(runs.length) } : {}),
            });
            expect(observed.metadata).toEqual({ pages: 0, events: 0, threads: 0, runs: expect.any(Number) });
            expect(observed.metadata.runs).toBeGreaterThanOrEqual(expected.length);
            expect(observed.metadata.runs).toBeLessThanOrEqual(expected.length + (older ? 1 : 0));
            expect(observed.bodies).toEqual({ pages: 0, events: 0, threads: 0, runs: expected.length });
            materialized += observed.metadata.runs;
            served.push(...round.runs.map(({ id }: { id: string }) => id));
            cursor = next ?? 0;
        } finally {
            observed.restore();
        }
    }
    expect(served).toEqual(newest.map(({ id }) => id));
    expect(materialized).toBeLessThanOrEqual(runs.length + Math.ceil(runs.length / MEMORY_RUNS_ROUND_ROWS) - 1);
});

it.each(["runs", "threads"] as const)(
    "reads %s in inclusive seq byte rounds using the open-time chat index without sorting",
    async (kind) => {
        const ordered = ["a", "b", "c", "d", "e"].map((id) =>
            kind === "runs"
                ? { ...run(id), input: "문😀".repeat(id === "c" ? 1000 : 20) }
                : ({ id, title: "문😀".repeat(id === "c" ? 1000 : 20), who: [], state: "open" } as MemoryThread),
        );
        const budget = bytes(ordered[0]) + bytes(ordered[1]);
        const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
        writeMemory(s.store, characterId, "other", {
            runs: [run("foreign")],
            threads: [{ id: "foreign", title: "Other chat", who: [], state: "open" }],
        });
        const stored = kind === "runs" ? [...ordered].reverse() : ordered;
        const revision = s.write(
            kind === "runs" ? { runs: stored as MemoryRun[] } : { threads: stored as MemoryThread[] },
        );
        const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
        cleanups.push(() => db.close());
        const seqs = new Map(
            (db.prepare(`SELECT id, seq FROM memory_${kind}`).all() as { id: string; seq: number }[]).map(
                ({ id, seq }) => [id, seq],
            ),
        );
        const expectedRounds = [ordered.slice(0, 2), ordered.slice(2, 3), ordered.slice(3)];
        const pageStatements = new Map<string, unknown[]>();
        const served: string[] = [];
        let offset = 0;
        let cursor = 0;
        for (const records of expectedRounds) {
            const observed = observeMemoryRows();
            try {
                const round = await answer(
                    await s.request(`${base}/${kind}?${new URLSearchParams({ cursor: String(cursor), revision })}`),
                );
                offset += records.length;
                const next = offset < ordered.length ? seqs.get(ordered[offset].id)! : null;
                const expected =
                    kind === "runs"
                        ? (records as MemoryRun[]).map(({ input, settingsFingerprint, ...logged }) => logged)
                        : records;
                expect(round).toEqual({
                    revision,
                    [kind]: expected,
                    ...(kind === "runs" ? { total: ordered.length, logGeneration: 0 } : {}),
                    ...(kind === "runs" && cursor === 0
                        ? { summary: writerSummary(ordered.length, ordered.length) }
                        : {}),
                    ...(kind === "threads" ? { rebuild: null } : {}),
                    next,
                });
                expect(observed.metadata).toEqual({
                    pages: 0,
                    events: 0,
                    threads: 0,
                    runs: 0,
                    [kind]: expect.any(Number),
                });
                expect(observed.metadata[kind]).toBeGreaterThanOrEqual(records.length);
                expect(observed.metadata[kind]).toBeLessThanOrEqual(records.length + (next === null ? 0 : 1));
                expect(observed.bodies).toEqual({ pages: 0, events: 0, threads: 0, runs: 0, [kind]: records.length });
                for (const [sql, args] of observed.statements) pageStatements.set(sql, args);
                served.push(...round[kind].map(({ id }: { id: string }) => id));
                cursor = next ?? 0;
            } finally {
                observed.restore();
            }
        }
        expect(served).toEqual(["a", "b", "c", "d", "e"]);
        expect(pageStatements.size).toBeGreaterThan(0);
        // Explain the SQL and bindings actually used by the route, on the file opened by the app.
        for (const [sql, args] of pageStatements) {
            const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
            const details = (Reflect.apply(statement.all, statement, args) as { detail: string }[])
                .map(({ detail }) => detail)
                .join("\n");
            expect(details).not.toContain("USE TEMP B-TREE");
            expect(details).toMatch(new RegExp(`USING (?:COVERING )?INDEX memory_${kind}_chat_seq\\b`));
        }
    },
);

it("reads pages and events in storage order across budgeted rounds using open-time chat indexes without sorting", async () => {
    const pages = ["p1", "p2", "p3"].map((id) => page(id, "문😀".repeat(id === "p2" ? 400 : 20)));
    const events = ["e1", "e2", "e3"].map((id) => event(id, "문😀".repeat(id === "e2" ? 400 : 20)));
    const budget = bytes(pages[0]) + bytes(pages[1]) - 1;
    const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
    writeMemory(s.store, characterId, "other", {
        pages: [page("foreign-p")],
        events: [event("foreign-e")],
    });
    const revision = s.write({ pages, events });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
    cleanups.push(() => db.close());

    const captured = new Map<string, unknown[]>();
    const servedPages: string[] = [];
    const servedEvents: string[] = [];
    const roundShapes: { pages: string[]; events: string[]; next: number | null }[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
        const observed = observeMemoryRows();
        try {
            const round = await answer(
                await s.request(`${base}/package?${new URLSearchParams({ cursor: String(cursor), revision })}`),
            );
            for (const [sql, args] of observed.statements) captured.set(sql, args);
            const pageIds = round.pages.map(({ id }: { id: string }) => id);
            const eventIds = round.events.map(({ id }: { id: string }) => id);
            servedPages.push(...pageIds);
            servedEvents.push(...eventIds);
            roundShapes.push({ pages: pageIds, events: eventIds, next: round.next });
            cursor = round.next;
        } finally {
            observed.restore();
        }
    }
    expect(servedPages).toEqual(["p1", "p2", "p3"]);
    expect(servedEvents).toEqual(["e1", "e2", "e3"]);
    expect(roundShapes[0]).toEqual({ pages: ["p1"], events: [], next: 1 });
    expect(roundShapes[1]).toEqual({ pages: ["p2"], events: [], next: 2 });

    const storyObserved = observeMemoryRows();
    try {
        const story = await answer(await s.request(`${base}/story?${new URLSearchParams({ cursor: "0", revision })}`));
        expect(story.events.map(({ id }: { id: string }) => id)).toEqual(["e1"]);
        for (const [sql, args] of storyObserved.statements) captured.set(sql, args);
    } finally {
        storyObserved.restore();
    }

    const pageSqls = [...captured.entries()].filter(
        ([sql]) => /\bFROM\s+memory_pages\b/i.test(sql) && /\bORDER BY seq\b/i.test(sql),
    );
    const eventSqls = [...captured.entries()].filter(
        ([sql]) => /\bFROM\s+memory_events\b/i.test(sql) && /\bORDER BY seq\b/i.test(sql),
    );
    expect(pageSqls.length).toBeGreaterThan(0);
    expect(eventSqls.length).toBeGreaterThan(0);
    for (const [sql, args] of pageSqls) {
        const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
        const details = (Reflect.apply(statement.all, statement, args) as { detail: string }[])
            .map(({ detail }) => detail)
            .join("\n");
        expect(details).not.toContain("USE TEMP B-TREE");
        expect(details).toMatch(/USING (?:COVERING )?INDEX memory_pages_chat_seq\b/);
    }
    for (const [sql, args] of eventSqls) {
        const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
        const details = (Reflect.apply(statement.all, statement, args) as { detail: string }[])
            .map(({ detail }) => detail)
            .join("\n");
        expect(details).not.toContain("USE TEMP B-TREE");
        expect(details).toMatch(/USING (?:COVERING )?INDEX memory_events_chat_seq\b/);
    }
});

it("serves coverage facts in storage order without reading recorded runs or disclosing bodies", async () => {
    const s = await server();
    const active = { ...event("z"), sources: [{ messageId: "m1", hash: "h", index: 0 }] };
    const stale = {
        ...event("a"),
        status: "stale" as const,
        staleReason: "changed" as const,
        suppressed: true,
        sources: active.sources,
    };
    const failed = {
        ...run("z"),
        receipt: {
            state: "failed" as const,
            reason: "requestFailed",
            pages: [],
            refused: [],
            unverified: [],
            warnings: [],
        },
    };
    const skipped = {
        ...run("a", "skipped"),
        reason: "writerPaused",
        receipt: { ...failed.receipt, reason: "receiptFallback" },
    };
    const revision = s.write({
        events: [active, stale],
        runs: [run("recorded", "recorded"), failed, skipped, run("pending", "pending")],
    });
    // Poison a body the route must never read. The contents remain readable on the real database.
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    try {
        db.prepare("UPDATE memory_runs SET data = ? WHERE id = ?").run("invalid JSON", "recorded");
        expect(await answer(await s.request(`${base}/coverage`))).toEqual({
            revision,
            events: [
                {
                    id: "z",
                    title: "Event z",
                    status: "active",
                    messageIds: ["m1"],
                    sourceIndex: 0,
                    sources: active.sources,
                },
                {
                    id: "a",
                    title: "Event a",
                    status: "stale",
                    staleReason: "changed",
                    suppressed: true,
                    messageIds: ["m1"],
                    sourceIndex: 0,
                    sources: active.sources,
                },
            ],
            runs: [
                { id: "z", result: "failed", reason: "requestFailed", messageIds: ["message-z"] },
                { id: "a", result: "skipped", reason: "writerPaused", messageIds: ["message-a"] },
                { id: "pending", result: "pending", messageIds: ["message-pending"] },
            ],
            next: null,
        });
    } finally {
        db.close();
    }
});

it("serves stored-byte story rounds including retracted events and grades when stored", async () => {
    const oversized = {
        ...event("z", "Mira reached the gate."),
        storyTime: { text: "Dawn", ordinal: 2 },
        participants: ["mira", "captain"],
        grade: 0,
        keyLines: [{ speaker: "Mira", text: "문😀".repeat(500) }],
    };
    const retracted = { ...event("a", "The rumor was withdrawn."), status: "retracted" as const };
    const last = event("m", "The gate opened.");
    // The first stored record exceeds the budget, but all three story projections fit in it.
    const budget = bytes(retracted) + bytes(last);
    expect(bytes(oversized)).toBeGreaterThan(budget);
    const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
    const revision = s.write({ events: [oversized, retracted, last] });
    const expected = [
        {
            id: "z",
            summary: "Mira reached the gate.",
            storyTime: { text: "Dawn", ordinal: 2 },
            participants: ["mira", "captain"],
            grade: 0,
        },
        { id: "a", summary: "The rumor was withdrawn.", storyTime: { text: "Morning" }, participants: [] },
        { id: "m", summary: "The gate opened.", storyTime: { text: "Morning" }, participants: [] },
    ];
    expect(bytes(expected)).toBeLessThan(budget);

    const first = await answer(await s.request(`${base}/story`));
    expect(first).toEqual({ revision, events: [expected[0]], next: 1 });
    const second = await answer(
        await s.request(`${base}/story?${new URLSearchParams({ cursor: String(first.next), revision })}`),
    );
    expect(second).toEqual({ revision, events: expected.slice(1), next: null });
    const joined = [...first.events, ...second.events];
    expect(joined).toEqual(expected);
    const [graded, ...ungraded] = joined;
    expect(Object.keys(graded).sort()).toEqual(["grade", "id", "participants", "storyTime", "summary"]);
    for (const record of ungraded) {
        expect(Object.keys(record).sort()).toEqual(["id", "participants", "storyTime", "summary"]);
    }
});

it("finds case-insensitive literal text in live pages and unretracted events", async () => {
    const s = await server();
    const titled = { ...page("title"), title: "North GATE.* entrance", aliases: ["North GATE.* entrance"] };
    const aliased = { ...page("alias"), aliases: ["Old gate.* road", "Another GATE.* name"] };
    const firstMatch = "First GaTe.* crossing";
    const longBody = `${"x".repeat(180)}${firstMatch}${"y".repeat(180)}Last GaTe.* crossing`;
    const sectioned = page("sections", longBody);
    sectioned.sections.push({ ...sectioned.sections[0], heading: "Access", body: "Use the gAtE.* at dawn." });
    const revision = s.write({
        pages: [titled, aliased, sectioned, { ...titled, id: "trash", trashedAt: 1 }, page("miss", "gatehouse")],
        events: [
            {
                ...event("summary", "The GATE.* opened."),
                keyLines: [{ speaker: "Mira", text: "The GATE.* opened." }],
                sources: [{ messageId: "m3", hash: "h", index: 3 }],
            },
            { ...event("key-line"), keyLines: [{ speaker: "Mira", text: "Meet at the gaTE.*." }] },
            { ...event("event-title"), title: "Beyond the GaTe.*" },
            { ...event("retracted", "GATE.*"), status: "retracted" },
            event("miss", "gatehouse"),
        ],
    });

    const result = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "gAtE.*" })}`));
    expect(result).toEqual({
        revision,
        hits: [
            {
                kind: "page",
                id: "title",
                title: "North GATE.* entrance",
                heading: null,
                excerpt: "North GATE.* entrance",
            },
            { kind: "page", id: "alias", title: "Place alias", heading: null, excerpt: "Old gate.* road" },
            { kind: "page", id: "sections", title: "Place sections", heading: "Facts", excerpt: expect.any(String) },
            {
                kind: "page",
                id: "sections",
                title: "Place sections",
                heading: "Access",
                excerpt: "Use the gAtE.* at dawn.",
            },
            { kind: "event", id: "summary", title: "Event summary", sourceIndex: 3, excerpt: "The GATE.* opened." },
            {
                kind: "event",
                id: "key-line",
                title: "Event key-line",
                sourceIndex: null,
                excerpt: "Meet at the gaTE.*.",
            },
            {
                kind: "event",
                id: "event-title",
                title: "Beyond the GaTe.*",
                sourceIndex: null,
                excerpt: "Beyond the GaTe.*",
            },
        ],
        next: null,
    });
    const excerpt: string = result.hits[2].excerpt;
    expect(excerpt.length).toBeLessThanOrEqual(160);
    expect(longBody).toContain(excerpt);
    expect(excerpt).toContain("GaTe.*");
    expect(longBody.indexOf(excerpt)).toBeLessThanOrEqual(longBody.indexOf(firstMatch) + "First ".length);
    expect(excerpt).not.toContain("Last");
});

it("finds each event and thread naming a page, with what the event says of that page", async () => {
    const s = await server();
    const pageId = "gate/문";
    const stateChange = { pageId, section: "Facts", before: "closed", after: "open", quote: "Open" };
    const knowledge = { pageId, fact: "Open", stance: "knows" as const, quote: "Open" };
    const relationship = { from: pageId, to: "other", direction: "closer", note: "Trust" };
    const thread = (id: string, who: string[]): MemoryThread => ({ id, title: `Thread ${id}`, who, state: "progress" });
    const { factChars, labelChars } = STRUCTURED_MEMORY_LIMITS;
    const revision = s.write({
        pages: [page(pageId)],
        events: [
            {
                ...event("participant"),
                participants: [pageId],
                grade: 7,
                sources: [
                    { messageId: "m9", hash: "h", index: 9 },
                    { messageId: "lost", hash: null, index: null },
                    { messageId: "m2", hash: "h", index: 2 },
                ],
            },
            { ...event("state"), stateChanges: [stateChange] },
            {
                ...event("knowledge"),
                storyTime: { text: "t".repeat(labelChars + 5) },
                knowledge: [
                    { ...knowledge, fact: "f".repeat(factChars + 5), stance: "believes" },
                    { ...knowledge, pageId: "other", fact: "Someone else's" },
                ],
            },
            { ...event("knower"), knowledge: [{ ...knowledge, pageId: "other", knowers: [pageId] }] },
            { ...event("from"), relationshipShifts: [relationship, { ...relationship, from: "other", to: "third" }] },
            { ...event("to"), relationshipShifts: [{ ...relationship, from: "other", to: pageId }] },
            { ...event("multiple"), participants: [pageId], stateChanges: [stateChange], knowledge: [knowledge] },
            { ...event("retracted"), status: "retracted", participants: [pageId] },
            { ...event("text-only", pageId), title: pageId, participants: [`${pageId}-other`] },
        ],
        threads: [thread("named", ["other", pageId]), thread("elsewhere", ["other"])],
    });
    const mention = { grade: null, storyTime: "Morning", knowledge: [], shifts: [] };
    const known = { fact: "Open", stance: "knows", secret: false };
    const mentions: Record<string, object> = {
        participant: { ...mention, grade: 7 },
        state: mention,
        knowledge: {
            ...mention,
            storyTime: "t".repeat(labelChars),
            knowledge: [{ fact: "f".repeat(factChars), stance: "believes", secret: false }],
        },
        knower: { ...mention, knowledge: [{ ...known, secret: true }] },
        from: { ...mention, shifts: [relationship] },
        to: { ...mention, shifts: [{ ...relationship, from: "other", to: pageId }] },
        multiple: { ...mention, knowledge: [known] },
    };
    expect(await answer(await s.request(`${base}/find?${new URLSearchParams({ page: pageId })}`))).toEqual({
        revision,
        hits: [
            ...Object.entries(mentions).map(([id, said]) => ({
                kind: "event",
                id,
                title: `Event ${id}`,
                sourceIndex: null,
                excerpt: "",
                mention: said,
            })),
            { kind: "thread", id: "named", title: "Thread named", state: "progress" },
        ],
        next: null,
    });
    // A text search walks no thread and carries no mention.
    const text = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "Thread named" })}`));
    expect(text.hits).toEqual([]);
    const body = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "Event body" })}`));
    expect(body.hits).toHaveLength(7);
    expect(body.hits.every((hit: object) => !("mention" in hit))).toBe(true);
});

it("keeps the newest page relationships after prefix deletion before applying the five and 200 event limits", async () => {
    const tabPath = "../../../src/ts/process/structuredMemory.svelte.ts";
    const epochPath = "../../../src/ts/storage/resourceClient.ts";
    const { findStructuredMemory } = (await import(/* @vite-ignore */ tabPath)) as {
        findStructuredMemory: (
            ref: { chaId: string; chatId: string },
            query: { page: string },
        ) => Promise<{ outcome: string; value: { hits: StructuredMemoryFindHit[]; more: boolean } }>;
    };
    const { setResourceEpoch } = (await import(/* @vite-ignore */ epochPath)) as {
        setResourceEpoch: (epoch: string) => void;
    };
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 40_000 } });
    const prefix: Message[] = Array.from({ length: 201 }, (_, index) => ({
        chatId: `prefix-${index}`,
        role: "user",
        data: "Earlier history",
    }));
    const old: Message = { chatId: "old", role: "char", data: "They are enemies." };
    const change = (ops: ChatOp[]) =>
        s.store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId,
                    baseRevision: s.store.chatRevision(characterId, chatId),
                    ops,
                },
            ],
        });
    change([{ op: "append", anchor: { end: true }, messages: [...prefix, old] }]);
    s.write({
        pages: [page("p")],
        events: [
            {
                ...event("old"),
                participants: ["p"],
                sources: [{ messageId: "old", hash: messageSourceHash(old), index: prefix.length }],
                relationshipShifts: [{ from: "p", to: "other", direction: "hostile", note: "Old hostility" }],
            },
            {
                ...event("missing"),
                participants: ["p"],
                sources: [{ messageId: "deleted", hash: "old-hash", index: 10_000 }],
            },
        ],
    });
    change([{ op: "remove", ids: prefix.map(({ chatId }) => chatId!), retract: true }]);
    const newer: Message[] = Array.from({ length: 200 }, (_, index) => ({
        chatId: `new-${index}`,
        role: "char",
        data: `Friendship ${index}`,
    }));
    change([{ op: "append", anchor: { end: true }, messages: newer }]);
    s.write({
        events: newer.map((message, index) => ({
            ...event(message.chatId!),
            participants: ["p"],
            sources: [{ messageId: message.chatId!, hash: messageSourceHash(message), index: index + 1 }],
            relationshipShifts: [{ from: "p", to: "other", direction: "friendly", note: "New friendship" }],
        })),
    });
    const before = memorySnapshot(s, chatId);
    const roundHits: { id: string; sourceIndex: number | null }[] = [];
    pageLookupFetch.mockImplementation(async (url) => {
        const response = await s.request(url);
        roundHits.push(...(await answer(response.clone())).hits);
        return response;
    });
    setResourceEpoch(s.epoch);
    const observed = observeMemoryRows(["messages"]);
    try {
        const result = await findStructuredMemory({ chaId: characterId, chatId }, { page: "p" });
        if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
        expect(roundHits.find(({ id }) => id === "old")!.sourceIndex).toBe(0);
        expect(roundHits.find(({ id }) => id === "missing")!.sourceIndex).toBeNull();
        expect(pageLookupFetch.mock.calls.length).toBeGreaterThan(1);
        expect(observed.bodies.messages).toBe(0);
        expect(result.value.more).toBe(true);
        expect(result.value.hits.map(({ id }) => id)).toEqual(newer.map(({ chatId }) => chatId).reverse());
        expect(result.value.hits.slice(0, 5).map(({ id }) => id)).toEqual([
            "new-199",
            "new-198",
            "new-197",
            "new-196",
            "new-195",
        ]);
        const newest = result.value.hits[0];
        expect(newest.kind === "event" && newest.mention?.shifts[0].direction).toBe("friendly");
        expect(memorySnapshot(s, chatId)).toEqual(before);
    } finally {
        observed.restore();
        setResourceEpoch("");
        pageLookupFetch.mockReset();
    }
});

it.each([
    ["q with page", { q: "gate", page: "p" }],
    ["neither q nor page", {}],
    ["blank q", { q: " \t\n " }],
    ["q over 100 characters", { q: "x".repeat(101) }],
] satisfies [string, Record<string, string>][])("rejects find with %s", async (_name, query) => {
    const s = await server();
    await answer(await s.request(`${base}/find?${new URLSearchParams(query)}`), 400);
});

it("joins find rounds at one revision, charging stored bytes even for nonmatching records", async () => {
    const oversized = page("nonmatching", "문😀".repeat(500));
    const matchingPage = page("matching", "A beacon shines.");
    const matchingEvent = event("matching", "The beacon faded.");
    const budget = bytes(matchingPage) + bytes(matchingEvent);
    expect(bytes(oversized)).toBeGreaterThan(budget);
    const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
    const revision = s.write({ pages: [oversized, matchingPage], events: [matchingEvent] });
    const expected = [
        { kind: "page", id: "matching", title: "Place matching", heading: "Facts", excerpt: "A beacon shines." },
        { kind: "event", id: "matching", title: "Event matching", sourceIndex: null, excerpt: "The beacon faded." },
    ];
    expect(bytes(expected)).toBeLessThan(budget);
    const first = await answer(await s.request(`${base}/find?q=beacon`));
    expect(first).toEqual({ revision, hits: [], next: 1 });
    const continuation = `${base}/find?${new URLSearchParams({ q: "beacon", cursor: String(first.next), revision })}`;
    const second = await answer(await s.request(continuation));
    expect(second).toEqual({ revision, hits: expected, next: null });
    expect([...first.hits, ...second.hits]).toEqual(expected);

    const changed = s.write({ events: [event("new", "A new beacon.")] });
    expect(await answer(await s.request(continuation), 409)).toEqual({ error: expect.any(String), revision: changed });
});

it("searches structured page relationships by standing, live target title, and fallback name while keeping relationshipId", async () => {
    const tabPath = "../../../src/ts/process/structuredMemory.svelte.ts";
    const epochPath = "../../../src/ts/storage/resourceClient.ts";
    const { findStructuredMemory } = (await import(/* @vite-ignore */ tabPath)) as {
        findStructuredMemory: (
            ref: { chaId: string; chatId: string },
            query: { q: string },
        ) => Promise<{ outcome: string; value: { hits: StructuredMemoryFindHit[]; more: boolean } }>;
    };
    const { setResourceEpoch } = (await import(/* @vite-ignore */ epochPath)) as {
        setResourceEpoch: (epoch: string) => void;
    };
    const s = await server();
    const ada: MemoryPage = {
        ...page("ada", "Watchman"),
        type: "character",
        title: "Ada",
        sections: [{ ...page("ada", "Watchman").sections[0], heading: "identity" }],
        relationships: [
            {
                id: "rel-page",
                target: { kind: "page", pageId: "ben", fallbackName: "Old Ben" },
                standing: "Shares the silver cipher key.",
                locked: false,
                updatedAt: 10,
                provenance: [],
                sources: [],
            },
            {
                id: "rel-npc",
                target: { kind: "name", name: "Dockmaster" },
                standing: "Owes three gold coins.",
                locked: false,
                updatedAt: 11,
                provenance: [],
                sources: [],
            },
        ],
    };
    const ben: MemoryPage = {
        ...page("ben", "Harbor captain"),
        type: "character",
        title: "Captain Ben",
        sections: [{ ...page("ben", "Harbor captain").sections[0], heading: "identity" }],
    };
    const revision = s.write({ pages: [ada, ben] });

    const byStanding = await answer(await s.request(`${base}/find?q=cipher`));
    expect(byStanding).toEqual({
        revision,
        hits: [
            {
                kind: "page",
                id: "ada",
                title: "Ada",
                heading: "relationships",
                excerpt: "Captain Ben: Shares the silver cipher key.",
                relationshipId: "rel-page",
            },
        ],
        next: null,
    });

    const byLiveTitle = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "Captain Ben" })}`));
    expect(byLiveTitle.hits).toContainEqual({
        kind: "page",
        id: "ada",
        title: "Ada",
        heading: "relationships",
        excerpt: "Captain Ben: Shares the silver cipher key.",
        relationshipId: "rel-page",
    });

    pageLookupFetch.mockImplementation((url) => s.request(url));
    setResourceEpoch(s.epoch);
    try {
        const clientResult = await findStructuredMemory({ chaId: characterId, chatId }, { q: "Dockmaster" });
        if (clientResult.outcome !== "ok") throw new Error(JSON.stringify(clientResult));
        expect(clientResult.value).toEqual({
            revision,
            hits: [
                {
                    kind: "page",
                    id: "ada",
                    title: "Ada",
                    heading: "relationships",
                    excerpt: "Dockmaster: Owes three gold coins.",
                    relationshipId: "rel-npc",
                },
            ],
            more: false,
        });
    } finally {
        setResourceEpoch("");
        pageLookupFetch.mockReset();
    }
});

it("returns an empty story round for a cursor past the end", async () => {
    const s = await server();
    const revision = s.write({ events: [event("only")] });
    expect(await answer(await s.request(`${base}/story?${new URLSearchParams({ cursor: "99", revision })}`))).toEqual({
        revision,
        events: [],
        next: null,
    });
});

it("refuses a story read for a missing chat or a stale revision", async () => {
    const s = await server();
    const initial = s.store.memory.readContents(characterId, chatId)!.revision;
    const revision = s.write({ events: [event("new")] });
    expect(
        await answer(await s.request(`${base.replace(encodeURIComponent(chatId), "gone")}/story`), 404),
    ).toMatchObject({ reason: "chatGone" });
    expect(
        await answer(await s.request(`${base}/story?${new URLSearchParams({ cursor: "0", revision: initial })}`), 409),
    ).toEqual({ error: expect.any(String), revision });
});

it.each(["coverage", "runs"])(
    "budgets %s before reading bodies and serves the first oversized record",
    async (route) => {
        const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
        const revision = s.write({ events: [event("first")], runs: [run("older"), run("newer")] });
        const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
        try {
            // This is the next round's body for both routes. Reading ahead would fail the current request.
            db.prepare("UPDATE memory_runs SET data = ? WHERE id = ?").run("invalid JSON", "older");
            const first = (await answer(await s.request(`${base}/${route}`))) as RoundIds;
            expect(first).toMatchObject({ revision, next: 1 });
            expect(route === "coverage" ? first.events.map(({ id }) => id) : first.runs.map(({ id }) => id)).toEqual([
                route === "coverage" ? "first" : "newer",
            ]);
            db.prepare("UPDATE memory_runs SET data = ? WHERE id = ?").run(JSON.stringify(run("older")), "older");
            const second = (await answer(
                await s.request(`${base}/${route}?${new URLSearchParams({ cursor: "1", revision })}`),
            )) as RoundIds;
            expect(second.runs.map(({ id }) => id)).toEqual(["older"]);
            expect(second.next).toBe(route === "coverage" ? 2 : null);
            if (route === "coverage") {
                expect(
                    await answer(await s.request(`${base}/coverage?${new URLSearchParams({ cursor: "2", revision })}`)),
                ).toMatchObject({ runs: [{ id: "newer" }], next: null });
            }
        } finally {
            db.close();
        }

        // A projected fact can fit even though its stored UTF-8 body cannot. Charge the latter.
        const largeEvent = event("first", "문😀".repeat(80));
        const largeRun = (id: string) => ({ ...run(id), input: "문😀".repeat(80) });
        const limit = bytes(route === "coverage" ? largeEvent : largeRun("newer")) + bytes(largeRun("older")) - 1;
        const bounded = await server({ routeLimits: { memoryPackageRoundBytes: limit } });
        const boundedRevision = bounded.write({ events: [largeEvent], runs: [largeRun("older"), largeRun("newer")] });
        const boundaryDb = new DatabaseSync(path.join(bounded.savePath, "data", "resources.sqlite"));
        try {
            // Same stored byte size, unreadable body: a read before budgeting is observable.
            boundaryDb
                .prepare("UPDATE memory_runs SET data = ? WHERE id = ?")
                .run("x".repeat(bytes(largeRun("older"))), "older");
            const first = (await answer(await bounded.request(`${base}/${route}`))) as RoundIds;
            expect(first).toMatchObject({ revision: boundedRevision, next: 1 });
            expect(route === "coverage" ? first.events.map(({ id }) => id) : first.runs.map(({ id }) => id)).toEqual([
                route === "coverage" ? "first" : "newer",
            ]);
        } finally {
            boundaryDb.close();
        }
    },
);

it("pages runs newest first with a row cap, total, and no input or settings fingerprint", async () => {
    const s = await server();
    const runs = Array.from({ length: MEMORY_RUNS_ROUND_ROWS + 2 }, (_, i) => run(`run-${i}`, "recorded"));
    const revision = s.write({ runs });
    const publicRuns = runs.map(({ input, settingsFingerprint, ...logged }) => logged).reverse();
    const first = await answer(await s.request(`${base}/runs`));
    expect(first).toEqual({
        revision,
        logGeneration: 0,
        total: runs.length,
        runs: publicRuns.slice(0, MEMORY_RUNS_ROUND_ROWS),
        summary: writerSummary(runs.length),
        next: expect.any(Number),
    });
    expect(
        await answer(await s.request(`${base}/runs?${new URLSearchParams({ cursor: String(first.next), revision })}`)),
    ).toEqual({
        revision,
        logGeneration: 0,
        total: runs.length,
        runs: publicRuns.slice(MEMORY_RUNS_ROUND_ROWS),
        next: null,
    });
});

it.each(["coverage", "runs"])(
    "refuses invalid cursors, missing chats, stale revisions and epochs on %s",
    async (route) => {
        const s = await server();
        const initial = s.store.memory.readContents(characterId, chatId)!.revision;
        const revision = s.write({ runs: [run("r")] });
        for (const cursor of ["", "-1", "1.5", "NaN", "9007199254740992"]) {
            await answer(await s.request(`${base}/${route}?${new URLSearchParams({ cursor })}`), 400);
        }
        expect(
            await answer(
                await s.request(`${base}/${route}?${new URLSearchParams({ cursor: "1", revision: initial })}`),
                409,
            ),
        ).toEqual({ error: expect.any(String), revision });
        expect(
            await answer(await s.request(`${base.replace(encodeURIComponent(chatId), "gone")}/${route}`), 404),
        ).toMatchObject({ reason: "chatGone" });
        expect(await answer(await s.request(`${base}/${route}`, {}, "old-epoch"), 412)).toEqual({
            error: "EpochMismatch",
            epoch: s.epoch,
        });
    },
);

it("returns the saved scene without a token budget when another listed page disappears", async () => {
    const s = await server();
    bindChat(s);
    const profiles = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("modelProfiles")!;
    const current = s.store.get(profiles, "main")!;
    s.store.put(
        profiles,
        "main",
        (current.data as object[]).map((profile) => ({ ...profile, modelId: "reverse_proxy", customTokenizer: "tik" })),
        current.revision,
    );
    const scene = {
        ...page("scene", "돌다리"),
        type: "scene" as const,
        title: "Scene",
        contextMode: "always" as const,
    };
    s.write({ pages: [scene, page("charter")] });
    const route = `${base}/records/pages/scene`;
    const saved = await answer(await s.request(route));
    expect(saved).toEqual({ revision: expect.any(String), data: scene });
    expect(await answer(await s.request(`${route}?sceneBudget=1`))).toMatchObject({
        sceneBudget: { tokens: expect.any(Number), requiredTokens: expect.any(Number), limit: 1500 },
    });

    const get = StatementSync.prototype.get;
    const missing = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
        this: StatementSync,
        ...args
    ) {
        if (this.sourceSQL === "SELECT data FROM memory_pages WHERE chatSeq = ? AND id = ?" && args[1] === "charter")
            return undefined;
        return get.apply(this, args);
    });
    try {
        const response = await s.request(`${route}?sceneBudget=1`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(saved);
    } finally {
        missing.mockRestore();
    }
});

it("counts saved scene requiredTokens with split character tiers when the active template has a dynamic slot", async () => {
    const s = await server();
    bindChat(s);
    const registry = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const profiles = registry.get("modelProfiles")!;
    const current = s.store.get(profiles, "main")!;
    s.store.put(
        profiles,
        "main",
        (current.data as object[]).map((profile) => ({ ...profile, modelId: "reverse_proxy", customTokenizer: "tik" })),
        current.revision,
    );
    const scene = {
        ...page("scene", "Harbor"),
        type: "scene" as const,
        title: "Scene",
        contextMode: "always" as const,
    };
    const multiTierChar = {
        ...page("ada", "Ada"),
        type: "character" as const,
        contextMode: "always" as const,
        sections: [
            { heading: "identity", body: "Harbor archivist", provenance: [], sources: [], locked: false, updatedAt: 1 },
            {
                heading: "currentState",
                body: "Watching the tide",
                provenance: [],
                sources: [],
                locked: false,
                updatedAt: 1,
            },
        ],
    };
    s.write({ pages: [scene, multiTierChar] });
    const route = `${base}/records/pages/scene?sceneBudget=1`;
    const combinedBudget = (await answer(await s.request(route))) as { sceneBudget: { requiredTokens: number } };
    const presetsKind = registry.get("presets")!;
    const presetsRec = s.store.get(presetsKind, "main")!;
    s.store.put(
        presetsKind,
        "main",
        (presetsRec.data as Record<string, unknown>[]).map((preset) => ({
            ...preset,
            promptTemplate: [
                { type: "lorebook" },
                { type: "chat", rangeStart: 0, rangeEnd: -1 },
                { type: "dynamic" },
                { type: "chat", rangeStart: -1, rangeEnd: "end" },
            ],
        })),
        presetsRec.revision,
    );
    const splitBudget = (await answer(await s.request(route))) as { sceneBudget: { requiredTokens: number } };
    expect(splitBudget.sceneBudget.requiredTokens).toBeGreaterThan(combinedBudget.sceneBudget.requiredTokens);

    // A send leaves out a relationship with a page in the trash, so it costs nothing here either.
    const line = { ...multiTierChar.sections[0], heading: "relationships", body: "Ben: Trusts him" };
    const related = { ...multiTierChar, sections: [...multiTierChar.sections, line] };
    const ben = { ...page("ben", "Pilot"), title: "Ben" };
    s.write({ pages: [related, ben] });
    const named = (await answer(await s.request(route))) as typeof splitBudget;
    expect(named.sceneBudget.requiredTokens).toBeGreaterThan(splitBudget.sceneBudget.requiredTokens);
    s.write({ pages: [{ ...ben, trashedAt: 1 }] });
    expect(await answer(await s.request(route))).toMatchObject({ sceneBudget: splitBudget.sceneBudget });
});

it("aborts scene-budget token counting with the request signal", async () => {
    const entered = deferred<AbortSignal | undefined>();
    const count: tokenCounters.TokenCounter["count"] = async (_text, _scope, signal) => {
        entered.resolve(signal);
        if (!signal) return 1;
        signal.throwIfAborted();
        return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    };
    const create = tokenCounters.createTokenCounter;
    const created = vi.spyOn(tokenCounters, "createTokenCounter").mockImplementationOnce((options) => ({
        ...create(options),
        count,
    }));
    const s = await server().finally(() => created.mockRestore());
    bindChat(s);
    const scene = { ...page("scene", "Stone bridge"), type: "scene" as const, contextMode: "always" as const };
    s.write({ pages: [scene] });
    const controller = new AbortController();
    const request = new Request(`http://localhost${base}/records/pages/scene?sceneBudget=1`, {
        headers: await s.headers(),
        signal: controller.signal,
    });
    const pending = s.app.request(request);
    const signal = await Promise.race([entered.promise, pending]);
    controller.abort();
    const response = await pending;
    expect(signal).toBe(request.signal);
    expect(await answer(response)).toEqual({ revision: expect.any(String), data: scene });
});

it("reads whole threads in revision-bound byte rounds and refuses a stale continuation", async () => {
    const threads: MemoryThread[] = [
        { id: "a", title: "문😀".repeat(80), who: [], state: "open" },
        { id: "b", title: "문😀".repeat(80), who: [], state: "paused" },
        { id: "c", title: "x".repeat(5000), who: [], state: "done", openedBy: "event" },
    ];
    const s = await server({ routeLimits: { memoryPackageRoundBytes: bytes(threads[0]) + bytes(threads[1]) } });
    const revision = s.write({ threads });
    const first = await answer(await s.request(`${base}/threads`));
    expect(first).toEqual({ revision, threads: threads.slice(0, 2), rebuild: null, next: expect.any(Number) });
    const continuation = `${base}/threads?cursor=${first.next}&revision=${encodeURIComponent(revision)}`;
    expect(await answer(await s.request(continuation))).toEqual({
        revision,
        threads: [threads[2]],
        rebuild: null,
        next: null,
    });
    s.write({ threads: [{ ...threads[2], state: "cancelled" }] });
    await answer(await s.request(continuation), 409);
});

it("projects reconciled memory on every full resource route while jobs and checkpoints read stored fields", async () => {
    const s = await server();
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const ui = kinds.get("ui")!;
    const row = s.store.get(ui, "main")!;
    s.store.put(ui, "main", { ...(row.data as object), memoryAlgorithmType: "structuredMemory" }, row.revision);
    const history = projectionHistory();
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [{ op: "replace", chat: { ...chat, message: history.messages } }],
            },
        ],
    });
    s.write({ events: history.events });
    const context = bindChat(s);
    const readChats = await answer(
        await s.request("/api/resources/read", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ chats: [{ characterId, id: chatId }] }),
        }),
    );
    const collections = await answer(
        await s.request("/api/resources/read", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ chatCollections: [characterId] }),
        }),
    );
    const all = await answer(await s.request("/api/resources?kinds=characters&chats=1"));
    for (const read of [readChats.chats, collections.chatCollections[0].chats, all.chats]) {
        const value = read.find((entry: { id: string }) => entry.id === chatId).data.hypaV3Data;
        expect(sealedHypaV3DataIntact(value)).toBe(true);
        const { structuredMemoryProjection: _seal, structuredMemoryRevision: _revision, ...data } = value;
        expect(data).toEqual(history.expected);
    }
    expect(s.store.readChatSource(characterId, chatId).data).not.toHaveProperty("hypaV3Data");
    expect(s.store.readRefs([], { chats: [{ characterId, id: chatId }] }).chats[0].data).not.toHaveProperty(
        "hypaV3Data",
    );
    expect(loadJobScope(s.store, kinds, context).db.characters[0].chats[0]).not.toHaveProperty("hypaV3Data");
    const saved = s.store.checkpoints.save(characterId, chatId, "Stored fields", "manual")!;
    expect(s.store.checkpoints.compose(characterId, chatId, saved.id)).not.toHaveProperty("hypaV3Data");
    expect(s.store.memory.readRecord(characterId, chatId, "events", "changed")!.data).toMatchObject({
        status: "active",
    });
});

it("projects only when the selected algorithm, events, and stored summary ownership permit it", async () => {
    const s = await server();
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const history = projectionHistory();
    const real = { summaries: [{ text: "Owned by HypaV3", chatMemos: [], isImportant: false }] };
    for (const [id, hypaV3Data, events] of [
        [chatId, undefined, true],
        ["empty", { summaries: [] }, true],
        ["owned", real, true],
        ["no-events", { summaries: [] }, false],
    ] as const) {
        const revision = s.store.chatRevision(characterId, id);
        s.store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId: id,
                    baseRevision: revision,
                    ops: [
                        {
                            op: revision ? "replace" : "create",
                            chat: { ...chat, message: history.messages, ...(hypaV3Data ? { hypaV3Data } : {}) },
                        },
                    ],
                },
            ],
        });
        if (events) writeMemory(s.store, characterId, id, { events: history.events });
    }
    for (const algorithm of ["hypaV3", "structuredMemory"] as const) {
        s.store.applyChanges({
            chats: [chatId, "empty", "owned", "no-events"].map((id) => ({
                characterId,
                chatId: id,
                baseRevision: s.store.chatRevision(characterId, id),
                ops: [{ op: "meta", set: { memoryMode: algorithm } }],
            })),
        });
        const body = await answer(
            await s.request("/api/resources/read", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ chatCollections: [characterId] }),
            }),
        );
        const data = (id: string) => body.chatCollections[0].chats.find((c: { id: string }) => c.id === id).data;
        expect(data("owned").hypaV3Data).toEqual(real);
        expect(data("no-events").hypaV3Data).toEqual({ summaries: [] });
        if (algorithm === "hypaV3") {
            expect(data(chatId)).not.toHaveProperty("hypaV3Data");
            expect(data("empty").hypaV3Data).toEqual({ summaries: [] });
        } else {
            for (const id of [chatId, "empty"])
                expect(data(id).hypaV3Data).toMatchObject({ summaries: history.expected.summaries });
        }
    }
});

it("answers the same revision-sealed reconciled projection as a whole read, including all-retracted and no-projection states", async () => {
    const s = await server();
    const ui = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("ui")!;
    s.store.put(ui, "main", { memoryAlgorithmType: "structuredMemory" }, s.store.get(ui, "main")!.revision);
    const history = projectionHistory();
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [{ op: "replace", chat: { ...chat, message: history.messages } }],
            },
        ],
    });
    const revisions = () => s.json("/api/memory/structured/revisions", { chats: [{ characterId, chatId }] });
    const whole = async () => {
        const body = await answer(await s.json("/api/resources/read", { chats: [{ characterId, id: chatId }] }));
        return body.chats[0].data.hypaV3Data;
    };
    const first = s.write({ events: history.events });
    expect(await answer(await revisions())).toEqual({ revisions: [first] });
    const projected = await answer(await s.request(`${base}/projection`));
    expect(projected.revision).toBe(first);
    expect(projected.hypaV3Data).toEqual(await whole());
    expect(projected.hypaV3Data).toEqual({
        ...history.expected,
        structuredMemoryRevision: first,
        structuredMemoryProjection: expect.any(String),
    });
    expect(sealedHypaV3DataIntact(projected.hypaV3Data)).toBe(true);
    const second = s.write({ events: history.events.map((entry) => ({ ...entry, status: "retracted" as const })) });
    expect(await answer(await revisions())).toEqual({ revisions: [second] });
    const empty = await answer(await s.request(`${base}/projection`));
    expect(empty.hypaV3Data).toMatchObject({ summaries: [], structuredMemoryRevision: second });
    expect(sealedHypaV3DataIntact(empty.hypaV3Data)).toBe(true);
    expect(empty.hypaV3Data).toEqual(await whole());
    s.write({ remove: { events: history.events.map(({ id }) => id) } });
    expect(await answer(await revisions())).toEqual({ revisions: [null] });
    expect(await answer(await s.request(`${base}/projection`))).toMatchObject({ hypaV3Data: null });
    expect(await whole()).toBeUndefined();
});

it("authenticates, limits, epoch-checks and validates both projection refresh routes", async () => {
    const s = await server();
    const revisions = "/api/memory/structured/revisions";
    const init = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chats: [{ characterId, chatId }] }),
    };
    for (const [url, options] of [
        [revisions, init],
        [`${base}/projection`, { headers: {} }],
    ] as const) {
        const denied = await s.app.request(url, {
            ...options,
            headers: { ...options.headers, "x-resource-epoch": s.epoch },
        });
        expect(denied.status).toBeGreaterThanOrEqual(400);
        expect(denied.status).toBeLessThan(500);
        expect(denied.status).not.toBe(429);
        for (const epoch of [null, "wrong-epoch"]) await answer(await s.request(url, options, epoch), 412);
    }
    for (const bad of ["", "\u0000", 12]) {
        for (const field of ["characterId", "chatId"]) {
            await answer(await s.json(revisions, { chats: [{ characterId, chatId, [field]: bad }] }), 400);
        }
    }
    for (const id of [characterId, chatId])
        await answer(await s.request(`${base}/projection`.replace(encodeURIComponent(id), "%00")), 400);
    await answer(
        await s.json(revisions, {
            chats: Array.from({ length: MEMORY_REVISION_CHATS_MAX + 1 }, () => ({ characterId: "c", chatId: "k" })),
        }),
        400,
    );
    expect(ROUTE_TEMPLATES).toContain(revisions);
    expect(ROUTE_TEMPLATES).toContain("/api/memory/structured/:characterId/:chatId/projection");
    // Epoch read consumes one request; these two consume the remainder of the frozen window.
    const limited = await server({ routeLimits: { requestsPerMinute: 3 } });
    await answer(await limited.request(revisions, init));
    await answer(await limited.request(`${base}/projection`));
    await answer(await limited.request(revisions, init), 429);
    await answer(await limited.request(`${base}/projection`), 429);
});

it("refuses projection event bytes over the round cap before reading any message", async () => {
    const input = event("large", "x".repeat(1000));
    const s = await server({ routeLimits: { memoryPackageRoundBytes: bytes(input) - 1 } });
    const ui = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("ui")!;
    s.store.put(ui, "main", { memoryAlgorithmType: "structuredMemory" }, s.store.get(ui, "main")!.revision);
    s.write({ events: [input] });
    const messages: string[] = [];
    const spies = (["get", "all", "iterate"] as const).map((method) => {
        const original = StatementSync.prototype[method];
        return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            if (/\bmessages\b/.test(this.sourceSQL)) messages.push(this.sourceSQL);
            return Reflect.apply(original, this, args);
        });
    });
    try {
        expect(await answer(await s.request(`${base}/projection`), 413)).toMatchObject({ reason: "tooLarge" });
        expect(messages).toEqual([]);
    } finally {
        spies.forEach((spy) => spy.mockRestore());
    }
});

it("returns compact ordered live health at the chat limit without messages or record bodies", async () => {
    const s = await server();
    const ids = [chatId, ...Array.from({ length: MEMORY_HEALTH_CHATS_MAX - 1 }, (_, i) => `health-${i}`)];
    s.store.applyChanges({
        chats: ids
            .slice(1)
            .map((id) => ({ characterId, chatId: id, baseRevision: null, ops: [{ op: "create" as const, chat }] })),
    });
    const p = page("live", "PRIVATE BODY " + "x".repeat(MEMORY_SECTION_BUDGETS.location + 1));
    p.sections[0].unsupported = true;
    for (const id of ids)
        writeMemory(s.store, characterId, id, {
            pages: [p, { ...p, id: "trash", trashedAt: 1 }],
            events: [
                { ...event("stale"), status: "stale", rerecord: true },
                { ...event("retracted"), status: "retracted", rerecord: true },
            ],
            runs: Array.from({ length: STRUCTURED_MEMORY_LIMITS.consecutiveFailures }, (_, i) =>
                run(`failed-${i}`, "failed"),
            ),
        });
    stageRun(s);
    const staged = s.store.memory.rebuild.staged;
    staged.write(
        characterId,
        chatId,
        { epoch: s.epoch, baseRevision: staged.readContents(characterId, chatId)!.revision },
        {
            pages: [{ ...p, id: "staged-bad" }],
            events: [{ ...event("staged-stale"), status: "stale", rerecord: true }],
        },
    );
    const facts = {
        paused: true,
        lastRunFailed: true,
        storedStale: 1,
        pendingRepairs: 1,
        unsupportedSections: 1,
        overBudgetSections: 1,
    };
    const queries: string[] = [];
    let bodies = 0;
    const spies = (["get", "all"] as const).map((method) => {
        const original = StatementSync.prototype[method];
        return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            queries.push(this.sourceSQL);
            const value = Reflect.apply(original, this, args);
            if (JSON.stringify(value)?.includes("PRIVATE BODY")) bodies++;
            return value;
        });
    });
    try {
        const refs = ids.map((chatId) => ({ characterId, chatId }));
        const result = await answer(await s.json("/api/memory/structured/health", { chats: refs }));
        expect(result).toEqual({ health: Array.from({ length: 64 }, () => facts) });
        const jsonReads = (table: string) =>
            queries.filter((sql) => sql.includes(`FROM ${table}`) && /json_/.test(sql)).length;
        expect.soft([jsonReads("memory_pages"), jsonReads("memory_events")]).toEqual([refs.length, refs.length]);
        const size = bytes(result);
        expect(size).toBeLessThan(8 * 1024);
        expect(queries.some((sql) => /\bmessages\b/.test(sql))).toBe(false);
        expect(bodies).toBe(0);
        queries.length = 0;
        s.store.memory.readContents(characterId, chatId);
        expect(bodies).toBe(0);
        expect(queries.some((sql) => /\bmessages\b/.test(sql))).toBe(false);
        queries.length = 0;
        expect((await answer(await s.request(base))).health).toEqual(facts);
        expect(jsonReads("memory_pages")).toBe(1);
        expect(
            await answer(
                await s.json("/api/memory/structured/health", {
                    chats: [refs[0], { characterId, chatId: "gone" }, { characterId, chatId: "other" }],
                }),
            ),
        ).toEqual({
            health: [
                facts,
                null,
                {
                    paused: false,
                    lastRunFailed: false,
                    storedStale: 0,
                    pendingRepairs: 0,
                    unsupportedSections: 0,
                    overBudgetSections: 0,
                },
            ],
        });
        await answer(await s.json("/api/memory/structured/health", { chats: [...refs, refs[0]] }), 400);
        await answer(await s.json("/api/memory/structured/health", { chats: [{ characterId }] }), 400);
    } finally {
        spies.forEach((spy) => spy.mockRestore());
    }
});

it("bounds health scans by stored bytes and answers a chat over the cap unavailable", async () => {
    const s = await server();
    const first = page("first", "문😀");
    const second = page("second", "Another body");
    s.write({ pages: [first, { ...page("trash", "x".repeat(1000)), trashedAt: 1 }] });
    writeMemory(s.store, characterId, "other", { pages: [second] });
    stageRun(s);
    const refs = [chatId, "other"].map((chatId) => ({ characterId, chatId }));
    const empty = {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 0,
        unsupportedSections: 0,
        overBudgetSections: 0,
    };
    expect(s.store.memory.readHealth(refs, 1)).toEqual(["unavailable", "unavailable"]);
    expect(s.store.memory.readHealth(refs, bytes(first) + bytes(second) - 1)).toEqual([empty]);
    expect(s.store.memory.readHealth(refs, bytes(first) + bytes(second))).toEqual([empty, empty]);
});

it("charges event and run bytes for health caps and stops a prefix before event bytes exceed the round budget", async () => {
    const s = await server();
    const first = page("first", "");
    const second = page("second", "");
    const later = page("later", "");
    const e = event("large-event", "문😀".repeat(100));
    const r = { ...run("large-run", "recorded"), input: "문😀".repeat(100) };
    s.write({ pages: [first], events: [e] });
    writeMemory(s.store, characterId, "other", { pages: [second], runs: [r] });
    s.store.applyChanges({
        chats: [{ characterId, chatId: "later", baseRevision: null, ops: [{ op: "create", chat }] }],
    });
    writeMemory(s.store, characterId, "later", { pages: [later] });
    const ref = (chatId: string) => ({ characterId, chatId });
    const empty = {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 0,
        unsupportedSections: 0,
        overBudgetSections: 0,
    };
    const eventCharge = bytes(first) + bytes(e);
    const runCharge = bytes(second) + bytes(r);
    for (const [id, charge] of [
        [chatId, eventCharge],
        ["other", runCharge],
    ] as const) {
        expect(s.store.memory.readHealth([ref(id), ref("missing"), ref("later")], charge - 1)).toEqual([
            "unavailable",
            null,
            empty,
        ]);
        expect(s.store.memory.readHealth([ref(id)], charge)).toEqual([empty]);
    }
    const refs = [ref("later"), ref(chatId)];
    expect(s.store.memory.readHealth(refs, bytes(later) + eventCharge - 1)).toEqual([empty]);
    expect(s.store.memory.readHealth(refs, bytes(later) + eventCharge)).toEqual([empty, empty]);
    expect(s.store.memory.readHealth([ref(chatId), ref("other"), ref("missing"), ref("later")])).toEqual([
        empty,
        empty,
        null,
        empty,
    ]);
});

it("uses the character page budget for both goals and legacy knowledge sections in health reads", async () => {
    const s = await server();
    const p = page("Ada", "x".repeat(1650));
    p.type = "character";
    p.sections = [
        { ...p.sections[0], heading: "goals", body: "x".repeat(1650) },
        { ...p.sections[0], heading: "knowledge", body: "x".repeat(1100) },
    ];
    s.write({ pages: [p] });
    const result = await answer(await s.json("/api/memory/structured/health", { chats: [{ characterId, chatId }] }));
    expect(result.health[0].overBudgetSections).toBe(1);
    const listed = await answer(await s.request(base));
    expect(listed.health.overBudgetSections).toBe(1);
    expect(listed.overBudgetPages).toEqual(["Ada"]);
});

it("lists live over-budget pages in contents order and omits overBudgetPages when empty", async () => {
    const s = await server();
    s.write({ pages: [page("clean", "short")] });
    const cleanListed = await answer(await s.request(base));
    expect(cleanListed).not.toHaveProperty("overBudgetPages");

    const charIdentityOver: MemoryPage = {
        ...page("z-char"),
        type: "character",
        sections: [{ ...page("z-char").sections[0], heading: "identity", body: "x".repeat(601) }],
    };
    const locOver: MemoryPage = {
        ...page("a-loc"),
        type: "location",
        sections: [{ ...page("a-loc").sections[0], heading: "overview", body: "y".repeat(1201) }],
    };
    const trashedOver: MemoryPage = {
        ...page("trash-over"),
        type: "location",
        sections: [{ ...page("trash-over").sections[0], heading: "overview", body: "z".repeat(1201) }],
        trashedAt: 1,
    };
    s.write({ pages: [charIdentityOver, page("within"), locOver, trashedOver] });
    const listed = await answer(await s.request(base));
    expect(listed.pages.map(({ id }: { id: string }) => id)).toEqual(["clean", "z-char", "within", "a-loc"]);
    expect(listed.overBudgetPages).toEqual(["z-char", "a-loc"]);
    expect(listed.health.overBudgetSections).toBe(2);
});

it("lists live unsupported pages in contents order", async () => {
    const s = await server();
    const flagged = (id: string): MemoryPage => ({
        ...page(id),
        sections: [{ ...page(id).sections[0], unsupported: true }],
    });
    s.write({ pages: [flagged("z"), page("clear"), flagged("a"), { ...flagged("trash"), trashedAt: 1 }] });
    const listed = await answer(await s.request(base));
    expect(listed.pages.map(({ id }: { id: string }) => id)).toEqual(["z", "clear", "a"]);
    expect(listed.unsupportedPages).toEqual(["z", "a"]);
    expect(listed.health.unsupportedSections).toBe(2);
});

it.each([false, true])(
    "keeps unsupported and over-budget pages inspectable with unavailable health unless live pages exceed the cap: %s",
    async (overCap) => {
        const s = await server();
        const flagged = page("flagged");
        flagged.sections[0].unsupported = true;
        const overBudget: MemoryPage = {
            ...page("over"),
            type: "location",
            sections: [{ ...page("over").sections[0], heading: "overview", body: "x".repeat(1201) }],
        };
        s.write({
            pages: [flagged, overBudget, { ...flagged, id: "trash", trashedAt: 1 }],
            events: [event("large-history")],
        });
        // Substitute stored byte counts at the SQLite boundary, as in the health-cap tests above.
        // Trash is oversized too, but only live pages may make unsupportedPages unavailable.
        const get = StatementSync.prototype.get;
        const all = StatementSync.prototype.all;
        const spies = [
            vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
                this: StatementSync,
                ...args: unknown[]
            ) {
                if (/memory_pages.*memory_events.*memory_runs.*AS bytes/s.test(this.sourceSQL))
                    return { bytes: MEMORY_HEALTH_ROUND_BYTES + 1000 };
                return Reflect.apply(get, this, args);
            }),
            vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
                this: StatementSync,
                ...args: unknown[]
            ) {
                const rows = Reflect.apply(all, this, args) as Record<string, SQLOutputValue>[];
                if (/AS bytes.*FROM memory_pages WHERE/s.test(this.sourceSQL))
                    return rows.map((row) => ({
                        ...row,
                        bytes:
                            row.id === "trash"
                                ? MEMORY_HEALTH_ROUND_BYTES + 1
                                : overCap
                                  ? MEMORY_HEALTH_ROUND_BYTES
                                  : 100,
                    }));
                return rows;
            }),
        ];
        try {
            const listed = await answer(await s.request(base));
            expect(listed.health).toBe("unavailable");
            expect(listed.pages).toEqual([
                { id: flagged.id, title: flagged.title, type: flagged.type },
                { id: overBudget.id, title: overBudget.title, type: overBudget.type },
            ]);
            expect(listed.unsupportedPages).toEqual(overCap ? [] : ["flagged"]);
            if (overCap) {
                expect(listed.unsupportedPagesUnavailable).toBe(true);
                expect(listed).not.toHaveProperty("overBudgetPages");
            } else {
                expect(listed).not.toHaveProperty("unsupportedPagesUnavailable");
                expect(listed.overBudgetPages).toEqual(["over"]);
            }
            expect(listed).not.toHaveProperty("pendingPatchStatus");
        } finally {
            spies.forEach((spy) => spy.mockRestore());
        }
    },
);

it("counts stored active pending events as actionable, held or neither without reading messages", async () => {
    const s = await server();
    const writable = page("writable");
    const empty = { ...page("empty"), sections: [] };
    const trash = { ...page("trash"), trashedAt: 1 };
    const scene = { ...page("scene"), type: "scene" as const };
    const locked: MemoryPage = {
        ...page("locked"),
        type: "character",
        sections: CHARACTER_SECTION_SLOTS.map((heading) => ({ ...writable.sections[0], heading, locked: true })),
    };
    const addable = { ...page("addable"), sections: [{ ...writable.sections[0], locked: true }] };
    const missingSlot = { ...locked, id: "missing-slot", sections: locked.sections.slice(1) };
    const pending = (id: string, targets: string[]) => ({
        ...event(id),
        // No matching chat messages exist: status is about stored active events, not source reconciliation.
        sources: [{ messageId: "missing-source", hash: "old-hash", index: 0 }],
        pendingPatch: { targets: targets.map((pageId) => ({ pageId, reason: "New facts" })) },
    });
    s.write({
        pages: [writable, empty, trash, scene, locked, addable, missingSlot],
        events: [
            { ...pending("mixed", [trash.id, locked.id, "deleted", writable.id, empty.id]), rerecord: true },
            pending("can-add", [addable.id]),
            pending("missing-slot", [missingSlot.id]),
            pending("trashed", [trash.id, "deleted"]),
            pending("locked", [locked.id]),
            pending("scene", [scene.id]),
            pending("gone", ["deleted"]),
            { ...pending("stale", [writable.id]), status: "stale" },
            { ...pending("retracted", [writable.id]), status: "retracted" },
            event("no-pending"),
        ],
    });
    const queries: string[] = [];
    const spies = (["get", "all", "iterate"] as const).map((method) => {
        const original = StatementSync.prototype[method];
        return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            queries.push(this.sourceSQL);
            return Reflect.apply(original, this, args);
        });
    });
    try {
        const listed = await answer(await s.request(base));
        expect(listed.health).not.toBe("unavailable");
        expect(listed.pendingPatchStatus).toEqual({ actionable: 3, held: 3 });
        expect(queries.some((sql) => /\bmessages\b/.test(sql))).toBe(false);
    } finally {
        spies.forEach((spy) => spy.mockRestore());
    }
});

it("keeps recorded language tied to the newest recorded writer run", async () => {
    const s = await server();
    const auxiliary = (id: string, kind: MemoryRun["kind"]): MemoryRun => ({
        ...run(id, "recorded"),
        kind,
        language: "French",
    });
    s.write({ runs: [auxiliary("chapter-only", "chapter")] });
    expect(await answer(await s.request(base))).toMatchObject({ recordedLanguage: null });
    s.write({
        runs: [
            { ...run("writer", "recorded"), language: "Korean" },
            auxiliary("flush", "flush"),
            auxiliary("chapter", "chapter"),
            auxiliary("review", "threadReview"),
        ],
    });
    expect(await answer(await s.request(base))).toMatchObject({ recordedLanguage: "Korean" });
    s.write({
        runs: [{ ...run("new-writer", "recorded"), kind: "record", language: "English" }, auxiliary("last", "chapter")],
    });
    expect(await answer(await s.request(base))).toMatchObject({ recordedLanguage: "English" });
});

it("excludes auxiliary coverage runs before assigning page cursors", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    const revision = s.write({
        runs: [
            { ...run("aux-first"), kind: "chapter" },
            run("writer-first"),
            { ...run("aux-middle"), kind: "flush" },
            { ...run("writer-last", "skipped"), kind: "record" },
            { ...run("aux-last"), kind: "threadReview" },
        ],
    });
    const first = await answer(await s.request(`${base}/coverage`));
    expect(first).toMatchObject({ runs: [{ id: "writer-first" }], next: 1 });
    expect(first.runs).toHaveLength(1);
    const last = await answer(await s.request(`${base}/coverage?cursor=1&revision=${encodeURIComponent(revision)}`));
    expect(last).toMatchObject({ runs: [{ id: "writer-last" }], next: null });
    expect(last.runs).toHaveLength(1);
});

it("returns chat-wide run totals only on the first page and keeps older cursors stable across appends", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    writeMemory(s.store, characterId, "other", { runs: [run("foreign")] });
    const chapter: MemoryRun = {
        ...run("chapter", "recorded"),
        kind: "chapter",
        input: undefined,
        settingsFingerprint: undefined,
        usage: { stages: [{ stage: "chapter", calls: 1, inputTokens: 11, outputTokens: 7, durationMs: 123 }] },
    };
    const revision = s.write({
        runs: [{ ...run("older"), analysisFingerprint: "Private analysis settings" }, chapter],
    });
    const first = await answer(await s.request(`${base}/runs`));
    expect(first.runs.map(({ id }: MemoryRun) => id)).toEqual(["chapter"]);
    expect(first.summary).toEqual({
        totalRuns: 2,
        inputTokens: 22,
        outputTokens: 14,
        durationMs: 246,
        failedRuns: 1,
        deferredRuns: 0,
        detailedRuns: 1,
        byKind: {
            record: { runs: 1, inputTokens: 11, outputTokens: 7 },
            chapter: { runs: 1, inputTokens: 11, outputTokens: 7 },
        },
        byStage: { chapter: { calls: 1, inputTokens: 11, outputTokens: 7 } },
    });
    s.store.memory.appendRun(characterId, chatId, s.epoch, { ...chapter, id: "newer" });
    const last = await answer(
        await s.request(`${base}/runs?cursor=${first.next}&revision=${encodeURIComponent(revision)}&logGeneration=0`),
    );
    expect(last.runs.map(({ id }: MemoryRun) => id)).toEqual(["older"]);
    expect(last.runs[0]).not.toHaveProperty("analysisFingerprint");
    expect(last.next).toBeNull();
    expect(last).not.toHaveProperty("summary");
    expect(last).toMatchObject({ revision, logGeneration: 0 });
    expect((await answer(await s.request(`${base}/runs?cursor=0`))).summary.totalRuns).toBe(3);
});

it.each(["pagination", "detail"])("validates Log generation for %s across receipt eviction", async (view) => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    const chapter = (id: string): MemoryRun => ({
        ...run(id, "recorded"),
        kind: "chapter",
        input: undefined,
        settingsFingerprint: undefined,
    });
    const revision = s.write({ runs: Array.from({ length: 500 }, (_, i) => chapter(`chapter-${i}`)) });
    const first = await answer(await s.request(`${base}/runs?view=summary`));
    expect(first).toMatchObject({ revision, logGeneration: 0, next: expect.any(Number) });
    const query = new URLSearchParams({ revision });
    if (view === "pagination") {
        query.set("cursor", String(first.next));
        query.set("view", "summary");
    }
    const path = `${base}/runs${view === "detail" ? "/chapter-0" : ""}?${query}&logGeneration=`;
    expect(await answer(await s.request(`${path}0`))).toMatchObject({ revision, logGeneration: 0 });

    s.store.memory.appendRun(characterId, chatId, s.epoch, chapter("newest"));
    expect(await answer(await s.request(`${path}0`), 409)).toMatchObject({ reason: "changed" });
    for (const value of ["", "-1", "1.5", "9007199254740992", "0&logGeneration=0"]) {
        expect(await answer(await s.request(`${path}${value}`), 400)).toMatchObject({
            error: "logGeneration must be a non-negative safe integer",
        });
    }
    const current = await s.request(`${path}1`);
    if (view === "pagination") {
        expect(await answer(current)).toMatchObject({ revision, logGeneration: 1 });
    } else {
        expect(await answer(current, 404)).toMatchObject({ reason: "recordGone" });
    }
});

it("marks the first run summary unavailable when stored history exceeds the summary budget", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    const padding = "x".repeat(MEMORY_HEALTH_ROUND_BYTES / 8);
    s.write({ runs: Array.from({ length: 9 }, (_, i) => ({ ...run(`large-${i}`), input: padding })) });
    const first = await answer(await s.request(`${base}/runs`));
    expect(first.summary).toBe("unavailable");
    expect(first.runs).toHaveLength(1);
});

it("exports trashed pages only when the package explicitly includes trash", async () => {
    const s = await server();
    const live = page("live");
    const trashed = { ...page("trashed", "Recoverable text"), trashedAt: 123 };
    const revision = s.write({ pages: [live, trashed] });
    expect(await answer(await s.request(`${base}/package`))).toEqual({
        revision,
        pages: [live],
        events: [],
        next: null,
    });
    expect(await answer(await s.request(`${base}/package?includeTrash=1`))).toEqual({
        revision,
        pages: [live, trashed],
        events: [],
        next: null,
    });
});

it("continues a bounded newest-first coverage window without gaps or repeated rows", async () => {
    const s = await server();
    const revision = s.write({ events: ["z", "a", "m"].map((id) => event(id)) });
    const url = `${base}/coverage?direction=desc&limit=2`;
    const first = await answer(await s.request(url));
    expect(first.events.map(({ id }: { id: string }) => id)).toEqual(["m", "a"]);
    expect(first).toMatchObject({ revision, next: expect.any(Number) });
    const second = await answer(
        await s.request(`${url}&${new URLSearchParams({ cursor: String(first.next), revision })}`),
    );
    expect(second.events.map(({ id }: { id: string }) => id)).toEqual(["z"]);
    expect(second).toMatchObject({ revision, next: null });

    for (const query of ["direction=newest", "direction=desc&direction=asc", "limit=0", "limit=501", "limit=1.5"]) {
        expect((await s.request(`${base}/coverage?${query}`)).status, query).toBe(400);
    }
});

it("budgets windowed coverage run bodies and continues them independently of events", async ({ onTestFinished }) => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 512 } });
    const revision = s.write({
        events: [event("older"), event("newer")],
        runs: ["failed-first", "failed-last"].map((id) => ({ ...run(id), input: "x".repeat(512) })),
    });
    const observed = observeMemoryRows(["events", "runs"]);
    onTestFinished(observed.restore);
    const url = `${base}/coverage?direction=desc&limit=1`;
    const first = (await answer(await s.request(url))) as RoundIds & { runsNext: number | null };
    expect(observed.bodies).toEqual({ events: 1, runs: 0 });
    expect(first.events.map(({ id }) => id)).toEqual(["newer"]);
    expect(first).toMatchObject({ revision, runs: [], next: expect.any(Number), runsNext: 0 });

    let runsNext = first.runsNext;
    for (const [index, id] of ["failed-first", "failed-last"].entries()) {
        const query = new URLSearchParams({ revision, runsCursor: String(runsNext) });
        const round = await answer(await s.request(`${url}&${query}`));
        expect(round).toMatchObject({
            revision,
            events: [],
            runs: [{ id, result: "failed" }],
            next: null,
            runsNext: index === 0 ? 1 : null,
        });
        expect(observed.bodies).toEqual({ events: 1, runs: index + 1 });
        runsNext = round.runsNext;
    }

    const query = new URLSearchParams({ revision, cursor: String(first.next) });
    const last = (await answer(await s.request(`${url}&${query}`))) as RoundIds;
    expect(last.events.map(({ id }) => id)).toEqual(["older"]);
    expect(last).toMatchObject({ revision, runs: [], next: null, runsNext: null });
    expect(observed.bodies).toEqual({ events: 2, runs: 2 });
});

it.each([
    { route: "story", kind: "events" },
    { route: "threads", kind: "threads" },
    { route: "facts", kind: "facts" },
] as const)("budgets selected $route bodies in ID order and fences continuations", async ({ route, kind }) => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 512 } });
    const ids = ["first", "second", "third"];
    const body = (id: string, small: number) => "x".repeat(id === "first" ? 512 : small);
    const revision = s.write({
        events: ids.map((id) => event(id, body(id, 175))),
        threads: ids.map((id): MemoryThread => ({ id, title: body(id, 330), who: [], state: "open" })),
        facts: ids.map((id): MemoryFact => ({
            id,
            fact: body(id, 330),
            visibility: "common",
            holders: [],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: 1,
        })),
    });
    const observed = observeMemoryRows([kind]);
    onTestFinished(observed.restore);
    const query = new URLSearchParams({ ids: "third,missing,first,third,second" });
    for (const [index, id] of ["third", "first", "second"].entries()) {
        const round = await answer(await s.request(`${base}/${route}?${query}`));
        expect(observed.bodies[kind]).toBe(index + 1);
        expect(round[kind].map((record: { id: string }) => record.id)).toEqual([id]);
        expect(round).toMatchObject({ revision, next: [2, 3, null][index] });
        if (round.next !== null) query.set("cursor", String(round.next));
        query.set("revision", revision);
    }

    const latest = s.write({ pages: [page("new-revision")] });
    expect(await answer(await s.request(`${base}/${route}?${query}`), 409)).toMatchObject({ revision: latest });
});

it("returns only the requested story summaries and validates the selection", async () => {
    const s = await server();
    const revision = s.write({ events: [event("unrequested"), event("gate/one", "The gate opened.")] });
    const url = (ids: string) => `${base}/story?${new URLSearchParams({ ids })}`;
    expect(await answer(await s.request(url("missing,gate/one")))).toEqual({
        revision,
        next: null,
        events: [{ id: "gate/one", summary: "The gate opened.", storyTime: { text: "Morning" }, participants: [] }],
    });
    for (const ids of ["", "gate/one,..", Array.from({ length: 201 }, (_, i) => `e${i}`).join(",")]) {
        expect((await s.request(url(ids))).status).toBe(400);
    }
});

it("looks up only the requested threads, skipping missing IDs and rejecting invalid selections", async () => {
    const s = await server();
    const wanted: MemoryThread = { id: "t/1", title: "The promise", who: [], state: "paused" };
    const revision = s.write({ threads: [{ ...wanted, id: "unrequested" }, wanted] });
    const url = (ids: string) => `${base}/threads?${new URLSearchParams({ ids })}`;
    expect(await answer(await s.request(url("missing,t/1")))).toEqual({
        revision,
        next: null,
        rebuild: null,
        threads: [wanted],
    });
    for (const ids of ["t/1,", ".", Array.from({ length: 21 }, (_, i) => `t${i}`).join(",")]) {
        expect((await s.request(url(ids))).status).toBe(400);
    }
});

it("keeps parsed patches and patch input in the export but omits them from Log summaries and details", async () => {
    const s = await server();
    const baseRun = run("run/one", "recorded");
    const row = {
        ...baseRun,
        eventId: "event",
        analysis: { event: { title: "Analysis title" } } as NonNullable<MemoryRun["analysis"]>,
        patches: [
            { pageId: "gate", heading: "State", op: "upsert" as const, body: "The gate opened" },
            { pageId: "cara", heading: "condition", op: "delta" as const, delta: { add: ["- Lin: guide"] } },
        ],
        patchInput: "Patch input",
        rawAnalysis: "Raw analysis",
        rawPatch: "Raw patch",
        receipt: {
            state: "recorded" as const,
            eventId: "event",
            patchDeferred: true as const,
            pages: [{ pageId: "gate", title: "The gate", created: true, sections: [] }],
            refused: [],
            unverified: [],
            warnings: [],
        },
    };
    const revision = s.write({ runs: [row] });
    const summary = await answer(await s.request(`${base}/runs?view=summary`));
    expect(summary).toMatchObject({ revision, logGeneration: 0, total: 1, next: null });
    expect(summary.runs).toEqual([
        {
            id: row.id,
            result: row.result,
            model: row.model,
            eventId: row.eventId,
            window: row.window,
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            durationMs: row.durationMs,
            error: row.error,
            receipt: { state: "recorded", eventId: "event", patchDeferred: true, warnings: [] },
            detailOmitted: true,
        },
    ]);
    expect((await s.request(`${base}/runs?view=unknown`)).status).toBe(400);

    const { input, settingsFingerprint, ...publicRun } = row;
    expect((await answer(await s.request(`${base}/runs`))).runs).toEqual([publicRun]);
    const { patches, patchInput, ...detail } = publicRun;
    expect(await answer(await s.request(`${base}/runs/${encodeURIComponent(row.id)}`))).toEqual({
        revision,
        logGeneration: 0,
        run: detail,
    });
    expect(await answer(await s.request(`${base}/runs/missing`), 404)).toMatchObject({ reason: "recordGone" });
});

it("serves bounded non-retracted relationship shift rounds with current message positions", async () => {
    const { relationshipShiftsPerEvent, labelChars, factChars } = STRUCTURED_MEMORY_LIMITS;
    const greetingEvent: MemoryEvent = {
        ...event("greeting"),
        title: "T".repeat(MEMORY_FIND_EXCERPT_CHARS + 20),
        storyTime: { text: "L".repeat(labelChars + 10) },
        greeting: { fmIndex: 0, hash: greetingSourceHash("Hello") },
        sources: [],
        grade: 4,
        relationshipShifts: Array.from({ length: relationshipShiftsPerEvent + 2 }, (_, index) => ({
            from: "alice",
            to: `p${index}`,
            direction: "D".repeat(labelChars + 10),
            note: "N".repeat(factChars + 15),
        })),
    };
    const emptyEvent = event("empty");
    const retractedEvent: MemoryEvent = {
        ...event("retracted"),
        status: "retracted",
        relationshipShifts: [{ from: "alice", to: "kael", direction: "hostile", note: "Withdrawn" }],
    };
    const laterEvent: MemoryEvent = {
        ...event("later"),
        sources: [{ messageId: "m-later", hash: "h", index: 0 }],
        relationshipShifts: [{ from: "kael", to: "alice", direction: "warmer", note: "After rescue" }],
    };
    const missingSourceEvent: MemoryEvent = {
        ...event("unanchored"),
        sources: [{ messageId: "m-gone", hash: "h", index: 99 }],
        relationshipShifts: [{ from: "alice", to: "mina", direction: "wary", note: "Unknown turn" }],
    };
    const budget = bytes(greetingEvent);
    const s = await server({ routeLimits: { memoryPackageRoundBytes: budget } });
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "replace",
                        chat: {
                            ...chat,
                            message: [
                                { role: "char", data: "first", chatId: "m-other" },
                                { role: "user", data: "second", chatId: "m-later" },
                            ],
                        },
                    },
                ],
            },
        ],
    });
    const revision = s.write({
        events: [greetingEvent, emptyEvent, retractedEvent, laterEvent, missingSourceEvent],
    });

    const first = await answer(await s.request(`${base}/relationships`));
    expect(first.revision).toBe(revision);
    expect(first.next).toBe(1);
    expect(first.events).toHaveLength(1);
    expect(first.events[0]).toMatchObject({
        id: "greeting",
        title: "T".repeat(MEMORY_FIND_EXCERPT_CHARS),
        sourceIndex: -1,
        storyTime: "L".repeat(labelChars),
        grade: 4,
    });
    expect(first.events[0].shifts).toHaveLength(relationshipShiftsPerEvent);
    expect(first.events[0].shifts[0]).toEqual({
        from: "alice",
        to: "p0",
        direction: "D".repeat(labelChars),
        note: "N".repeat(factChars),
    });

    const collected = [...first.events];
    let cursor = first.next;
    while (cursor !== null) {
        const round = await answer(
            await s.request(`${base}/relationships?${new URLSearchParams({ cursor: String(cursor), revision })}`),
        );
        collected.push(...round.events);
        cursor = round.next;
    }
    expect(collected.map(({ id, sourceIndex }) => [id, sourceIndex])).toEqual([
        ["greeting", -1],
        ["later", 1],
        ["unanchored", null],
    ]);

    const nextRevision = s.write({ events: [greetingEvent] });
    expect(nextRevision).not.toBe(revision);
    await answer(await s.request(`${base}/relationships?${new URLSearchParams({ cursor: "1", revision })}`), 409);
});
