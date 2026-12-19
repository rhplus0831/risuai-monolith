// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import type { ResourceReadRefsResult } from "../../../shared/resources.ts";
import { createChatLossCapture, type ChatLossCapture } from "../data/chatHistoryLoss.ts";
import { createChatHistoryStore, type ChatHistoryStore } from "../data/chatHistoryStore.ts";
import { createChatTrashPurge } from "../data/chatTrashPurge.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, ResourceBatchConflictError, type ResourceStore } from "../data/resourceStore.ts";
import { diskWithFree } from "./assetSweepFixtures.ts";
import { captureMemoryRows, readCapture } from "./chatHistoryFixtures.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { createResourceTestClient } from "./testSupport.ts";

// The server's synchronous loss hook checks the database directory independently of timed passes.
const freeBytes = vi.hoisted(() => new Map<string, number>());
vi.mock("node:fs", async (importOriginal) => {
    const fs = await importOriginal<typeof import("node:fs")>();
    return {
        ...fs,
        statfsSync(dir: string) {
            const free = freeBytes.get(dir);
            return free === undefined ? fs.statfsSync(dir) : diskWithFree(free);
        },
    };
});

const NOW = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const characters = kinds.get("characters")!;
const ui = kinds.get("ui")!;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function chat(id = "k"): Chat {
    return {
        id,
        name: `Chat ${id}`,
        note: `Committed note ${id}`,
        localLore: [],
        fmIndex: -1,
        message: [
            { chatId: "question", role: "user", data: `Question ${id}` },
            { chatId: "reply", role: "char", data: `Reply ${id}` },
            { chatId: "tail", role: "user", data: `Tail ${id}` },
        ],
    };
}

const envelope = (data: Chat) => ({ type: "risuChat", ver: 2, data, folders: [] });
const group = (chatId: string, baseRevision: string | null, ops: ChatOp[]) => ({
    characterId: "c",
    chatId,
    baseRevision,
    ops,
});
const createChat = (id: string) => group(id, null, [{ op: "create", chat: chat(id) }]);
const replacement = (): Chat => ({ ...chat(), note: "Replacement", message: [] });

function seed(store: ResourceStore) {
    store.applyChanges({
        ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "Guide" } }],
        chats: [createChat("k"), createChat("spare")],
    });
}

function edit(store: ResourceStore, ops: ChatOp[], id = "k") {
    return store.applyChanges({ chats: [group(id, store.chatRevision("c", id), ops)] });
}

function readChat(store: ResourceStore, id = "k") {
    return store.readRefs([], { chats: [{ characterId: "c", id }] }).chats![0];
}

function captures(history: ChatHistoryStore, id = "k") {
    const result = history.listCaptures("c", id);
    if (result.outcome === "missing") return [];
    if (result.outcome !== "ok") throw new Error(`listCaptures: ${result.outcome}`);
    return result.captures;
}

function setUi(store: ResourceStore, data: Record<string, unknown>) {
    const current = store.get(ui, "main")!;
    store.put(ui, "main", { ...(current.data as object), ...data }, current.revision);
}

