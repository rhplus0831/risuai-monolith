// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { contentPageHash } from "../data/contentPages.ts";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type {
    ChatHistoryCapturePage,
    ChatHistoryDeleteAnswer,
    ChatHistoryDeleteScope,
    ChatHistoryLineagePage,
    ChatHistoryPinAnswer,
    ChatHistoryRanAnswer,
    ChatHistoryRestoreAnswer,
    ChatHistoryStatusAnswer,
} from "../../../shared/chatHistory.ts";
import {
    RESOURCE_EPOCH_HEADER,
    type ResourceBatchResult,
    type ResourceReadRefsResult,
} from "../../../shared/resources.ts";
import { InsufficientStorageError } from "../http/diskSpace.ts";
import * as captureStore from "../data/chatHistoryCapture.ts";
import * as fileWorker from "../data/chatHistoryFile/runner.ts";
import { createChatHistoryStore } from "../data/chatHistoryStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { parseRestoredRecords } from "../prompt/memory/structured/restore.ts";
import { historyFact, takeCapture, type ChatHistoryEnvelope } from "./chatHistoryFixtures.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { pacedBody } from "./fileImportHarness.ts";
import {
    TEST_INDEX_HTML,
    createResourceTestClient,
    json,
    type ResourceTestClient,
    setCharacterVersions,
} from "./testSupport.ts";
import { diskWithFree, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
import { MEMORY_RECORD_TABLES, messageSourceHash } from "../data/memoryStore.ts";
import {
    memoryAnchorState,
    type MemoryPage,
    type MemoryEvent,
    type MemoryFact,
    type MemoryThread,
} from "../../../shared/structuredMemory.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { selectCandidateChange } from "../../../shared/rerollCandidates.ts";

// The chat import's validator lives in the client's chat store, which the server's type check cannot
// compile (runes and Svelte modules), so it is loaded by a specifier the type check does not follow.
// The validator is pure; its module's tab state and I/O are mocked at import time in Node.
const CHAT_STORE_MODULE = "src/ts/storage/chatStore.svelte.ts";
const ALERT_MOCK_MODULE = "src/ts/tests/alertMock";
vi.mock("src/ts/storage/selection.svelte", () => ({ onCharacterSelectionChanged: () => {} }));
vi.mock("src/ts/storage/settingsViews.svelte", () => ({ setOpenChatBindingSource: () => {} }));
vi.mock("src/ts/storage/records.svelte", () => ({ setCharacterChatView: () => {} }));
vi.mock("src/ts/storage/resourceClient", () => ({}));
vi.mock("src/ts/alert", async () => (await import(/* @vite-ignore */ ALERT_MOCK_MODULE)).createAlertMock());

async function validateChatInput(chat: unknown): Promise<void> {
    const module = (await import(/* @vite-ignore */ CHAT_STORE_MODULE)) as {
        validateChatInput: (chat: unknown) => void;
    };
    module.validateChatInput(chat);
}

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const now = Date.UTC(2026, 0, 1);
const later = now + 60_000;
const history = (path: string) => `/api/chat-history/${path}`;
const active = { characterId: "guide", chatId: "harbor" };
const trashed = { characterId: "guide", chatId: "bridge" };
const chatGone = { characterId: "guide", chatId: "tunnel" };
const characterGone = { characterId: "traveler", chatId: "road" };
const firstMessage = { chatId: "arrival", role: "user", data: "At the harbor." } as const;
const reply = { chatId: "reply", role: "char", data: "Meet at the gate." } as const;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function start(options: Parameters<typeof createResourceTestClient>[0] = {}) {
    const client = await createResourceTestClient({
        ...options,
        chatHistoryPass: {
            freeSpace: async () => {},
            databaseBytes: async () => 4096,
            yieldTurn: async () => {},
            log: () => {},
            ...options.chatHistoryPass,
        },
    });
    onTestFinished(() => client.close());
    return client;
}

async function answer<T>(response: Response, status = 200): Promise<T> {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body as T;
}

function expectHistoryHeaders(response: Response, route: string) {
    expect(response.headers.get("cache-control"), route).toBe("no-store");
    expect(response.headers.has(RESOURCE_EPOCH_HEADER), route).toBe(false);
}

function newChat(ref: typeof active, name: string) {
    return { ...ref, baseRevision: null, ops: [{ op: "create", chat: { name, message: [firstMessage] } }] };
}

async function writeChats(client: ResourceTestClient, chats: ReturnType<typeof newChat>[]) {
    const { chats: written } = await answer<ResourceBatchResult>(await client.json("/api/resources/batch", { chats }));
    return written!;
}

async function seed(client: ResourceTestClient) {
    await client.create("characters", active.characterId, { chaId: active.characterId, name: "Guide" });
    const [chat] = await writeChats(client, [newChat(active, "Harbor")]);
    return chat.revision!;
}

it.each(["valid", "unlisted", "missing record"])(
    "restores a captured character pin only when valid: %s",
    async (state) => {
        const client = await start();
        const revision = await seed(client);
        const versionId = "captured-v1";
        const snapshot = {
            id: versionId,
            characterId: active.characterId,
            label: "v1",
            createdAt: 1,
            card: { name: "Old guide", firstMessage: "Old greeting" },
        };
        const versionRevision = await client.create("characterVersions", versionId, snapshot);
        setCharacterVersions(client.savePath, active.characterId, [
            { id: versionId, label: "v1", characterVersion: "1", createdAt: 1 },
        ]);
        await answer(
            await client.json("/api/resources/batch", {
                chats: [
                    {
                        ...active,
                        baseRevision: revision,
                        ops: [{ op: "meta", set: { characterVersionId: versionId } }],
                    },
                ],
            }),
        );
        await answer(await run(client));
        const [capture] = (await captures(client)).captures;
        if (state === "unlisted") {
            setCharacterVersions(client.savePath, active.characterId, []);
        } else if (state === "missing record") {
            await answer(await client.remove("characterVersions", versionId, `?baseRevision=${versionRevision}`));
        }
        const restored = await answer<ChatHistoryRestoreAnswer>(
            await client.json(history("restore"), { id: capture.id }, {}, null),
        );
        expect(restored.characterId).toBe(active.characterId);
        const chat = await restoredChat(client, restored.chatId);
        if (state === "valid") expect(chat.characterVersionId).toBe(versionId);
        else expect(chat).not.toHaveProperty("characterVersionId");
    },
);

async function appendReply(client: ResourceTestClient, baseRevision: string) {
    await answer(
        await client.json("/api/resources/batch", {
            chats: [{ ...active, baseRevision, ops: [{ op: "append", messages: [reply], anchor: { end: true } }] }],
        }),
    );
}

const run = (client: ResourceTestClient) => client.json(history("run"), {}, {}, null);
const status = async (client: ResourceTestClient) =>
    answer<ChatHistoryStatusAnswer>(await client.request(history("status"), {}, null));
const lineages = async (client: ResourceTestClient, query: Record<string, string> = {}) =>
    answer<ChatHistoryLineagePage>(await client.request(history(`chats?${new URLSearchParams(query)}`), {}, null));
const chatIds = (page: ChatHistoryLineagePage) => page.lineages.map(({ chatId }) => chatId).sort();
const captures = async (client: ResourceTestClient, ref = active, query: Record<string, string> = {}) =>
    answer<ChatHistoryCapturePage>(
        await client.request(history(`captures?${new URLSearchParams({ ...ref, ...query })}`), {}, null),
    );

function routeRequests(id: string): [string, RequestInit?][] {
    return [
        ["status"],
        ["chats"],
        [`captures?${new URLSearchParams(active)}`],
        ["download", json({ id })],
        ["restore", json({ id })],
        ["pin", json({ id, pinned: true })],
        ["delete", json({ scope: "captures", ids: [id] })],
        ["run", json({})],
    ];
}

async function seedLineageStates(client: ResourceTestClient) {
    const activeRevision = await seed(client);
    const travelerRevision = await client.create("characters", characterGone.characterId, {
        chaId: characterGone.characterId,
        name: "Traveler",
    });
    const [bridge, tunnel] = await writeChats(client, [
        newChat(trashed, "Bridge"),
        newChat(chatGone, "Tunnel"),
        newChat(characterGone, "Road"),
    ]);
    await answer(await run(client));
    await answer(await client.chatTrash("trash", { ...trashed, revision: bridge.revision }));
    await client.deleteChat(chatGone.characterId, chatGone.chatId, tunnel.revision!);
    await answer(await client.remove("characters", characterGone.characterId, `?baseRevision=${travelerRevision}`));
    return activeRevision;
}

it("requires a JWT and serves no-store responses without an epoch header on every route", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const {
        captures: [capture],
    } = await captures(client);
    for (const [route, init] of routeRequests(capture.id)) {
        const refused = await client.app.request(history(route), init);
        await answer(refused, 400);
        expectHistoryHeaders(refused, route);

        const allowed = await client.request(history(route), init, null);
        await answer(allowed);
        expectHistoryHeaders(allowed, route);
    }
});

it("shares the authenticated request budget on every history route", async () => {
    const client = await start({ routeLimits: { requestsPerMinute: 1 } });
    // The client's initial resource read used the one request in this window.
    expect(client.epoch).toBeTruthy();
    for (const [route, init] of routeRequests("capture")) {
        const response = await client.request(history(route), init, null);
        expect(response.status, route).toBe(429);
        expectHistoryHeaders(response, route);
    }
});

it("reports the setting, pass result, counts, and storage when captures succeed and when free space is short", async () => {
    let hasSpace = true;
    const client = await start({
        chatHistoryPass: {
            freeSpace: async (estimate) => {
                if (!hasSpace) throw new InsufficientStorageError(estimate, 0);
            },
        },
    });
    const initial = await status(client);
    expect(initial).toMatchObject({
        available: true,
        enabled: true,
        lastPass: null,
        captures: 0,
        lineages: 0,
        countedBytes: 0,
        overCap: false,
    });
    const revision = await seed(client);
    const firstPass = { at: now, captured: 1, skipped: 0, shortage: false, hookErrors: 0 };
    const completed = await answer<ChatHistoryRanAnswer>(await run(client));
    expect(completed).toMatchObject({ outcome: "ran", result: firstPass });

    const file = join(client.savePath, "data", "chat-history.sqlite");
    const wal = `${file}-wal`;
    const captured = await status(client);
    expect(captured).toMatchObject({
        available: true,
        enabled: true,
        lastPass: firstPass,
        captures: 1,
        lineages: 1,
        fileBytes: statSync(file).size + (existsSync(wal) ? statSync(wal).size : 0),
        overCap: false,
    });
    if (!captured.available) throw new Error("Expected available history");
    expect(captured.countedBytes).toBeGreaterThan(0);

    vi.setSystemTime(later);
    await appendReply(client, revision);
    hasSpace = false;
    await answer(await run(client));
    expect(await status(client)).toMatchObject({
        lastPass: { at: later, captured: 0, skipped: 1, shortage: true, hookErrors: 0 },
        captures: 1,
        lineages: 1,
        countedBytes: captured.countedBytes,
    });

    const ui = await answer<{ revision: string; data: object }>(await client.get("ui", "main"));
    await answer(
        await client.put("ui", "main", {
            baseRevision: ui.revision,
            data: { ...ui.data, chatHistoryEnabled: false },
        }),
    );
    expect(await status(client)).toMatchObject({ available: true, enabled: false });
});

