// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { CHARACTER_TRASH_RETENTION_MS as RETENTION } from "../../../shared/characters.ts";
import { createChangeFeed } from "../data/changeFeed.ts";
import { createCharacterTrashPurge } from "../data/characterTrashPurge.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createResourceTestClient } from "./testSupport.ts";

const NOW = 2_000_000_000_000;
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const characters = kinds.get("characters")!;
beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW }));
afterEach(() => vi.useRealTimers());

function setup(ids = ["c"]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "character-purge-"));
    const file = path.join(dir, "resources.sqlite");
    const clock = { now: NOW };
    const held = new Set<string>();
    const gate = { active: false };
    const feed = createChangeFeed();
    const store = createResourceStore({ file, kinds, feed, now: () => clock.now });
    const purge = createCharacterTrashPurge({ store, gate, characterHeld: (id) => held.has(id), now: () => clock.now });
    onTestFinished(async () => {
        await purge.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    for (const id of ids) {
        store.put(characters, id, { chaId: id, trashTime: 1 }, null);
        store.applyChanges({
            chats: [
                {
                    characterId: id,
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "Keep", message: [] } }],
                },
            ],
        });
    }
    const change = (action: "trash" | "restore", id: string) => {
        const result = store.changeCharacterTrash(
            action,
            { characterId: id, revision: store.get(characters, id)!.revision },
            store.epoch(),
            () => false,
        );
        expect(result).not.toHaveProperty("error");
    };
    return { clock, held, gate, feed, store, purge, file, change };
}

it("keeps the exact retention boundary and cascades deletion one millisecond later", async () => {
    const { clock, store, purge } = setup();
    clock.now = NOW + RETENTION;
    expect(await purge.run()).toBe(0);
    expect(store.get(characters, "c")!.data).toMatchObject({ trashTime: NOW });
    expect(store.chatRevision("c", "k")).not.toBeNull();
    clock.now++;
    expect(await purge.run()).toBe(1);
    expect(store.get(characters, "c")).toBeNull();
    expect(store.chatRevision("c", "k")).toBeNull();
    expect(store.readRefs([], { chatCollections: ["c"] }).chatCollections).toEqual([
        { characterId: "c", chats: [], order: null },
    ]);
});

it("skips generation holds and snapshot maintenance, then deletes on the next eligible run", async () => {
    const { clock, held, gate, store, purge } = setup();
    clock.now += RETENTION + 1;
    held.add("c");
    expect(await purge.run()).toBe(0);
    held.clear();
    gate.active = true;
    await purge.run();
    expect(store.get(characters, "c")).not.toBeNull();
    gate.active = false;
    expect(await purge.run()).toBe(1);
    expect(store.get(characters, "c")).toBeNull();
});

it("rechecks revision and membership after yielding so restored and retrash candidates survive", async () => {
    const { clock, store, feed, purge, change } = setup(["first", "restored", "retrashed"]);
    clock.now += RETENTION + 1;
    onTestFinished(
        feed.subscribe((event) => {
            if (
                event.type !== "change" ||
                !event.changes.resources.some((r) => r.id === "first" && r.revision === null)
            )
                return;
            change("restore", "restored");
            change("restore", "retrashed");
            // Equal timestamps must still invalidate the scan's captured revision.
            clock.now = NOW;
            change("trash", "retrashed");
            clock.now = NOW + RETENTION + 1;
        }),
    );
    expect(await purge.run()).toBe(1);
    expect(store.get(characters, "restored")!.data).not.toHaveProperty("trashTime");
    expect(store.get(characters, "retrashed")!.data).toMatchObject({ trashTime: NOW });
    expect(store.chatRevision("restored", "k")).not.toBeNull();
    expect(store.chatRevision("retrashed", "k")).not.toBeNull();
    expect(await purge.run()).toBe(1);
});

it("stops at maintenance entered between candidate transactions", async () => {
    const { clock, store, feed, purge, gate } = setup(["first", "next"]);
    clock.now += RETENTION + 1;
    onTestFinished(
        feed.subscribe((event) => {
            if (event.type === "change" && event.changes.resources.some((r) => r.id === "first" && r.revision === null))
                gate.active = true;
        }),
    );
    expect(await purge.run()).toBe(1);
    expect(store.get(characters, "next")).not.toBeNull();
    gate.active = false;
    expect(await purge.run()).toBe(1);
});

