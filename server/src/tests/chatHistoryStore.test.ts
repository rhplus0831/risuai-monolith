// @vitest-environment node
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { copyChatHistoryFile } from "../data/chatHistoryFile/copy.ts";
import { validateChatHistoryFile } from "../data/chatHistoryFile/validate.ts";
import { createChatHistoryStore, type ChatHistoryStore } from "../data/chatHistoryStore.ts";
import * as contentPages from "../data/contentPages.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";

const at = Date.UTC(2026, 0, 1);
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const characters = kinds.get("characters")!;
const histories: ChatHistoryStore[] = [];
const resources: ResourceStore[] = [];
const dirs: string[] = [];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
});

afterEach(() => {
    vi.restoreAllMocks();
    for (const history of histories.splice(0)) history.close();
    for (const store of resources.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
});

function resourceFile() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-chat-history-"));
    dirs.push(dir);
    const databaseFile = path.join(dir, "resources.sqlite");
    const file = path.join(dir, "history.sqlite");
    const store = createResourceStore({ file: databaseFile, kinds });
    resources.push(store);
    return { store, databaseFile, file };
}

function openHistory(file: string, databaseFile: string) {
    const history = createChatHistoryStore({ file, databaseFile, now: () => at, warn: vi.fn() });
    histories.push(history);
    return history;
}

function fixture() {
    const source = resourceFile();
    return { ...source, history: openHistory(source.file, source.databaseFile) };
}

const message = (chatId: string, data = chatId, role: Message["role"] = "user"): Message => ({ role, data, chatId });
const chat = (overrides: Partial<Chat> = {}): Chat => ({
    id: "k",
    name: "Harbor",
    note: "The gate is open.",
    localLore: [],
    fmIndex: -1,
    message: [message("question", "Where next?"), message("reply", "To the harbor.", "char")],
    ...overrides,
});
const envelope = (data: Chat) => ({ type: "risuChat", ver: 2, data, folders: [] });
const group = (baseRevision: string | null, ops: ChatOp[], chatId = "k") => ({
    characterId: "c",
    chatId,
    baseRevision,
    ops,
});

function seed(store: ResourceStore, data = chat()) {
    store.applyChanges({
        ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "Guide" } }],
        chats: [group(null, [{ op: "create", chat: data }])],
    });
}

function edit(store: ResourceStore, ops: ChatOp[], options?: Parameters<ResourceStore["applyChanges"]>[1]) {
    return store.applyChanges({ chats: [group(store.chatRevision("c", "k"), ops)] }, options);
}

function capture(history: ChatHistoryStore) {
    const result = history.examine("c", "k", "timed");
    expect(result.outcome).toBe("captured");
    if (result.outcome !== "captured") throw new Error("Expected a capture");
    return result;
}

function read(history: ChatHistoryStore, id: string) {
    const result = history.read(id);
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") throw new Error("Expected a readable capture");
    return result;
}

function key(history: ChatHistoryStore) {
    const result = history.chatKeys();
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") throw new Error("Expected chat keys");
    return result.chats.find((entry) => entry.characterId === "c" && entry.chatId === "k")!.key;
}

function withDatabase<T>(file: string, readOnly: boolean, work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(file, { readOnly });
    try {
        return work(db);
    } finally {
        db.close();
    }
}

function pages(file: string): Record<string, string> {
    return withDatabase(file, true, (db) =>
        Object.fromEntries(
            (db.prepare("SELECT hash, text FROM historyPages").all() as { hash: string; text: string }[]).map(
                ({ hash, text }) => [hash, text],
            ),
        ),
    );
}

function validateCopy(file: string) {
    const copy = path.join(path.dirname(file), "validated.sqlite");
    copyChatHistoryFile(file, copy);
    return validateChatHistoryFile(copy);
}

const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const pageBytes = (stored: Record<string, string>) =>
    Object.values(stored).reduce((total, text) => total + bytes(text), 0);

/** Interleave another connection after page preparation, without a thread or a timer. */
function duringPreparation(work: () => void) {
    const run = vi.fn(work);
    const get = StatementSync.prototype.get;
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args) {
        const result = get.apply(this, args);
        // A statement can take positional values or a map of named parameters.
        const first: unknown = args[0];
        if (!run.mock.calls.length && this.sourceSQL.includes("FROM resources") && first === "characters") run();
        return result;
    });
    return run;
}

/** A lock regression must fail immediately instead of waiting for SQLite's busy timeout. */
function noBusyWait() {
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
        return exec.call(this, sql.replace(/busy_timeout = \d+/g, "busy_timeout = 0"));
    });
}

