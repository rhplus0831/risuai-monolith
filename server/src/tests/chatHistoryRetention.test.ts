// @vitest-environment node
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Chat } from "../../../shared/database.ts";
import { createChatHistoryStore, type ChatHistoryStore } from "../data/chatHistoryStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { newestCapture, readCapture, takeCapture } from "./chatHistoryFixtures.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";

const day = 24 * 60 * 60 * 1000;
const mib = 1024 * 1024;
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const characters = kinds.get("characters")!;

function fixture() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-chat-history-retention-"));
    const file = path.join(dir, "history.sqlite");
    const databaseFile = path.join(dir, "resources.sqlite");
    const store = createResourceStore({ file: databaseFile, kinds });
    const clock = { now: Date.UTC(2026, 0, 1) };
    const histories: ChatHistoryStore[] = [];
    onTestFinished(() => {
        for (const history of histories) history.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });

    function openHistory() {
        const history = createChatHistoryStore({ file, databaseFile, now: () => clock.now, warn: vi.fn() });
        histories.push(history);
        return history;
    }

    return { file, databaseFile, store, clock, openHistory, history: openHistory() };
}

function chat(note = "First note", id = "k"): Chat {
    return {
        id,
        name: "Harbor",
        note,
        localLore: [],
        fmIndex: -1,
        message: [{ role: "user", data: "Where next?", chatId: "question" }],
    };
}

function seed(store: ResourceStore, data = chat(), ...otherChats: Chat[]) {
    store.applyChanges({
        ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "Guide" } }],
        chats: [data, ...otherChats].map((chat) => ({
            characterId: "c",
            chatId: chat.id,
            baseRevision: null,
            ops: [{ op: "create", chat }],
        })),
    });
}

function edit(store: ResourceStore, note: string) {
    store.applyChanges({
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: store.chatRevision("c", "k"),
                ops: [{ op: "meta", set: { note } }],
            },
        ],
    });
}

function capture(history: ChatHistoryStore, chatId = "k", reason: "timed" | "beforeLoss" = "timed") {
    return takeCapture(history, "c", chatId, reason).id;
}

function captureIds(history: ChatHistoryStore) {
    const result = history.listCaptures("c", "k");
    if (result.outcome !== "ok") throw new Error(`Expected captures, got ${result.outcome}`);
    return result.captures.map(({ id }) => id);
}

function countedBytes(history: ChatHistoryStore) {
    const result = history.status();
    if (result.outcome !== "ok") throw new Error(`Expected history status, got ${result.outcome}`);
    return result.countedBytes;
}

function freePages(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count);
    } finally {
        db.close();
    }
}