it("reports an unavailable history file with its reason", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "risu-chat-history-routes-"));
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }));
    for (const dir of ["dist", "save/server", "save/data"]) mkdirSync(join(rootDir, dir), { recursive: true });
    writeFileSync(join(rootDir, "dist/index.html"), TEST_INDEX_HTML);
    writeFileSync(join(rootDir, "save/server/password"), "pw");
    writeFileSync(join(rootDir, "save/data/chat-history.sqlite"), "This is not SQLite.");

    expect(await status(await start({ rootDir }))).toMatchObject({
        available: false,
        enabled: true,
        reason: expect.stringMatching(/not a database/i),
    });
});

it("pages lineages with their names and current states and applies both filters", async () => {
    const client = await start();
    await seedLineageStates(client);

    const first = await lineages(client, { limit: "2" });
    expect(first.lineages).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const second = await lineages(client, { limit: "2", cursor: String(first.next) });
    expect(second.lineages).toHaveLength(2);
    expect(second.next).toBeNull();
    const expected = [
        { ...active, characterName: "Guide", chatName: "Harbor", state: "active", captureCount: 1, newestAt: now },
        { ...trashed, characterName: "Guide", chatName: "Bridge", state: "trashed", captureCount: 1, newestAt: now },
        { ...chatGone, characterName: "Guide", chatName: "Tunnel", state: "chatGone", captureCount: 1, newestAt: now },
        {
            ...characterGone,
            characterName: "Traveler",
            chatName: "Road",
            state: "characterGone",
            captureCount: 1,
            newestAt: now,
        },
    ];
    expect([...first.lineages, ...second.lineages]).toEqual(
        expect.arrayContaining(expected.map((lineage) => expect.objectContaining(lineage))),
    );
    expect(chatIds(await lineages(client, { characterId: "guide" }))).toEqual(["bridge", "harbor", "tunnel"]);
    expect(chatIds(await lineages(client, { notConnected: "1" }))).toEqual(["road", "tunnel"]);
    expect(chatIds(await lineages(client, { characterId: "guide", notConnected: "1" }))).toEqual(["tunnel"]);
});

it("pages a single lineage's captures newest first with previews from each capture", async () => {
    const client = await start();
    const revision = await seed(client);
    await answer(await run(client));
    vi.setSystemTime(later);
    await appendReply(client, revision);
    await writeChats(client, [newChat(trashed, "Bridge")]);
    await answer(await run(client));

    const response = await client.request(
        history(`captures?${new URLSearchParams({ ...active, limit: "1" })}`),
        {},
        null,
    );
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    const first = await answer<ChatHistoryCapturePage>(response);
    expect(first.next).not.toBeNull();
    expect(first.captures).toMatchObject([
        {
            ...active,
            createdAt: later,
            preview: {
                messages: [
                    { role: "user", text: firstMessage.data },
                    { role: "char", text: reply.data },
                ],
            },
        },
    ]);
    const second = await captures(client, active, { limit: "1", cursor: String(first.next) });
    expect(second.next).toBeNull();
    expect(second.captures).toMatchObject([
        {
            ...active,
            createdAt: now,
            preview: { messages: [{ role: "user", text: firstMessage.data }] },
        },
    ]);
    expect(second.captures[0].id).not.toBe(first.captures[0].id);
});

it("reads a dated capture as an importable chat file with its structured memory records", async () => {
    const client = await start();
    const revision = await seed(client);
    const { pages, events, threads } = memoryRecords([firstMessage.chatId]);
    const memory = { pages, events: events.map((event) => ({ ...event, createdRevision: 1 })), threads };
    expect(await answer(await client.json("/api/memory/structured/guide/harbor/restore", memory))).toMatchObject({
        restored: true,
    });
    await answer(await run(client));
    const {
        captures: [capture],
    } = await captures(client);
    await appendReply(client, revision);

    const read = await answer<ChatHistoryEnvelope>(
        await client.json(history("download"), { id: capture.id }, {}, null),
    );
    expect(read).toMatchObject({
        type: "risuChat",
        ver: 2,
        data: { id: active.chatId, name: "Harbor", message: [firstMessage] },
        folders: [],
    });
    await expect(validateChatInput(read.data)).resolves.toBeUndefined();
    expect(read.structuredMemory).toMatchObject([{ chatId: active.chatId }]);
    expect(parseRestoredRecords(read.structuredMemory![0])).toEqual({ pages, events, facts: [], threads });
});

it("downloads and restores a fact as the only memory record after the original chat is deleted", async () => {
    const client = await start();
    const revision = await seed(client);
    await writeChats(client, [newChat(trashed, "Bridge")]);
    const facts = [historyFact(firstMessage)];
    const memory = { pages: [], events: [], threads: [], facts };
    expect(await answer(await client.json("/api/memory/structured/guide/harbor/restore", memory))).toMatchObject({
        restored: true,
    });
    const { id } = takeCapture(client.context.chatHistory, active.characterId, active.chatId);
    await client.deleteChat(active.characterId, active.chatId, revision);

    const file = await answer<ChatHistoryEnvelope>(await client.json(history("download"), { id }, {}, null));
    expect(file.structuredMemory).toEqual([{ chatId: active.chatId, ...memory }]);
    const restored = await answer<ChatHistoryRestoreAnswer>(await client.json(history("restore"), { id }, {}, null));
    expect(restored.memoryOutcome).toBe("restored");
    expect(restored.chatId).not.toBe(active.chatId);
    const live = await answer(await client.request(`/api/memory/structured/guide/${restored.chatId}/facts`));
    expect(live).toMatchObject({ facts, next: null });
});

it("sets and clears a capture pin and deletes pinned captures in each of the four scopes", async () => {
    const client = await start();
    const revision = await seedLineageStates(client);
    vi.setSystemTime(later);
    await appendReply(client, revision);
    await answer(await run(client));

    const {
        captures: [newest, oldest],
    } = await captures(client);
    const pin = async (id: string, pinned = true) => {
        const result = await answer<ChatHistoryPinAnswer>(await client.json(history("pin"), { id, pinned }, {}, null));
        expect(result.capture).toMatchObject({ id, pinned });
    };
    const remove = async (scope: ChatHistoryDeleteScope, captures: number, lineages: number) => {
        const result = await answer<ChatHistoryDeleteAnswer>(await client.json(history("delete"), scope, {}, null));
        expect(result).toMatchObject({ captures, lineages });
    };
    await pin(oldest.id);
    expect((await captures(client)).captures[1].pinned).toBe(true);
    await pin(oldest.id, false);
    expect((await captures(client)).captures[1].pinned).toBe(false);
    await pin(oldest.id);
    await remove({ scope: "captures", ids: [oldest.id] }, 1, 0);
    expect((await captures(client)).captures).toEqual([newest]);

    for (const ref of [trashed, chatGone, characterGone]) {
        await pin((await captures(client, ref)).captures[0].id);
    }
    await remove({ scope: "notConnected" }, 2, 2);
    expect(chatIds(await lineages(client))).toEqual(["bridge", "harbor"]);
    await remove({ scope: "lineage", ...trashed }, 1, 1);
    expect(chatIds(await lineages(client))).toEqual(["harbor"]);
    await pin(newest.id);
    await remove({ scope: "all" }, 1, 1);
    expect(await lineages(client)).toEqual({ lineages: [], next: null });
    expect(await status(client)).toMatchObject({ captures: 0, lineages: 0, countedBytes: 0 });
});

it("returns 409 for a second manual run until the in-flight pass finishes", async () => {
    const entered = deferred();
    const release = deferred();
    let paused = false;
    const client = await start({
        chatHistoryPass: {
            yieldTurn: async () => {
                if (!paused) {
                    paused = true;
                    entered.resolve();
                    await release.promise;
                }
            },
        },
    });
    await seed(client);

    const first = run(client);
    try {
        expect(await Promise.race([entered.promise, first])).toBeUndefined();
        const concurrent = await run(client);
        expect(await answer(concurrent, 409)).toEqual({ error: "running" });
    } finally {
        release.resolve();
        expect(await answer(await first)).toMatchObject({ outcome: "ran", result: { captured: 1 } });
    }
});

it("keeps history reads and edits reachable during restore maintenance and reports why a pass cannot start", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const {
        captures: [capture],
    } = await captures(client);

    await client.context.snapshots.withMaintenance(async () => {
        expect(
            (await client.put("characters", "blocked", { baseRevision: null, data: { chaId: "blocked" } })).status,
        ).toBe(503);
        for (const [route, init] of routeRequests(capture.id)) {
            const response = await client.request(history(route), init, null);
            expectHistoryHeaders(response, route);
            if (route === "run" || route === "restore") {
                expect(await answer(response, 409)).toEqual({ error: "maintenance" });
            } else {
                await answer(response);
            }
        }
    });
});

async function historyFile(client: ResourceTestClient) {
    const response = await client.json(history("export"), {}, {}, null);
    expect(response.status).toBe(200);
    expectHistoryHeaders(response, "export");
    return new Uint8Array(await response.arrayBuffer());
}

const replacementPath = (generation: string) => history(`import?replace=1&generation=${generation}`);

function importFile(client: ResourceTestClient, bytes: Uint8Array | ReadableStream<Uint8Array>, generation?: string) {
    return client.request(
        generation === undefined ? history("import") : replacementPath(generation),
        {
            method: "POST",
            body: bytes,
            duplex: "half",
        } as RequestInit,
        null,
    );
}

type ReplacementChallenge = { error: "replaceRequired"; captures: number; generation: string };

async function replacementChallenge(client: ResourceTestClient, file: Uint8Array, count = 1) {
    const challenge = await answer<ReplacementChallenge>(await importFile(client, file), 409);
    expect(challenge).toEqual({ error: "replaceRequired", captures: count, generation: expect.any(String) });
    return challenge;
}

function stagedFiles(client: ResourceTestClient) {
    const dir = join(client.savePath, ".tmp");
    return existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith("chat-history-")) : [];
}