/** Observe executed statements, including statements prepared before observation began. */
function sourceReads() {
    const reads: string[] = [];
    const get = StatementSync.prototype.get;
    const iterate = StatementSync.prototype.iterate;
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args) {
        reads.push(this.sourceSQL);
        return get.apply(this, args);
    });
    vi.spyOn(StatementSync.prototype, "iterate").mockImplementation(function (this: StatementSync, ...args) {
        reads.push(this.sourceSQL);
        return iterate.apply(this, args);
    });
    return reads;
}

function capturedContent(file: string) {
    return withDatabase(file, true, (db) => {
        const row = db
            .prepare(
                "SELECT pages, fields, memory, memoryRows, contentHash, messageCount, userTurns, preview " +
                    "FROM historyCaptures ORDER BY seq DESC LIMIT 1",
            )
            .get();
        const refs = db
            .prepare(
                "SELECT hash FROM historyPageRefs WHERE captureSeq = " +
                    "(SELECT MAX(seq) FROM historyCaptures) ORDER BY hash",
            )
            .all();
        const names = db.prepare("SELECT chatName, characterName FROM historyChats").get();
        return { row, refs, names };
    });
}

/** A fresh file forces all rows and hashes to be computed without a previous capture. */
function expectColdCapture(
    file: string,
    databaseFile: string,
    history: ChatHistoryStore,
    baseline: Record<string, string>,
) {
    const coldFile = path.join(path.dirname(file), "cold.sqlite");
    const cold = openHistory(coldFile, databaseFile);
    const saved = capture(cold);
    expect(capturedContent(file)).toEqual(capturedContent(coldFile));
    // Both histories have exactly the same page union when the earlier capture is included.
    const expected = { ...baseline, ...pages(coldFile) };
    expect(pages(file)).toEqual(expected);
    expect(history.status()).toMatchObject({ countedBytes: pageBytes(expected) });
    expect(cold.status()).toMatchObject({ countedBytes: pageBytes(pages(coldFile)) });
    expect(
        read(history, (history.listCaptures("c", "k") as { captures: { id: string }[] }).captures[0].id).envelope,
    ).toEqual(read(cold, saved.capture.id).envelope);
}

