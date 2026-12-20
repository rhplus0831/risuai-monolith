// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as workerThreads from "node:worker_threads";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatHistoryImportAnswer } from "../../../shared/chatHistory.ts";
import * as worker from "../data/chatHistoryFile/runner.ts";
import { createChatHistoryExamineWorker } from "../data/chatHistoryFile/examineRunner.ts";
import { validateChatHistoryFile } from "../data/chatHistoryFile/validate.ts";
import { HISTORY_RETENTION_INDEXES_SQL } from "../data/chatHistoryStore.ts";
import { diskWithFree, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
import { captureMemoryRows, readCapture } from "./chatHistoryFixtures.ts";
import { memoryRecords } from "./memoryFixtures.ts";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

vi.mock("node:worker_threads", async (importOriginal) => ({
    ...(await importOriginal<typeof workerThreads>()),
}));

const now = Date.UTC(2026, 0, 1);
const ref = { characterId: "guide", chatId: "harbor" };
const message = [{ chatId: "arrival", role: "user", data: "안녕 😀" }] as const;
const path = (action: string) => `/api/chat-history/${action}`;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

async function start(options: Parameters<typeof createResourceTestClient>[0] = {}) {
    const client = await createResourceTestClient({
        ...options,
        assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER), ...options.assetLifecycle },
        chatHistoryPass: {
            freeSpace: async () => {},
            databaseBytes: async () => 4096,
            yieldTurn: async () => {},
            log: () => {},
        },
    });
    onTestFinished(() => client.close());
    return client;
}

async function seed(
    client: ResourceTestClient,
    note = "At the harbor.",
    { pages, events, threads } = memoryRecords(["arrival"]),
) {
    await client.create("characters", ref.characterId, { chaId: ref.characterId, name: "Guide" });
    const response = await client.json("/api/resources/batch", {
        chats: [ref.chatId, "bridge"].map((chatId) => ({
            ...ref,
            chatId,
            baseRevision: null,
            ops: [{ op: "create", chat: { name: chatId, note, message } }],
        })),
    });
    expect(response.status).toBe(200);
    const { chats } = (await response.json()) as { chats: { revision: string }[] };
    expect(
        (
            await client.json("/api/memory/structured/guide/harbor/restore", {
                pages,
                events: events.map((event) => ({ ...event, createdRevision: 1 })),
                threads,
            })
        ).status,
    ).toBe(200);
    expect((await client.json(path("run"), {})).status).toBe(200);
    return chats[0].revision;
}

function withDb<T>(file: string, work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(file);
    try {
        return work(db);
    } finally {
        db.close();
    }
}

async function exported(client: ResourceTestClient) {
    const response = await client.json(path("export"), {}, {}, null);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBe(Number(response.headers.get("content-length")));
    const file = join(client.rootDir, "export.sqlite");
    writeFileSync(file, bytes);
    return file;
}

const upload = (client: ResourceTestClient, file: string, generation?: string) =>
    client.request(
        path(generation ? `import?replace=1&generation=${generation}` : "import"),
        {
            method: "POST",
            body: new Uint8Array(readFileSync(file)),
        },
        null,
    );

async function snapshot(client: ResourceTestClient) {
    const history = client.context.chatHistory;
    const lineages = history.listLineages();
    if (lineages.outcome !== "ok") throw new Error("Expected readable lineages");
    const lists = lineages.lineages.map(({ characterId, chatId }) => history.listCaptures(characterId, chatId));
    const reads = await Promise.all(
        lists.flatMap((list) => {
            if (list.outcome !== "ok") throw new Error("Expected readable capture lists");
            return list.captures.map(async ({ id }) => ({
                memoryRows: captureMemoryRows(history, id),
                envelope: await readCapture(history, id),
            }));
        }),
    );
    const status = history.status();
    if (status.outcome !== "ok") throw new Error("Expected history status");
    return {
        replacement: history.replacementState(),
        lineages,
        lists,
        reads,
        countedBytes: status.countedBytes,
        writes: history.writeCount(),
        keys: history.chatKeys(),
    };
}