function fixture(unavailable?: "closed" | "unopenable") {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-chat-history-loss-"));
    const databaseFile = path.join(dir, "resources.sqlite");
    const file = path.join(dir, "history.sqlite");
    let loss: ChatLossCapture | undefined;
    const beforeLoss: { characterId: string; chatId: string; data: unknown }[] = [];
    const store: ResourceStore = createResourceStore({
        file: databaseFile,
        kinds,
        beforeChatLoss: (characterId, chatId) => {
            // The public hook must see this operation's input on the writer's connection.
            const data = store.readRefs([], { chats: [{ characterId, id: chatId }] }).chats![0].data;
            beforeLoss.push({ characterId, chatId, data });
            loss!.beforeChatLoss(characterId, chatId);
        },
    });
    // A directory cannot be opened as a SQLite file, even by a privileged test process.
    if (unavailable === "unopenable") mkdirSync(file);
    const history = createChatHistoryStore({ file, databaseFile, now: () => Date.now(), warn: vi.fn() });
    const log = vi.fn();
    loss = createChatLossCapture({
        history,
        admit: () => true,
        enabled: () => (store.get(ui, "main")!.data as Record<string, unknown>).chatHistoryEnabled !== false,
        log,
    });
    if (unavailable === "closed") history.close();
    onTestFinished(() => {
        history.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    seed(store);
    return { store, history, loss, log, beforeLoss };
}

function changeTrash(store: ResourceStore, action: "trash" | "delete") {
    const result = store.changeChatTrash(
        action,
        { characterId: "c", chatId: "k", revision: store.chatRevision("c", "k")! },
        store.epoch(),
        () => false,
    );
    expect(result).not.toHaveProperty("error");
    return result;
}

it.each([
    "replacement",
    "two-id removal",
    "permanent deletion",
    "hourly trash purge",
    "character deletion through applyChanges",
    "character deletion through ResourceStore.delete",
    "character deletion through Character Trash",
] as const)("captures committed content and changed structured memory before %s", async (operation) => {
    const { store, history, loss, beforeLoss } = fixture();
    expect(history.examine("c", "k", "timed").outcome).toBe("captured");
    const original = captures(history)[0];
    const revision = store.chatRevision("c", "k");
    const page = memoryRecords(["gate"], "The gate has closed").pages[0];
    writeMemory(store, "c", "k", { pages: [page] });
    expect(store.chatRevision("c", "k")).toBe(revision);

    if (operation === "replacement") {
        edit(store, [{ op: "replace", chat: replacement() }]);
        expect(readChat(store).data).toEqual(replacement());
    } else if (operation === "two-id removal") {
        edit(store, [{ op: "remove", ids: ["question", "reply"] }]);
        expect(readChat(store).data).toEqual({ ...chat(), message: [chat().message[2]] });
    } else if (operation === "permanent deletion" || operation === "hourly trash purge") {
        setUi(store, { chatTrashDays: 1 });
        // The first purge leaves this chat alone; it expires before the hourly run.
        vi.setSystemTime(NOW - DAY + 60_001);
        changeTrash(store, "trash");
        vi.setSystemTime(NOW);
        expect(captures(history)).toEqual([original]);
        if (operation === "permanent deletion") {
            changeTrash(store, "delete");
        } else {
            const purge = createChatTrashPurge({ store, gate: { active: false }, uiKind: ui, chatHeld: () => false });
            try {
                purge.start();
                await vi.advanceTimersByTimeAsync(60_000);
                expect(store.chatRevision("c", "k")).not.toBeNull();
                expect(captures(history)).toEqual([original]);
                await vi.advanceTimersByTimeAsync(3_600_000);
            } finally {
                await purge.close();
            }
        }
        expect(readChat(store).data).toBeNull();
    } else {
        const baseRevision = store.get(characters, "c")!.revision;
        if (operation === "character deletion through applyChanges") {
            store.applyChanges({ ops: [{ kind: characters, id: "c", baseRevision, delete: true }] });
        } else if (operation === "character deletion through ResourceStore.delete") {
            store.delete(characters, "c", baseRevision);
        } else {
            const change = (action: "trash" | "delete", revision: string) =>
                store.changeCharacterTrash(action, { characterId: "c", revision }, store.epoch(), () => false);
            const trashed = change("trash", baseRevision);
            if ("error" in trashed) throw new Error(trashed.error);
            expect(readChat(store).data).toEqual(chat());
            expect(readChat(store, "spare").data).toEqual(chat("spare"));
            expect(captures(history)).toEqual([original]);
            expect(captures(history, "spare")).toEqual([]);
            expect(change("delete", trashed.revision)).toMatchObject({ deleted: true });
        }
        expect(store.get(characters, "c")).toBeNull();
        expect(readChat(store).data).toBeNull();
        expect(readChat(store, "spare").data).toBeNull();
        const spare = captures(history, "spare");
        expect(spare).toHaveLength(1);
        expect(spare[0]).toMatchObject({ characterId: "c", chatId: "spare", reason: "beforeLoss" });
        expect(await readCapture(history, spare[0].id)).toEqual(envelope(chat("spare")));
    }

    const saved = captures(history);
    const affected = operation.startsWith("character deletion") ? ["k", "spare"] : ["k"];
    expect(beforeLoss).toEqual(affected.map((id) => ({ characterId: "c", chatId: id, data: chat(id) })));
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ characterId: "c", chatId: "k", reason: "beforeLoss", messageCount: 3 });
    expect(captureMemoryRows(history, saved[0].id)).toBe(1);
    expect(await readCapture(history, saved[0].id)).toEqual({
        ...envelope(chat()),
        structuredMemory: [{ chatId: "k", pages: [page], events: [], threads: [], facts: [] }],
    });
    expect(await readCapture(history, original.id)).toEqual(envelope(chat()));
    if (!operation.startsWith("character deletion")) {
        expect(captures(history, "spare")).toEqual([]);
        expect(readChat(store, "spare").data).toEqual(chat("spare"));
    }
    expect(loss.errors()).toBe(0);
});