it("rejects a capture delete with 1,001 ids and keeps the named capture readable", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const ids = [capture.id, ...Array.from({ length: 1000 }, (_, index) => String(index))];

    expect(await answer(await client.json(history("delete"), { scope: "captures", ids }, {}, null), 400)).toEqual({
        error: "invalidRequest",
    });
    expect(await answer(await client.json(history("download"), { id: capture.id }, {}, null))).toMatchObject({
        type: "risuChat",
        data: { id: active.chatId },
    });
});

function editHistory(client: ResourceTestClient, edit: (db: DatabaseSync) => void) {
    const db = new DatabaseSync(join(client.savePath, "data", "chat-history.sqlite"));
    try {
        edit(db);
    } finally {
        db.close();
    }
}

it.each(["fields", "messages", "manifest", "memory", "missing"])(
    "rejects a corrupt %s page before download headers or a restore write",
    async (part) => {
        const client = await start();
        await seed(client);
        const { pages, events, threads } = memoryRecords([firstMessage.chatId]);
        await answer(await client.json("/api/memory/structured/guide/harbor/restore", { pages, events, threads }));
        await answer(await run(client));
        const [capture] = (await captures(client)).captures;
        editHistory(client, (db) => {
            const row = db
                .prepare("SELECT fields, pages, memory FROM historyCaptures WHERE id = ?")
                .get(capture.id) as { fields: string; pages: string; memory: string };
            const manifest = JSON.parse(
                (db.prepare("SELECT text FROM historyPages WHERE hash = ?").get(row.memory) as { text: string }).text,
            );
            const hash =
                part === "fields"
                    ? Object.values(JSON.parse(row.fields))[0]
                    : part === "manifest"
                      ? row.memory
                      : part === "memory"
                        ? manifest.threads[0]
                        : JSON.parse(row.pages)[0];
            if (part === "missing") db.prepare("DELETE FROM historyPages WHERE hash = ?").run(hash as string);
            else db.prepare("UPDATE historyPages SET text = '{}' WHERE hash = ?").run(hash as string);
        });
        for (const action of ["download", "restore"]) {
            expect(await answer(await client.json(history(action), { id: capture.id }, {}, null), 422)).toEqual({
                error: "corrupt",
            });
        }
    },
);

it("requires replacement with the current capture count before reading an upload, then replaces the whole history", async () => {
    const source = await start();
    await seed(source);
    await answer(await run(source));
    const file = await historyFile(source);
    const imported = await captures(source);
    const client = await start();
    await seed(client);
    await writeChats(client, [newChat(trashed, "Bridge")]);
    await answer(await run(client));
    const before = await captures(client);
    const other = await captures(client, trashed);
    expect(before.captures).toHaveLength(1);
    expect(other.captures).toHaveLength(1);
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
        controller.enqueue(file);
        controller.close();
    });
    const probe = (route: string) =>
        client.request(
            history(route),
            {
                method: "POST",
                body: new ReadableStream({ pull }, { highWaterMark: 0 }),
                duplex: "half",
            } as RequestInit,
            null,
        );
    const response = await probe("import");
    expectHistoryHeaders(response, "import");
    const challenge = await answer<ReplacementChallenge>(response, 409);
    expect(challenge).toEqual({ error: "replaceRequired", captures: 2, generation: expect.any(String) });
    expect(await status(client)).toMatchObject({ captures: 2, generation: challenge.generation });
    expect(await answer(await probe("import?replace=1"), 409)).toEqual(challenge);
    expect(pull).not.toHaveBeenCalled();
    expect(await captures(client)).toEqual(before);
    expect(await captures(client, trashed)).toEqual(other);
    expect(await answer(await importFile(client, file, challenge.generation))).toMatchObject({
        captures: 1,
        lineages: 1,
    });
    expect(await captures(client)).toEqual(imported);
    expect(chatIds(await lineages(client))).toEqual([active.chatId]);
    expect(client.context.chatHistory.listCaptures(trashed.characterId, trashed.chatId)).toEqual({
        outcome: "missing",
    });
    for (const capture of [...before.captures, ...other.captures]) {
        expect(await answer(await client.json(history("download"), { id: capture.id }, {}, null), 404)).toEqual({
            error: "missing",
        });
    }
    expect(stagedFiles(client)).toEqual([]);
});

it("rejects duplicate replacement flags and invalid generations without changing the existing captures", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
    await seed(client);
    await answer(await run(client));
    const file = await historyFile(client);
    const before = await captures(client);
    const { generation } = await replacementChallenge(client, file);

    for (const query of [
        "replace=0&replace=1",
        "replace=1&generation=bad%20token",
        "replace=1&generation=",
        `replace=1&generation=${generation}&generation=${generation}`,
        `generation=${generation}`,
    ]) {
        const response = await client.request(history(`import?${query}`), { method: "POST", body: file }, null);
        expect(await answer(response, 400), query).toEqual({ error: "invalidQuery" });
    }
    expect(await captures(client)).toEqual(before);
    expect((await replacementChallenge(client, file)).generation).toBe(generation);
});

it("gives up a history upload that stops sending, installs nothing, and admits the next import", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const before = await captures(client);
    const file = await historyFile(client);
    const { generation } = await replacementChallenge(client, file);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    const upload = pacedBody();
    const pending = importFile(client, upload.body, generation);
    await upload.waiting();
    upload.send(file);
    await upload.waiting();
    await vi.advanceTimersByTimeAsync(60_000);
    upload.end();
    expect(await answer(await pending, 500)).toMatchObject({ error: "failed" });
    expect(await captures(client)).toEqual(before);
    expect(readdirSync(join(client.savePath, ".tmp"))).toEqual([]);
    expect(await answer(await importFile(client, file, generation))).toMatchObject({ captures: 1 });
});

it("refuses a second replacement import while the first is validating", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
    await seed(client);
    await answer(await run(client));
    const file = await historyFile(client);
    const { generation } = await replacementChallenge(client, file);
    const entered = deferred();
    const release = deferred();
    const runWorker = fileWorker.runChatHistoryFileWorker;
    const validate = vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
        entered.resolve();
        await release.promise;
        return runWorker(task, options);
    });
    const importing = importFile(client, file, generation);
    try {
        await entered.promise;
        expect(await answer(await importFile(client, file, generation), 409)).toEqual({ error: "importRunning" });
        expect(validate).toHaveBeenCalledOnce();
    } finally {
        release.resolve();
        await importing;
    }
    expect(await answer(await importing)).toMatchObject({ captures: 1 });
});

it("rechecks replacement inside installation when a capture is written during validation", async () => {
    const source = await start();
    await seed(source);
    await answer(await run(source));
    const file = await historyFile(source);
    const client = await start();
    await seed(client);
    const entered = deferred();
    const release = deferred();
    const runWorker = fileWorker.runChatHistoryFileWorker;
    vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
        entered.resolve();
        await release.promise;
        return runWorker(task, options);
    });
    const importing = importFile(client, file);
    await entered.promise;
    let before: ChatHistoryCapturePage;
    let writes: number;
    try {
        await answer(await run(client));
        before = await captures(client);
        expect(before.captures).toHaveLength(1);
        writes = client.context.chatHistory.writeCount();
    } finally {
        release.resolve();
    }
    expect(await answer(await importing, 409)).toEqual({
        error: "replaceRequired",
        captures: 1,
        generation: expect.any(String),
    });
    expect(await captures(client)).toEqual(before!);
    expect(client.context.chatHistory.writeCount()).toBe(writes!);
    expect(stagedFiles(client)).toEqual([]);
});

it.each(["worker capture", "pin change"] as const)(
    "refuses a confirmed replacement when a %s changes the destination during validation",
    async (change) => {
        const client = await start();
        const revision = await seed(client);
        await answer(await run(client));
        const [original] = (await captures(client)).captures;
        const file = await historyFile(client);
        const { chatHistory } = client.context;
        const challenge = await replacementChallenge(client, file);
        const entered = deferred();
        const release = deferred();
        const runWorker = fileWorker.runChatHistoryFileWorker;
        vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
            const report = await runWorker(task, options);
            entered.resolve();
            await release.promise;
            return report;
        });
        const importing = importFile(client, file, challenge.generation);
        let updated: ChatHistoryCapturePage;
        try {
            await Promise.race([
                entered.promise,
                importing.then((response) => {
                    throw new Error(`Import ended before validation pause: ${response.status}`);
                }),
            ]);
            if (change === "worker capture") {
                await appendReply(client, revision);
                const examiner = createChatHistoryStore({
                    file: join(client.savePath, "data", "chat-history.sqlite"),
                    databaseFile: join(client.savePath, "data", "resources.sqlite"),
                    mode: "examine",
                });
                try {
                    expect(examiner.examine(active.characterId, active.chatId, "timed").outcome).toBe("captured");
                } finally {
                    examiner.close();
                }
            } else {
                await answer(await client.json(history("pin"), { id: original.id, pinned: true }, {}, null));
            }
            updated = await captures(client);
        } finally {
            release.resolve();
            await importing;
        }
        const count = change === "worker capture" ? 2 : 1;
        expect(updated.captures).toHaveLength(count);
        if (change === "pin change") expect(updated.captures).toEqual([{ ...original, pinned: true }]);
        const conflict = await answer<ReplacementChallenge>(await importing, 409);
        expect(conflict).toEqual({ error: "replaceRequired", captures: count, generation: expect.any(String) });
        expect(conflict.generation).not.toBe(challenge.generation);
        expect(chatHistory.replacementState()).toEqual({
            outcome: "ok",
            captures: count,
            generation: conflict.generation,
        });
        expect(await captures(client)).toEqual(updated);
        expect(stagedFiles(client)).toEqual([]);
    },
);

it("accepts a history upload above the app body limit but refuses declared and streamed bytes above the import cap", async () => {
    const source = await start();
    await seed(source);
    await answer(await run(source));
    const file = await historyFile(source);
    const bodyBytes = 1024;
    const maxImportBytes = file.byteLength + 16;
    expect(file.byteLength).toBeGreaterThan(bodyBytes);
    const client = await start({ routeLimits: { bodyBytes }, maxImportBytes });
    expect((await client.json("/api/resources/batch", { padding: "x".repeat(bodyBytes) })).status).toBe(413);
    expect(await answer(await importFile(client, file))).toMatchObject({ captures: 1 });
    const before = await captures(client);
    const { generation } = await replacementChallenge(client, file);
    for (const declared of [false, true]) {
        const oversized = new Uint8Array(maxImportBytes + 1);
        oversized.set(file);
        const response = await client.request(
            replacementPath(generation),
            {
                method: "POST",
                headers: declared ? { "content-length": String(oversized.byteLength) } : {},
                body: new ReadableStream({
                    start(controller) {
                        controller.enqueue(oversized);
                        controller.close();
                    },
                }),
                duplex: "half",
            } as RequestInit,
            null,
        );
        expectHistoryHeaders(response, "import");
        expect(await answer(response, 413)).toEqual({ error: "tooLarge" });
        expect(await captures(client)).toEqual(before);
        expect(stagedFiles(client)).toEqual([]);
    }
});

