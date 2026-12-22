// @vitest-environment node
import { takeCapture } from "./chatHistoryFixtures.ts";
import syncFs, {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { botPreset } from "../../../shared/database.ts";
import { memoryChapterMark } from "../../../shared/structuredMemory.ts";
import { UPSTREAM_EXPORT_PREPARE_PATH } from "../../../shared/upstreamExportReport.ts";
import { ArchiveRejectedError } from "../data/archive.ts";
import { createAssetLifecycle } from "../data/assetLifecycle.ts";
import { createChatHistoryStore } from "../data/chatHistoryStore.ts";
import { COUNT_USER_TURNS_SQL } from "../data/chatStore.ts";
import { createCheckpointService } from "../data/checkpointService.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { createRequestHistory } from "../data/requestHistory.ts";
import {
    createResourceStore,
    omittedStagedRebuilds,
    ResourceConflictError,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { createSnapshotManager } from "../data/snapshots.ts";
import { runUpstreamExportWorker } from "../data/upstream/exportRunner.ts";
import { stageUpstreamExport } from "../data/upstream/exportStage.ts";
import { decodeUpstreamSave, encodeUpstreamDatabase, writeUpstreamDatabase } from "../data/upstream/risuSave.ts";
import { assetVerification } from "../http/assetVerification.ts";
import { createGenerationJobs } from "../jobs/generationJobs.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { memoryTokenPolicy, scopeChat, scopeWithPreset } from "../jobs/jobScope.ts";
import { loadRunScope } from "../jobs/runSetup.ts";
import { makeChapters } from "../prompt/memory/structured/chapters.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { restoreValidated } from "../routes/backups.ts";
import { createExportHolds } from "../routes/backupsUpstreamExport.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import { createFixture } from "./fixtures/memory/structured/harness.ts";
import { generateStory } from "./fixtures/memory/structured/story.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { stageSnapshot } from "./stagedRestore.ts";
import { createResourceTestClient, hex } from "./testSupport.ts";

vi.mock(import("../data/upstream/exportRunner.ts"), async (original) => {
    const { createExportRunnerMock } = await import("./exportRunnerMock.ts");
    return createExportRunnerMock(await original(), { runUpstreamExportWorker: vi.fn() });
});

const cleanups: (() => unknown | Promise<unknown>)[] = [];
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const at = Date.UTC(2030, 0, 20);
beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
});
afterEach(async () => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});
function directory() {
    const dir = mkdtempSync(path.join(import.meta.dirname, ".perf-h1-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}
function fixture() {
    const dir = directory();
    const file = path.join(dir, "data", "resources.sqlite");
    const store = createResourceStore({ file, kinds });
    cleanups.push(() => store.close());
    const db = new DatabaseSync(file);
    cleanups.push(() => db.close());
    const first = (name: string) => (store.get(kinds.get(name)!, "main")!.data as { id: string }[])[0].id;
    const binding = { presetId: first("presets"), modelPresetId: first("modelPresets"), personaId: first("personas") };
    store.put(kinds.get("characters")!, "c", { chaId: "c", type: "character", name: "C" }, null);
    store.applyChanges({
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: "k",
                            name: "K",
                            note: "old",
                            localLore: [],
                            message: [{ chatId: "m", role: "user", data: "Hello" }],
                            promptPresetId: binding.presetId,
                            modelPresetId: binding.modelPresetId,
                            bindedPersona: binding.personaId,
                        },
                    },
                ],
            },
        ],
    });
    const edit = (ops: ChatOp[]) =>
        store.applyChanges({
            chats: [{ characterId: "c", chatId: "k", baseRevision: store.chatRevision("c", "k"), ops }],
        });
    return { dir, file, store, db, binding, edit };
}
function snapshots(f: ReturnType<typeof fixture>) {
    const manager = createSnapshotManager({ store: f.store, dir: path.join(f.dir, "backups") });
    cleanups.push(() => manager.stop());
    return manager;
}
function history(f: ReturnType<typeof fixture>) {
    const file = path.join(f.dir, "history.sqlite");
    const store = createChatHistoryStore({ file, databaseFile: f.file, now: () => at });
    cleanups.push(() => store.close());
    return { history: store, file };
}
function latch() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
// Observe executions, including statements prepared before the spy was installed.
function sqlReads() {
    const reads: { sql: string; args: unknown[] }[] = [];
    for (const method of ["all", "get", "iterate"] as const) {
        const original = StatementSync.prototype[method];
        vi.spyOn(StatementSync.prototype, method).mockImplementation(function (this: StatementSync, ...args: any[]) {
            reads.push({ sql: this.sourceSQL, args });
            return Reflect.apply(original, this, args);
        });
    }
    return reads;
}
function plan(db: DatabaseSync, query: { sql: string; args: unknown[] }) {
    const statement = db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`);
    return Reflect.apply(statement.all, statement, query.args)
        .map((row: { detail: string }) => row.detail)
        .join("\n") as string;
}

// SRV1-3: admission, initial load, and a resolved chain share one detached transcript.
it.each([false, true])(
    "reuses admission and presetChain scopes, refreshing a changed revision (%s)",
    async (changed) => {
        const f = fixture();
        const manager = snapshots(f);
        const presetKind = kinds.get("presets")!;
        const presets = f.store.get(presetKind, "main")!;
        const base = (presets.data as botPreset[])[0];
        const providers = f.store.get(kinds.get("providers")!, "main")!;
        f.store.put(
            kinds.get("providers")!,
            "main",
            { ...(providers.data as object), presetChain: "Chain" },
            providers.revision,
        );
        f.store.put(
            presetKind,
            "main",
            [
                { ...base, presetChain: "Chain" },
                { ...base, id: "chain", name: "Chain", mainPrompt: "chain prompt" },
            ],
            presets.revision,
        );
        const start = latch();
        const read = vi.spyOn(f.store, "readChatSource");
        let loaded: ReturnType<typeof loadRunScope> | undefined;
        const jobs = createGenerationJobs({
            store: f.store,
            kinds,
            gate: manager.gate,
            snapshots: manager,
            lock: createGenerationLock(),
            authorize: async () => true,
            now: () => at,
            runner: async (job) => {
                await start.promise;
                loaded = loadRunScope(job, { store: f.store, kinds });
                const picked = loaded.db.botPresets.find((p) => p.name === loaded!.db.presetChain)!;
                loaded = scopeWithPreset(loaded, picked);
                job.emit({ type: "done", revision: loaded.chatRevision });
            },
        });
        cleanups.push(async () => {
            start.resolve();
            await jobs.drain();
            jobs.dispose();
        });
        expect(
            jobs.create(
                {
                    kind: "send",
                    clientId: "tab",
                    context: {
                        characterId: "c",
                        chatId: "k",
                        ...f.binding,
                        input: "",
                        chatRevision: f.store.chatRevision("c", "k")!,
                    },
                },
                f.store.epoch(),
            ).ok,
        ).toBe(true);
        expect(read).toHaveBeenCalledTimes(1);
        if (changed) f.edit([{ op: "meta", set: { note: "new" } }]);
        start.resolve();
        await jobs.drain();
        expect(read).toHaveBeenCalledTimes(changed ? 2 : 1);
        expect(scopeChat(loaded!)?.note).toBe(changed ? "new" : "old");
        expect(loaded!.chatRevision).toBe(f.store.chatRevision("c", "k"));
        expect(loaded!.promptPreset.id).toBe("chain");
        expect(loaded!.db.mainPrompt).toBe("chain prompt");
        expect(loaded!.request.db.mainPrompt).toBe("chain prompt");
    },
);

// SRV1-4: both filtering and the empty-memory adoption guard survive bulk loading.
it("bulk-loads prompt records without individual reads, including the ended-thread adoption guard", () => {
    const f = fixture();
    f.edit([
        { op: "meta", set: { hypaV3Data: { summaries: [{ text: "Arrival", chatMemos: ["m"], isImportant: false }] } } },
    ]);
    const records = memoryRecords(["a", "b", "trash"]);
    records.pages[2].trashedAt = at;
    records.threads[1].state = "done";
    records.threads[2].state = "cancelled";
    writeMemory(f.store, "c", "k", records);
    const read = vi.spyOn(f.store.memory, "readRecord");
    const prompt = readMemoryRecords(f.store, "c", "k");
    expect(read).not.toHaveBeenCalled();
    expect(prompt.pages.map((p) => p.id)).toEqual(["a", "b"]);
    expect(prompt.trash?.map((p) => p.id)).toEqual(["trash"]);
    expect(prompt.events.map((p) => p.id)).toEqual(["a", "b", "trash"]);
    expect(prompt.threads.map((p) => p.id)).toEqual(["a"]);
    expect(prompt.runs.map((p) => p.id)).toEqual(["a", "b", "trash"]);
    expect(!!prompt.adoptionHeld).toBe(false);
    f.db.exec("DELETE FROM memory_pages; DELETE FROM memory_events; DELETE FROM memory_threads WHERE id != 'b'");
    expect(!!readMemoryRecords(f.store, "c", "k").adoptionHeld).toBe(false);
    f.db.exec("DELETE FROM memory_threads");
    expect(readMemoryRecords(f.store, "c", "k").adoptionHeld).toBe(true);
    expect(read).not.toHaveBeenCalled();
});

// SRV1-5: explain the production queries, not hand-written equivalents.
it("uses partial writer indexes and prunes only settled prompts outside the retained retry", () => {
    const f = fixture();
    const runs = memoryRecords(["old", "failed", "retry", "pending", "settling"]).runs;
    runs[1].result = "failed";
    runs[2].result = "skipped";
    runs[3].result = runs[4].result = "pending";
    writeMemory(f.store, "c", "k", { runs });
    // Seed old prompts as legacy data: settlement must prune these too.
    f.db.exec(`UPDATE memory_runs SET data = json_set(data, '$.input', 'prompt', '$.patchInput', 'patch')`);
    const reads = sqlReads();
    f.store.memory.write(
        "c",
        "k",
        { epoch: f.store.epoch(), baseRevision: f.store.memory.readRevision("c", "k")!, pruneRunPrompts: true },
        { runs: [{ ...runs[4], result: "recorded" }] },
    );
    readMemoryRecords(f.store, "c", "k");
    const queries = [
        ["prompts", /json_type\(data/],
        ["writer_retry", /result IN \('failed', 'skipped'\)/],
        ["writer_status", /result IN \('recorded', 'failed'\)/],
        ["settled", /result != 'pending'/],
    ] as const;
    for (const [index, pattern] of queries) {
        const query = reads.find(({ sql }) => /FROM memory_runs\b/.test(sql) && pattern.test(sql));
        expect(query, index).toBeDefined();
        const detail = plan(f.db, query!);
        expect(detail).toContain(`SEARCH memory_runs USING INDEX memory_runs_${index}`);
        expect(detail).not.toMatch(/SCAN memory_runs\b/);
    }
    const stored = Object.fromEntries(
        f.db
            .prepare("SELECT id, data FROM memory_runs")
            .all()
            .map((r) => [r.id, JSON.parse(String(r.data))]),
    );
    for (const id of ["old", "failed", "settling"]) {
        expect(stored[id]).not.toHaveProperty("input");
        expect(stored[id]).not.toHaveProperty("patchInput");
    }
    for (const id of ["retry", "pending"]) expect(stored[id]).toMatchObject({ input: "prompt", patchInput: "patch" });
});

// SRV1-6: a synchronous hook forces the exact stage/save race without timing.
it("stages automatic checkpoints before the transaction and retries a real revision conflict", () => {
    const f = fixture();
    f.store.checkpoints.writePolicy("c", "k", { autoEvery: 1, autoKeep: 2, lastAutoTurns: null });
    const reads = sqlReads();
    const policy = vi.spyOn(f.store.checkpoints, "readPolicy");
    const apply = f.store.applyChanges.bind(f.store);
    const staged: string[] = [];
    const conflicts: unknown[] = [];
    let entered = false;
    vi.spyOn(f.store, "applyChanges").mockImplementation((batch, options) => {
        if (!options?.inTransaction) return apply(batch, options);
        const capture = policy.mock.results.at(-1)?.value?.staged;
        staged.push(capture?.source);
        expect(policy.mock.calls.at(-1)?.[2]).toEqual({ stageUserTurns: entered ? 2 : 1 });
        expect(capture).toBeDefined();
        if (!entered) {
            entered = true;
            apply({
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: f.store.chatRevision("c", "k"),
                        ops: [
                            {
                                op: "append",
                                anchor: { after: "m" },
                                messages: [{ chatId: "new", role: "user", data: "New revision" }],
                            },
                        ],
                    },
                ],
            });
        }
        const before = reads.length;
        try {
            return apply(batch, options);
        } catch (error) {
            conflicts.push(error);
            throw error;
        } finally {
            expect(reads.slice(before).filter((r) => r.sql === COUNT_USER_TURNS_SQL)).toEqual([]);
        }
    });
    createCheckpointService({ store: f.store, busy: () => false, memoryTasks: null }).autoSave("c", "k");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toBeInstanceOf(ResourceConflictError);
    expect(staged).toHaveLength(2);
    expect(staged[0]).not.toBe(staged[1]);
    expect(staged[1]).toBe(f.store.chatRevision("c", "k"));
    expect(reads.filter((r) => r.sql === COUNT_USER_TURNS_SQL)).toHaveLength(2);
    const saved = f.store.checkpoints.list("c", "k")!;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ userTurns: 2, messageCount: 2 });
    expect(f.store.checkpoints.compose("c", "k", saved[0].id)?.message.map((m) => m.data)).toEqual([
        "Hello",
        "New revision",
    ]);
    expect(f.store.checkpoints.readPolicy("c", "k")?.lastAutoTurns).toBe(2);
});

// SRV1-9: 257 old captures share their pages; no bytes are freed until the last owner leaves.
it("shares live-chat inventory and evicts the exact shared-page prefix in bounded batches", () => {
    const f = fixture();
    const h = history(f);
    const db = new DatabaseSync(h.file);
    cleanups.push(() => db.close());
    const capture = (note: string) => {
        f.edit([{ op: "meta", set: { note } }]);
        return takeCapture(h.history, "c", "k").id;
    };
    const pinned = capture("pinned");
    expect(h.history.pin(pinned, true).outcome).toBe("ok");
    const old = capture("obsolete shared page");
    const columns = db
        .prepare("PRAGMA table_info(historyCaptures)")
        .all()
        .map((r) => String(r.name))
        .filter((n) => n !== "seq");
    db.exec("BEGIN");
    db.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 256)
        INSERT INTO historyCaptures (${columns.join(",")}) SELECT ${columns.map((c) => (c === "id" ? "'clone-' || n.i" : `c.${c}`)).join(",")}
        FROM historyCaptures c, n WHERE c.id = ?`,
    ).run(old);
    db.prepare(
        `INSERT INTO historyPageRefs (captureSeq, hash) SELECT c.seq, r.hash FROM historyCaptures c
        JOIN historyPageRefs r ON r.captureSeq = (SELECT seq FROM historyCaptures WHERE id = ?)
        WHERE c.id LIKE 'clone-%'`,
    ).run(old);
    db.exec("COMMIT");
    const middle = capture("keep this older capture");
    const newest = capture("newest live capture");
    const before = Number(db.prepare("SELECT SUM(bytes) AS n FROM historyPages").get()!.n);
    const oldBytes = Buffer.byteLength(JSON.stringify("obsolete shared page"));
    const reads = sqlReads();
    const marked = h.history.markOrphans();
    expect(marked).toMatchObject({ outcome: "ok", liveChats: new Set([JSON.stringify(["c", "k"])]) });
    if (marked.outcome !== "ok") throw new Error(marked.outcome);
    const writes = h.history.writeCount();
    const generations: unknown[] = [];
    const run = StatementSync.prototype.run;
    vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (this: StatementSync, ...args) {
        const result = run.apply(this, args);
        if (/historyMeta/.test(this.sourceSQL) && args.includes("generation")) generations.push(args);
        return result;
    });
    expect(
        h.history.cleanup({ days: 365, maxMb: (before - oldBytes) / 1024 ** 2, liveChats: marked.liveChats }),
    ).toMatchObject({
        outcome: "ok",
        aged: 0,
        trimmed: 257,
        bytesFreed: oldBytes,
        overCap: false,
    });
    expect(reads.filter((r) => r.sql === "SELECT characterId, id FROM chats")).toHaveLength(1);
    expect(h.history.writeCount() - writes).toBe(2);
    expect(generations).toHaveLength(2);
    expect(
        db
            .prepare("SELECT id FROM historyCaptures ORDER BY seq")
            .all()
            .map((r) => r.id),
    ).toEqual([pinned, middle, newest]);
    expect(h.history.status()).toMatchObject({ countedBytes: before - oldBytes });
    expect(db.prepare("SELECT SUM(bytes) AS n FROM historyPages").get()!.n).toBe(before - oldBytes);
});