it("does not duplicate already captured content even after its revision changes", async () => {
    const { store, history } = fixture();
    expect(history.examine("c", "k", "timed").outcome).toBe("captured");
    const original = captures(history);
    const revision = store.chatRevision("c", "k");
    edit(store, [{ op: "meta", set: { note: chat().note } }]);
    expect(store.chatRevision("c", "k")).not.toBe(revision);
    edit(store, [{ op: "replace", chat: replacement() }]);
    expect(readChat(store).data).toEqual(replacement());
    expect(captures(history)).toEqual(original);
    expect(await readCapture(history, original[0].id)).toEqual(envelope(chat()));
});

it("writes setText and one-id removals without capturing them", () => {
    const { store, history } = fixture();
    edit(store, [{ op: "setText", id: "reply", text: "Edited reply" }]);
    const edited = chat();
    edited.message[1].data = "Edited reply";
    expect(readChat(store).data).toEqual(edited);
    expect(captures(history)).toEqual([]);
    edit(store, [{ op: "remove", ids: ["question"] }]);
    expect(readChat(store).data).toEqual({ ...edited, message: edited.message.slice(1) });
    expect(captures(history)).toEqual([]);
});

it("excludes earlier operations of the same batch from the capture", async () => {
    const { store, history, beforeLoss } = fixture();
    edit(store, [
        { op: "setText", id: "reply", text: "Uncommitted reply" },
        { op: "replace", chat: replacement() },
    ]);
    expect(readChat(store).data).toEqual(replacement());
    const uncommitted = chat();
    uncommitted.message[1].data = "Uncommitted reply";
    expect(beforeLoss).toEqual([{ characterId: "c", chatId: "k", data: uncommitted }]);
    const saved = captures(history);
    expect(saved).toHaveLength(1);
    expect(saved[0].reason).toBe("beforeLoss");
    expect(await readCapture(history, saved[0].id)).toEqual(envelope(chat()));
});

it("rolls back an edit and replacement when reading capture settings fails", () => {
    const { store } = fixture();
    const revision = store.chatRevision("c", "k");
    const error = new Error("Cannot read history settings");
    vi.spyOn(store, "get").mockImplementationOnce(() => {
        throw error;
    });

    expect(() =>
        edit(store, [
            { op: "setText", id: "reply", text: "Uncommitted reply" },
            { op: "replace", chat: replacement() },
        ]),
    ).toThrow(error);
    expect(readChat(store)).toMatchObject({ revision, data: chat() });
});

it("keeps the capture and committed chat when a later operation conflicts", async () => {
    const { store, history } = fixture();
    const revision = store.chatRevision("c", "k");
    expect(() =>
        edit(store, [
            { op: "remove", ids: ["question", "reply"] },
            { op: "append", anchor: { after: "missing" }, messages: [{ chatId: "new", role: "user", data: "New" }] },
        ]),
    ).toThrow(ResourceBatchConflictError);
    expect(readChat(store)).toMatchObject({ revision, data: chat() });
    const saved = captures(history);
    expect(saved).toHaveLength(1);
    expect(saved[0].reason).toBe("beforeLoss");
    expect(await readCapture(history, saved[0].id)).toEqual(envelope(chat()));
});

it.each(["disabled", "closed", "unopenable"] as const)(
    "allows destructive writes without examining history when it is %s",
    (state) => {
        const { store, history, loss, log } = fixture(state === "disabled" ? undefined : state);
        if (state === "disabled") setUi(store, { chatHistoryEnabled: false });
        else expect(history.available()).toBe(false);
        const examine = vi.spyOn(history, "examine");
        edit(store, [{ op: "replace", chat: replacement() }]);
        expect(readChat(store).data).toEqual(replacement());
        changeTrash(store, "trash");
        changeTrash(store, "delete");
        expect(readChat(store).data).toBeNull();
        expect(examine).not.toHaveBeenCalled();
        expect(loss.errors()).toBe(0);
        expect(log).not.toHaveBeenCalled();
        if (state === "disabled") expect(captures(history)).toEqual([]);
    },
);

async function answer<T>(response: Response): Promise<T> {
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return JSON.parse(text) as T;
}