it("refuses export before starting a copy when the disk preflight finds insufficient storage", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => ({ bavail: 0, bsize: 1, blocks: 1 }) } });
    await seed(client);
    await answer(await run(client));
    const copy = vi.spyOn(fileWorker, "runChatHistoryFileWorker");
    const response = await client.json(history("export"), {});
    expect(response.status).toBe(507);
    expect(await answer(response, 507)).toEqual({ error: "insufficientStorage" });
    expect(copy).not.toHaveBeenCalled();
    expect(stagedFiles(client)).toEqual([]);
});

it.each(["completion", "cancellation"] as const)("admits another export only after stream %s", async (ending) => {
    const client = await start();
    const track = vi.spyOn(client.context.snapshots, "track");
    vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementation(async (task) => {
        if (task.task !== "copy") throw new Error("Expected a copy task");
        writeFileSync(task.output, "copy");
        return { size: 4 };
    });
    const first = await client.json(history("export"), {});
    expect(first.status).toBe(200);
    const lifetime = track.mock.results[0].value as Promise<void>;
    let overlapping: Response;
    try {
        overlapping = await client.json(history("export"), {});
    } finally {
        if (ending === "completion") expect(await first.text()).toBe("copy");
        else await first.body!.cancel();
        await lifetime;
    }
    const refusal = overlapping.ok ? await overlapping.body!.cancel() : await overlapping.json();
    const next = await client.json(history("export"), {});
    expect(next.status).toBe(200);
    expect(await next.text()).toBe("copy");
    expect(overlapping.status).toBe(409);
    expect(refusal).toEqual({ error: "running" });
});

it("returns insufficient storage when writing a history upload hits ENOSPC", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
        const handle = await open(...args);
        if (args[1] === "wx" && String(args[0]).endsWith("chat-history.sqlite")) {
            vi.spyOn(handle, "write").mockRejectedValueOnce(Object.assign(new Error("Disk full"), { code: "ENOSPC" }));
        }
        return handle;
    });
    const response = await importFile(client, Uint8Array.of(1));
    expect(stagedFiles(client)).toEqual([]);
    expect(await answer(response, 507)).toEqual({ error: "insufficientStorage" });
});

it("rechecks history install space after upload validation", async () => {
    let free = Number.MAX_SAFE_INTEGER;
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
    vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task) => {
        if (task.task !== "validate") throw new Error("Expected a validation task");
        const { size, mtimeMs, ino } = statSync(task.file);
        free = 0;
        return { size, mtimeMs, ino, lineages: 0, captures: 0, pages: 0, refs: 0, countedBytes: 0 };
    });
    const install = vi.spyOn(client.context.chatHistory, "install").mockReturnValue({
        outcome: "installed",
        lineages: 0,
        captures: 0,
        pages: 0,
        countedBytes: 0,
    });
    const response = await importFile(client, Uint8Array.of(1));
    expect(await answer(response, 507)).toEqual({ error: "insufficientStorage" });
    expect(install).not.toHaveBeenCalled();
    expect(stagedFiles(client)).toEqual([]);
});

it("leaves captures intact when the upload is aborted during the final disk check", async () => {
    const free = diskWithFree(Number.MAX_SAFE_INTEGER);
    const statfs = vi.fn(async () => free);
    const client = await start({ assetLifecycle: { statfs } });
    await seed(client);
    await answer(await run(client));
    const file = await historyFile(client);
    const before = await captures(client);
    const { generation } = await replacementChallenge(client, file);
    const entered = deferred();
    const release = deferred();
    const runWorker = fileWorker.runChatHistoryFileWorker;
    vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
        const report = await runWorker(task, options);
        statfs.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            return free;
        });
        return report;
    });
    const install = vi.spyOn(client.context.chatHistory, "install");
    const controller = new AbortController();
    const importing = client.request(
        replacementPath(generation),
        { method: "POST", body: file, signal: controller.signal },
        null,
    );
    await entered.promise;
    controller.abort();
    release.resolve();

    await importing;
    expect(install).not.toHaveBeenCalled();
    expect(await captures(client)).toEqual(before);
    expect(stagedFiles(client)).toEqual([]);
});

it("tracks the export through successful streaming and removes its staged copy after completion", async () => {
    const client = await start();
    const track = vi.spyOn(client.context.snapshots, "track");
    const response = await client.json(history("export"), {});
    expect(response.status).toBe(200);
    expect(track).toHaveBeenCalledTimes(1);
    let finished = false;
    const lifetime = track.mock.results[0].value as Promise<void>;
    void lifetime.then(() => {
        finished = true;
    });
    await Promise.resolve();
    expect(stagedFiles(client)).toHaveLength(1);
    expect(finished).toBe(false);
    expect((await response.arrayBuffer()).byteLength).toBe(Number(response.headers.get("content-length")));
    await lifetime;
    expect(finished).toBe(true);
    expect(stagedFiles(client)).toEqual([]);
});

it.each([
    { phase: "preparation", ending: "client disconnect" },
    { phase: "preparation", ending: "failure" },
    { phase: "preparation", ending: "shutdown" },
    { phase: "streaming", ending: "client disconnect" },
    { phase: "streaming", ending: "failure" },
    { phase: "streaming", ending: "shutdown" },
] as const)(
    "cleans the staged export after $ending during $phase and never completes a cut body",
    async ({ phase, ending }) => {
        const client = await start();
        const entered = deferred();
        const release = deferred();
        const controller = new AbortController();
        const track = vi.spyOn(client.context.snapshots, "track");
        if (phase === "preparation") {
            vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, { signal }) => {
                if (task.task !== "copy") throw new Error("Expected a copy task");
                writeFileSync(task.output, "partial copy");
                entered.resolve();
                await release.promise;
                signal.throwIfAborted();
                throw new Error("Controlled copy failure");
            });
        } else {
            const open = fs.open;
            vi.spyOn(fs, "open").mockImplementation(async (...args) => {
                const handle = await open(...args);
                if (String(args[0]).includes("chat-history-export")) {
                    const read = handle.read.bind(handle);
                    vi.spyOn(handle, "read").mockImplementationOnce(async (...readArgs: Parameters<typeof read>) => {
                        entered.resolve();
                        await release.promise;
                        if (ending === "failure") throw new Error("Controlled read failure");
                        return read(...readArgs);
                    });
                }
                return handle;
            });
        }
        const pending = client.json(history("export"), {}, { signal: controller.signal });
        await entered.promise;
        let body: Promise<string> | undefined;
        let disposing: Promise<void> | undefined;
        try {
            expect(stagedFiles(client)).toHaveLength(1);
            expect(track).toHaveBeenCalledTimes(1);
            if (phase === "streaming") {
                const response = await pending;
                expect(response.status).toBe(200);
                body = response.arrayBuffer().then(
                    () => "complete",
                    () => "cut",
                );
            }
            if (ending === "client disconnect") controller.abort(new Error("Client disconnected"));
            if (ending === "shutdown") disposing = client.context.dispose();
        } finally {
            release.resolve();
        }
        if (phase === "streaming") expect(await body).toBe("cut");
        // A client that left reads no answer, so only the failure's and the shutdown's are checked.
        else if (ending === "client disconnect") await pending.catch(() => {});
        else expect((await pending).status).toBe(ending === "shutdown" ? 503 : 500);
        await (track.mock.results[0].value as Promise<void>);
        await disposing;
        expect(stagedFiles(client)).toEqual([]);
    },
);

/** Replace a captured field without changing the capture's page layout. */
function capturedFields(client: ResourceTestClient, id: string, values: Record<string, unknown>) {
    editHistory(client, (db) => {
        const fields = JSON.parse(
            (db.prepare("SELECT fields FROM historyCaptures WHERE id = ?").get(id) as { fields: string }).fields,
        );
        for (const [key, value] of Object.entries(values)) {
            const text = JSON.stringify(value);
            const hash = contentPageHash(text);
            db.prepare("INSERT OR IGNORE INTO historyPages(hash, bytes, text) VALUES (?, ?, ?)").run(
                hash,
                Buffer.byteLength(text),
                text,
            );
            fields[key] = hash;
        }
        db.prepare("UPDATE historyCaptures SET fields = ? WHERE id = ?").run(JSON.stringify(fields), id);
    });
}

async function restoredChat(client: ResourceTestClient, chatId: string) {
    const result = await answer<import("../../../shared/resources.ts").ResourceReadRefsResult>(
        await client.json("/api/resources/read", {
            refs: [],
            chatCollections: [active.characterId],
        }),
    );
    const collection = result.chatCollections![0];
    expect(collection.order!.ids[0]).toBe(chatId);
    return collection.chats.find((chat) => chat.id === chatId)!.data!;
}

function restoredMemory(client: ResourceTestClient, chatId: string) {
    const db = new DatabaseSync(join(client.savePath, "data", "resources.sqlite"), { readOnly: true });
    try {
        const rows = <T>(table: string): T[] =>
            (
                db
                    .prepare(
                        `SELECT m.data FROM ${table} m JOIN chats c ON c.seq = m.chatSeq WHERE c.id = ? ORDER BY m.seq`,
                    )
                    .all(chatId) as { data: string }[]
            ).map(({ data }) => JSON.parse(data) as T);
        return {
            pages: rows<MemoryPage>("memory_pages"),
            events: rows<MemoryEvent>("memory_events"),
            threads: rows<MemoryThread>("memory_threads"),
            facts: rows<MemoryFact>("memory_facts"),
        };
    } finally {
        db.close();
    }
}