it("round-trips pins and a capture committed before the export copy begins, recounting bytes and refreshing keys", async () => {
    const client = await start();
    const revision = await seed(client);
    const history = client.context.chatHistory;
    const first = history.listCaptures(ref.characterId, ref.chatId);
    if (first.outcome !== "ok") throw new Error("Expected captures");
    expect(history.pin(first.captures[0].id, true).outcome).toBe("ok");
    const entered = deferred();
    const release = deferred();
    const runWorker = worker.runChatHistoryFileWorker;
    vi.spyOn(worker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
        entered.resolve();
        await release.promise;
        return runWorker(task, options);
    });
    const exporting = exported(client);
    let file: string;
    try {
        expect(await Promise.race([entered.promise, exporting])).toBeUndefined();
        expect(
            (
                await client.json("/api/resources/batch", {
                    chats: [
                        {
                            ...ref,
                            baseRevision: revision,
                            ops: [{ op: "meta", set: { note: "Written while the export prepares." } }],
                        },
                    ],
                })
            ).status,
        ).toBe(200);
        expect(history.examine(ref.characterId, ref.chatId, "timed").outcome).toBe("captured");
    } finally {
        release.resolve();
        file = await exporting;
    }
    const before = await snapshot(client);
    expect(before.lists.flatMap((list) => (list.outcome === "ok" ? list.captures : []))).toHaveLength(3);
    expect(before.reads).toContainEqual(
        expect.objectContaining({
            memoryRows: 1,
            envelope: expect.objectContaining({
                data: expect.objectContaining({ note: "Written while the export prepares.", message }),
                structuredMemory: [
                    expect.objectContaining({
                        pages: memoryRecords(["arrival"]).pages,
                        threads: memoryRecords(["arrival"]).threads,
                    }),
                ],
            }),
        }),
    );
    const recount = withDb(file, (db) => {
        expect(db.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
        expect(db.prepare("PRAGMA freelist_count").get()).toEqual({ freelist_count: 0 });
        expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
        // Metadata is not an authority for the number of bytes in the imported page texts.
        db.exec("UPDATE historyMeta SET value = '1' WHERE key = 'countedBytes'");
        return (db.prepare("SELECT text FROM historyPages").all() as { text: string }[]).reduce(
            (sum, { text }) => sum + Buffer.byteLength(text, "utf8"),
            0,
        );
    });
    expect(history.delete({ scope: "all" })).toMatchObject({ outcome: "ok", captures: 3 });
    const writes = history.writeCount();
    const response = await upload(client, file);
    expect(response.status).toBe(200);
    expect((await response.json()) as ChatHistoryImportAnswer).toMatchObject({
        lineages: 2,
        captures: 3,
        countedBytes: recount,
    });
    const after = await snapshot(client);
    expect(after.lineages).toEqual(before.lineages);
    expect(after.lists).toEqual(before.lists);
    expect(after.reads).toEqual(before.reads);
    expect(after.countedBytes).toBe(recount);
    expect(after.writes).toBe(writes + 1);
    expect(after.keys).toMatchObject({
        outcome: "ok",
        chats: [
            { chatId: "harbor", lineage: "changed" },
            { chatId: "bridge", lineage: "changed" },
        ],
    });
    const pass = await client.json(path("run"), {});
    expect(pass.status).toBe(200);
    expect(await pass.json()).toMatchObject({ result: { captured: 0, error: null } });
    expect(history.chatKeys()).toMatchObject({ chats: [{ lineage: "same" }, { lineage: "same" }] });
});

it("accepts a valid exported history file", async () => {
    const client = await start();
    const file = await exported(client);
    expect(() => validateChatHistoryFile(file)).not.toThrow();
});

it.each([
    "PRAGMA user_version = 999",
    "CREATE INDEX extra_history_index ON historyPages (bytes)",
    "DROP TABLE historyMeta; CREATE TABLE historyMeta (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (length(value) >= 0)) STRICT",
])("refuses an unsupported history schema before integrity (%s)", async (sql) => {
    const client = await start();
    const file = await exported(client);
    withDb(file, (db) => db.exec(sql));
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    expect(() => validateChatHistoryFile(file)).toThrow(/version|tables/);
    expect(prepare).not.toHaveBeenCalledWith("PRAGMA integrity_check");
});

it("omits all optional retention indexes from the export while keeping them on the live history file", async () => {
    const client = await start();
    await seed(client);
    const live = join(client.savePath, "data", "chat-history.sqlite");
    const retentionIndexes = (file: string) =>
        withDb(file, (db) =>
            db
                .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'historyCaptures_retention_%' ORDER BY name")
                .all(),
        );
    const copy = await exported(client);
    expect(retentionIndexes(live)).toEqual([
        { name: "historyCaptures_retention_beforeLoss" },
        { name: "historyCaptures_retention_ordinary" },
        { name: "historyCaptures_retention_pinned" },
    ]);
    expect(retentionIndexes(copy)).toEqual([]);
});