describe("chat history retention", () => {
    it("installs retention indexes on fresh and pre-index files and selects candidates by indexed ranges", () => {
        const { history, file, openHistory } = fixture();
        const ranges = ["historyCaptures_retention_ordinary", "historyCaptures_retention_beforeLoss"];
        const pins = "historyCaptures_retention_pinned";
        const indexes = [...ranges, pins];
        for (const state of ["fresh", "pre-index"]) {
            const db = new DatabaseSync(file);
            try {
                for (const index of indexes) {
                    expect(
                        db.prepare("SELECT type, tbl_name FROM sqlite_schema WHERE name = ?").get(index),
                        `${state}: ${index}`,
                    ).toEqual({ type: "index", tbl_name: "historyCaptures" });
                    expect(
                        db
                            .prepare(`PRAGMA index_info(${index})`)
                            .all()
                            .map((row) => row.name),
                    ).toEqual(index === pins ? ["pinned"] : ["createdAt", "seq"]);
                    expect(db.prepare("PRAGMA index_list(historyCaptures)").all()).toContainEqual(
                        expect.objectContaining({ name: index, partial: 1 }),
                    );
                }
                expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
                if (state === "fresh") {
                    for (const index of indexes) db.exec(`DROP INDEX ${index}`);
                }
            } finally {
                db.close();
            }
            if (state === "pre-index") break;
            history.close();

            // Observe the SQL handed to SQLite so reverting to the expression sort fails this check too.
            const candidates: string[] = [];
            const prepare = DatabaseSync.prototype.prepare;
            const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
                this: DatabaseSync,
                sql: string,
            ) {
                if (sql.includes("FROM historyCaptures WHERE pinned = 1")) candidates.push(sql);
                if (/FROM historyCaptures c\b/.test(sql) && /WHERE c\.pinned = 0\b/.test(sql) && /LIMIT/.test(sql)) {
                    candidates.push(sql);
                }
                return prepare.call(this, sql);
            });
            try {
                expect(openHistory().status()).toMatchObject({ outcome: "ok" });
            } finally {
                spy.mockRestore();
            }
            const check = new DatabaseSync(file, { readOnly: true });
            try {
                expect(candidates.length).toBeGreaterThan(0);
                const plans = candidates.map((sql) =>
                    check
                        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                        .all(...Array.from(sql.matchAll(/\?/g), () => 0))
                        .map((row) => row.detail)
                        .join("\n"),
                );
                for (const plan of plans) expect(plan).not.toMatch(/TEMP B-TREE/i);
                expect(plans.join("\n")).toContain(`USING COVERING INDEX ${pins}`);
                for (const index of ranges) {
                    expect(plans.join("\n")).toContain(`SEARCH c USING INDEX ${index} (createdAt>?`);
                }
            } finally {
                check.close();
            }
        }
    });

    it("ages out old captures but keeps the newest capture of a living chat", () => {
        const { store, history, clock } = fixture();
        seed(store);
        capture(history);
        clock.now += day;
        edit(store, "Second note");
        const newest = capture(history);
        clock.now += 2 * day;

        expect(history.cleanup({ days: 1, maxMb: 0 })).toMatchObject({ outcome: "ok", aged: 1, trimmed: 0 });
        expect(captureIds(history)).toEqual([newest]);
    });

    it("keeps pinned captures past the age limit, including the newest of an orphaned lineage", () => {
        const { store, history, clock } = fixture();
        seed(store, chat(), chat("Spare note", "spare"));
        const pinned = capture(history);
        expect(history.pin(pinned, true)).toMatchObject({ outcome: "ok", capture: { pinned: true } });
        clock.now += day;
        edit(store, "Second note");
        const newest = capture(history);
        expect(history.pin(newest, true)).toMatchObject({ outcome: "ok", capture: { pinned: true } });
        deleteChatThroughTrash(store, "c", "k");
        expect(history.markOrphans()).toMatchObject({ outcome: "ok", orphaned: 1 });
        clock.now += 2 * day;

        expect(history.cleanup({ days: 1, maxMb: 0 })).toMatchObject({ outcome: "ok", aged: 0 });
        expect(captureIds(history)).toEqual([newest, pinned]);
    });

    it("ages the newest orphaned capture from orphaning and removes its empty lineage", async () => {
        const { store, history, clock } = fixture();
        seed(store, chat(), chat("Spare note", "spare"));
        const newest = capture(history);
        clock.now += 10 * day;
        deleteChatThroughTrash(store, "c", "k");
        expect(history.markOrphans()).toMatchObject({ outcome: "ok", orphaned: 1 });

        clock.now += 2 * day - 1;
        expect(history.cleanup({ days: 2, maxMb: 0 })).toMatchObject({
            outcome: "ok",
            aged: 0,
            lineagesRemoved: 0,
        });
        expect(captureIds(history)).toEqual([newest]);

        clock.now += 2;
        expect(history.cleanup({ days: 2, maxMb: 0 })).toMatchObject({
            outcome: "ok",
            aged: 1,
            lineagesRemoved: 1,
        });
        await expect(readCapture(history, newest)).rejects.toMatchObject({ code: "missing" });
        expect(history.listLineages()).toEqual({ outcome: "ok", lineages: [], next: null });
    });

    it("trims the oldest unprotected captures until the stored page bytes fit the cap", () => {
        const { store, history, clock } = fixture();
        const notes = ["A", "B", "C", "D"].map((letter) => letter.repeat(4 * 1024));
        const expiredNote = "Expired note";
        seed(store, chat(expiredNote));
        const expired = capture(history);
        clock.now += day;
        edit(store, notes[0]);
        const oldest = capture(history);
        const [second, third, fourth, newest] = [...notes.slice(1), notes[0]].map((note) => {
            clock.now += 1;
            edit(store, note);
            return capture(history);
        });
        // The oldest and newest share every page. Removing the oldest frees no counted bytes.
        expect(history.cleanup({ days: 2, maxMb: 0 })).toMatchObject({ outcome: "ok", aged: 0, trimmed: 0 });
        expect(captureIds(history)).toEqual([newest, fourth, third, second, oldest, expired]);
        clock.now += day;
        const bytesFreed = [expiredNote, notes[1], notes[2]].reduce(
            (sum, note) => sum + Buffer.byteLength(JSON.stringify(note)),
            0,
        );
        // Leave room for the shared note, the fourth note, and the unchanged pages.
        const capBytes = countedBytes(history) - bytesFreed;

        expect(history.cleanup({ days: 2, maxMb: capBytes / mib })).toMatchObject({
            outcome: "ok",
            aged: 1,
            trimmed: 3,
            bytesFreed,
            overCap: false,
        });
        expect(captureIds(history)).toEqual([newest, fourth]);
        expect(countedBytes(history)).toBe(capBytes);
    });

    it("reports an over-cap history while keeping pins and the newest active and trashed captures", async () => {
        const { store, history, clock } = fixture();
        seed(store, chat("Pinned note"), chat("Trashed note", "trashed"));
        const pinned = capture(history);
        expect(history.pin(pinned, true)).toMatchObject({ outcome: "ok", capture: { pinned: true } });
        const trashed = capture(history, "trashed");
        expect(
            store.changeChatTrash(
                "trash",
                { characterId: "c", chatId: "trashed", revision: store.chatRevision("c", "trashed")! },
                store.epoch(),
                () => false,
            ),
        ).toMatchObject({ trashedAt: expect.any(Number) });
        clock.now += day;
        edit(store, "Newest active note");
        const active = capture(history);
        clock.now += 2 * day;

        expect(history.cleanup({ days: 1, maxMb: 1 / mib })).toMatchObject({
            outcome: "ok",
            aged: 0,
            trimmed: 0,
            overCap: true,
        });
        expect(captureIds(history)).toEqual([active, pinned]);
        expect(await readCapture(history, trashed)).toMatchObject({ data: { note: "Trashed note" } });
        expect(history.status()).toMatchObject({ outcome: "ok", captures: 3, overCap: true });
    });

    it("crosses candidate batches and both priority groups, stopping at the shortest prefix before reporting protected overflow", async () => {
        const { store, history, clock } = fixture();
        const notes = Array.from({ length: 257 }, (_, i) => `Ordinary ${String(i).padStart(3, "0")}`);
        seed(store, chat(notes[0]), chat("Newest ordinary", "spare"));
        capture(history); // The first capture belongs to the ordinary group too.
        const newestOrdinary = capture(history, "spare");
        for (const note of notes.slice(1)) {
            edit(store, note);
            capture(history);
        }
        edit(store, "Pinned ordinary");
        const pinnedOrdinary = capture(history);
        expect(history.pin(pinnedOrdinary, true)).toMatchObject({ outcome: "ok" });
        edit(store, "Pinned before loss");
        const pinnedLoss = capture(history, "k", "beforeLoss");
        expect(history.pin(pinnedLoss, true)).toMatchObject({ outcome: "ok" });

        // Before-loss captures are older than every ordinary capture. Insert the later date first
        // so both createdAt ordering and the seq tie-break are observable after crossing groups.
        clock.now -= 1;
        edit(store, "Later loss");
        const laterLoss = capture(history, "k", "beforeLoss");
        clock.now -= 1;
        edit(store, "Oldest loss");
        capture(history, "k", "beforeLoss");
        edit(store, "Tied loss");
        const tiedLoss = capture(history, "k", "beforeLoss");
        clock.now += 3;
        edit(store, "Newest before loss");
        const newestLoss = capture(history, "k", "beforeLoss");

        // Every changed note owns one page; all other pages are still referenced by survivors.
        const bytesFreed = [...notes, "Oldest loss"].reduce(
            (sum, note) => sum + Buffer.byteLength(JSON.stringify(note)),
            0,
        );
        const capBytes = countedBytes(history) - bytesFreed;
        const liveChats = new Set([JSON.stringify(["c", "k"]), JSON.stringify(["c", "spare"])]);
        expect(history.cleanup({ days: 365, maxMb: capBytes / mib, liveChats })).toMatchObject({
            outcome: "ok",
            aged: 0,
            trimmed: 258,
            bytesFreed,
            overCap: false,
        });
        expect(captureIds(history)).toEqual([newestLoss, tiedLoss, laterLoss, pinnedLoss, pinnedOrdinary]);
        expect(await readCapture(history, newestOrdinary)).toMatchObject({ data: { note: "Newest ordinary" } });
        expect(history.status()).toMatchObject({ outcome: "ok", captures: 6, countedBytes: capBytes, overCap: false });

        // Ordinary candidates now consist only of a protected newest capture, but before-loss
        // candidates still have two deletable rows. Overflow is true only after those are gone.
        expect(history.cleanup({ days: 365, maxMb: 1 / mib, liveChats })).toMatchObject({
            outcome: "ok",
            aged: 0,
            trimmed: 2,
            overCap: true,
        });
        expect(captureIds(history)).toEqual([newestLoss, pinnedLoss, pinnedOrdinary]);
        expect(await readCapture(history, newestOrdinary)).toMatchObject({ data: { note: "Newest ordinary" } });
        expect(history.status()).toMatchObject({ outcome: "ok", captures: 4, overCap: true });
    });

    it("accepts 200 pins and refuses to pin a 201st capture", async () => {
        const { store, history } = fixture();
        seed(store);
        for (let i = 0; i < 200; i += 1) {
            edit(store, `Note ${i}`);
            const id = capture(history);
            expect(history.pin(id, true)).toMatchObject({ outcome: "ok", capture: { id, pinned: true } });
        }
        edit(store, "One more note");
        const extra = capture(history);

        expect(history.pin(extra, true)).toEqual({ outcome: "pinLimit" });
        expect(newestCapture(history, "c", "k")).toMatchObject({ id: extra, pinned: false });
        expect(await readCapture(history, extra)).toMatchObject({ data: { note: "One more note" } });
    });

    it("leaves history intact when the resource store cannot be read", async () => {
        const { store, history, clock, databaseFile, openHistory } = fixture();
        seed(store);
        const old = capture(history);
        clock.now += day;
        edit(store, "Second note");
        const newest = capture(history);
        clock.now += 2 * day;
        history.close();
        store.close();
        renameSync(databaseFile, `${databaseFile}.offline`);
        const reopened = openHistory();

        const result = reopened.cleanup({ days: 1, maxMb: 1 / mib });
        expect(await readCapture(reopened, old)).toMatchObject({ data: chat() });
        expect(await readCapture(reopened, newest)).toMatchObject({ data: chat("Second note") });
        expect(result).toMatchObject({ outcome: "failed" });
    });

    it("yields after a bounded vacuum step, stops on request, and reclaims the rest on resumption", async () => {
        const { store, history, clock, file } = fixture();
        seed(store, chat("A".repeat(32 * 1024)));
        capture(history);
        clock.now += day;
        edit(store, "Small note");
        capture(history);
        clock.now += 2 * day;
        expect(history.cleanup({ days: 1, maxMb: 0 })).toMatchObject({ outcome: "ok", aged: 1 });
        const before = freePages(file);
        expect(before).toBeGreaterThan(1);

        let yielded = false;
        expect(
            await history.incrementalVacuum({
                stepPages: 1,
                shouldStop: () => yielded,
                yieldTurn: async () => {
                    yielded = true;
                },
            }),
        ).toEqual({ outcome: "ok", pagesFreed: 1, complete: false });
        expect(freePages(file)).toBe(before - 1);

        expect(await history.incrementalVacuum({ stepPages: 1, yieldTurn: async () => {} })).toEqual({
            outcome: "ok",
            pagesFreed: before - 1,
            complete: true,
        });
        expect(freePages(file)).toBe(0);
    });

    it("skips redundant overCap metadata writes when overCap is unchanged across cleanup passes", () => {
        const { store, history, file } = fixture();
        seed(store, chat("Note under cap"));
        capture(history);
        const observer = new DatabaseSync(file, { readOnly: true });
        onTestFinished(() => observer.close());
        const dataVersion = () =>
            (observer.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;

        const beforeUnder = dataVersion();
        expect(history.cleanup({ days: 30, maxMb: 10 })).toMatchObject({ outcome: "ok", overCap: false });
        expect(dataVersion()).toBe(beforeUnder);
        expect(history.cleanup({ days: 30, maxMb: 10 })).toMatchObject({ outcome: "ok", overCap: false });
        expect(dataVersion()).toBe(beforeUnder);

        expect(history.cleanup({ days: 30, maxMb: 1 / mib })).toMatchObject({ outcome: "ok", overCap: true });
        const afterOver = dataVersion();
        expect(afterOver).not.toBe(beforeUnder);
        expect(history.status()).toMatchObject({ outcome: "ok", overCap: true });

        expect(history.cleanup({ days: 30, maxMb: 1 / mib })).toMatchObject({ outcome: "ok", overCap: true });
        expect(dataVersion()).toBe(afterOver);

        expect(history.cleanup({ days: 30, maxMb: 10 })).toMatchObject({ outcome: "ok", overCap: false });
        expect(dataVersion()).not.toBe(afterOver);
        expect(history.status()).toMatchObject({ outcome: "ok", overCap: false });
    });
});