it("captures memory-only inlays in the manifest, retains their assets through GC, and restores their records", async () => {
    const clock = sweepClock();
    const client = await start({ assetLifecycle: clock.options });
    await seed(client);
    const records = memoryRecords(["memory"]);
    records.pages[0].sections[0].body = "Page {{inlay::page-image}}";
    records.events[0].summary = "Event {{inlayed::event-image}}";
    records.threads[0].title = "Thread {{inlayeddata::thread-image}}";
    const inlays = Object.fromEntries(
        ["page-image", "event-image", "thread-image"].map((id) => [
            id,
            { type: "image", name: id, ext: "png", asset: `assets/${id}.png` },
        ]),
    );
    const files = [];
    for (const [id, data] of Object.entries(inlays)) {
        files.push(seedSweepAsset(client, data.asset));
        await client.create("inlays", id, data);
    }
    await answer(await client.json("/api/memory/structured/guide/harbor/restore", records));
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    editHistory(client, (db) => {
        const row = db
            .prepare("SELECT p.text FROM historyCaptures c JOIN historyPages p ON p.hash = c.memory WHERE c.id = ?")
            .get(capture.id) as { text: string };
        expect(JSON.parse(row.text).dependencies).toEqual({
            assets: ["assets/event-image.png", "assets/page-image.png", "assets/thread-image.png"],
            inlays,
        });
    });
    for (const id of Object.keys(inlays)) {
        const { revision } = await answer<{ revision: string }>(await client.get("inlays", id));
        await answer(await client.remove("inlays", id, `?baseRevision=${revision}`));
    }
    await matureSweep(client, clock);
    const keys = Object.values(inlays).map(({ asset }) => asset);
    expect(client.context.assetLifecycle.report().unreferenced.candidates).toEqual([]);
    expect(await client.context.assetLifecycle.sweep({ dryRun: false, keys })).toMatchObject({ deleted: [] });
    for (const file of files) expect(existsSync(file)).toBe(true);
    const restored = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect(restored.memoryOutcome).toBe("restored");
    for (const [id, data] of Object.entries(inlays))
        expect(await answer(await client.get("inlays", id))).toMatchObject({ data });
    const memory = restoredMemory(client, restored.chatId);
    expect(memory.pages).toEqual(records.pages);
    expect(memory.events).toMatchObject(records.events);
    expect(memory.threads).toEqual(records.threads);
});

it("remaps conflicting inlays only in restored text and reuses equal records", async () => {
    const client = await start();
    const revision = await seed(client);
    const captured = { type: "image", name: "Captured", ext: "png", asset: "assets/captured.png", width: 2 };
    const revisions = new Map<string, string>();
    for (const id of ["image", "renamed", "equal"]) revisions.set(id, await client.create("inlays", id, captured));
    const marker = "{{inlay::image}}";
    const text = `${marker} {{inlayed::image}} {{inlayeddata::image}} {{inlay::renamed}} {{inlay::equal}}`;
    const variables = (value: string) => ({ [marker]: value, count: 2, enabled: false });
    const translation = {
        text,
        sourceHash: "already-stale",
        targetLanguage: "ko",
        translatedAt: now,
        presetId: marker,
    };
    const message = {
        ...reply,
        chatId: marker,
        data: text,
        translation,
        scriptstateCheckpoint: { before: variables(`Before ${text}`), after: variables(text) },
        candidates: [
            { id: marker, data: text, translation, scriptstateAfter: variables(text) },
            { id: "alternate", data: text, translation, scriptstateAfter: variables(`Other ${text}`) },
        ],
        selected: 0,
    };
    await answer(
        await client.json("/api/resources/batch", {
            chats: [
                {
                    ...active,
                    baseRevision: revision,
                    ops: [
                        { op: "append", messages: [message], anchor: { end: true } },
                        {
                            op: "meta",
                            set: {
                                note: text,
                                scriptstate: variables(text),
                                memos: { memo: { text, createdAt: 1, updatedAt: 2 } },
                                bookmarkNames: { [marker]: text },
                                supaMemoryData: `${marker}\n${text}`,
                            },
                        },
                    ],
                },
            ],
        }),
    );
    const records = memoryRecords([marker], text);
    records.pages[0].sections[0].heading = marker;
    records.pages[0].links = [marker];
    records.events[0].participants = [marker];
    records.events[0].sources = [{ messageId: marker, index: 1, hash: "already-stale" }];
    records.threads[0].who = [marker];
    await answer(await client.json("/api/memory/structured/guide/harbor/restore", records));
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    await answer(
        await client.put("inlays", "image", {
            baseRevision: revisions.get("image"),
            data: { ...captured, asset: "assets/live.png" },
        }),
    );
    await answer(
        await client.put("inlays", "renamed", {
            baseRevision: revisions.get("renamed"),
            data: { ...captured, name: "Live name" },
        }),
    );
    const live = await Promise.all(
        ["image", "renamed", "equal"].map(async (id) => answer(await client.get("inlays", id))),
    );
    const restored = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect(restored.memoryOutcome).toBe("restored");
    const chat = await restoredChat(client, restored.chatId);
    const ids = [...chat.message[1].data.matchAll(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+)\}\}/g)].map(
        (match) => match[1],
    );
    const [imageId, , , renamedId] = ids;
    expect(ids).toEqual([imageId, imageId, imageId, renamedId, "equal"]);
    expect(new Set(["image", "renamed", "equal", imageId, renamedId]).size).toBe(5);
    for (const id of [imageId, renamedId])
        expect(await answer(await client.get("inlays", id))).toMatchObject({ data: captured });
    expect(
        await Promise.all(["image", "renamed", "equal"].map(async (id) => answer(await client.get("inlays", id)))),
    ).toEqual(live);
    const rewritten = `{{inlay::${imageId}}} {{inlayed::${imageId}}} {{inlayeddata::${imageId}}} {{inlay::${renamedId}}} {{inlay::equal}}`;
    expect(chat.message[1]).toMatchObject({
        chatId: marker,
        data: rewritten,
        translation: { ...translation, text: rewritten },
        scriptstateCheckpoint: { before: variables(`Before ${rewritten}`), after: variables(rewritten) },
        candidates: [
            { id: marker, data: rewritten, translation: { ...translation, text: rewritten } },
            { id: "alternate", data: rewritten, translation: { ...translation, text: rewritten } },
        ],
    });
    expect(chat).toMatchObject({
        note: rewritten,
        scriptstate: variables(rewritten),
        memos: { memo: { text: rewritten } },
        bookmarkNames: { [marker]: rewritten },
        supaMemoryData: `${marker}\n${rewritten}`,
    });
    expect(selectCandidateChange(chat.message[1], "alternate", chat.scriptstate)?.merge).toEqual(
        variables(`Other ${rewritten}`),
    );
    const memory = restoredMemory(client, restored.chatId);
    expect(memory.pages).toMatchObject([
        { id: marker, title: rewritten, links: [marker], sections: [{ heading: marker, body: rewritten }] },
    ]);
    expect(memory.events).toMatchObject([
        {
            id: marker,
            title: rewritten,
            summary: rewritten,
            participants: [marker],
            writerRun: marker,
            sources: records.events[0].sources,
        },
    ]);
    expect(memory.threads).toEqual([{ ...records.threads[0], title: rewritten }]);
});

it("keeps fresh translation and memory anchors fresh after inlay remapping without refreshing stale anchors", async () => {
    const client = await start();
    const revision = await seed(client);
    const inlay = { type: "image", name: "Captured", ext: "png", asset: "assets/captured.png" };
    const inlayRevision = await client.create("inlays", "image", inlay);
    const data = "Look {{inlay::image}}";
    const staleText = "Earlier {{inlay::image}}";
    const translation = (fresh: boolean) => ({
        text: "번역 {{inlayed::image}}",
        targetLanguage: "ko",
        translatedAt: now,
        sourceHash: translationSourceHash(fresh ? data : staleText),
    });
    const messages = [true, false].map((fresh) => ({
        ...reply,
        chatId: fresh ? "fresh" : "stale",
        data,
        translation: translation(fresh),
        candidates: [0, 1].map((index) => ({ id: `candidate-${index}`, data, translation: translation(fresh) })),
        selected: 0,
    }));
    await answer(
        await client.json("/api/resources/batch", {
            chats: [{ ...active, baseRevision: revision, ops: [{ op: "append", messages, anchor: { end: true } }] }],
        }),
    );
    const records = memoryRecords(["fresh", "stale"]);
    for (const [index, message] of messages.entries()) {
        const original = index === 0 ? message : { ...message, data: staleText };
        const source = (like: string) => ({
            messageId: message.chatId,
            index: index + 1,
            hash: messageSourceHash(original, like),
        });
        const page = records.pages[index];
        page.sections[0].sources = [source("v2:")];
        const entry = {
            slot: "features",
            label: `Gate ${data}`,
            text: data,
            targetThreadId: data,
            provenance: [data],
            sources: [source("v3:")],
        };
        page.entries = [{ ...entry, id: data, locked: false, updatedAt: 2 }];
        page.history = [
            {
                id: "previous",
                heading: "Gate",
                kind: "edit",
                highlighted: false,
                at: 1,
                before: { body: "Previous", provenance: [], sources: [source("")] },
            },
            {
                id: "entry-edit",
                heading: null,
                kind: "edit",
                highlighted: false,
                at: 2,
                before: null,
                entryId: data,
                entryBefore: { ...entry, label: data, text: `Was ${data}`, sources: [source("v2:")] },
            },
        ];
        const event = records.events[index];
        event.sources = [source("v3:")];
        event.keptState = memoryAnchorState(
            event.sources,
            [firstMessage, ...messages.map((entry) => (entry.chatId === message.chatId ? original : entry))],
            messageSourceHash,
        );
    }
    await answer(await client.json("/api/memory/structured/guide/harbor/restore", records));
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    await answer(
        await client.put("inlays", "image", {
            baseRevision: inlayRevision,
            data: { ...inlay, asset: "assets/live.png" },
        }),
    );
    const restored = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect(restored.memoryOutcome).toBe("restored");
    const chat = await restoredChat(client, restored.chatId);
    const newId = chat.message[1].data.match(/\{\{inlay::([^}]+)\}\}/)![1];
    expect(newId).not.toBe("image");
    const expectedData = `Look {{inlay::${newId}}}`;
    for (const [index, message] of chat.message.slice(1).entries()) {
        for (const entry of [message, ...message.candidates!]) {
            expect(entry.data).toBe(expectedData);
            expect(entry.translation).toEqual({
                ...translation(index === 0),
                text: `번역 {{inlayed::${newId}}}`,
                sourceHash: translationSourceHash(index === 0 ? expectedData : staleText),
            });
        }
    }
    const memory = restoredMemory(client, restored.chatId);
    for (const [index, id] of ["fresh", "stale"].entries()) {
        const page = memory.pages.find((page) => page.id === id)!;
        const event = memory.events.find((event) => event.id === id)!;
        const expectedMessage = { ...messages[index], data: index === 0 ? expectedData : staleText };
        expect(page.sections[0].sources).toEqual([
            { messageId: id, index: index + 1, hash: messageSourceHash(expectedMessage, "v2:") },
        ]);
        expect(page.history[0].before!.sources).toEqual([
            { messageId: id, index: index + 1, hash: messageSourceHash(expectedMessage, "") },
        ]);
        expect(page.entries).toMatchObject([
            {
                id: data,
                label: `Gate ${expectedData}`,
                text: expectedData,
                targetThreadId: data,
                provenance: [data],
                sources: [{ messageId: id, index: index + 1, hash: messageSourceHash(expectedMessage, "v3:") }],
            },
        ]);
        expect(page.history[1]).toMatchObject({
            entryId: data,
            entryBefore: { label: expectedData, text: `Was ${expectedData}`, sources: page.sections[0].sources },
        });
        expect(event.sources).toEqual([
            { messageId: id, index: index + 1, hash: messageSourceHash(expectedMessage, "v3:") },
        ]);
        if (index === 0)
            expect(event.keptState).toBe(memoryAnchorState(event.sources, chat.message, messageSourceHash));
        else {
            expect(event.keptState).toBe(records.events[index].keptState);
            expect(event.keptState).not.toBe(memoryAnchorState(event.sources, chat.message, messageSourceHash));
        }
    }
});

