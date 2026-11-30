import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import type { ChatOp, ChatRecord } from "../../../shared/chats.ts";
import type { BatchConflict } from "../../../shared/resources.ts";
import type { createChangeFeed } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import {
    createResourceStore,
    ResourceBatchConflictError,
    ResourceValidationError,
    type ResourceStore,
} from "../data/resourceStore.ts";

export const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
export const characters = kinds.get("characters")!;

export const stores: ResourceStore[] = [];
const dirs: string[] = [];

export function registerChatStoreHooks() {
    afterEach(() => {
        for (const store of stores.splice(0)) {
            store.close();
        }
        for (const dir of dirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });
}

export function memoryStore() {
    const store = createResourceStore({ file: ":memory:", kinds });
    stores.push(store);
    return store;
}
export function tempDir() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-chat-store-"));
    dirs.push(dir);
    return dir;
}
export function fileStore(dir: string, name = "live.sqlite", feed?: ReturnType<typeof createChangeFeed>) {
    const store = createResourceStore({ file: path.join(dir, name), kinds, feed });
    stores.push(store);
    return store;
}

export const m = (id: string, data = "", role: "user" | "char" = "user") => ({ role, data, chatId: id });
export const group = (chatId: string, baseRevision: string | null, ops: ChatOp[], characterId = "c") => ({
    characterId,
    chatId,
    baseRevision,
    ops,
});
export const order = (baseRevision: string, ids: string[], characterId = "c") => ({ characterId, baseRevision, ids });
export const createCharacter = (id: string, extra: Record<string, unknown> = {}) => ({
    kind: characters,
    id,
    baseRevision: null,
    data: { chaId: id, ...extra },
});
/** The counter at the end of a token, and the same token `n` writes later. */
export const counter = (token: string) => Number(token.slice(token.lastIndexOf(":") + 1));
export const bumped = (token: string, n: number) => token.replace(/:\d+$/, `:${counter(token) + n}`);

export function chat(store: ResourceStore, id: string, characterId = "c"): ChatRecord | null {
    const record = store.readRefs([], { chats: [{ characterId, id }] }).chats[0];
    return record.revision === null ? null : (record as ChatRecord);
}
export const messageIds = (store: ResourceStore, id: string) =>
    chat(store, id)!.data.message.map((x) => x.chatId as string);
export const text = (store: ResourceStore, chatId: string, id: string) =>
    chat(store, chatId)!.data.message.find((x) => x.chatId === id)!.data;
export const orderOf = (store: ResourceStore, characterId = "c") =>
    store.readRefs([], { chatCollections: [characterId] }).chatCollections[0].order;
/** Every stored state a test compares before and after a refused batch. */
export const snapshotState = (store: ResourceStore) => JSON.stringify(store.readKinds([characters], { chats: true }));

export function conflictsOf(fn: () => unknown): BatchConflict[] {
    let error: unknown;
    try {
        fn();
    } catch (e) {
        error = e;
    }
    expect(error).toBeInstanceOf(ResourceBatchConflictError);
    return (error as ResourceBatchConflictError).conflicts;
}
export const rejects = (fn: () => unknown, message: string) => expect(fn).toThrow(new ResourceValidationError(message));

/** A character `c` with chat `k` holding messages a, b, c; returns the chat's token. */
export function seed(store: ResourceStore) {
    const result = store.applyChanges({
        ops: [createCharacter("c")],
        chats: [
            group("k", null, [
                { op: "create", chat: { name: "K", message: [m("a", "A"), m("b", "B"), m("c", "C")] } as never },
            ]),
        ],
    });
    return {
        chat: result.chats[0].revision!,
        order: result.chatOrders[0].revision,
        character: result.results[0].revision!,
    };
}
