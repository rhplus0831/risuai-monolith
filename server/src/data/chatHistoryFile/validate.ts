import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
    CHAT_HISTORY_REASONS,
    MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH,
    MAX_PINNED_CHAT_HISTORY_CAPTURES,
} from "../../../../shared/chatHistory.ts";
import { isValidResourceId } from "../../../../shared/resources.ts";
import { isPlainObject } from "../../../../shared/valueKinds.ts";
import {
    CAPTURED_MEMORY_KINDS,
    captureContentHash,
    parseHistoryMemoryManifest,
    type ChatHistoryFileReport,
    HISTORY_RETENTION_INDEXES_SQL,
    HISTORY_TABLES_SQL,
    SCHEMA_VERSION,
} from "../chatHistoryStore.ts";
import { normalizeMessage } from "../chats.ts";
import { contentPageHash } from "../contentPages.ts";
import { checkMemoryRow, memoryRowClaims } from "../memoryStore.ts";
import { ResourceValidationError, serialize } from "../resourceStore.ts";

/**
 * The walk of an uploaded history file before its import (`ChatHistoryStore.install`), run in the
 * history file worker. The file is opened read-only and immutable (no WAL or shared-memory file is
 * made beside it, and nothing in it runs beyond reading) and checked whole; any failure refuses the
 * whole file with a `ChatHistoryFileRefusal` naming the first row that failed:
 *
 * - The file: UTF-8, `user_version` equal to the store's, and exactly the store's
 *   base objects plus any subset of the optional retention indexes with their exact stored SQL
 *   and columns (no other table, index, view, or trigger), each table with the store's columns (hidden
 *   and generated ones included), strictness, indexes and their columns, and foreign keys. Only
 *   after this admission does `integrity_check` verify the file.
 * - Pages: each text's SHA-256 is its hash and its UTF-8 length its `bytes`.
 * - Lineages: positive safe-integer seqs, resource ids for the chat, one lineage per chat, string names,
 *   and `orphanedAt` null or a safe integer. The examined key is not checked: the import clears it.
 * - Captures: a positive safe-integer seq, a unique id of 1 to `MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH`
 *   characters, a lineage that exists, a safe-integer `createdAt`, a known reason, `pinned` and
 *   `memoryRows` 0 or 1, a file-wide pin count within the cap, a preview of the capture's last two
 *   messages in the checkpoint preview's shape, and pages, fields, and memory naming pages that exist. The message pages parse
 *   and each message passes the stored message check, with message ids unique across the capture's
 *   pages, `messageCount` their number and `userTurns` the user messages'. Field pages parse as JSON,
 *   under any field name (`__proto__` included) but `message`: a capture's messages are its pages, and
 *   one whose fields hold that name could never be opened. The memory manifest lists the captured
 *   kinds' chunks and optional dependencies. Older manifests may omit facts. Every chunk row passes the
 *   stored memory row check, with ids unique per kind and at most one scene page across the capture's
 *   chunks. A capture holding a record has `memoryRows` 1. The store's own function recomputes its
 *   `contentHash`.
 * - References: every `historyPageRefs` row, whatever capture it names, so a capture's refs are exactly
 *   the pages it names and no ref names a capture that does not exist; and every page is named by a
 *   capture, as the store's deletes leave no page that no capture names.
 *
 * `historyMeta` and `sqlite_sequence` are checked for their layout only: the install copies neither.
 *
 * A page's content checks are remembered by use (a message page, a field page, a manifest, a chunk of
 * one kind), so a page many captures share is parsed once per use, and a page valid as one use is still
 * checked as another.
 */

/** A history file the import refuses; its message names what failed. */
export class ChatHistoryFileRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ChatHistoryFileRefusal";
    }
}

const NOT_A_HISTORY_FILE = "The file is not a chat history file";

type Row = Record<string, unknown>;

function isSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value);
}

function isCount(value: unknown): value is number {
    return isSafeInteger(value) && value >= 0;
}

function isPositive(value: unknown): value is number {
    return isSafeInteger(value) && value >= 1;
}

function parse(text: string, where: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        throw new ChatHistoryFileRefusal(`${where}: not JSON`);
    }
}

/** A page's text as JSON, inside a content check. */
function parseContent(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        throw new ChatHistoryFileRefusal("not JSON");
    }
}