it("restores missing inlays atomically with the chat and gives a conflicting live inlay id a fresh one", async () => {
    const client = await start();
    const revision = await seed(client);
    const missing = { type: "image", name: "Captured", ext: "png", asset: "assets/captured.png" };
    const missingRevision = await client.create("inlays", "missing", missing);
    const existingRevision = await client.create("inlays", "existing", missing);
    const message = { ...reply, data: "{{inlay::missing}} {{inlay::existing}}" };
    await answer(
        await client.json("/api/resources/batch", {
            chats: [
                {
                    ...active,
                    baseRevision: revision,
                    ops: [{ op: "append", messages: [message], anchor: { end: true } }],
                },
            ],
        }),
    );
    await answer(await run(client));
    const {
        captures: [capture],
    } = await captures(client);
    await answer(await client.remove("inlays", "missing", `?baseRevision=${missingRevision}`));
    const existing = { ...missing, name: "Live replacement", asset: "assets/live.png" };
    await answer(await client.put("inlays", "existing", { baseRevision: existingRevision, data: existing }));
    const liveRecord = await answer(await client.get("inlays", "existing"));

    const db = new DatabaseSync(join(client.savePath, "data", "resources.sqlite"));
    try {
        db.exec(
            "CREATE TRIGGER refuse_restored_chat BEFORE INSERT ON chats BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
        );
        await answer(await client.json(history("restore"), { id: capture.id }, {}, null), 500);
        expect((await client.get("inlays", "missing")).status).toBe(404);
        expect(db.prepare("SELECT id FROM chats").all()).toEqual([{ id: active.chatId }]);
        db.exec("DROP TRIGGER refuse_restored_chat");

        const restored = await answer<ChatHistoryRestoreAnswer>(
            await client.json(history("restore"), { id: capture.id }, {}, null),
        );
        const restoredMessages = (await restoredChat(client, restored.chatId)).message;
        const freshId = restoredMessages[1].data.match(/^\{\{inlay::missing\}\} \{\{inlay::([^}]+)\}\}$/)?.[1];
        expect(freshId).toBeDefined();
        expect(freshId).not.toBe("existing");
        expect(restoredMessages).toEqual([
            firstMessage,
            { ...message, data: `{{inlay::missing}} {{inlay::${freshId}}}` },
        ]);
        expect(await answer(await client.get("inlays", "missing"))).toMatchObject({ data: missing });
        expect(await answer(await client.get("inlays", freshId!))).toMatchObject({ data: missing });
        expect(await answer(await client.get("inlays", "existing"))).toEqual(liveRecord);
    } finally {
        db.close();
    }
});

it.each([true, false])(
    "restores import sanitization against live settings with existing references=%s",
    async (keep) => {
        const client = await start();
        await seed(client);
        await answer(await run(client));
        const [capture] = (await captures(client)).captures;
        const { createTogglePreset } = await import("../../../shared/togglePresets.ts");
        const toggles = await answer<{ revision: string }>(await client.get("togglePresets", "main"));
        await answer(
            await client.put("togglePresets", "main", {
                baseRevision: toggles.revision,
                data: [createTogglePreset("Kept", {}, {}, "kept-toggle")],
            }),
        );
        const fields: Record<string, unknown> = {
            pinned: true,
            folderId: "unknown",
            bindingReview: false,
            memos: { note: { text: "Private", createdAt: 1, updatedAt: 1 } },
        };
        for (const [field, kind] of Object.entries({
            modelPresetId: "modelPresets",
            promptPresetId: "presets",
            bindedPersona: "personas",
            translatorPresetId: "translatorPresets",
            togglePresetId: "togglePresets",
            memoryPresetId: "hypaV3Presets",
            memoryProfileId: "modelProfiles",
        })) {
            const record = await answer<{ data: { id: string }[] | { items: { id: string }[] } }>(
                await client.get(kind, "main"),
            );
            const items = Array.isArray(record.data) ? record.data : record.data.items;
            fields[field] = keep && items.length ? items[0].id : "missing-preset";
        }
        capturedFields(client, capture.id, fields);
        const result = await answer<ChatHistoryRestoreAnswer>(
            await client.json(history("restore"), { id: capture.id, createdAtLabel: "Local time" }, {}, null),
        );
        expect(result).toMatchObject({
            characterId: active.characterId,
            name: "Harbor (Local time)",
            memoryOutcome: "none",
        });
        expect(result.chatId).not.toBe(active.chatId);
        const chat = await restoredChat(client, result.chatId);
        expect(chat).toMatchObject({
            name: result.name,
            bindingReview: true,
            memos: fields.memos,
            message: [firstMessage],
        });
        expect(chat).not.toHaveProperty("pinned");
        expect(chat).not.toHaveProperty("folderId");
        for (const [field, id] of Object.entries(fields)) {
            if (!field.endsWith("PresetId") && field !== "memoryProfileId" && field !== "bindedPersona") continue;
            if (id === "missing-preset") expect(chat).not.toHaveProperty(field);
            else expect(chat).toHaveProperty(field, id);
        }
    },
);

it("keeps valid folders, drops invalid memos and sealed summaries, and uses the lineage name fallback", async () => {
    const client = await start();
    await seed(client);
    const character = await answer<{ data: object; revision: string }>(
        await client.get("characters", active.characterId),
    );
    await answer(
        await client.put("characters", active.characterId, {
            baseRevision: character.revision,
            data: { ...character.data, chatFolders: [{ id: "kept", name: "Kept" }] },
        }),
    );
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const { sealHypaV3Data } = await import("../../../shared/structuredMemory.ts");
    capturedFields(client, capture.id, {
        name: null,
        folderId: "kept",
        memos: { broken: true },
        hypaV3Data: sealHypaV3Data({ summaries: [] }),
    });
    const result = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id, createdAtLabel: "" }, {}, null),
    );
    expect(result.name).toBe("Harbor");
    const chat = await restoredChat(client, result.chatId);
    expect(chat.folderId).toBe("kept");
    expect(chat).not.toHaveProperty("memos");
    expect(chat).not.toHaveProperty("hypaV3Data");
});

it("rolls back chat creation and order on a failed memory write and retries with fresh event revisions", async () => {
    const client = await start();
    await seed(client);
    const file = join(client.savePath, "data", "resources.sqlite");
    const { pages, events, threads } = memoryRecords(["arrival", "gate"]);
    // Give the events a noninitial revision and a rerecord request that the new chat must not inherit.
    const source = createResourceStore({ file, kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS) });
    try {
        writeMemory(source, active.characterId, active.chatId, { pages, threads });
        writeMemory(source, active.characterId, active.chatId, {
            events: events.map((event) => ({ ...event, rerecord: true })),
        });
    } finally {
        source.close();
    }
    expect(restoredMemory(client, active.chatId).events[0]).toMatchObject({ createdRevision: 2, rerecord: true });
    const { id } = takeCapture(client.context.chatHistory, active.characterId, active.chatId);
    const restore = () => client.json(history("restore"), { id }, {}, null);
    const db = new DatabaseSync(file);
    try {
        const tables = ["chats", "chatOrders", "memory_state", ...Object.values(MEMORY_RECORD_TABLES)];
        const contents = () =>
            Object.fromEntries(
                tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
            );
        const before = contents();
        db.exec(`CREATE TRIGGER refuse_second_event BEFORE INSERT ON memory_events
            WHEN EXISTS (SELECT 1 FROM memory_events WHERE chatSeq = NEW.chatSeq)
            BEGIN SELECT RAISE(ABORT, 'test memory failure'); END`);
        await answer(await restore(), 500);
        expect(contents()).toEqual(before);
    } finally {
        db.exec("DROP TRIGGER IF EXISTS refuse_second_event");
        db.close();
    }
    const result = await answer<ChatHistoryRestoreAnswer>(await restore());
    expect(result.memoryOutcome).toBe("restored");
    expect((await restoredChat(client, result.chatId)).message).toEqual([firstMessage]);
    expect(restoredMemory(client, result.chatId)).toEqual({
        pages,
        events: events.map((event) => ({ ...event, createdRevision: 1 })),
        threads,
        facts: [],
    });
});

it("skips all memory when one captured record is malformed without losing the chat", async () => {
    const client = await start();
    await seed(client);
    const records = memoryRecords([firstMessage.chatId]);
    await answer(await client.json("/api/memory/structured/guide/harbor/restore", records));
    const capture = takeCapture(client.context.chatHistory, active.characterId, active.chatId);
    editHistory(client, (historyDb) => {
        const captureRow = historyDb.prepare("SELECT memory FROM historyCaptures WHERE id = ?").get(capture.id) as {
            memory: string;
        };
        const manifest = JSON.parse(
            (
                historyDb.prepare("SELECT text FROM historyPages WHERE hash = ?").get(captureRow.memory) as {
                    text: string;
                }
            ).text,
        );
        const text = JSON.stringify([JSON.stringify({ id: "bad", title: "Malformed thread" })]);
        const hash = contentPageHash(text);
        historyDb
            .prepare("INSERT INTO historyPages(hash, bytes, text) VALUES (?, ?, ?)")
            .run(hash, Buffer.byteLength(text), text);
        manifest.threads = [hash];
        const manifestText = JSON.stringify(manifest);
        const manifestHash = contentPageHash(manifestText);
        historyDb
            .prepare("INSERT INTO historyPages(hash, bytes, text) VALUES (?, ?, ?)")
            .run(manifestHash, Buffer.byteLength(manifestText), manifestText);
        historyDb.prepare("UPDATE historyCaptures SET memory = ? WHERE id = ?").run(manifestHash, capture.id);
    });
    const skipped = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect(skipped.memoryOutcome).toBe("skipped");
    expect((await restoredChat(client, skipped.chatId)).message).toEqual([firstMessage]);
    expect(restoredMemory(client, skipped.chatId)).toEqual({ pages: [], events: [], threads: [], facts: [] });
});

