import { readdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { BackupArchiveManifest } from "../../../shared/resources.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { memoryRecords } from "./memoryFixtures.ts";
import {
    buildArchive,
    createResourceTestClient,
    hex,
    type ResourceTestClient,
    type TestServerOptions,
} from "./testSupport.ts";

export function createBackupHarness() {
    const servers: ResourceTestClient[] = [];

    beforeAll(() => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });
    afterEach(async () => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        await Promise.all(servers.splice(0).map((s) => s.close()));
    });

    async function defaultServer(options: Omit<TestServerOptions, "password"> = {}) {
        const s = await createResourceTestClient(options);
        servers.push(s);
        return s;
    }

    return { defaultServer };
}

export type Snapshot = { id: string; createdAt: string; size: number };

export const character = (id: string, extra: Record<string, unknown> = {}) => ({ chaId: id, ...extra });
/** A character as the server stores it: the shared defaults filled in (the `characters` normalizer). */
export const stored = (id: string, extra: Record<string, unknown> = {}) => normalizeCharacter(character(id, extra));
export const backupsDir = (s: ResourceTestClient) => path.join(s.savePath, "backups");
export const tmpDir = (s: ResourceTestClient) => path.join(s.savePath, ".tmp");
/** File names under `save/assets`, or none when the folder was never created. */
export const assetFiles = (s: ResourceTestClient) => {
    try {
        return readdirSync(path.join(s.savePath, "assets"));
    } catch {
        return [];
    }
};
export const listBackups = async (s: ResourceTestClient) =>
    ((await (await s.request("/api/backups")).json()) as { items: Snapshot[] }).items;
export const restore = (s: ResourceTestClient, id: string, epoch?: string | null) =>
    s.request(`/api/backups/${id}/restore`, { method: "POST" }, epoch);
export const writeAsset = (s: ResourceTestClient, key: string, body: string) =>
    s.request("/api/write", { method: "POST", headers: { "file-path": hex(key) }, body });
export const readAsset = async (s: ResourceTestClient, key: string) =>
    (await s.request("/api/read", { headers: { "file-path": hex(key) } })).text();
export const exportArchive = async (s: ResourceTestClient, body: unknown = {}) => {
    const res = await s.json("/api/backups/export", body);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    return new Uint8Array(await res.arrayBuffer());
};
export const importArchive = (
    s: ResourceTestClient,
    bytes: Uint8Array | ReadableStream<Uint8Array>,
    epoch?: string | null,
) =>
    s.request(
        "/api/backups/import",
        {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: bytes,
            duplex: "half",
        } as RequestInit,
        epoch,
    );
/** Leave one unfinished rebuild in the live database before taking a snapshot or archive. */
export function seedStagedRebuild(s: ResourceTestClient) {
    const file = path.join(s.savePath, "data", "resources.sqlite");
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const store = createResourceStore({ file, kinds });
    try {
        store.put(kinds.get("characters")!, "c", character("c"), null);
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { message: [{ chatId: "m", role: "user", data: "Hello" }] } }],
                },
            ],
        });
        store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
        const staged = store.memory.rebuild.staged;
        staged.write(
            "c",
            "k",
            { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision },
            memoryRecords(["staged"]),
        );
        expect(store.memory.rebuild.status("c", "k")).not.toBeNull();
        expect(staged.readContents("c", "k")!.pages).toHaveLength(1);
    } finally {
        store.close();
    }
    return file;
}

/** Check the installed database without opening a store that might repair it. */
export function expectNoStagedRebuild(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        for (const table of [
            "memory_rebuilds",
            "memory_staged_pages",
            "memory_staged_events",
            "memory_staged_threads",
            "memory_staged_runs",
            "memory_staged_event_sources",
        ]) {
            expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(), table).toEqual({ count: 0 });
        }
    } finally {
        db.close();
    }
}

/** The live database as a snapshot file's bytes. */
export async function databaseBytes(s: ResourceTestClient): Promise<Buffer> {
    const snapshot = await s.context.snapshots.snapshotNow();
    return readFileSync(path.join(backupsDir(s), `${snapshot.id}.sqlite`));
}
export const manifestOf = (assets: string[], extra: Partial<BackupArchiveManifest> = {}) =>
    JSON.stringify({
        version: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        partial: false,
        assets,
        missing: [],
        ...extra,
    });
/** A well-formed archive: manifest, database, then the assets. */
export function archiveOf(
    database: Uint8Array,
    assets: Record<string, string> = {},
    manifest = manifestOf(Object.keys(assets)),
) {
    return buildArchive([
        ["manifest.json", manifest],
        ["resources.sqlite", database],
        ...Object.entries(assets).map(([key, data]): [string, string] => [key, data]),
    ]);
}

/**
 * The kinds the store materializes: their `main` rows exist in every store from the start,
 * so the row checks below look only at the rows the tests wrote.
 */
const materialized = new Set(DEFAULT_RESOURCE_KINDS.filter((k) => k.materialize).map((k) => k.name));
export const writtenRows = <T extends { kind: string }>(rows: readonly T[]) =>
    rows.filter((r) => !materialized.has(r.kind));

/** Observe real file reads, including those made by a FileHandle's read stream during hashing. */
export function observeFileReads(matches: (file: string) => boolean, onRead: (bytes: number) => void | Promise<void>) {
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
        const handle = await open(...args);
        if (matches(String(args[0]))) {
            const read = handle.read.bind(handle);
            handle.read = (async (...readArgs: unknown[]) => {
                const result = await Reflect.apply(read, handle, readArgs);
                if (result.bytesRead) await onRead(result.bytesRead);
                return result;
            }) as typeof handle.read;
        }
        return handle;
    });
}

/** Pass the test signal for holds that would otherwise block server teardown on timeout. */
export function defer(signal?: AbortSignal) {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    signal?.addEventListener("abort", () => resolve(), { once: true });
    return { promise, resolve };
}

/** Run the checks with mutations closed. A timed-out request must still let the server drain. */
export async function duringMaintenance<T>(s: ResourceTestClient, signal: AbortSignal, check: () => Promise<T>) {
    const inside = defer();
    const release = defer(signal);
    const maintenance = s.context.snapshots.withMaintenance(async () => {
        inside.resolve();
        await release.promise;
    });
    try {
        await inside.promise;
        return await check();
    } finally {
        release.resolve();
        await maintenance;
    }
}
