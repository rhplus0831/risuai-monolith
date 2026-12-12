import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";

export const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
export const characters = kinds.get("characters")!;
export const modules = kinds.get("modules")!;

export const chatCreate = (
    id: string,
    messages: { chatId: string; data: string; role: "user" | "char" }[] = [],
): ChatOp => ({ op: "create", chat: { id, name: id, note: "", localLore: [], message: messages } }) as never;
export const empty = { resources: [], chats: [], chatOrders: [] };

export function createChangeFeedHarness() {
    const stores: ResourceStore[] = [];
    const dirs: string[] = [];

    afterEach(() => {
        for (const store of stores.splice(0)) {
            store.close();
        }
        for (const dir of dirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
        vi.restoreAllMocks();
    });

    function openStore(options: Parameters<typeof createResourceStore>[0]) {
        const store = createResourceStore(options);
        stores.push(store);
        return store;
    }

    function makeTempDir(prefix: string) {
        const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
        dirs.push(dir);
        return dir;
    }

    function setup(file = ":memory:") {
        const feed = createChangeFeed();
        const lock = createGenerationLock();
        const store = openStore({ file, kinds, guard: lock, feed });
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        return { feed, lock, store, events };
    }

    return { setup, openStore, makeTempDir };
}