/** Runs one content check; what it refuses, its own or a stored-row check's, is reported under `where`. */
function checked<T>(where: string, check: () => T): T {
    try {
        return check();
    } catch (error) {
        const reason =
            error instanceof ChatHistoryFileRefusal || error instanceof ResourceValidationError
                ? error.message
                : "invalid content";
        throw new ChatHistoryFileRefusal(`${where}: ${reason}`);
    }
}

/** The rows of `sql`, numbered from 1; a row SQLite cannot read refuses the file. */
function* rowsOf(source: DatabaseSync, sql: string, table: string): Generator<[Row, number]> {
    let rows: Iterator<Row>;
    try {
        rows = (source.prepare(sql).iterate() as IterableIterator<Row>)[Symbol.iterator]();
    } catch {
        throw new ChatHistoryFileRefusal(`${table}: cannot read its rows`);
    }
    try {
        for (let number = 1; ; number += 1) {
            let next: IteratorResult<Row>;
            try {
                next = rows.next();
            } catch {
                throw new ChatHistoryFileRefusal(`${table} row ${number}: cannot be read`);
            }
            if (next.done) {
                return;
            }
            yield [next.value, number];
        }
    } finally {
        rows.return?.();
    }
}

/**
 * Everything of `db`'s layout that SQLite reports: its objects, and for each table its strictness,
 * columns (`table_xinfo`, so hidden and generated ones too), indexes with their columns, and foreign
 * keys, as one comparable text. Only tables named in `objects` are asked about. Optional retention
 * indexes are omitted only when their object type, table, stored SQL and index_xinfo match exactly.
 */
function layoutOf(db: DatabaseSync, optionalIndexes: ReadonlyMap<string, { sql: string; columns: string }>): string {
    const pragma = (name: string, argument: string) =>
        db.prepare(`PRAGMA main.${name}("${argument.replaceAll('"', '""')}")`).all();
    const omittedIndexes = new Set<string>();
    const objects = (
        db.prepare("SELECT type, name, tbl_name AS tableName, sql FROM sqlite_schema ORDER BY type, name").all() as {
            type: string;
            name: string;
            tableName: string;
            sql: string | null;
        }[]
    )
        .filter(({ type, name, tableName, sql }) => {
            const expected = optionalIndexes.get(name);
            if (
                type === "index" &&
                tableName === "historyCaptures" &&
                expected &&
                sql === expected.sql &&
                JSON.stringify(pragma("index_xinfo", name)) === expected.columns
            ) {
                omittedIndexes.add(name);
                return false;
            }
            return true;
        })
        // Older files may spell the base SQL differently. CHECK constraints are invisible to
        // table_xinfo, and no version of the store creates them or virtual tables.
        .map(({ type, name, tableName, sql }) => {
            if (type === "table" && (!/^CREATE TABLE\b/i.test(sql ?? "") || /\bCHECK\b/i.test(sql ?? ""))) {
                throw new ChatHistoryFileRefusal("The chat history file's tables are not this server's");
            }
            return { type, name, tableName };
        });
    const tables = objects
        .filter((object) => object.type === "table")
        .map(({ name }) => ({
            name,
            list: pragma("table_list", name),
            columns: pragma("table_xinfo", name),
            indexes: (pragma("index_list", name) as { name: string; unique: number; origin: string; partial: number }[])
                .filter((index) => name !== "historyCaptures" || !omittedIndexes.has(index.name))
                .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                // Not the list's `seq`: it follows creation order, which a file need not share.
                .map(({ name: index, unique, origin, partial }) => ({
                    index: { name: index, unique, origin, partial },
                    columns: pragma("index_xinfo", index),
                })),
            foreignKeys: pragma("foreign_key_list", name),
        }));
    return JSON.stringify({ objects, tables });
}

type StoreLayout = { base: string; optionalIndexes: ReadonlyMap<string, { sql: string; columns: string }> };
let expectedLayout: StoreLayout | null = null;

