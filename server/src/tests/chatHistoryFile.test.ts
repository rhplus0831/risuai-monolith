// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as workerThreads from "node:worker_threads";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatHistoryImportAnswer } from "../../../shared/chatHistory.ts";
import * as worker from "../data/chatHistoryFile/runner.ts";
import { validateChatHistoryFile } from "../data/chatHistoryFile/validate.ts";
import { diskWithFree, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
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

const upload = (client: ResourceTestClient, file: string, replace = false) =>
    client.request(
        path(`import${replace ? "?replace=1" : ""}`),
        {
            method: "POST",
            body: new Uint8Array(readFileSync(file)),
        },
        null,
    );

function snapshot(client: ResourceTestClient) {
    const history = client.context.chatHistory;
    const lineages = history.listLineages();
    if (lineages.outcome !== "ok") throw new Error("Expected readable lineages");
    const lists = lineages.lineages.map(({ characterId, chatId }) => history.listCaptures(characterId, chatId));
    const reads = lists.flatMap((list) => {
        if (list.outcome !== "ok") throw new Error("Expected readable capture lists");
        return list.captures.map(({ id }) => history.read(id));
    });
    const status = history.status();
    if (status.outcome !== "ok") throw new Error("Expected history status");
    return {
        lineages,
        lists,
        reads,
        countedBytes: status.countedBytes,
        writes: history.writeCount(),
        keys: history.chatKeys(),
    };
}

it("exports a consistent compact file across a capture write and imports readable unpinned history with recounted bytes and fresh examination", async () => {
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
    await entered.promise;
    try {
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
    }
    const file = await exporting;
    const before = snapshot(client);
    expect(before.lists.flatMap((list) => (list.outcome === "ok" ? list.captures : []))).toHaveLength(3);
    expect(before.reads).toContainEqual(
        expect.objectContaining({
            outcome: "ok",
            memoryRows: true,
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
    const after = snapshot(client);
    expect(after.lineages).toEqual(before.lineages);
    expect(after.lists).toEqual(
        before.lists.map((list) =>
            list.outcome === "ok"
                ? { ...list, captures: list.captures.map((capture) => ({ ...capture, pinned: false })) }
                : list,
        ),
    );
    expect(after.reads).toEqual(
        before.reads.map((read) =>
            read.outcome === "ok" ? { ...read, capture: { ...read.capture, pinned: false } } : read,
        ),
    );
    expect(after.countedBytes).toBe(recount);
    expect(after.writes).toBe(writes + 1);
    expect(after.keys).toMatchObject({
        outcome: "ok",
        chats: [
            { chatId: "harbor", lineage: "changed" },
            { chatId: "bridge", lineage: "changed" },
        ],
    });
    const examine = vi.spyOn(history, "examine");
    expect((await client.json(path("run"), {})).status).toBe(200);
    expect(examine.mock.calls).toEqual([
        ["guide", "harbor", "timed"],
        ["guide", "bridge", "timed"],
    ]);
    expect(history.chatKeys()).toMatchObject({ chats: [{ lineage: "same" }, { lineage: "same" }] });
});

it("rolls back a replacement when the validated byte total differs from the copied pages", async () => {
    const client = await start();
    await seed(client);
    const file = await exported(client);
    const report = validateChatHistoryFile(file);
    const before = snapshot(client);

    expect(
        client.context.chatHistory.install(
            file,
            { ...report, countedBytes: report.countedBytes + 1 },
            { replace: true },
        ),
    ).toMatchObject({ outcome: "failed" });
    expect(snapshot(client)).toEqual(before);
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
type CaptureRow = { seq: number; pages: string; fields: string; memory: string; memoryRows: number };
function rehashCapture(db: DatabaseSync, row: CaptureRow, pages: string[]) {
    const contentHash = hash(
        JSON.stringify({
            pages,
            fields: Object.entries(JSON.parse(row.fields)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            memory: row.memory,
            memoryRows: row.memoryRows === 1,
        }),
    );
    db.prepare("UPDATE historyCaptures SET pages = ?, contentHash = ?, memoryRows = ? WHERE seq = ?").run(
        JSON.stringify(pages),
        contentHash,
        row.memoryRows,
        row.seq,
    );
}

const corruptions: { name: string; tamper: (db: DatabaseSync) => void; memory?: Parameters<typeof seed>[2] }[] = [
    { name: "an unsupported version", tamper: (db) => db.exec("PRAGMA user_version = 999") },
    { name: "a missing column", tamper: (db) => db.exec("ALTER TABLE historyChats DROP COLUMN keyEpoch") },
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
        name: "a memory page with memoryRows set to 0",
        memory: { ...memoryRecords(["arrival"]), events: [], threads: [] },
        tamper: (db) => {
            const row = db.prepare("SELECT * FROM historyCaptures WHERE memoryRows = 1").get() as CaptureRow;
            rehashCapture(db, { ...row, memoryRows: 0 }, JSON.parse(row.pages) as string[]);
        },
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

it.each(corruptions)("refuses $name without changing any installed history", async ({ tamper, memory }) => {
    const client = await start();
    await seed(client, undefined, memory);
    const file = await exported(client);
    withDb(file, tamper);
    const history = client.context.chatHistory;
    const captures = history.listCaptures(ref.characterId, ref.chatId);
    if (captures.outcome !== "ok") throw new Error("Expected captures");
    history.pin(captures.captures[0].id, true);
    const before = snapshot(client);
    const response = await upload(client, file, true);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalidFile" });
    expect(snapshot(client)).toEqual(before);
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