describe("chat history store", () => {
    it("discards a prepared capture after a newer incarnation of the same chat was captured", () => {
        noBusyWait();
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        capture(history);
        const oldKey = key(history);
        edit(store, [{ op: "meta", set: { note: "Prepared for the deleted chat" } }]);
        const foreground = openHistory(file, databaseFile);
        expect(foreground.status()).toMatchObject({ outcome: "ok" });
        let committed: ReturnType<typeof capturedContent>;
        let committedPages: Record<string, string>;
        let committedCaptures: ReturnType<ChatHistoryStore["listCaptures"]>;
        const interleaved = duringPreparation(() => {
            store.applyChanges({ chats: [group(null, [{ op: "create", chat: chat({ id: "spare" }) }], "spare")] });
            deleteChatThroughTrash(store, "c", "k");
            store.applyChanges({ chats: [group(null, [{ op: "create", chat: chat({ note: "Recreated chat" }) }])] });
            const newKey = key(foreground);
            expect(newKey.epoch).toBe(oldKey.epoch);
            expect(newKey.chatSeq).toBeGreaterThan(oldKey.chatSeq);
            capture(foreground);
            committed = capturedContent(file);
            committedPages = pages(file);
            committedCaptures = foreground.listCaptures("c", "k");
        });
        const writes = history.writeCount();
        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "upToDate" });
        expect(interleaved).toHaveBeenCalledTimes(1);
        expect(history.writeCount()).toBe(writes);
        expect(history.listCaptures("c", "k")).toEqual(committedCaptures!);
        expect(capturedContent(file)).toEqual(committed!);
        expect(pages(file)).toEqual(committedPages!);
        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "upToDate" });
        expect(validateCopy(file)).toMatchObject({ captures: 2 });
    });

    it("allows foreground pin and beforeLoss capture during preparation and fences the stale lineage key", () => {
        noBusyWait();
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        const first = capture(history).capture;
        const foreground = openHistory(file, databaseFile);
        expect(foreground.status()).toMatchObject({ outcome: "ok" });
        edit(store, [{ op: "meta", set: { note: "Slow capture" } }]);
        let newestId = "";
        const interleaved = duringPreparation(() => {
            expect(foreground.pin(first.id, true)).toMatchObject({ outcome: "ok", capture: { pinned: true } });
            edit(store, [{ op: "meta", set: { note: "Newer capture" } }]);
            const newer = foreground.examine("c", "k", "beforeLoss");
            expect(newer.outcome).toBe("captured");
            if (newer.outcome !== "captured") throw new Error("Expected foreground capture");
            newestId = newer.capture.id;
        });
        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "upToDate" });
        expect(interleaved).toHaveBeenCalledTimes(1);
        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "upToDate" });
        expect(history.listCaptures("c", "k")).toMatchObject({
            captures: [
                { id: newestId, reason: "beforeLoss" },
                { id: first.id, pinned: true },
            ],
        });
        expect(read(history, newestId).envelope.data.note).toBe("Newer capture");
        expect(validateCopy(file)).toMatchObject({ captures: 2 });
    });

    it("re-inserts retained page text when concurrent cleanup removes a reused page before commit", () => {
        noBusyWait();
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        const previous = capture(history).capture;
        const baseline = pages(file);
        const reused = JSON.parse(capturedContent(file).row!.fields as string).note as string;
        writeMemory(store, "c", "k", { pages: memoryRecords(["new-memory"]).pages });
        const foreground = openHistory(file, databaseFile);
        expect(foreground.status()).toMatchObject({ outcome: "ok" });
        const interleaved = duringPreparation(() => {
            expect(foreground.delete({ scope: "captures", ids: [previous.id] })).toMatchObject({
                outcome: "ok",
                captures: 1,
            });
            expect(pages(file)[reused]).toBeUndefined();
        });
        const saved = capture(history);
        expect(interleaved).toHaveBeenCalledTimes(1);
        expect(pages(file)[reused]).toBe(baseline[reused]);
        expect(read(history, saved.capture.id).envelope.data.note).toBe("The gate is open.");
        const countedBytes = pageBytes(pages(file));
        expect(saved.bytesAdded).toBe(countedBytes);
        expect(history.status()).toMatchObject({ countedBytes });
        expect(validateCopy(file)).toMatchObject({ captures: 1, countedBytes });
    });

    it("captures resolved character assets and valid inlays while skipping malformed legacy inlays", () => {
        const { store, history, file, databaseFile } = fixture();
        seed(store, chat({ message: [message("media", "{{inlay::valid}} {{inlay::legacy}}")] }));
        const character = store.get(characters, "c")!;
        store.put(
            characters,
            "c",
            {
                ...(character.data as object),
                emotionImages: [["happy", "assets/emotion.png"]],
                additionalAssets: [["prop", "assets/prop.png", "png"]],
                ccAssets: [{ type: "background", name: "room", uri: "assets/room.png", ext: "png" }],
            },
            character.revision,
        );
        const inlay = { name: "Photo", ext: "png", type: "image", asset: "assets/inlay.png", width: 2, height: 1 };
        store.put(kinds.get("inlays")!, "valid", inlay, null);
        // Legacy rows can predate validation; insert one at the storage boundary.
        withDatabase(databaseFile, false, (db) => {
            db.prepare(
                "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES ('inlays', 'legacy', 1, 1, ?)",
            ).run(JSON.stringify({ ...inlay, width: "broken" }));
        });
        const saved = capture(history);
        const manifest = JSON.parse(pages(file)[capturedContent(file).row!.memory as string]);
        expect(manifest.dependencies).toEqual({
            assets: ["assets/emotion.png", "assets/inlay.png", "assets/prop.png", "assets/room.png"],
            inlays: { valid: inlay },
        });
        expect(read(history, saved.capture.id).envelope.data.message).toEqual([
            message("media", "{{inlay::valid}} {{inlay::legacy}}"),
        ]);
        expect(validateCopy(file)).toMatchObject({ captures: 1, countedBytes: pageBytes(pages(file)) });
    });

    it("keeps the generation on a failed install and creates a fresh local generation on retry", () => {
        const source = fixture();
        seed(source.store, chat({ note: "Imported chat" }));
        const imported = capture(source.history).capture;
        const file = path.join(path.dirname(source.file), "export.sqlite");
        copyChatHistoryFile(source.file, file);
        const report = validateChatHistoryFile(file);
        const exported = withDatabase(file, true, (db) =>
            db.prepare("SELECT value FROM historyMeta WHERE key = 'generation'").get(),
        );
        expect(exported).toEqual({ value: expect.any(String) });

        const { store, history } = fixture();
        seed(store);
        const original = capture(history).capture;
        const before = history.replacementState();
        if (before.outcome !== "ok") throw new Error("Expected a replacement generation");
        const options = { replace: true, expectedGeneration: before.generation };

        expect(history.install(file, { ...report, countedBytes: report.countedBytes + 1 }, options)).toMatchObject({
            outcome: "failed",
        });
        expect(history.replacementState()).toEqual(before);
        expect(history.read(original.id)).toMatchObject({ outcome: "ok", capture: original });
        expect(history.read(imported.id)).toEqual({ outcome: "missing" });

        expect(history.install(file, report, options)).toMatchObject({ outcome: "installed", captures: 1 });
        const after = history.replacementState();
        expect(after).toEqual({ outcome: "ok", captures: 1, generation: expect.any(String) });
        if (after.outcome !== "ok") throw new Error("Expected a replacement generation");
        expect(after.generation).not.toBe(before.generation);
        expect(after.generation).not.toBe(exported?.value);
        expect(history.read(original.id)).toEqual({ outcome: "missing" });
        expect(history.read(imported.id)).toMatchObject({ outcome: "ok", capture: imported });
    });

    it("reads a dated capture as a v2 chat file with all three structured memory lists", () => {
        const { store, history } = fixture();
        const data = chat({
            name: "Harbor 한글 😀",
            pinned: true,
            folderId: "travel",
            scriptstate: { gate: "open", visits: 2 },
            bookmarks: ["reply"],
            message: [message("z", 'A quote " and a newline\n한글 😀'), message("a", "Reply", "char")],
        });
        seed(store, data);
        const records = memoryRecords(["z", "a"]);
        writeMemory(store, "c", "k", records);

        const saved = capture(history);
        expect(saved.capture).toMatchObject({ createdAt: at, characterId: "c", chatId: "k", messageCount: 2 });
        expect(read(history, saved.capture.id)).toMatchObject({ memoryRows: true });
        expect(read(history, saved.capture.id).envelope).toEqual({
            ...envelope(data),
            structuredMemory: [
                {
                    chatId: "k",
                    pages: records.pages,
                    events: records.events.map((event) => ({ ...event, createdRevision: 1 })),
                    threads: records.threads,
                    facts: [],
                },
            ],
        });
        expect(history.listCaptures("c", "k")).toEqual({ outcome: "ok", captures: [saved.capture], next: null });
    });

    it("captures a run-only memory change and reports memoryRows without adding memory lists", () => {
        const { store, history } = fixture();
        const data = chat();
        seed(store, data);
        const empty = capture(history);
        expect(read(history, empty.capture.id)).toMatchObject({ memoryRows: false, envelope: envelope(data) });
        const revision = store.chatRevision("c", "k");
        writeMemory(store, "c", "k", { runs: memoryRecords(["run"]).runs });
        expect(store.chatRevision("c", "k")).toBe(revision);

        const held = capture(history);
        expect(held.capture.id).not.toBe(empty.capture.id);
        expect(read(history, held.capture.id).memoryRows).toBe(true);
        expect(read(history, held.capture.id).envelope).toEqual(envelope(data));
        expect(read(history, empty.capture.id).memoryRows).toBe(false);
    });

    it("shares earlier pages and writes only the changed tail when messages are appended", () => {
        const { store, history, file } = fixture();
        // message-42 is an id anchor; message-0, message-1 and message-2 are not.
        const first = message("message-0");
        const anchor = message("message-42");
        const tail = message("message-1");
        const appended = message("message-2");
        const data = chat({ message: [first, anchor, tail] });
        seed(store, data);
        const before = capture(history);
        const stored = pages(file);
        const prefixText = JSON.stringify([first, anchor]);
        const oldTailText = JSON.stringify([tail]);
        expect(stored[hash(prefixText)]).toBe(prefixText);
        expect(stored[hash(oldTailText)]).toBe(oldTailText);

        edit(store, [{ op: "append", anchor: { end: true }, messages: [appended] }]);
        const after = capture(history);
        const tailText = JSON.stringify([tail, appended]);
        expect(after).toMatchObject({ pagesAdded: 1, bytesAdded: bytes(tailText) });
        expect(pages(file)).toEqual({ ...stored, [hash(tailText)]: tailText });
        expect(read(history, before.capture.id).envelope).toEqual(envelope(data));
        expect(read(history, after.capture.id).envelope).toEqual(
            envelope({ ...data, message: [...data.message, appended] }),
        );
    });

    it("skips every memory row read when only the chat revision changes and matches a cold capture", () => {
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        writeMemory(store, "c", "k", memoryRecords(["one", "two"]));
        capture(history);
        const baseline = pages(file);
        edit(store, [{ op: "append", anchor: { end: true }, messages: [message("next", "다음 😀")] }]);
        const reads = sourceReads();
        capture(history);
        expect(reads.filter((sql) => /FROM memory_(pages|events|threads|runs|chapters|rebuild)/.test(sql))).toEqual([]);
        expect(reads.some((sql) => sql.includes("FROM messages"))).toBe(true);
        expectColdCapture(file, databaseFile, history, baseline);
    });

    it("skips messages, turn counts and metadata on a memory revision and refreshes the character name", () => {
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        writeMemory(store, "c", "k", memoryRecords(["one"]));
        capture(history);
        const baseline = pages(file);
        writeMemory(store, "c", "k", { pages: memoryRecords(["two"]).pages });
        const character = store.get(characters, "c")!;
        store.put(characters, "c", { ...(character.data as object), name: "Renamed" }, character.revision);
        const reads = sourceReads();
        capture(history);
        expect(reads.filter((sql) => /FROM messages|SELECT meta FROM chatMetadata/.test(sql))).toEqual([]);
        expect(reads.filter((sql) => sql.includes("FROM resources"))).toEqual([
            "SELECT data FROM resources WHERE kind = ? AND id = ?",
        ]);
        expect(capturedContent(file).names).toMatchObject({ characterName: "Renamed" });
        expectColdCapture(file, databaseFile, history, baseline);
    });

    it("reuses unchanged message pages and metadata without hashing or inserting them", () => {
        const { store, history, file, databaseFile } = fixture();
        const messages = Array.from({ length: 180 }, (_, i) => message(`row-${i}`, `Text ${i}`));
        seed(store, chat({ message: messages }));
        capture(history);
        const baseline = pages(file);
        const previous = capturedContent(file).row!;
        const hashes = JSON.parse(previous.pages as string) as string[];
        expect(hashes.length).toBeGreaterThan(2);
        edit(store, [{ op: "append", anchor: { end: true }, messages: [message("appended")] }]);
        const hashed = vi.spyOn(contentPages, "contentPageHash");
        const inserted: unknown[] = [];
        const run = StatementSync.prototype.run;
        vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (this: StatementSync, ...args) {
            if (this.sourceSQL.startsWith("INSERT OR IGNORE INTO historyPages")) inserted.push(args[2]);
            return run.apply(this, args);
        });
        capture(history);
        const reused = [...hashes.slice(0, -1), ...(Object.values(JSON.parse(previous.fields as string)) as string[])];
        for (const hash of reused) {
            expect(hashed.mock.calls.some(([text]) => text === baseline[hash])).toBe(false);
            expect(inserted).not.toContain(baseline[hash]);
        }
        expectColdCapture(file, databaseFile, history, baseline);
    });

    it("reuses unchanged memory chunks without hashing them when a memory page changes", () => {
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        writeMemory(store, "c", "k", memoryRecords(Array.from({ length: 150 }, (_, i) => `record-${i}`)));
        capture(history);
        const baseline = pages(file);
        const manifest = JSON.parse(baseline[capturedContent(file).row!.memory as string]) as Record<string, string[]>;
        writeMemory(store, "c", "k", { pages: memoryRecords(["record-149"], "Edited").pages });
        const hashed = vi.spyOn(contentPages, "contentPageHash");
        capture(history);
        for (const hash of [...manifest.pages.slice(0, -1), ...manifest.events, ...manifest.threads]) {
            expect(hashed.mock.calls.some(([text]) => text === baseline[hash])).toBe(false);
        }
        expectColdCapture(file, databaseFile, history, baseline);
    });

    it.each(["memory", "messages", "field"] as const)(
        "rescans the source when an unchanged %s page is missing",
        (side) => {
            const { store, history, file, databaseFile } = fixture();
            seed(store);
            writeMemory(store, "c", "k", memoryRecords(["one"]));
            capture(history);
            const baseline = pages(file);
            const row = capturedContent(file).row!;
            const missing =
                side === "memory"
                    ? JSON.parse(baseline[row.memory as string]).pages[0]
                    : side === "messages"
                      ? JSON.parse(row.pages as string)[0]
                      : JSON.parse(row.fields as string).note;
            withDatabase(file, false, (db) => {
                db.prepare("DELETE FROM historyPages WHERE hash = ?").run(missing);
                db.prepare("UPDATE historyMeta SET value = CAST(value AS INTEGER) - ? WHERE key = 'countedBytes'").run(
                    bytes(baseline[missing]),
                );
            });
            if (side === "memory") edit(store, [{ op: "meta", set: { note: "Changed" } }]);
            else writeMemory(store, "c", "k", { pages: memoryRecords(["two"]).pages });
            const reads = sourceReads();
            capture(history);
            expect(reads.some((sql) => sql.includes(side === "memory" ? "FROM memory_pages" : "FROM messages"))).toBe(
                true,
            );
            expectColdCapture(file, databaseFile, history, baseline);
        },
    );

    it.each(["manifest", "memory page", "preview", "message list"])("falls back cleanly for a corrupt %s", (part) => {
        const { store, history, file, databaseFile } = fixture();
        seed(store);
        writeMemory(store, "c", "k", memoryRecords(["one"]));
        capture(history);
        const baseline = pages(file);
        const row = capturedContent(file).row!;
        withDatabase(file, false, (db) => {
            if (part === "preview" || part === "message list") {
                db.prepare(`UPDATE historyCaptures SET ${part === "preview" ? "preview" : "pages"} = 'null'`).run();
            } else {
                const hash = part === "manifest" ? row.memory : JSON.parse(baseline[row.memory as string]).pages[0];
                db.prepare("UPDATE historyPages SET text = 'null' WHERE hash = ?").run(hash);
            }
        });
        if (part === "manifest" || part === "memory page") edit(store, [{ op: "meta", set: { note: "Changed" } }]);
        else writeMemory(store, "c", "k", { pages: memoryRecords(["two"]).pages });
        capture(history);
        expectColdCapture(file, databaseFile, history, baseline);
    });

    it("advances the stored key without a capture when a revision changes but content is equal", () => {
        const { store, history } = fixture();
        const data = chat();
        seed(store, data);
        const saved = capture(history);
        const revision = store.chatRevision("c", "k");
        edit(store, [{ op: "meta", set: { note: data.note } }]);
        expect(store.chatRevision("c", "k")).not.toBe(revision);

        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "unchanged" });
        expect(history.examine("c", "k", "timed")).toEqual({ outcome: "upToDate" });
        expect(history.listCaptures("c", "k")).toEqual({ outcome: "ok", captures: [saved.capture], next: null });
    });

    it("captures a page edit when only the structured memory revision changes", () => {
        const { store, history } = fixture();
        const data = chat();
        seed(store, data);
        const original = memoryRecords(["gate"], "Open").pages[0];
        writeMemory(store, "c", "k", { pages: [original] });
        const before = capture(history);
        const oldKey = key(history);
        const changed = { ...original, sections: [{ ...original.sections[0], body: "Closed" }] };
        writeMemory(store, "c", "k", { pages: [changed] });
        const newKey = key(history);
        expect(newKey).toEqual({ ...oldKey, memoryRevision: oldKey.memoryRevision + 1 });

        const after = capture(history);
        for (const [saved, page] of [
            [before, original],
            [after, changed],
        ] as const) {
            expect(read(history, saved.capture.id).envelope).toEqual({
                ...envelope(data),
                structuredMemory: [{ chatId: "k", pages: [page], events: [], threads: [], facts: [] }],
            });
        }
    });

    it("re-examines a new epoch even when the chat sequence and revisions match", () => {
        const { store, history, file } = fixture();
        seed(store);
        const before = capture(history);
        const oldKey = key(history);
        history.close();
        // A replacement database can reuse every counter, while its epoch identifies different content.
        const replacement = resourceFile();
        const data = chat({ note: "A different database" });
        seed(replacement.store, data);
        const reopened = openHistory(file, replacement.databaseFile);
        const newKey = key(reopened);
        expect(newKey.epoch).not.toBe(oldKey.epoch);
        expect(newKey).toEqual({ ...oldKey, epoch: newKey.epoch });

        const after = capture(reopened);
        expect(read(reopened, before.capture.id).envelope).toEqual(envelope(chat()));
        expect(read(reopened, after.capture.id).envelope).toEqual(envelope(data));
    });

    it("re-examines a recreated chat even when its epoch and revisions match", () => {
        const { store, history } = fixture();
        seed(store);
        const before = capture(history);
        const oldKey = key(history);
        store.applyChanges({ chats: [group(null, [{ op: "create", chat: chat({ id: "spare" }) }], "spare")] });
        deleteChatThroughTrash(store, "c", "k");
        const data = chat({ note: "A new incarnation" });
        store.applyChanges({ chats: [group(null, [{ op: "create", chat: data }])] });
        const newKey = key(history);
        expect(newKey.chatSeq).not.toBe(oldKey.chatSeq);
        expect(newKey).toEqual({ ...oldKey, chatSeq: newKey.chatSeq });

        const after = capture(history);
        expect(read(history, before.capture.id).envelope).toEqual(envelope(chat()));
        expect(read(history, after.capture.id).envelope).toEqual(envelope(data));
    });

    it("captures the last committed chat while the main connection holds a write transaction", () => {
        const { store, history } = fixture();
        const data = chat();
        seed(store, data);
        let during: ReturnType<typeof history.examine> | undefined;
        edit(store, [{ op: "setText", id: "reply", text: "Uncommitted reply" }], {
            inTransaction: {
                after: () => {
                    during = history.examine("c", "k", "timed");
                },
            },
        });
        expect(during?.outcome).toBe("captured");
        if (during?.outcome !== "captured") throw new Error("Expected a capture during the transaction");
        expect(read(history, during.capture.id).envelope).toEqual(envelope(data));

        const after = capture(history);
        expect(read(history, after.capture.id).envelope).toEqual(
            envelope({
                ...data,
                message: [data.message[0], { ...data.message[1], data: "Uncommitted reply" }],
            }),
        );
        expect(read(history, during.capture.id).envelope).toEqual(envelope(data));
    });

    it("refuses a capture as corrupt when a stored page has different valid JSON text", () => {
        const { store, history, file } = fixture();
        const data = chat();
        seed(store, data);
        const saved = capture(history);
        expect(read(history, saved.capture.id).envelope).toEqual(envelope(data));
        withDatabase(file, false, (db) => {
            const result = db
                .prepare("UPDATE historyPages SET text = ? WHERE text = ?")
                .run(JSON.stringify("Tampered note"), JSON.stringify(data.note));
            expect(Number(result.changes)).toBe(1);
        });
        expect(history.read(saved.capture.id)).toEqual({ outcome: "corrupt" });
    });

    it.each(["lineage", "notConnected"] as const)(
        "deletes %s captures without loading whole lists or rechecking shared pages for the byte count",
        (scope) => {
            const { store, history, file } = fixture();
            seed(store);
            store.applyChanges({ chats: [group(null, [{ op: "create", chat: chat({ id: "spare" }) }], "spare")] });
            expect(history.examine("c", "spare", "timed").outcome).toBe("captured");
            const shared = pages(file);
            capture(history);
            edit(store, [{ op: "meta", set: { note: "Only in k" } }]);
            capture(history);
            if (scope === "notConnected") deleteChatThroughTrash(store, "c", "k");
            const rows = vi.spyOn(StatementSync.prototype, "all");
            const reads = sourceReads();
            const writes = history.writeCount();
            const result = history.delete(scope === "lineage" ? { scope, characterId: "c", chatId: "k" } : { scope });
            expect(result).toEqual({
                outcome: "ok",
                captures: 2,
                lineages: 1,
                pagesRemoved: 2,
                bytesFreed: bytes(JSON.stringify("k")) + bytes(JSON.stringify("Only in k")),
            });
            expect(history.writeCount()).toBe(writes + 1);
            expect(rows).not.toHaveBeenCalled();
            rows.mockRestore();
            // Missing chats qualify regardless of the character. Byte accounting uses the same hashes as deletion.
            expect(reads.filter((sql) => /FROM resources|FROM historyPageRefs/.test(sql))).toEqual([]);
            expect(pages(file)).toEqual(shared);
            expect(history.status()).toMatchObject({ captures: 1, lineages: 1, countedBytes: pageBytes(shared) });
        },
    );

    it.each(["all", "lineage"] as const)(
        "rolls back a failed %s delete including captures, pages and keys",
        (scope) => {
            const { store, history, file } = fixture();
            seed(store);
            const saved = capture(history);
            const before = history.replacementState();
            const writes = history.writeCount();
            const run = StatementSync.prototype.run;
            const fail = vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
                this: StatementSync,
                ...args
            ) {
                const result = run.apply(this, args);
                if (this.sourceSQL.startsWith("DELETE FROM historyPages")) throw new Error("Page deletion failed");
                return result;
            });
            const remove = () =>
                history.delete(scope === "lineage" ? { scope, characterId: "c", chatId: "k" } : { scope });
            expect(remove()).toMatchObject({ outcome: "failed" });
            fail.mockRestore();
            expect(history.writeCount()).toBe(writes);
            expect(history.replacementState()).toEqual(before);
            expect(read(history, saved.capture.id).envelope).toEqual(envelope(chat()));
            expect(history.chatKeys()).toMatchObject({ chats: [{ lineage: "same" }] });
            expect(validateCopy(file)).toMatchObject({ captures: 1 });
            expect(remove()).toMatchObject({ outcome: "ok", captures: 1, lineages: 1 });
            expect(history.status()).toMatchObject({ captures: 0, countedBytes: 0 });
        },
    );

    it("deletes only unshared pages and keeps counted bytes equal to a recount after reopening", () => {
        const { store, history, file, databaseFile } = fixture();
        expect(withDatabase(file, true, (db) => db.prepare("PRAGMA auto_vacuum").get())).toEqual({ auto_vacuum: 2 });
        const data = chat({ note: "Old note 한글" });
        seed(store, data);
        const before = capture(history);
        edit(store, [{ op: "meta", set: { note: "New note 😀" } }]);
        const after = capture(history);
        const stored = pages(file);
        const total = pageBytes(stored);
        expect(history.status()).toMatchObject({ captures: 2, countedBytes: total });
        const oldText = JSON.stringify(data.note);
        const remaining = { ...stored };
        delete remaining[hash(oldText)];

        expect(history.delete({ scope: "captures", ids: [before.capture.id] })).toEqual({
            outcome: "ok",
            captures: 1,
            lineages: 0,
            pagesRemoved: 1,
            bytesFreed: bytes(oldText),
        });
        expect(pages(file)).toEqual(remaining);
        expect(history.read(before.capture.id)).toEqual({ outcome: "missing" });
        expect(read(history, after.capture.id).envelope).toEqual(envelope({ ...data, note: "New note 😀" }));
        const expectedBytes = total - bytes(oldText);
        expect(expectedBytes).toBe(pageBytes(remaining));
        expect(history.status()).toMatchObject({ captures: 1, countedBytes: expectedBytes });
        history.close();
        const reopened = openHistory(file, databaseFile);
        expect(withDatabase(file, true, (db) => db.prepare("PRAGMA auto_vacuum").get())).toEqual({ auto_vacuum: 2 });
        expect(reopened.status()).toMatchObject({ captures: 1, countedBytes: expectedBytes });
        expect(pages(file)).toEqual(remaining);
        expect(read(reopened, after.capture.id).envelope).toEqual(envelope({ ...data, note: "New note 😀" }));
    });

    it.each(["another user_version with a WAL", "a non-database file"])(
        "leaves %s byte-identical and the history unavailable",
        (kind) => {
            const { file, databaseFile } = resourceFile();
            if (kind === "another user_version with a WAL") {
                const donor = path.join(path.dirname(file), "unsupported.sqlite");
                withDatabase(donor, false, (db) => {
                    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = 987;");
                    db.exec("CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('Keep me');");
                    // Copy before the writer closes: the rejected file has a WAL with no other connection to retain it.
                    copyFileSync(donor, file);
                    copyFileSync(`${donor}-wal`, `${file}-wal`);
                });
            } else {
                writeFileSync(file, "This is not a SQLite database.\nKeep these bytes.\n");
            }
            const snapshot = () =>
                [file, `${file}-wal`].map((name) => (existsSync(name) ? readFileSync(name).toString("hex") : null));
            const original = snapshot();
            if (kind === "another user_version with a WAL") expect(original[1]?.length).toBeGreaterThan(0);
            const expectUnchanged = () => {
                snapshot().forEach((value, index) => {
                    expect(
                        value === original[index],
                        index === 0 ? "database bytes unchanged" : "WAL bytes unchanged",
                    ).toBe(true);
                });
            };

            const history = openHistory(file, databaseFile);
            expect(history.available()).toBe(false);
            expect(history.status()).toMatchObject({ outcome: "unavailable" });
            expect(history.examine("c", "k", "timed")).toEqual({ outcome: "unavailable" });
            expect(history.read("capture")).toEqual({ outcome: "unavailable" });
            expect(history.listCaptures("c", "k")).toEqual({ outcome: "unavailable" });
            expect(history.delete({ scope: "all" })).toEqual({ outcome: "unavailable" });
            expectUnchanged();
            history.close();
            expectUnchanged();
        },
    );
});