async function serverFixture(free = Number.MAX_SAFE_INTEGER) {
    const client = await createResourceTestClient({
        chatHistoryPass: {
            useWorker: false,
            freeSpace: async () => {},
            databaseBytes: async () => 4096,
            yieldTurn: async () => {},
        },
    });
    const dir = path.join(client.savePath, "data");
    freeBytes.set(dir, free);
    onTestFinished(() => {
        freeBytes.delete(dir);
        return client.close();
    });
    await answer(
        await client.json("/api/resources/batch", {
            ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c" } }],
            chats: [createChat("k"), createChat("spare")],
        }),
    );
    const read = async (id: string) => {
        const result = await answer<ResourceReadRefsResult>(
            await client.json("/api/resources/read", {
                chats: [{ characterId: "c", id }],
            }),
        );
        return result.chats![0];
    };
    return {
        ...client,
        read,
        async edit(id: string, ops: ChatOp[]) {
            const current = await read(id);
            return answer(await client.json("/api/resources/batch", { chats: [group(id, current.revision, ops)] }));
        },
        async setEnabled(enabled: boolean) {
            const current = await answer<{ revision: string; data: object }>(await client.get("ui", "main"));
            await answer(
                await client.put("ui", "main", {
                    baseRevision: current.revision,
                    data: { ...current.data, chatHistoryEnabled: enabled },
                }),
            );
        },
    };
}

it("skips a capture on a full disk even when a timed pass has headroom", async () => {
    const server = await serverFixture(0);
    await server.setEnabled(true);
    await server.edit("k", [{ op: "replace", chat: replacement() }]);
    expect((await server.read("k")).data).toEqual(replacement());
    expect(captures(server.context.chatHistory)).toEqual([]);
    expect(await server.context.chatHistoryPass.run()).toMatchObject({
        outcome: "ran",
        result: { captured: 2, hookErrors: 0, shortage: false },
    });
});

it("uses the server UI setting to capture multi-message removals only while enabled", async () => {
    const server = await serverFixture();
    const history = server.context.chatHistory;
    await server.setEnabled(true);
    await server.edit("k", [{ op: "remove", ids: ["question", "reply"] }]);
    expect((await server.read("k")).data).toEqual({ ...chat(), message: [chat().message[2]] });
    const saved = captures(history);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ characterId: "c", chatId: "k", reason: "beforeLoss" });
    expect(await readCapture(history, saved[0].id)).toEqual(envelope(chat()));
    expect(captures(history, "spare")).toEqual([]);

    await server.setEnabled(false);
    const examine = vi.spyOn(history, "examine");
    await server.edit("spare", [{ op: "remove", ids: ["question", "reply"] }]);
    expect((await server.read("spare")).data).toEqual({ ...chat("spare"), message: [chat("spare").message[2]] });
    expect(examine).not.toHaveBeenCalled();
    expect(captures(history, "spare")).toEqual([]);
    expect(captures(history)).toEqual(saved);
});

it("commits writes despite failed or throwing examines, reports each error in every pass, and logs once", async () => {
    const server = await serverFixture();
    const { chatHistory: history, chatHistoryPass: pass } = server.context;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const examine = vi.spyOn(history, "examine");
    let errors = 0;
    for (const failure of ["failed", "throws"] as const) {
        await server.setEnabled(true);
        examine.mockImplementationOnce(() => {
            if (failure === "throws") throw new Error("History disk failure");
            return { outcome: "failed", error: "History disk failure" };
        });
        const changed = { ...replacement(), note: failure };
        await server.edit("k", [{ op: "replace", chat: changed }]);
        expect((await server.read("k")).data).toEqual(changed);
        expect(captures(history)).toEqual([]);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log.mock.calls[0][0]).toContain("History disk failure");

        // Disable timed captures so these passes report only the hook's failures.
        await server.setEnabled(false);
        errors += 1;
        for (let run = 0; run < 2; run++) {
            expect(await pass.run()).toMatchObject({ outcome: "ran", result: { hookErrors: errors, error: null } });
            expect(history.status()).toMatchObject({ lastPass: { hookErrors: errors, error: null } });
        }
    }
    expect(examine).toHaveBeenCalledTimes(2);
});

it("triggers afterCapture only when beforeChatLoss writes a new capture", () => {
    const outcomes = [
        { outcome: "captured" as const },
        { outcome: "upToDate" as const },
        { outcome: "unchanged" as const },
        { outcome: "missing" as const },
        { outcome: "unavailable" as const },
    ];
    for (const outcome of outcomes) {
        const afterCapture = vi.fn();
        const loss = createChatLossCapture({
            history: {
                available: () => true,
                examine: () => outcome,
            },
            enabled: () => true,
            admit: () => true,
            afterCapture,
        });
        loss.beforeChatLoss("c", "k");
        expect(afterCapture.mock.calls.length, outcome.outcome).toBe(outcome.outcome === "captured" ? 1 : 0);
    }
});
