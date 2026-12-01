import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import type { MemoryEvent, MemoryPage, MemoryRun, MemoryThread } from "../../../shared/structuredMemory.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import type { MemoryChanges } from "../data/memoryStore.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import type { createGenerationLock } from "../jobs/generationLock.ts";

export const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
export const characters = kinds.get("characters")!;
export const recordKinds = ["pages", "events", "threads", "runs"] as const;
export const tables = ["memory_state", "memory_pages", "memory_events", "memory_threads", "memory_runs"];

export function createMemoryStoreHarness() {
    const stores: ResourceStore[] = [];
    const readers: DatabaseSync[] = [];
    const dirs: string[] = [];

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    });
    afterEach(() => {
        vi.restoreAllMocks();
        for (const reader of readers.splice(0)) reader.close();
        for (const store of stores.splice(0)) store.close();
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
        vi.useRealTimers();
    });

    function fileStore(guard?: ReturnType<typeof createGenerationLock>) {
        const dir = mkdtempSync(path.join(os.tmpdir(), "risu-memory-store-"));
        dirs.push(dir);
        const file = path.join(dir, "resources.sqlite");
        const feed = createChangeFeed();
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        const store = createResourceStore({ file, kinds, feed, guard });
        stores.push(store);
        const db = new DatabaseSync(file, { readOnly: true });
        readers.push(db);
        return { store, db, file, dir, events };
    }

    return { fileStore, readers, stores };
}

export const chat: Chat = {
    name: "K",
    note: "Keep this note",
    localLore: [],
    message: [{ chatId: "m", role: "user", data: "The gate opens." }],
};
export const group = (baseRevision: string | null, ops: ChatOp[], characterId = "c", chatId = "k") => ({
    characterId,
    chatId,
    baseRevision,
    ops,
});
export function seed(store: ResourceStore, characterId = "c") {
    return store.applyChanges({
        ops: [{ kind: characters, id: characterId, baseRevision: null, data: { chaId: characterId } }],
        chats: [group(null, [{ op: "create", chat }], characterId)],
    });
}

export function records(ids: string[], body = "문이 열린다 😀") {
    return {
        pages: ids.map((id): MemoryPage => ({
            id,
            type: "location",
            title: `Gate ${id}`,
            aliases: [],
            contextMode: "auto",
            sections: [{ heading: "Gate", body, provenance: [], sources: [], locked: false, updatedAt: 123 }],
            links: [],
            retrieval: { keywords: ["gate"] },
            history: [],
        })),
        events: ids.map((id): MemoryEvent => ({
            id,
            title: `Opening ${id}`,
            summary: body,
            status: "active",
            participants: [],
            storyTime: { text: "Morning" },
            keyLines: [],
            stateChanges: [],
            knowledge: [],
            relationshipShifts: [],
            openThreads: { add: [], close: [], transitions: [] },
            sources: [],
            writerRun: id,
            // Input may carry this field, but only the store decides its stored value.
            createdRevision: 999,
        })),
        threads: ids.map((id): MemoryThread => ({ id, title: body, who: [], state: "open" })),
        runs: ids.map((id): MemoryRun => ({
            id,
            window: [],
            model: "writer",
            inputTokens: 10,
            outputTokens: 20,
            durationMs: 30,
            result: "recorded",
            input: body,
        })),
    };
}

export const contents = (store: ResourceStore, characterId = "c", chatId = "k") =>
    store.memory.readContents(characterId, chatId)!;
export const write = (
    store: ResourceStore,
    baseRevision: string,
    changes: MemoryChanges,
    characterId = "c",
    chatId = "k",
) => store.memory.write(characterId, chatId, { epoch: store.epoch(), baseRevision }, changes);

export function chatSeq(db: DatabaseSync, characterId = "c", chatId = "k") {
    return (
        db.prepare("SELECT seq FROM chats WHERE characterId = ? AND id = ?").get(characterId, chatId) as { seq: number }
    ).seq;
}
export function token(store: ResourceStore, db: DatabaseSync, revision: number, characterId = "c", chatId = "k") {
    return `${store.epoch()}:${chatSeq(db, characterId, chatId)}:${revision}`;
}
export function memoryRows(db: DatabaseSync) {
    return Object.fromEntries(
        tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
    );
}

export function editFile(file: string, sql: string) {
    const db = new DatabaseSync(file);
    try {
        db.exec(sql);
    } finally {
        db.close();
    }
}

export function auxiliaryRun(id: string, fields: Partial<MemoryRun> = {}): MemoryRun {
    const { input, ...run } = records([id]).runs[0];
    return { ...run, kind: "chapter", ...fields };
}