// SRV1-10: thirty events make two chapters and leave the ten recent events loose.
it.each([false, true])(
    "reuses chapter plans and refreshes an external revision (%s), enforcing legacy claims",
    async (changed) => {
        const f = createFixture({
            dir: directory(),
            story: generateStory({ language: "en", turns: 20, seed: 17 }),
            algorithm: "structuredMemory",
        });
        cleanups.push(() => f.dispose());
        const {
            store,
            chatRef: { chaId, chatId },
        } = f;
        const messages = f.messages().slice(0, 30);
        expect(messages).toHaveLength(30);
        const events = memoryRecords(messages.map((_, i) => `e${i}`)).events.map((e, i) => ({
            ...e,
            sources: [{ messageId: messages[i].chatId!, index: i, hash: messageSourceHash(messages[i]) }],
        }));
        writeMemory(store, chaId, chatId, { events });
        const scope = f.jobScope();
        const { host } = f.hostOf(scope);
        const request = vi.spyOn(host, "request").mockImplementation(async () => {
            if (changed && request.mock.calls.length === 1)
                store.applyChanges({
                    chats: [
                        {
                            characterId: chaId,
                            chatId,
                            baseRevision: store.chatRevision(chaId, chatId),
                            ops: [{ op: "meta", set: { note: "external revision" } }],
                        },
                    ],
                });
            return { type: "success", result: JSON.stringify({ title: "Chapter", synopsis: "The crew arrived." }) };
        });
        vi.spyOn(host, "tokenize").mockImplementation(async (text) => text.length);
        const read = vi.spyOn(store, "readChatSource");
        expect(
            await makeChapters({
                store,
                chatRef: f.chatRef,
                scope,
                host,
                tokenizer: { tokenizeChat: async () => 1 },
                tokenPolicy: memoryTokenPolicy(scope, 0),
                epoch: store.epoch(),
                trigger: "manual",
                now: () => at,
                guard() {},
                limit: 2,
            }),
        ).toMatchObject({ made: 2, failed: 0, left: 0 });
        expect(request).toHaveBeenCalledTimes(2);
        expect(read).toHaveBeenCalledTimes(changed ? 2 : 1);
        // Insert through a different connection: TEMP claim triggers cannot see this legacy write.
        const db = new DatabaseSync(path.join(f.dir, "resources.sqlite"));
        cleanups.push(() => db.close());
        const seq = db.prepare("SELECT seq FROM chats WHERE id = ?").get(chatId)!.seq;
        db.prepare("INSERT INTO memory_chapters (chatSeq, id, data) VALUES (?, ?, ?)").run(
            seq,
            "legacy",
            JSON.stringify({ events: [{ id: "e20" }], title: 42 }),
        );
        const chapter = (id: string, event: (typeof events)[number]) => ({
            id,
            title: "New",
            synopsis: "New chapter",
            events: [{ id: event.id, mark: memoryChapterMark(event.title, event.summary, undefined) }],
        });
        expect(() => store.memory.chapters.add(chaId, chatId, store.epoch(), chapter("overlap", events[0]))).toThrow(
            ResourceValidationError,
        );
        expect(() =>
            store.memory.chapters.add(chaId, chatId, store.epoch(), chapter("legacy-overlap", events[20])),
        ).toThrow(/already belongs/);
        expect(() =>
            store.memory.chapters.add(chaId, chatId, store.epoch(), chapter("free", events[21])),
        ).not.toThrow();
    },
);