it("schedules one minute then hourly and cancels timers at shutdown", async () => {
    const { clock, store, purge } = setup();
    purge.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.get(characters, "c")).not.toBeNull();
    clock.now += RETENTION + 1;
    await vi.advanceTimersByTimeAsync(3_600_000 - 1);
    expect(store.get(characters, "c")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get(characters, "c")).toBeNull();
    store.put(characters, "c", { chaId: "c", trashTime: 1 }, null);
    clock.now += RETENTION + 1;
    purge.beginShutdown();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    await purge.run();
    expect(store.get(characters, "c")).not.toBeNull();
});

it("drains an active purge on close before the store closes", async () => {
    const { clock, store, feed, purge } = setup(["first", "next"]);
    clock.now += RETENTION + 1;
    let resolveReached!: () => void;
    const reached = new Promise<void>((resolve) => {
        resolveReached = resolve;
    });
    onTestFinished(
        feed.subscribe((event) => {
            if (event.type === "change" && event.changes.resources.some((r) => r.id === "first" && r.revision === null))
                resolveReached();
        }),
    );
    const running = purge.run();
    await reached;
    await purge.close();
    expect(await Promise.race([running, Promise.resolve("not drained")])).toBe(1);
    expect(store.get(characters, "next")).not.toBeNull();
    await purge.run();
    expect(store.get(characters, "next")).not.toBeNull();
});

it("wires server beginShutdown to stop scheduled character deletion", async () => {
    const client = await createResourceTestClient();
    onTestFinished(() => client.close());
    await client.create("characters", "c", { chaId: "c", trashTime: 1 });
    vi.setSystemTime(NOW + RETENTION + 1);
    client.context.characterTrashPurge.start();
    client.context.beginShutdown();
    await vi.advanceTimersByTimeAsync(60_000);
    await client.context.characterTrashPurge.run();
    await client.context.dispose();
    const reopened = createResourceStore({ file: path.join(client.savePath, "data", "resources.sqlite"), kinds });
    try {
        expect(reopened.get(characters, "c")!.data).toMatchObject({ trashTime: NOW });
    } finally {
        reopened.close();
    }
});

it("checks JSON only on possible trash marks and includes escaped keys in the scan", () => {
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const { store, file } = setup(["trash", "escaped"]);
    const sql = prepare.mock.calls.find(([sql]) => sql.includes("AS trashTime FROM resources"))![0];
    prepare.mockRestore();
    for (let i = 0; i < 8; i++) {
        const id = "active-" + i;
        store.put(characters, id, { chaId: id, desc: "한글".repeat(2000) }, null);
    }
    const db = new DatabaseSync(file);
    try {
        db.prepare(
            String.raw`UPDATE resources SET data = replace(data, '"trashTime"', '"tr\u0061shTime"') WHERE id = 'escaped'`,
        ).run();
        const candidates = store.expiredTrashedCharacters(NOW + RETENTION + 1);
        expect(candidates.map((row) => row.characterId)).toEqual(["trash", "escaped"]);
        // Replay the store's query with a counted json_type on this connection.
        const check = vi.fn((_data, _path) => "integer");
        db.function("json_type", { varargs: true }, check);
        db.prepare(sql).all("characters");
        expect(check).toHaveBeenCalledTimes(2);
    } finally {
        db.close();
    }
});

it("never purges invalid legacy marks or the active zero sentinel", async () => {
    const values = [0, -1, null, "1", "NaN", true, 8_640_000_000_000_001];
    const ids = values.map((_, i) => `legacy-${i}`);
    const { clock, store, purge, file } = setup(ids);
    const db = new DatabaseSync(file);
    try {
        for (const [i, trashTime] of values.entries()) {
            db.prepare("UPDATE resources SET data = ? WHERE kind = 'characters' AND id = ?").run(
                JSON.stringify({ chaId: ids[i], trashTime }),
                ids[i],
            );
        }
    } finally {
        db.close();
    }
    clock.now = 8_640_000_000_000_000;
    expect(store.expiredTrashedCharacters(clock.now)).toEqual([]);
    expect(await purge.run()).toBe(0);
    for (const id of ids) expect(store.chatRevision(id, "k")).not.toBeNull();
    expect(store.listRevisions().resources.filter((r) => r.kind === "characters")).toHaveLength(ids.length);
});