it("derives memo presence without changing the schema and tolerates damaged memo pages in lists and pin answers", () => {
    const { store, history, file } = fixture();
    seed(store, chat({ memos: { note: { text: "Private", createdAt: 1, updatedAt: 1 } } }));
    const saved = capture(history).capture;
    expect(saved.hasMemos).toBe(true);
    expect(history.listCaptures("c", "k")).toMatchObject({ captures: [{ hasMemos: true }] });
    withDatabase(file, false, (db) => {
        expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 1 });
        const fields = JSON.parse(
            (db.prepare("SELECT fields FROM historyCaptures WHERE id = ?").get(saved.id) as { fields: string }).fields,
        );
        db.prepare("UPDATE historyPages SET text = 'broken' WHERE hash = ?").run(fields.memos);
    });
    expect(history.listCaptures("c", "k")).toMatchObject({ outcome: "ok", captures: [{ hasMemos: false }] });
    expect(history.pin(saved.id, true)).toMatchObject({ outcome: "ok", capture: { hasMemos: false, pinned: true } });
    expect(history.read(saved.id)).toEqual({ outcome: "corrupt" });
});

it.each([undefined, {}])("does not advertise absent or empty memos", (memos) => {
    const { store, history } = fixture();
    seed(store, chat({ memos }));
    expect(capture(history).capture.hasMemos).toBe(false);
});