it("keeps only chat keys in partial history indexes on new and upgraded files", () => {
    const file = path.join(directory(), "requests.sqlite");
    const db = new DatabaseSync(file);
    cleanups.push(() => db.close());
    for (const state of ["fresh", "upgraded"]) {
        createRequestHistory({ file }).close();
        for (const table of ["requests", "jobs"]) {
            const index = `${table}_chat`;
            expect(db.prepare(`PRAGMA index_list(${table})`).all(), state).toContainEqual(
                expect.objectContaining({ name: index, partial: 1 }),
            );
            expect(
                db
                    .prepare(`PRAGMA index_info(${index})`)
                    .all()
                    .map((key) => key.name),
                state,
            ).toEqual(["cha_id", "chat_id"]);
            if (state === "fresh") {
                db.exec(`DROP INDEX ${index}; CREATE INDEX ${index} ON ${table} (cha_id, chat_id, seq)`);
            }
        }
    }
});

// Exercise all filter shapes, then explain exactly what list/listJobs executed.
it("uses indexed request/job filters with and without cursors and paginates exact descending matches", () => {
    const file = path.join(directory(), "requests.sqlite");
    const history = createRequestHistory({ file });
    cleanups.push(() => history.close());
    const db = new DatabaseSync(file);
    cleanups.push(() => db.close());
    const rows = Array.from({ length: 12 }, (_, i) => ({
        id: `r${i}`,
        seq: i + 1,
        chaId: i === 2 ? null : i % 2 ? "c" : "other",
        chatId: i === 3 ? null : i % 3 ? "k" : "other",
        jobId: i % 2 ? "job" : "other",
        status: i % 2 ? "success" : "error",
    }));
    for (const row of rows) {
        history.begin({ ...row, source: "send", mode: "main", messageId: null, content: false });
        history.finish(row.id, { status: row.status as "success" | "error" });
        history.beginJob({ id: row.id, kind: "send", chaId: row.chaId, chatId: row.chatId, startedAt: at });
    }
    const reads = sqlReads();
    const filters = [
        { chaId: "c" },
        { chatId: "k" },
        { chaId: "c", chatId: "k" },
        { jobId: "job" },
        { status: "success" as const },
    ];
    for (const table of ["requests", "jobs"] as const) {
        for (const filter of table === "jobs" ? filters.slice(0, 3) : filters) {
            for (const cursor of [undefined, "10"]) {
                const expected = rows
                    .filter(
                        (row) =>
                            (!cursor || row.seq < Number(cursor)) &&
                            Object.entries(filter).every(([key, value]) => row[key as keyof typeof row] === value),
                    )
                    .reverse()
                    .map((r) => r.id);
                const actual: string[] = [];
                let next = cursor;
                do {
                    const page =
                        table === "jobs"
                            ? history.listJobs({ ...filter, cursor: next, limit: 2 })
                            : history.list({ ...filter, cursor: next, limit: 2 });
                    actual.push(...page.items.map((r) => r.id));
                    next = page.next ?? undefined;
                } while (next);
                expect(actual, JSON.stringify({ table, filter, cursor })).toEqual(expected);
            }
        }
    }
    const queries = reads.filter(
        ({ sql }) => /FROM (requests|jobs) WHERE/.test(sql) && sql.includes("ORDER BY seq DESC LIMIT"),
    );
    expect(queries.length).toBeGreaterThanOrEqual(16);
    for (const query of queries) {
        const detail = plan(db, query);
        expect(detail).toMatch(/SEARCH (requests|jobs) USING (?:COVERING )?INDEX/);
        expect(detail).not.toMatch(/SCAN (requests|jobs)\b/);
        expect(detail).not.toContain("TEMP B-TREE");
        if (query.sql.includes("cha_id = :chaId") && query.sql.includes("chat_id = :chatId")) {
            expect(detail).toContain("cha_id=? AND chat_id=?");
        }
    }
});