it.each([
    { name: "all retention indexes", drop: [] },
    { name: "both unpinned indexes", drop: ["pinned"] },
    { name: "no retention indexes", drop: ["ordinary", "beforeLoss", "pinned"] },
    { name: "only the ordinary retention index", drop: ["beforeLoss", "pinned"] },
])("imports a version-1 history file with $name", async ({ drop }) => {
    const client = await start();
    await seed(client);
    const file = await exported(client);
    withDb(file, (db) => {
        expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
        // Recreate the indexes to exercise imports of files from servers that exported them.
        db.exec(HISTORY_RETENTION_INDEXES_SQL);
        for (const suffix of drop) db.exec(`DROP INDEX historyCaptures_retention_${suffix}`);
    });
    const before = await snapshot(client);
    expect(client.context.chatHistory.delete({ scope: "all" })).toMatchObject({ outcome: "ok", captures: 2 });

    const response = await upload(client, file);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ lineages: 2, captures: 2, countedBytes: before.countedBytes });
    const after = await snapshot(client);
    expect(after.lists).toEqual(before.lists);
    expect(after.reads).toEqual(before.reads);
    expect(after.countedBytes).toBe(before.countedBytes);
});

it("round-trips history containing a capture from before the facts list was added", async () => {
    const source = await start();
    await seed(source);
    // Only the chat with memory predates facts. The other capture has the current manifest.
    const id = withDb(join(source.savePath, "data", "chat-history.sqlite"), (db) =>
        rewriteManifest(db, 1, { facts: undefined }),
    );

    const client = await start();
    const response = await upload(client, await exported(source));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ lineages: 2, captures: 2 });
    const download = await client.json(path("download"), { id }, {}, null);
    expect(download.status).toBe(200);
    expect(await download.json()).toMatchObject({
        structuredMemory: [{ chatId: ref.chatId, pages: memoryRecords(["arrival"]).pages, facts: [] }],
    });
});

it("keeps an imported pin through cleanup after its lineage keys are cleared and the chat is absent", async () => {
    const source = await start();
    await seed(source);
    const list = source.context.chatHistory.listCaptures(ref.characterId, ref.chatId);
    if (list.outcome !== "ok") throw new Error("Expected captures");
    const [capture] = list.captures;
    expect(source.context.chatHistory.pin(capture.id, true)).toMatchObject({ outcome: "ok" });
    const file = await exported(source);

    const client = await start();
    const { chatHistory: history } = client.context;
    expect((await upload(client, file)).status).toBe(200);
    withDb(join(client.savePath, "data", "chat-history.sqlite"), (db) => {
        expect(
            db
                .prepare(
                    "SELECT keyEpoch, keyChatSeq, keyRevision, keyMemoryRevision FROM historyChats WHERE chatId = ?",
                )
                .get(ref.chatId),
        ).toEqual({ keyEpoch: null, keyChatSeq: null, keyRevision: null, keyMemoryRevision: null });
    });
    expect(history.markOrphans()).toMatchObject({ outcome: "ok" });
    vi.setSystemTime(now + 2 * 86_400_000);
    expect(history.cleanup({ days: 1, maxMb: 0 })).toMatchObject({ outcome: "ok", aged: 1 });
    expect(history.status()).toMatchObject({ outcome: "ok", captures: 1 });
    expect(history.listCaptures(ref.characterId, ref.chatId)).toMatchObject({
        outcome: "ok",
        captures: [{ id: capture.id, pinned: true }],
    });
    expect(await readCapture(history, capture.id)).toMatchObject({ data: { message } });
});

it("rolls back a replacement when the validated byte total differs from the copied pages", async () => {
    const client = await start();
    await seed(client);
    const file = await exported(client);
    const report = validateChatHistoryFile(file);
    const before = await snapshot(client);
    if (before.replacement.outcome !== "ok") throw new Error("Expected a replacement generation");

    expect(
        client.context.chatHistory.install(
            file,
            { ...report, countedBytes: report.countedBytes + 1 },
            { replace: true, expectedGeneration: before.replacement.generation },
        ),
    ).toMatchObject({ outcome: "failed" });
    expect(await snapshot(client)).toEqual(before);
});