it("downloads memos only on opt-in and keeps a consistent snapshot through capture deletion", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const memos = { note: { text: "Private", createdAt: 1, updatedAt: 2 } };
    capturedFields(client, capture.id, { memos });
    expect((await captures(client)).captures[0].hasMemos).toBe(true);
    const without = await answer<ChatHistoryEnvelope>(
        await client.json(history("download"), { id: capture.id }, {}, null),
    );
    expect(without.data).not.toHaveProperty("memos");
    const response = await client.json(history("download"), { id: capture.id, includeMemos: true }, {}, null);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    await answer(await client.json(history("delete"), { scope: "captures", ids: [capture.id] }, {}, null));
    const file = await answer<ChatHistoryEnvelope>(response);
    expect(file.data.memos).toEqual(memos);
    expect(file.data.message).toEqual([firstMessage]);
});

it.each(["zstd", "gzip"] as const)("downloads %s with the same decoded bytes as identity", async (encoding) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    capturedFields(client, id, { memos: { note: { text: "Private 한글", createdAt: 1, updatedAt: 2 } } });
    const body = { id, includeMemos: true };
    const identity = await client.json(history("download"), body, { headers: { "accept-encoding": "identity" } }, null);
    expect(identity.status).toBe(200);
    expect(identity.headers.get("content-encoding")).toBeNull();
    expect(identity.headers.get("vary")).toContain("Accept-Encoding");
    const expected = Buffer.from(await identity.arrayBuffer());
    const response = await client.json(history("download"), body, { headers: { "accept-encoding": encoding } }, null);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe(encoding);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(encoding === "zstd" ? zlib.zstdDecompressSync(bytes) : zlib.gunzipSync(bytes)).toEqual(expected);
});

/** Observe the real SQLite readers reaching EOF without consuming the HTTP output. */
function captureSourceEnds(count: number) {
    const open = captureStore.openCapture;
    const opening = vi.spyOn(captureStore, "openCapture");
    return Array.from({ length: count }, () => {
        const ended = deferred();
        opening.mockImplementationOnce((...args) => {
            const capture = open(...args);
            return {
                ...capture,
                async *json(...args) {
                    yield* capture.json(...args);
                    ended.resolve();
                },
            };
        });
        return ended.promise;
    });
}

it.each([
    ["zstd", "read"],
    ["gzip", "cancel"],
] as const)("holds a %s download slot past source EOF until %s", async (encoding, end) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    const sourceEnds = captureSourceEnds(4);
    const responses: Response[] = [];
    const download = () => client.json(history("download"), { id }, { headers: { "accept-encoding": encoding } }, null);
    try {
        for (let i = 0; i < 4; i++) {
            const response = await download();
            responses.push(response);
            expect(response.status).toBe(200);
            expect(response.headers.get("content-encoding")).toBe(encoding);
        }
        await Promise.all(sourceEnds);
        const blocked = await download();
        if (blocked.status === 200) responses.push(blocked);
        expect(blocked.status).toBe(409);
        expect(blocked.headers.get("retry-after")).toBe("5");
        expect(await blocked.json()).toEqual({ error: "running" });
        if (end === "read") {
            const bytes = Buffer.from(await responses[0].arrayBuffer());
            const decoded = encoding === "zstd" ? zlib.zstdDecompressSync(bytes) : zlib.gunzipSync(bytes);
            expect(JSON.parse(decoded.toString()).data.message).toEqual([firstMessage]);
        } else await responses[0].body!.cancel();
        const next = await download();
        responses.push(next);
        expect(next.status).toBe(200);
        const full = await download();
        if (full.status === 200) responses.push(full);
        expect(full.status).toBe(409);
        expect(await full.json()).toEqual({ error: "running" });
    } finally {
        await Promise.allSettled(
            responses.filter((response) => !response.bodyUsed).map((response) => response.body!.cancel()),
        );
    }
});

it.each(["zstd"] as const)("errors a stalled %s download at the deadline after source EOF", async (encoding) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    const sourceEnds = captureSourceEnds(4);
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
        for (let i = 0; i < 4; i++) {
            const response = await client.json(
                history("download"),
                { id },
                { headers: { "accept-encoding": encoding } },
                null,
            );
            expect(response.status).toBe(200);
            expect(response.headers.get("content-encoding")).toBe(encoding);
            readers.push(response.body!.getReader());
        }
        await Promise.all(sourceEnds);
        await vi.advanceTimersByTimeAsync(300_000);
        for (const reader of readers)
            await expect.soft(reader.read()).rejects.toThrow("The capture transfer took too long");
        const file = await answer<ChatHistoryEnvelope>(await client.json(history("download"), { id }, {}, null));
        expect(file.data.message).toEqual([firstMessage]);
    } finally {
        await Promise.allSettled(readers.map((reader) => reader.cancel()));
    }
});

it.each([
    ["zstd", "abort"],
    ["gzip", "shutdown"],
] as const)("releases a %s capture snapshot and transfer on %s", async (encoding, end) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    const entered = deferred();
    const release = deferred();
    const closed = vi.fn();
    const open = captureStore.openCapture;
    vi.spyOn(captureStore, "openCapture").mockImplementationOnce((...args) => {
        const capture = open(...args);
        return {
            ...capture,
            async *json(...args) {
                entered.resolve();
                await release.promise;
                yield* capture.json(...args);
            },
            close() {
                capture.close();
                closed();
            },
        };
    });
    const abort = new AbortController();
    const response = await client.json(
        history("download"),
        { id },
        { signal: abort.signal, headers: { "accept-encoding": encoding } },
        null,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe(encoding);
    const reader = response.body!.getReader();
    const others: Response[] = [];
    try {
        await entered.promise;
        expect(closed).not.toHaveBeenCalled();
        for (let i = 0; i < 3; i++) {
            const other = await client.json(history("download"), { id }, {}, null);
            others.push(other);
            expect(other.status).toBe(200);
        }
        expect(await answer(await client.json(history("download"), { id }, {}, null), 409)).toEqual({
            error: "running",
        });
        if (end === "abort") abort.abort(new Error("client gone"));
        else client.context.beginShutdown();
        await expect(reader.read()).rejects.toBeDefined();
        expect(closed).toHaveBeenCalled();
        if (end === "abort") {
            const next = await client.json(history("download"), { id }, {}, null);
            others.push(next);
            expect(next.status).toBe(200);
        }
    } finally {
        release.resolve();
        await Promise.allSettled([reader.cancel(), ...others.map((other) => other.body!.cancel())]);
    }
    await client.context.dispose();
});

it.each(["download", "restore"])("validates %s requests and missing captures", async (action) => {
    const client = await start();
    expect(await answer(await client.json(history(action), { id: "gone" }, {}, null), 404)).toEqual({
        error: "missing",
    });
    for (const body of [
        {},
        { id: "" },
        { id: "x", extra: true },
        { id: "x", includeMemos: "yes" },
        { id: "x", createdAtLabel: 1 },
    ]) {
        expect(await answer(await client.json(history(action), body, {}, null), 400)).toEqual({
            error: "invalidRequest",
        });
    }
    expect(
        (
            await client.request(
                history(action),
                { method: "POST", body: "x".repeat(65537), headers: { "content-type": "application/json" } },
                null,
            )
        ).status,
    ).toBe(413);
});

it.each(["gone", "group"])("refuses restore when the captured character is %s", async (state) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const character = await answer<{ data: object; revision: string }>(
        await client.get("characters", active.characterId),
    );
    if (state === "gone")
        await answer(await client.remove("characters", active.characterId, `?baseRevision=${character.revision}`));
    else
        await answer(
            await client.put("characters", active.characterId, {
                baseRevision: character.revision,
                data: { ...character.data, type: "group", characters: [] },
            }),
        );
    expect(
        await answer(await client.json(history("restore"), { id: capture.id }, {}, null), state === "gone" ? 404 : 409),
    ).toEqual({ error: state === "gone" ? "characterGone" : "groupArchived" });
});

it("restores captured memory larger than the HTTP memory import limit", async () => {
    const client = await start();
    await seed(client);
    // Individual records fit the store; the complete capture exceeds the HTTP restore body cap.
    const title = "x".repeat(1024 * 1024);
    const db = new DatabaseSync(join(client.savePath, "data/resources.sqlite"));
    try {
        const chat = db.prepare("SELECT seq FROM chats WHERE id = ?").get(active.chatId) as { seq: number };
        const insert = db.prepare("INSERT INTO memory_threads(chatSeq, id, title, state, data) VALUES (?, ?, ?, ?, ?)");
        db.exec("BEGIN");
        for (let i = 0; i < 33; i++)
            insert.run(
                chat.seq,
                `thread-${i}`,
                title,
                "open",
                JSON.stringify({ id: `thread-${i}`, title, who: [], state: "open" }),
            );
        db.exec("COMMIT");
    } finally {
        db.close();
    }
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const result = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect(result.memoryOutcome).toBe("restored");
    const check = new DatabaseSync(join(client.savePath, "data/resources.sqlite"), { readOnly: true });
    try {
        expect(
            check
                .prepare(
                    "SELECT COUNT(*) AS n, SUM(length(t.data)) AS bytes FROM memory_threads t JOIN chats c ON c.seq = t.chatSeq WHERE c.id = ?",
                )
                .get(result.chatId),
        ).toMatchObject({ n: 33, bytes: expect.any(Number) });
    } finally {
        check.close();
    }
});