async function server(options: Parameters<typeof createResourceTestClient>[0] = {}) {
    const rootDir = directory();
    mkdirSync(path.join(rootDir, "dist"));
    writeFileSync(path.join(rootDir, "dist", "index.html"), "test");
    mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
    writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
    const s = await createResourceTestClient({ ...options, rootDir });
    cleanups.push(() => s.close());
    return s;
}

it("streams single-asset writes, verifies hashes, recreates staging, and cleans up over-limit uploads", async () => {
    const s = await server({ routeLimits: { bodyBytes: 4096 } });
    const tmp = path.join(s.savePath, ".tmp");
    rmSync(tmp, { recursive: true, force: true });
    const chunks = [Buffer.from("first 😀"), Buffer.alloc(513, 42), Buffer.from("last")];
    const bytes = Buffer.concat(chunks);
    const key = `assets/${createHash("sha256").update(bytes).digest("hex")}.bin`;
    const write = (key: string, body: NonNullable<RequestInit["body"]>) =>
        s.request("/api/write", {
            method: "POST",
            headers: { "file-path": hex(key) },
            body,
            duplex: "half",
        } as RequestInit);
    const writeChunks = async (key: string, [first, ...rest]: Buffer[]) => {
        let staged: Buffer[] | undefined;
        let published: boolean | undefined;
        const body = new ReadableStream<Uint8Array>(
            {
                start(controller) {
                    controller.enqueue(first);
                },
                pull(controller) {
                    // With no prefetch this runs when the route asks for the second chunk.
                    staged = readdirSync(tmp).map((name) => readFileSync(path.join(tmp, name)));
                    published = existsSync(resolveStorageKey(s.savePath, key)!);
                    for (const chunk of rest) controller.enqueue(chunk);
                    controller.close();
                },
            },
            { highWaterMark: 0 },
        );
        const response = await write(key, body);
        expect(staged).toEqual([first]);
        expect(published).toBe(false);
        return response;
    };
    expect((await writeChunks(key, chunks)).status).toBe(200);
    const file = resolveStorageKey(s.savePath, key)!;
    expect(readFileSync(file)).toEqual(bytes);
    expect(assetVerification.lookupVerification(file, statSync(file, { bigint: true }))).toBe("verified");
    for (const [id, body] of [
        ["empty-string", ""],
        ["empty-stream", new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })],
    ] as const) {
        expect((await write(`assets/${id}`, body)).status).toBe(200);
        expect(statSync(resolveStorageKey(s.savePath, `assets/${id}`)!).size).toBe(0);
    }
    expect((await writeChunks("assets/too-big", [Buffer.alloc(2048), Buffer.alloc(2049)])).status).toBe(413);
    expect(existsSync(resolveStorageKey(s.savePath, "assets/too-big")!)).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
});