/** The layout a store of this version creates, read once from an in-memory database. */
function storeLayout(): StoreLayout {
    if (expectedLayout === null) {
        const reference = new DatabaseSync(":memory:");
        try {
            reference.exec(HISTORY_TABLES_SQL);
            const base = layoutOf(reference, new Map());
            reference.exec(HISTORY_RETENTION_INDEXES_SQL);
            const optionalIndexes = new Map<string, { sql: string; columns: string }>();
            for (const name of [
                "historyCaptures_retention_ordinary",
                "historyCaptures_retention_beforeLoss",
                "historyCaptures_retention_pinned",
            ]) {
                const { sql } = reference
                    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?")
                    .get(name) as {
                    sql: string;
                };
                const columns = JSON.stringify(reference.prepare(`PRAGMA main.index_xinfo("${name}")`).all());
                optionalIndexes.set(name, { sql, columns });
            }
            expectedLayout = { base, optionalIndexes };
        } finally {
            reference.close();
        }
    }
    return expectedLayout;
}

/** The file's header and layout; anything SQLite cannot read is not a history file. */
function checkFile(source: DatabaseSync): void {
    try {
        const { encoding } = source.prepare("PRAGMA encoding").get() as { encoding: string };
        if (encoding !== "UTF-8") {
            throw new ChatHistoryFileRefusal("The chat history file is not UTF-8");
        }
        const { user_version: version } = source.prepare("PRAGMA user_version").get() as { user_version: number };
        if (version !== SCHEMA_VERSION) {
            throw new ChatHistoryFileRefusal(`Unsupported chat history version ${version}`);
        }
        const expected = storeLayout();
        if (layoutOf(source, expected.optionalIndexes) !== expected.base) {
            throw new ChatHistoryFileRefusal("The chat history file's tables are not this server's");
        }
        // The integrity scan can evaluate index expressions from the file.
        const integrity = source.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
        if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
            throw new ChatHistoryFileRefusal("The chat history file is damaged");
        }
    } catch (error) {
        if (error instanceof ChatHistoryFileRefusal) {
            throw error;
        }
        throw new ChatHistoryFileRefusal(NOT_A_HISTORY_FILE);
    }
}

/** A message page's message ids and user turns, every message checked as a stored one. */
type MessagePage = { ids: string[]; userTurns: number };

function checkMessagePage(text: string): MessagePage {
    const messages = parseContent(text);
    if (!Array.isArray(messages)) {
        throw new ChatHistoryFileRefusal("not an array");
    }
    const page: MessagePage = { ids: [], userTurns: 0 };
    for (const input of messages) {
        // The stored message check: the original element first, as a checkpoint's message page is checked.
        const message = normalizeMessage(serialize(input).stored);
        page.ids.push(message.chatId as string);
        if (message.role === "user") {
            page.userTurns += 1;
        }
    }
    return page;
}

function checkManifest(text: string) {
    const manifest = parseHistoryMemoryManifest(parseContent(text));
    if (!manifest) {
        throw new ChatHistoryFileRefusal("must list chunk hashes by captured record kind");
    }
    return manifest;
}

/** What the rules across a capture's chunks of one kind need of a checked chunk. */
type MemoryChunk = { ids: string[]; scenes: number; records: number };

function checkMemoryChunk(kind: (typeof CAPTURED_MEMORY_KINDS)[number], text: string): MemoryChunk {
    const rows = parseContent(text);
    if (!Array.isArray(rows) || !rows.every((row) => typeof row === "string")) {
        throw new ChatHistoryFileRefusal("must be an array of strings");
    }
    const chunk: MemoryChunk = { ids: [], scenes: 0, records: rows.length };
    const claims = {
        id: (id: string) => void chunk.ids.push(id),
        scene: () => void (chunk.scenes += 1),
    };
    rows.forEach((row: string, index) => {
        // A chunk names no revision to bound `createdRevision` by, as a checkpoint's chunk does not.
        checkMemoryRow(`row ${index + 1}`, kind, row, claims, Number.MAX_SAFE_INTEGER);
    });
    return chunk;
}

/** The checkpoint preview's shape, exactly: the last `messages` messages and three counts. */
function isPreview(value: unknown, messages: number): boolean {
    return (
        isPlainObject(value) &&
        Object.keys(value).length === 4 &&
        Array.isArray(value.messages) &&
        value.messages.length === messages &&
        value.messages.every(
            (message) =>
                isPlainObject(message) &&
                Object.keys(message).length === 2 &&
                (message.role === "user" || message.role === "char") &&
                typeof message.text === "string",
        ) &&
        isCount(value.summaries) &&
        isCount(value.loreEntries) &&
        isCount(value.variables)
    );
}