it("refuses a file with 201 pins during upload validation and before installation deletes history", async () => {
    const client = await start();
    await seed(client);
    const file = await exported(client);
    withDb(file, (db) => {
        // Keep the exported pages and refs valid while adding cheap copies of the first capture.
        db.exec(`
            WITH RECURSIVE copies(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM copies WHERE n < 199)
            INSERT INTO historyCaptures (
                id, lineageSeq, createdAt, reason, pinned, messageCount, userTurns, preview, pages,
                fields, memory, memoryRows, contentHash
            )
            SELECT 'copy-' || n, lineageSeq, createdAt, reason, pinned, messageCount, userTurns, preview, pages,
                fields, memory, memoryRows, contentHash
            FROM copies CROSS JOIN historyCaptures WHERE seq = 1;
            INSERT INTO historyPageRefs (captureSeq, hash)
            SELECT captures.seq, refs.hash FROM historyCaptures AS captures
            CROSS JOIN historyPageRefs AS refs WHERE captures.id LIKE 'copy-%' AND refs.captureSeq = 1;
        `);
    });
    const report = validateChatHistoryFile(file);
    expect(report.captures).toBe(201);
    withDb(file, (db) => db.exec("UPDATE historyCaptures SET pinned = 1"));
    const { size, mtimeMs, ino } = statSync(file);
    const before = await snapshot(client);
    if (before.replacement.outcome !== "ok") throw new Error("Expected a replacement generation");
    const { generation } = before.replacement;
    const response = await upload(client, file, generation);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalidFile", reason: expect.stringMatching(/200.*pin/i) });
    expect(await snapshot(client)).toEqual(before);

    withDb(join(client.savePath, "data", "chat-history.sqlite"), (db) =>
        db.exec(
            "CREATE TRIGGER refuse_delete BEFORE DELETE ON historyPageRefs BEGIN SELECT RAISE(ABORT, 'delete attempted'); END",
        ),
    );
    expect(
        client.context.chatHistory.install(
            file,
            { ...report, size, mtimeMs, ino },
            { replace: true, expectedGeneration: generation },
        ),
    ).toMatchObject({ outcome: "failed", error: expect.stringMatching(/200.*pin/i) });
    expect(await snapshot(client)).toEqual(before);
});