// SRV1-13: count directory enumeration rather than relying on filesystem clock resolution.
it("caches snapshot inventory until a snapshot is published or removed", async () => {
    const f = fixture();
    const manager = snapshots(f);
    const first = await manager.snapshotNow();
    const read = vi.spyOn(syncFs, "readdirSync");
    syncBuiltinESMExports();
    expect(manager.list({ cached: true }).map((s) => s.id)).toEqual([first.id]);
    const count = read.mock.calls.length;
    expect(manager.list({ cached: true }).map((s) => s.id)).toEqual([first.id]);
    expect(read).toHaveBeenCalledTimes(count);
    vi.setSystemTime(at + 1000);
    const second = await manager.snapshotNow();
    expect(manager.list({ cached: true }).map((s) => s.id)).toEqual([second.id, first.id]);
    expect(await manager.remove(first.id)).toBe(true);
    expect(manager.list({ cached: true }).map((s) => s.id)).toEqual([second.id]);
    const after = read.mock.calls.length;
    manager.list({ cached: true });
    expect(read).toHaveBeenCalledTimes(after);
});

it.each(["store", "history"] as const)(
    "narrows deletion rechecks to changed %s and protects escaped and API asset references",
    async (changed) => {
        const f = fixture();
        const manager = snapshots(f);
        const h = history(f).history;
        let now = at;
        const lifecycle = createAssetLifecycle({
            savePath: f.dir,
            store: f.store,
            snapshots: manager,
            history: h,
            exportHolds: createExportHolds(),
            inlaysKind: kinds.get("inlays"),
            graceMs: 1,
            wallClock: () => now,
            monoClock: () => now,
            fullRemarkMaxRows: -1,
        });
        cleanups.push(() => lifecycle.close());
        const keys = ["assets/escaped", "assets/api", "assets/unreferenced"];
        const files = keys.map((key) => {
            const file = resolveStorageKey(f.dir, key)!;
            mkdirSync(path.dirname(file), { recursive: true });
            writeFileSync(file, "asset");
            utimesSync(file, 1, 1);
            return file;
        });
        expect((await lifecycle.scan()).complete).toBe(true);
        now += 2;
        expect((await lifecycle.scan()).complete).toBe(true);
        const note = `${keys[0]} /api/asset/${hex(keys[1])}`;
        if (changed === "store") {
            const kind = kinds.get("pluginStorage")!;
            f.store.put(kind, "main", { note }, f.store.get(kind, "main")?.revision ?? null);
            f.db
                .prepare("UPDATE resources SET data = ? WHERE kind = 'pluginStorage'")
                .run(JSON.stringify({ note }).replaceAll("/", "\\/"));
        } else {
            const original = f.db
                .prepare("SELECT meta FROM chats JOIN chatMetadata ON chatSeq = seq WHERE id = 'k'")
                .get()!.meta;
            f.db
                .prepare(
                    "UPDATE chatMetadata SET meta = json_set(meta, '$.note', ?) WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')",
                )
                .run(note);
            f.db.exec("UPDATE chats SET revision = revision + 1 WHERE id = 'k'");
            expect(h.examine("c", "k", "timed").outcome).toBe("captured");
            f.db
                .prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')")
                .run(original);
        }
        const live = vi.spyOn(f.store, "readAssetReferenceText");
        const historical = vi.spyOn(h, "readReferenceChunk");
        expect(await lifecycle.sweep({ dryRun: false, keys })).toMatchObject({
            deleted: [keys[2]],
            skipped: [
                { key: keys[0], reason: "referenced" },
                { key: keys[1], reason: "referenced" },
            ],
        });
        expect(files.map(existsSync)).toEqual([true, true, false]);
        if (changed === "store") {
            expect(live).toHaveBeenCalledTimes(1);
            expect(historical).not.toHaveBeenCalled();
            expect(live.mock.calls[0][0].needles).toEqual(expect.arrayContaining(keys));
            expect(live.mock.calls[0][0].needles).not.toContain("assets/");
        } else {
            expect(live).not.toHaveBeenCalled();
            expect(historical.mock.calls.length).toBeGreaterThan(0);
            for (const [query] of historical.mock.calls) {
                expect(query.needles).toEqual(expect.arrayContaining([...keys, "\\/", "/api/asset/"]));
                expect(query.needles).not.toContain("assets/");
            }
        }
    },
);