/**
 * Walks the history file `file` (see the module header) and answers what the install checks it against.
 * Throws `ChatHistoryFileRefusal` for a file the import refuses.
 */
export function validateChatHistoryFile(file: string): ChatHistoryFileReport {
    let source: DatabaseSync;
    try {
        source = new DatabaseSync(new URL(`${pathToFileURL(file).href}?mode=ro&immutable=1`), { readOnly: true });
    } catch {
        throw new ChatHistoryFileRefusal(NOT_A_HISTORY_FILE);
    }
    let counts: Omit<ChatHistoryFileReport, "size" | "mtimeMs" | "ino">;
    try {
        checkFile(source);
        counts = walk(source);
    } finally {
        source.close();
    }
    const stat = statSync(file);
    return { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, ...counts };
}

function walk(source: DatabaseSync): Omit<ChatHistoryFileReport, "size" | "mtimeMs" | "ino"> {
    const pageHashes = new Set<string>();
    let countedBytes = 0;
    for (const [row, number] of rowsOf(source, "SELECT hash, bytes, text FROM historyPages", "historyPages")) {
        const where = `historyPages row ${number}`;
        if (typeof row.hash !== "string" || typeof row.text !== "string" || !isCount(row.bytes)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid hash, bytes, or text`);
        }
        if (pageHashes.has(row.hash)) {
            throw new ChatHistoryFileRefusal(`${where}: duplicate hash`);
        }
        if (contentPageHash(row.text) !== row.hash) {
            throw new ChatHistoryFileRefusal(`${where}: the hash does not match the text`);
        }
        if (Buffer.byteLength(row.text, "utf8") !== row.bytes) {
            throw new ChatHistoryFileRefusal(`${where}: bytes is not the text's UTF-8 length`);
        }
        pageHashes.add(row.hash);
        countedBytes += row.bytes;
    }

    const lineageSeqs = new Set<number>();
    const lineageChats = new Set<string>();
    for (const [row, number] of rowsOf(
        source,
        "SELECT seq, characterId, chatId, chatName, characterName, orphanedAt FROM historyChats ORDER BY seq",
        "historyChats",
    )) {
        const where = `historyChats row ${number}`;
        if (!isPositive(row.seq) || lineageSeqs.has(row.seq)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid seq`);
        }
        if (!isValidResourceId(row.characterId) || !isValidResourceId(row.chatId)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid character or chat id`);
        }
        const chat = JSON.stringify([row.characterId, row.chatId]);
        if (lineageChats.has(chat)) {
            throw new ChatHistoryFileRefusal(`${where}: a second lineage of the chat`);
        }
        if (typeof row.chatName !== "string" || typeof row.characterName !== "string") {
            throw new ChatHistoryFileRefusal(`${where}: names must be strings`);
        }
        if (row.orphanedAt !== null && !isSafeInteger(row.orphanedAt)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid orphanedAt`);
        }
        lineageSeqs.add(row.seq);
        lineageChats.add(chat);
    }

    const pageText = source.prepare("SELECT text FROM historyPages WHERE hash = ?");
    const readPage = (hash: string): string => {
        const page = pageText.get(hash) as { text: unknown } | undefined;
        if (typeof page?.text !== "string") {
            throw new ChatHistoryFileRefusal(`historyPages: cannot read page ${hash}`);
        }
        return page.text;
    };
    const refs = refsByCapture(source);
    const captureIds = new Set<string>();
    const messagePages = new Map<string, MessagePage>();
    const fieldPages = new Set<string>();
    const manifests = new Map<string, ReturnType<typeof checkManifest>>();
    const memoryChunks = new Map<string, MemoryChunk>();
    let captures = 0;
    let pinnedCaptures = 0;
    let previousSeq = 0;
    for (const [row, number] of rowsOf(source, "SELECT * FROM historyCaptures ORDER BY seq", "historyCaptures")) {
        const where = `historyCaptures row ${number}`;
        if (!isPositive(row.seq) || row.seq <= previousSeq) {
            throw new ChatHistoryFileRefusal(`${where}: invalid seq`);
        }
        previousSeq = row.seq;
        if (
            typeof row.id !== "string" ||
            row.id.length < 1 ||
            row.id.length > MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH ||
            captureIds.has(row.id)
        ) {
            throw new ChatHistoryFileRefusal(`${where}: invalid or duplicate id`);
        }
        captureIds.add(row.id);
        if (!isSafeInteger(row.lineageSeq) || !lineageSeqs.has(row.lineageSeq)) {
            throw new ChatHistoryFileRefusal(`${where}: no such lineage`);
        }
        if (!isSafeInteger(row.createdAt)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid createdAt`);
        }
        if (!(CHAT_HISTORY_REASONS as readonly unknown[]).includes(row.reason)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid reason`);
        }
        if ((row.pinned !== 0 && row.pinned !== 1) || (row.memoryRows !== 0 && row.memoryRows !== 1)) {
            throw new ChatHistoryFileRefusal(`${where}: pinned and memoryRows must be 0 or 1`);
        }
        if (row.pinned === 1) {
            pinnedCaptures += 1;
            if (pinnedCaptures > MAX_PINNED_CHAT_HISTORY_CAPTURES) {
                throw new ChatHistoryFileRefusal(
                    `The history file exceeds the ${MAX_PINNED_CHAT_HISTORY_CAPTURES}-pin limit`,
                );
            }
        }
        if (!isCount(row.messageCount) || !isCount(row.userTurns)) {
            throw new ChatHistoryFileRefusal(`${where}: invalid messageCount or userTurns`);
        }
        if (
            typeof row.preview !== "string" ||
            typeof row.pages !== "string" ||
            typeof row.fields !== "string" ||
            typeof row.memory !== "string" ||
            typeof row.contentHash !== "string"
        ) {
            throw new ChatHistoryFileRefusal(`${where}: preview, pages, fields, memory, and contentHash must be text`);
        }
        if (!isPreview(parse(row.preview, `${where} preview`), Math.min(2, row.messageCount))) {
            throw new ChatHistoryFileRefusal(`${where}: invalid preview`);
        }
        const pages = parse(row.pages, `${where} pages`);
        if (!Array.isArray(pages) || !pages.every((hash) => typeof hash === "string")) {
            throw new ChatHistoryFileRefusal(`${where}: pages must be an array of hashes`);
        }
        const fields = parse(row.fields, `${where} fields`);
        if (!isPlainObject(fields) || !Object.values(fields).every((hash) => typeof hash === "string")) {
            throw new ChatHistoryFileRefusal(`${where}: fields must map field names to hashes`);
        }
        // The messages are the capture's pages: one whose fields name them is refused as corrupt when opened.
        if (Object.hasOwn(fields, "message")) {
            throw new ChatHistoryFileRefusal(`${where}: fields must not name message`);
        }
        const fieldEntries = Object.entries(fields) as [string, string][];
        const memory = row.memory;
        const named = new Set<string>([...(pages as string[]), ...fieldEntries.map(([, hash]) => hash), memory]);
        for (const hash of named) {
            if (!pageHashes.has(hash)) {
                throw new ChatHistoryFileRefusal(`${where}: no such page ${hash}`);
            }
        }
        if (
            captureContentHash({
                pages: pages as string[],
                fields: fieldEntries,
                memory,
                memoryRows: row.memoryRows === 1,
            }) !== row.contentHash
        ) {
            throw new ChatHistoryFileRefusal(`${where}: contentHash is not its content's`);
        }

        const messageIds = new Set<string>();
        let messageCount = 0;
        let userTurns = 0;
        for (const hash of pages as string[]) {
            let page = messagePages.get(hash);
            if (!page) {
                const text = readPage(hash);
                page = checked(`${where} message page ${hash}`, () => checkMessagePage(text));
                messagePages.set(hash, page);
            }
            for (const id of page.ids) {
                if (messageIds.has(id)) {
                    throw new ChatHistoryFileRefusal(`${where}: message id ${id} repeats across its pages`);
                }
                messageIds.add(id);
            }
            messageCount += page.ids.length;
            userTurns += page.userTurns;
        }
        if (messageCount !== row.messageCount || userTurns !== row.userTurns) {
            throw new ChatHistoryFileRefusal(`${where}: messageCount or userTurns is not its pages'`);
        }

        for (const [field, hash] of fieldEntries) {
            if (!fieldPages.has(hash)) {
                const text = readPage(hash);
                parse(text, `${where} field ${JSON.stringify(field)}`);
                fieldPages.add(hash);
            }
        }

        let manifest = manifests.get(memory);
        if (!manifest) {
            const text = readPage(memory);
            manifest = checked(`${where} memory manifest`, () => checkManifest(text));
            manifests.set(memory, manifest);
        }
        let records = 0;
        for (const kind of CAPTURED_MEMORY_KINDS) {
            const claims = memoryRowClaims();
            for (const hash of manifest[kind]) {
                if (!pageHashes.has(hash)) {
                    throw new ChatHistoryFileRefusal(`${where}: no such memory chunk ${hash}`);
                }
                named.add(hash);
                const use = `${kind}\u0000${hash}`;
                let chunk = memoryChunks.get(use);
                if (!chunk) {
                    const text = readPage(hash);
                    chunk = checked(`${where} memory ${kind} chunk ${hash}`, () => checkMemoryChunk(kind, text));
                    memoryChunks.set(use, chunk);
                }
                const { ids, scenes } = chunk;
                checked(`${where} memory ${kind}`, () => {
                    ids.forEach((id) => claims.id(id));
                    for (let scene = 0; scene < scenes; scene += 1) {
                        claims.scene();
                    }
                });
                records += chunk.records;
            }
        }
        if (records > 0 && row.memoryRows !== 1) {
            throw new ChatHistoryFileRefusal(`${where}: holds memory records with memoryRows 0`);
        }

        const held = refs.take(row.seq);
        if (held.size !== named.size || ![...held].every((hash) => named.has(hash))) {
            throw new ChatHistoryFileRefusal(`${where}: its historyPageRefs are not the pages it names`);
        }
        captures += 1;
    }
    const refCount = refs.end();

    // Every ref named a page its capture names, so the pages refs name are pages of the file: as many
    // distinct ones as the file has pages means every page is named.
    let referenced: number;
    try {
        referenced = (
            source.prepare("SELECT COUNT(DISTINCT hash) AS count FROM historyPageRefs").get() as {
                count: number;
            }
        ).count;
    } catch {
        throw new ChatHistoryFileRefusal("historyPageRefs: cannot read its rows");
    }
    if (referenced !== pageHashes.size) {
        throw new ChatHistoryFileRefusal("historyPages: a page no capture names");
    }
    return {
        lineages: lineageSeqs.size,
        captures,
        pages: pageHashes.size,
        refs: refCount,
        countedBytes,
    };
}

