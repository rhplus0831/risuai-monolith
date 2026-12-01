// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
    ChatHistoryReadAnswer,
    ChatHistoryStatusAnswer,
} from "../../../shared/chatHistory.ts";
import { RESOURCE_EPOCH_HEADER, type ResourceBatchResult } from "../../../shared/resources.ts";
import { InsufficientStorageError } from "../http/diskSpace.ts";
import * as fileWorker from "../data/chatHistoryFile/runner.ts";
import { parseRestoredRecords } from "../prompt/memory/structured/restore.ts";
import { memoryRecords } from "./memoryFixtures.ts";
import { TEST_INDEX_HTML, createResourceTestClient, json, type ResourceTestClient } from "./testSupport.ts";
import { diskWithFree } from "./assetSweepFixtures.ts";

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
        ["read", json({ id })],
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

    const first = await captures(client, active, { limit: "1" });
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

    const read = await answer<ChatHistoryReadAnswer>(await client.json(history("read"), { id: capture.id }, {}, null));
    expect(read).toMatchObject({
        capture: { id: capture.id, createdAt: now },
        memoryRows: true,
        envelope: {
            type: "risuChat",
            ver: 2,
            data: { id: active.chatId, name: "Harbor", message: [firstMessage] },
            folders: [],
        },
    });
    await expect(validateChatInput(read.envelope.data)).resolves.toBeUndefined();
    expect(read.envelope.structuredMemory).toMatchObject([{ chatId: active.chatId }]);
    expect(parseRestoredRecords(read.envelope.structuredMemory![0])).toEqual({ pages, events, threads });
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
            if (route === "run") {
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

function importFile(client: ResourceTestClient, bytes: Uint8Array, replace = false) {
    return client.request(history(`import${replace ? "?replace=1" : ""}`), { method: "POST", body: bytes }, null);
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
    expect(await answer(await client.json(history("read"), { id: capture.id }, {}, null))).toMatchObject({ capture });
});

it("returns an unprocessable response for a corrupt capture", async () => {
    const client = await start();
    vi.spyOn(client.context.chatHistory, "read").mockReturnValue({ outcome: "corrupt" });

    expect(await answer(await client.json(history("read"), { id: "capture" }, {}, null), 422)).toEqual({
        error: "corrupt",
    });
});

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
    const response = await client.request(
        history("import"),
        {
            method: "POST",
            body: new ReadableStream({ pull }, { highWaterMark: 0 }),
            duplex: "half",
        } as RequestInit,
        null,
    );
    expectHistoryHeaders(response, "import");
    expect(await answer(response, 409)).toEqual({ error: "replaceRequired", captures: 2 });
    expect(pull).not.toHaveBeenCalled();
    expect(await captures(client)).toEqual(before);
    expect(await answer(await importFile(client, file, true))).toMatchObject({ captures: 1, lineages: 1 });
    expect(await captures(client)).toEqual(imported);
    expect(chatIds(await lineages(client))).toEqual([active.chatId]);
    expect(client.context.chatHistory.listCaptures(trashed.characterId, trashed.chatId)).toEqual({
        outcome: "missing",
    });
    for (const capture of [...before.captures, ...other.captures]) {
        expect(client.context.chatHistory.read(capture.id)).toEqual({ outcome: "missing" });
    }
    expect(stagedFiles(client)).toEqual([]);
});

it("rejects duplicate replacement flags without changing the existing captures", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
    await seed(client);
    await answer(await run(client));
    const file = await historyFile(client);
    const before = await captures(client);

    const response = await client.request(history("import?replace=0&replace=1"), { method: "POST", body: file }, null);
    expect(await answer(response, 400)).toEqual({ error: "invalidQuery" });
    expect(await captures(client)).toEqual(before);
});

it("refuses a second replacement import while the first is validating", async () => {
    const client = await start({ assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) } });
    await seed(client);
    await answer(await run(client));
    const file = await historyFile(client);
    const entered = deferred();
    const release = deferred();
    const runWorker = fileWorker.runChatHistoryFileWorker;
    const validate = vi.spyOn(fileWorker, "runChatHistoryFileWorker").mockImplementationOnce(async (task, options) => {
        entered.resolve();
        await release.promise;
        return runWorker(task, options);
    });
    const importing = importFile(client, file, true);
    try {
        await entered.promise;
        expect(await answer(await importFile(client, file, true), 409)).toEqual({ error: "importRunning" });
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
    expect(await answer(await importing, 409)).toEqual({ error: "replaceRequired", captures: 1 });
    expect(await captures(client)).toEqual(before!);
    expect(client.context.chatHistory.writeCount()).toBe(writes!);
    expect(stagedFiles(client)).toEqual([]);
});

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
    for (const declared of [false, true]) {
        const oversized = new Uint8Array(maxImportBytes + 1);
        oversized.set(file);
        const response = await client.request(
            history("import?replace=1"),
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
        history("import?replace=1"),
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