it("waits for the worker to terminate before rejecting an aborted task", async () => {
    const stopped = deferred<number>();
    const terminate = vi.fn(() => stopped.promise);
    vi.spyOn(workerThreads, "Worker").mockImplementationOnce(
        class {
            on() {}
            terminate = terminate;
        } as unknown as typeof workerThreads.Worker,
    );
    const controller = new AbortController();
    const reason = new Error("Upload aborted");
    const settled = vi.fn();
    const running = worker.runChatHistoryFileWorker(
        { task: "validate", file: "upload.sqlite" },
        { signal: controller.signal },
    );
    void running.then(settled, settled);
    controller.abort(reason);

    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(terminate).toHaveBeenCalledOnce();
        expect(settled).not.toHaveBeenCalled();
    } finally {
        stopped.resolve(1);
    }
    await expect(running).rejects.toBe(reason);
});

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
type CaptureRow = { seq: number; id: string; pages: string; fields: string; memory: string; memoryRows: number };
function rehashCapture(db: DatabaseSync, row: CaptureRow, pages: string[]) {
    const contentHash = hash(
        JSON.stringify({
            pages,
            fields: Object.entries(JSON.parse(row.fields)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            memory: row.memory,
            memoryRows: row.memoryRows === 1,
        }),
    );
    db.prepare("UPDATE historyCaptures SET pages = ?, contentHash = ?, memoryRows = ?, memory = ? WHERE seq = ?").run(
        JSON.stringify(pages),
        contentHash,
        row.memoryRows,
        row.memory,
        row.seq,
    );
}

/** Change one seeded capture's manifest while keeping its hashes and references consistent. */
function rewriteManifest(db: DatabaseSync, memoryRows: 0 | 1, changes: Record<string, unknown>) {
    const row = db.prepare("SELECT * FROM historyCaptures WHERE memoryRows = ?").get(memoryRows) as CaptureRow;
    const page = db.prepare("SELECT text FROM historyPages WHERE hash = ?").get(row.memory) as { text: string };
    const text = JSON.stringify({ ...JSON.parse(page.text), ...changes });
    const memory = hash(text);
    db.prepare("UPDATE historyPages SET hash = ?, bytes = ?, text = ? WHERE hash = ?").run(
        memory,
        Buffer.byteLength(text),
        text,
        row.memory,
    );
    db.prepare("UPDATE historyPageRefs SET hash = ? WHERE hash = ?").run(memory, row.memory);
    rehashCapture(db, { ...row, memory }, JSON.parse(row.pages) as string[]);
    return row.id;
}

const corruptions: {
    name: string;
    tamper: (db: DatabaseSync) => void;
    memory?: Parameters<typeof seed>[2];
    reason?: RegExp;
}[] = [
    { name: "an unsupported version", tamper: (db) => db.exec("PRAGMA user_version = 999") },
    { name: "a missing column", tamper: (db) => db.exec("ALTER TABLE historyChats DROP COLUMN keyEpoch") },
    {
        name: "a retention index with an altered predicate",
        tamper: (db) =>
            db.exec(`
            CREATE INDEX historyCaptures_retention_ordinary ON historyCaptures (createdAt, seq)
                WHERE pinned = 1 AND reason != 'beforeLoss';
        `),
    },
    {
        name: "an extra trigger sharing an optional retention index's name",
        tamper: (db) =>
            db.exec(`
            CREATE TRIGGER historyCaptures_retention_beforeLoss AFTER INSERT ON historyCaptures
                BEGIN SELECT 1; END;
        `),
    },
    {
        name: "page text that does not match its hash",
        tamper: (db) =>
            db.exec(
                "UPDATE historyPages SET text = text || ' ', bytes = bytes + 1 WHERE rowid = (SELECT MIN(rowid) FROM historyPages)",
            ),
    },
    {
        name: "a page byte count that is not its UTF-8 length",
        tamper: (db) =>
            db.exec("UPDATE historyPages SET bytes = bytes + 1 WHERE rowid = (SELECT MIN(rowid) FROM historyPages)"),
    },
    {
        name: "a capture naming an absent page",
        tamper: (db) => db.exec("DELETE FROM historyPages WHERE hash = (SELECT memory FROM historyCaptures LIMIT 1)"),
    },
    {
        name: "a valid page without a capture reference",
        tamper: (db) => {
            const text = JSON.stringify("Unreferenced 한글 😀");
            db.prepare("INSERT INTO historyPages VALUES (?, ?, ?)").run(hash(text), Buffer.byteLength(text), text);
        },
    },
    {
        name: "a null facts list in a memory manifest",
        tamper: (db) => rewriteManifest(db, 1, { facts: null }),
    },
    {
        name: "a missing threads list in an otherwise empty memory manifest",
        tamper: (db) => rewriteManifest(db, 0, { threads: undefined }),
    },
    {
        name: "a memory page with memoryRows set to 0",
        memory: { ...memoryRecords(["arrival"]), events: [], threads: [] },
        tamper: (db) => {
            const row = db.prepare("SELECT * FROM historyCaptures WHERE memoryRows = 1").get() as CaptureRow;
            rehashCapture(db, { ...row, memoryRows: 0 }, JSON.parse(row.pages) as string[]);
        },
    },
    {
        // Its messages are its pages, so a capture that also has a message field could never be opened.
        name: "a capture whose fields name message",
        tamper: (db) => {
            const row = db.prepare("SELECT * FROM historyCaptures ORDER BY seq LIMIT 1").get() as CaptureRow;
            const held = JSON.parse(row.fields) as Record<string, string>;
            // A page the capture already names keeps its references exact.
            const fields = JSON.stringify({ ...held, message: held.note });
            db.prepare("UPDATE historyCaptures SET fields = ? WHERE seq = ?").run(fields, row.seq);
            rehashCapture(db, { ...row, fields }, JSON.parse(row.pages) as string[]);
        },
        reason: /fields.*message/,
    },
    {
        name: "a reference the capture does not name",
        tamper: (db) => {
            const row = db.prepare("SELECT seq FROM historyCaptures ORDER BY seq LIMIT 1").get()!;
            const extra = db
                .prepare(
                    "SELECT hash FROM historyPages WHERE hash NOT IN (SELECT hash FROM historyPageRefs WHERE captureSeq = ?) LIMIT 1",
                )
                .get(row.seq)!;
            db.prepare("INSERT INTO historyPageRefs VALUES (?, ?)").run(row.seq, extra.hash);
        },
    },
    {
        name: "a preview of another shape",
        tamper: (db) => db.exec("UPDATE historyCaptures SET preview = json_set(preview, '$.unexpected', 1)"),
    },
    {
        name: "a content hash that is not its content's",
        tamper: (db) => db.exec("UPDATE historyCaptures SET contentHash = 'incorrect'"),
    },
    {
        name: "a message id repeated across capture pages",
        tamper: (db) => {
            const row = db.prepare("SELECT * FROM historyCaptures ORDER BY seq LIMIT 1").get() as CaptureRow;
            const pages = JSON.parse(row.pages) as string[];
            const original = db.prepare("SELECT text FROM historyPages WHERE hash = ?").get(pages[0]) as {
                text: string;
            };
            // A second, independently hashed page repeats the id, with otherwise valid counts and refs.
            const text = JSON.stringify(
                JSON.parse(original.text).map((entry: object) => ({ ...entry, data: "Repeated id" })),
            );
            const pageHash = hash(text);
            db.prepare("INSERT INTO historyPages VALUES (?, ?, ?)").run(pageHash, Buffer.byteLength(text), text);
            db.prepare("INSERT INTO historyPageRefs VALUES (?, ?)").run(row.seq, pageHash);
            db.prepare("UPDATE historyCaptures SET messageCount = 2, userTurns = 2, preview = ? WHERE seq = ?").run(
                JSON.stringify({
                    messages: [
                        { role: "user", text: "안녕 😀" },
                        { role: "user", text: "Repeated id" },
                    ],
                    summaries: 0,
                    loreEntries: 0,
                    variables: 0,
                }),
                row.seq,
            );
            rehashCapture(db, row, [...pages, pageHash]);
        },
    },
];

it.each(corruptions)("refuses $name without changing any installed history", async ({ tamper, memory, reason }) => {
    const client = await start();
    await seed(client, undefined, memory);
    const file = await exported(client);
    withDb(file, tamper);
    const history = client.context.chatHistory;
    const captures = history.listCaptures(ref.characterId, ref.chatId);
    if (captures.outcome !== "ok") throw new Error("Expected captures");
    history.pin(captures.captures[0].id, true);
    const before = await snapshot(client);
    if (before.replacement.outcome !== "ok") throw new Error("Expected a replacement generation");
    const response = await upload(client, file, before.replacement.generation);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
        error: "invalidFile",
        ...(reason && { reason: expect.stringMatching(reason) }),
    });
    expect(await snapshot(client)).toEqual(before);
    expect(readdirSync(join(client.savePath, ".tmp")).filter((name) => name.startsWith("chat-history-import"))).toEqual(
        [],
    );
});