it.each([true, false])(
    "normalizes file candidates and strips receipts only with memory rows=%s",
    async (memoryRows) => {
        const client = await start();
        await seed(client);
        await answer(await run(client));
        const [capture] = (await captures(client)).captures;
        const { sealHypaV3Data } = await import("../../../shared/structuredMemory.ts");
        capturedFields(client, capture.id, { hypaV3Data: sealHypaV3Data({ summaries: [] }), pinned: true });
        const generationInfo = {
            model: "model",
            outputTokens: 12,
            memory: { state: "skipped", reason: "notAutomatic", pages: [], refused: [], unverified: [], warnings: [] },
        };
        const message = {
            ...firstMessage,
            generationInfo,
            selected: 0,
            candidates: [
                { id: "one", data: "One", generationInfo },
                { id: "two", data: "Two", generationInfo },
            ],
        };
        editHistory(client, (db) => {
            const text = JSON.stringify([message, { ...reply, selected: 200, candidates: [{ id: "invalid" }] }]);
            const hash = contentPageHash(text);
            db.prepare("INSERT INTO historyPages(hash, bytes, text) VALUES (?, ?, ?)").run(
                hash,
                Buffer.byteLength(text),
                text,
            );
            db.prepare("UPDATE historyCaptures SET pages = ?, memoryRows = ? WHERE id = ?").run(
                JSON.stringify([hash]),
                memoryRows ? 1 : 0,
                capture.id,
            );
        });
        const file = await answer<ChatHistoryEnvelope>(
            await client.json(history("download"), { id: capture.id }, {}, null),
        );
        expect(file.data).not.toHaveProperty("hypaV3Data");
        expect(file.data.pinned).toBe(true);
        expect(file).not.toHaveProperty("structuredMemory");
        expect(file.data.message[1]).not.toHaveProperty("candidates");
        expect(file.data.message[1]).not.toHaveProperty("selected");
        for (const entry of [file.data.message[0], ...file.data.message[0].candidates!]) {
            expect(entry.generationInfo).toMatchObject({ model: "model", outputTokens: 12 });
            if (memoryRows) expect(entry.generationInfo).not.toHaveProperty("memory");
            else expect(entry.generationInfo!.memory).toEqual(generationInfo.memory);
        }
        const restored = await answer<ChatHistoryRestoreAnswer>(
            await client.json(history("restore"), { id: capture.id }, {}, null),
        );
        expect(restored.memoryOutcome).toBe("none");
        expect((await restoredChat(client, restored.chatId)).message).toEqual(
            file.data.message.map((message) => (message.candidates ? { ...message, candidatesRevision: 1 } : message)),
        );
    },
);

it("leaves what discarded replies had cost out of a downloaded capture and restores it with the chat", async () => {
    const client = await start();
    await client.create("characters", active.characterId, { chaId: active.characterId, name: "Guide" });
    const cost = { totalUsd: 1, inputUsd: 1, cacheReadUsd: 0, outputUsd: 0, pricingSource: "catalog" };
    const message = [firstMessage, { ...reply, discarded: { cost } }];
    const ops = [{ op: "create", chat: { name: "Harbor", message } }];
    await answer(await client.json("/api/resources/batch", { chats: [{ ...active, baseRevision: null, ops }] }));
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const file = await answer<ChatHistoryEnvelope>(
        await client.json(history("download"), { id: capture.id }, {}, null),
    );
    expect(file.data.message).toEqual([firstMessage, reply]);
    const restored = await answer<ChatHistoryRestoreAnswer>(
        await client.json(history("restore"), { id: capture.id }, {}, null),
    );
    expect((await restoredChat(client, restored.chatId)).message).toEqual(message);
});

it.each(["cancel", "abort", "shutdown"])("releases a streaming capture snapshot on %s", async (end) => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const abort = new AbortController();
    const response = await client.request(
        history("download"),
        { ...json({ id: capture.id }), signal: abort.signal },
        null,
    );
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    if (end === "cancel") await reader.cancel();
    else {
        if (end === "abort") abort.abort(new Error("client gone"));
        else client.context.beginShutdown();
        await expect(reader.read()).rejects.toBeDefined();
    }
    await client.context.dispose();
});

it("shares four capture readers between downloads and restores before opening SQLite snapshots", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    const open = captureStore.openCapture;
    const opening = vi.spyOn(captureStore, "openCapture");
    const actions = ["download", "restore", "download", "restore"] as const;
    const entered = deferred();
    const release = deferred();
    let waiting = 0;
    for (const _action of actions) {
        opening.mockImplementationOnce((...args) => {
            const reader = open(...args);
            return {
                ...reader,
                async preflight(signal) {
                    if (++waiting === actions.length) entered.resolve();
                    await release.promise;
                    return reader.preflight(signal);
                },
            };
        });
    }
    const held = actions.map((action) => client.json(history(action), { id }, {}, null));
    try {
        expect(await Promise.race([entered.promise, ...held])).toBeUndefined();
        for (const action of ["download", "restore"]) {
            const response = await client.json(history(action), { id }, {}, null);
            const body: unknown = await response.json();
            expect.soft(response.status, action).toBe(409);
            expect.soft(response.headers.get("retry-after"), action).toBe("5");
            expect.soft(body, action).toEqual({ error: "running" });
        }
        expect(opening).toHaveBeenCalledTimes(4);
    } finally {
        release.resolve();
        await Promise.all(held.map(async (request) => (await request).arrayBuffer()));
    }
    expect((await Promise.all(held)).map((response) => response.status)).toEqual([200, 200, 200, 200]);
    const restored = await answer<ChatHistoryRestoreAnswer>(await client.json(history("restore"), { id }, {}, null));
    expect(restored.characterId).toBe(active.characterId);
    expect(restored.chatId).not.toBe(active.chatId);
});

it("releases a paused restore reader at the preflight deadline and refuses the restore", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    const entered = deferred();
    const release = deferred();
    const closed = vi.fn();
    const open = captureStore.openCapture;
    vi.spyOn(captureStore, "openCapture").mockImplementationOnce((...args) => {
        const reader = open(...args);
        return {
            ...reader,
            async preflight(signal) {
                const result = await reader.preflight(signal);
                entered.resolve();
                await release.promise;
                return result;
            },
            close() {
                reader.close();
                closed();
            },
        };
    });
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    const pending = client.json(history("restore"), { id }, {}, null);
    try {
        expect(await Promise.race([entered.promise, pending])).toBeUndefined();
        await vi.advanceTimersByTimeAsync(120_000);
        expect.soft(closed).toHaveBeenCalledOnce();
    } finally {
        release.resolve();
    }
    const response = await pending;
    expect.soft(response.status).toBe(503);
    expect.soft(response.headers.get("retry-after")).toBe("5");
    expect(await response.json()).toEqual({ error: "failed" });
});

it("errors an idle capture download at the stream deadline and lets another transfer start", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [{ id }] = (await captures(client)).captures;
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
        for (let i = 0; i < 4; i++) {
            const response = await client.json(history("download"), { id }, {}, null);
            expect(response.status).toBe(200);
            if (!response.body) throw new Error("Missing capture body");
            const reader = response.body.getReader();
            readers.push(reader);
            expect((await reader.read()).done).toBe(false);
        }
        await vi.advanceTimersByTimeAsync(300_000);
        for (const reader of readers)
            await expect.soft(reader.read()).rejects.toThrow("The capture transfer took too long");
        const file = await answer<ChatHistoryEnvelope>(await client.json(history("download"), { id }, {}, null));
        expect(file.data.message).toEqual([firstMessage]);
    } finally {
        await Promise.allSettled(readers.map((reader) => reader.cancel()));
    }
});

it("yields while validating pages and rechecks the character after asynchronous preparation", async () => {
    const client = await start();
    await seed(client);
    await answer(await run(client));
    const [capture] = (await captures(client)).captures;
    const original = captureStore.openCapture;
    const entered = deferred<number>();
    const release = deferred();
    vi.spyOn(captureStore, "openCapture").mockImplementationOnce((...args) => {
        const reader = original(...args);
        return {
            ...reader,
            async preflight(signal) {
                let turns = 0;
                let observer: NodeJS.Immediate = setImmediate(function tick() {
                    turns++;
                    if (turns < 2) observer = setImmediate(tick);
                });
                let result: boolean;
                try {
                    result = await reader.preflight(signal);
                } finally {
                    clearImmediate(observer);
                }
                entered.resolve(turns);
                await release.promise;
                return result;
            },
        };
    });
    const pending = client.json(history("restore"), { id: capture.id }, {}, null);
    let response: Response;
    try {
        const turns = await Promise.race([entered.promise, pending]);
        if (typeof turns !== "number") throw new Error(`Restore ended before preflight completed: ${turns.status}`);
        expect(turns).toBeGreaterThan(1);
        const character = await answer<{ revision: string }>(await client.get("characters", active.characterId));
        await answer(await client.remove("characters", active.characterId, `?baseRevision=${character.revision}`));
    } finally {
        release.resolve();
        response = await pending;
    }
    expect(await answer(response, 404)).toEqual({ error: "characterGone" });
});

it.each(["preflight", "page assembly"] as const)(
    "refuses an old-epoch capture restore after native restore during %s",
    async (phase) => {
        const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
        await seed(client);
        const { snapshot } = await answer<{ snapshot: { id: string } }>(await client.json("/api/backups/snapshot", {}));
        const records = memoryRecords([firstMessage.chatId]);
        await answer(await client.json("/api/memory/structured/guide/harbor/restore", records));
        await answer(await run(client));
        const [capture] = (await captures(client)).captures;

        const entered = deferred();
        const release = deferred();
        const pauseRestore = async () => {
            entered.resolve();
            await release.promise;
        };
        const service = await import("../data/chatHistoryCapture.ts");
        const open = service.openCapture;
        vi.spyOn(service, "openCapture").mockImplementationOnce((...args) => {
            const reader = open(...args);
            return {
                ...reader,
                async preflight(signal) {
                    const hasMemory = await reader.preflight(signal);
                    if (phase === "preflight") await pauseRestore();
                    return hasMemory;
                },
                async *messages(signal) {
                    for await (const page of reader.messages(signal)) {
                        if (phase === "page assembly") await pauseRestore();
                        yield page;
                    }
                },
            };
        });

        const oldEpoch = client.epoch;
        const pending = client.json(history("restore"), { id: capture.id }, {}, null);
        try {
            await Promise.race([
                entered.promise,
                pending.then((response) => {
                    throw new Error(`Restore ended before ${phase}: ${response.status}`);
                }),
            ]);
            const { epoch } = await answer<{ epoch: string }>(
                await client.request(`/api/backups/${snapshot.id}/restore`, { method: "POST" }),
            );
            expect(epoch).not.toBe(oldEpoch);
        } finally {
            release.resolve();
            await pending;
        }
        expect(await answer(await pending, 409)).toEqual({ error: "epochMismatch" });
        await client.readEpoch();
        expect(await answer(await client.get("characters", active.characterId))).toMatchObject({
            data: { chaId: active.characterId },
        });
        const { chatCollections } = await answer<ResourceReadRefsResult>(
            await client.json("/api/resources/read", { chatCollections: [active.characterId] }),
        );
        expect(chatCollections).toEqual([
            expect.objectContaining({
                order: expect.objectContaining({ ids: [active.chatId] }),
                chats: [expect.objectContaining({ id: active.chatId })],
            }),
        ]);
        const db = new DatabaseSync(join(client.savePath, "data", "resources.sqlite"), { readOnly: true });
        try {
            for (const table of [
                "chats",
                "chatOrders",
                "memory_state",
                "memory_pages",
                "memory_events",
                "memory_threads",
            ]) {
                const expected = table === "chats" || table === "chatOrders" ? 1 : 0;
                expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(), table).toEqual({ count: expected });
            }
        } finally {
            db.close();
        }
    },
);