/**
 * Every `historyPageRefs` row in `(captureSeq, hash)` order, read beside the captures in seq order:
 * `take(seq)` answers the hashes of capture `seq`'s refs and refuses a ref of an earlier seq (a capture
 * that does not exist); `end()` refuses any ref left, and answers how many were read.
 */
function refsByCapture(source: DatabaseSync): { take(seq: number): Set<string>; end(): number } {
    const rows = rowsOf(
        source,
        "SELECT captureSeq, hash FROM historyPageRefs ORDER BY captureSeq, hash",
        "historyPageRefs",
    );
    let pending: [Row, number] | null = null;
    let read = 0;
    const next = (): [Row, number] | null => {
        if (pending === null) {
            const step = rows.next();
            if (step.done) {
                return null;
            }
            const [row, number] = step.value;
            if (!isSafeInteger(row.captureSeq) || typeof row.hash !== "string") {
                throw new ChatHistoryFileRefusal(`historyPageRefs row ${number}: invalid captureSeq or hash`);
            }
            pending = step.value;
            read += 1;
        }
        return pending;
    };
    return {
        take(seq) {
            const hashes = new Set<string>();
            for (let ref = next(); ref !== null; ref = next()) {
                const [row, number] = ref;
                const captureSeq = row.captureSeq as number;
                if (captureSeq > seq) {
                    break;
                }
                if (captureSeq < seq) {
                    throw new ChatHistoryFileRefusal(`historyPageRefs row ${number}: no such capture`);
                }
                if (hashes.has(row.hash as string)) {
                    throw new ChatHistoryFileRefusal(`historyPageRefs row ${number}: duplicate capture and hash`);
                }
                hashes.add(row.hash as string);
                pending = null;
            }
            return hashes;
        },
        end() {
            const ref = next();
            if (ref !== null) {
                throw new ChatHistoryFileRefusal(`historyPageRefs row ${ref[1]}: no such capture`);
            }
            rows.return(undefined);
            return read;
        },
    };
}