it("keeps an asset named only by imported history when a sweep starts after the import", async () => {
    const source = await start();
    await seed(source, "assets/imported-only");
    const file = await exported(source);
    const clock = sweepClock();
    const client = await start({ assetLifecycle: clock.options });
    const kept = seedSweepAsset(client, "assets/imported-only");
    const discarded = seedSweepAsset(client, "assets/unreferenced");
    await matureSweep(client, clock);
    const response = await upload(client, file);
    expect(response.status).toBe(200);
    const result = await client.context.assetLifecycle.sweep({ dryRun: false });
    expect(result.deleted).toEqual(["assets/unreferenced"]);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(discarded)).toBe(false);
});

it("releases the capture flight and rejects pending examine when worker.terminate rejects", async () => {
    const releaseFlight = vi.fn();
    const noteExternalWrite = vi.fn();
    vi.spyOn(workerThreads, "Worker").mockImplementationOnce(
        class {
            on() {}
            postMessage() {}
            terminate = vi.fn(() => Promise.reject(new Error("terminate failed")));
        } as unknown as typeof workerThreads.Worker,
    );
    const controller = new AbortController();
    const runner = createChatHistoryExamineWorker({
        file: "history.sqlite",
        databaseFile: "resources.sqlite",
        signal: controller.signal,
        noteExternalWrite,
        beginCaptureFlight: () => releaseFlight,
    });
    const pending = runner.examine("guide", "harbor", now);
    const abortReason = new Error("shutdown abort");
    controller.abort(abortReason);
    await expect(pending).rejects.toBe(abortReason);
    expect(noteExternalWrite).toHaveBeenCalledOnce();
    expect(releaseFlight).toHaveBeenCalledOnce();
});