// SRV1-14: stage a real rebuild disclosure; the install still uses the real validated file.
it("carries the precomputed omitted-rebuild count through maintenance without inspecting it again", async () => {
    const f = fixture();
    const manager = snapshots(f);
    f.store.memory.rebuild.begin("c", "k", { epoch: f.store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
    const snapshot = await manager.snapshotNow();
    const staged = await stageSnapshot(manager.resolve(snapshot.id)!, kinds);
    const omitted = omittedStagedRebuilds(staged.file);
    expect(omitted).toBe(1);
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const result = await manager.withMaintenance(() =>
        restoreValidated({
            store: f.store,
            assetsPath: path.join(f.dir, "assets"),
            expectedEpoch: f.store.epoch(),
            snapshot: async () => snapshot,
            stagedFile: staged.file,
            stagedReport: staged.report,
            omittedRebuilds: omitted,
            assets: [],
        }),
    );
    expect(result).toMatchObject({ omittedStagedRebuilds: 1, assetsWritten: 0, assetsSkipped: 0 });
    expect(
        prepare.mock.calls.filter(([sql]) =>
            sql.includes("SELECT value FROM meta WHERE key = 'omittedStagedRebuilds'"),
        ),
    ).toEqual([]);
    expect(f.store.chatMeta("c", "k")?.data.note).toBe("old");
});

// SRV1-15: exercise both string chunk boundaries and the output cap with a small payload.
it("streams upstream MessagePack compatibly and removes a partially written over-budget file", async () => {
    const file = path.join(directory(), "database.risudat");
    const long = "a".repeat(16383) + "😀" + "b".repeat(16382) + "🚢" + "tail";
    const dict = Object.assign(Object.create(null), { long, absent: undefined, nested: { value: 1.25 } });
    const payload = {
        characters: [],
        dict,
        array: [undefined, null, false, -17, 65536, 1.25, long],
        maps: { outer: { inner: { text: "한글", absent: undefined } } },
    };
    await writeUpstreamDatabase(payload, file, 128 * 1024);
    const bytes = statSync(file).size;
    const limit = { maxDecodedBytes: 1024 * 1024 };
    const decoded = decodeUpstreamSave(readFileSync(file), limit).database;
    const legacy = decodeUpstreamSave(encodeUpstreamDatabase({ ...payload, dict: { ...dict } }), limit).database;
    expect(decoded).toEqual(legacy);
    expect(decoded).toEqual(payload);
    const exact = path.join(path.dirname(file), "exact.risudat");
    await writeUpstreamDatabase(payload, exact, bytes);
    expect(statSync(exact).size).toBe(bytes);
    const rejected = path.join(path.dirname(file), "rejected.risudat");
    await expect(writeUpstreamDatabase(payload, rejected, bytes - 1)).rejects.toBeInstanceOf(ArchiveRejectedError);
    expect(existsSync(rejected)).toBe(false);
});

it("bounds aggregate concurrent export preparation while admitting one oversized preparation when idle", async () => {
    vi.stubEnv("RISU_UPSTREAM_EXPORT_HEAP_MB", "1");
    const s = await server();
    const entered = latch();
    const release = latch();
    const worker = vi.mocked(runUpstreamExportWorker).mockImplementation(async (input) => {
        entered.resolve();
        await release.promise;
        return stageUpstreamExport(input);
    });
    const body = { promptPresetId: "", modelPresetId: "", personaId: "", includeSecrets: false };
    const first = s.json(UPSTREAM_EXPORT_PREPARE_PATH, body);
    cleanups.push(() => release.resolve());
    await entered.promise;
    // A broken budget admits this request. Let it finish so the regression fails instead of hanging.
    worker.mockImplementation(async (input) => stageUpstreamExport(input));
    const refused = await s.json(UPSTREAM_EXPORT_PREPARE_PATH, body);
    release.resolve();
    expect((await first).status).toBe(200);
    expect(refused.status).toBe(409);
    expect(worker).toHaveBeenCalledTimes(1);
    expect((await s.json(UPSTREAM_EXPORT_PREPARE_PATH, body)).status).toBe(200);
    expect(worker).toHaveBeenCalledTimes(2);
});
