// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createChangeFeed } from "../data/changeFeed.ts";
import {
    chat,
    createCharacter,
    fileStore,
    group,
    m,
    memoryStore,
    registerChatStoreHooks,
    tempDir,
} from "./chatStoreHarness.ts";

registerChatStoreHooks();

describe("windowed chat reads and byte budget", () => {
    it("bounds oversized chat open to the response byte budget, pages older/newer, centers on target, and keeps oversized single rows readable", () => {
        const store = memoryStore();
        const messages = Array.from({ length: 40 }, (_, i) => m(`m-${i}`, `${i}:` + "x".repeat(400)));
        const created = store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: {
                            name: "Large",
                            note: "keep-note",
                            message: messages,
                            memos: {
                                memo1: { text: "M".repeat(2000), createdAt: 1, updatedAt: 1 },
                                memo2: { text: "N".repeat(2000), createdAt: 2, updatedAt: 2 },
                            },
                            oocLog: {
                                ooc1: {
                                    id: "ooc1",
                                    segment: "seg1",
                                    anchorMessageId: null,
                                    question: "Q".repeat(2000),
                                    answer: "A".repeat(2000),
                                    time: 1,
                                },
                            },
                        } as never,
                    },
                ]),
            ],
        });
        const rev = created.chats[0].revision!;

        // Tight budget admits a bounded tail slice instead of all 40 messages.
        const tailRead = store.readRefsWithinBudget(
            [],
            { chatWindows: [{ characterId: "c", id: "k", limit: 40, omitHeavyMeta: true }] },
            2500,
        );
        const tail = tailRead.chatWindows?.[0];
        expect(tail && "totalMessages" in tail).toBe(true);
        if (!tail || !("totalMessages" in tail)) throw new Error("expected window");
        expect(tail.totalMessages).toBe(40);
        expect(tail.data.message.length).toBeGreaterThan(0);
        expect(tail.data.message.length).toBeLessThan(10);
        expect(tail.data.message.at(-1)?.chatId).toBe("m-39");
        expect(tail.hasOlder).toBe(true);
        expect(tail.hasNewer).toBe(false);
        expect(tail.omittedMeta).toEqual(["memos", "oocLog"]);
        expect(tail.data.memos).toBeUndefined();
        expect(tail.data.oocLog).toBeUndefined();
        expect(tail.memoCount).toBe(2);
        expect(tail.oocCount).toBe(1);

        // Paging older with beforeIndex returns the immediately preceding contiguous slice.
        const olderRead = store.readRefsWithinBudget(
            [],
            {
                chatWindows: [
                    { characterId: "c", id: "k", beforeIndex: tail.startIndex, limit: 10, omitHeavyMeta: true },
                ],
            },
            2500,
        );
        const older = olderRead.chatWindows?.[0];
        expect(older && "totalMessages" in older).toBe(true);
        if (!older || !("totalMessages" in older)) throw new Error("expected older window");
        expect(older.startIndex + older.data.message.length).toBe(tail.startIndex);
        expect(older.hasNewer).toBe(true);

        // Centering on an old message id returns a bounded window containing that message.
        const targetRead = store.readRefsWithinBudget(
            [],
            { chatWindows: [{ characterId: "c", id: "k", messageId: "m-5", limit: 20, omitHeavyMeta: true }] },
            2500,
        );
        const target = targetRead.chatWindows?.[0];
        expect(target && "totalMessages" in target).toBe(true);
        if (!target || !("totalMessages" in target)) throw new Error("expected target window");
        expect(target.data.message.some((row) => row.chatId === "m-5")).toBe(true);
        expect(target.data.message.length).toBeLessThan(10);

        // Requesting past the end returns an empty slice instead of duplicating the last message.
        const pastEnd = store.readRefsWithinBudget(
            [],
            { chatWindows: [{ characterId: "c", id: "k", startIndex: 40, limit: 10, omitHeavyMeta: true }] },
            2500,
        ).chatWindows?.[0];
        expect(pastEnd && "totalMessages" in pastEnd).toBe(true);
        if (!pastEnd || !("totalMessages" in pastEnd)) throw new Error("expected pastEnd window");
        expect(pastEnd.data.message).toEqual([]);
        expect(pastEnd.startIndex).toBe(40);
        expect(pastEnd.hasOlder).toBe(true);
        expect(pastEnd.hasNewer).toBe(false);

        // One single row larger than the budget remains readable.
        const tinyBudget = store.readRefsWithinBudget(
            [],
            { chatWindows: [{ characterId: "c", id: "k", limit: 10, omitHeavyMeta: true }] },
            50,
        ).chatWindows?.[0];
        expect(tinyBudget && "totalMessages" in tinyBudget).toBe(true);
        if (!tinyBudget || !("totalMessages" in tinyBudget)) throw new Error("expected tinyBudget window");
        expect(tinyBudget.data.message.map((row) => row.chatId)).toEqual(["m-39"]);

        // Heavy metadata hydrates on demand via chatRows at the held revision.
        const hydrated = store.readRefs([], {
            chatRows: [{ characterId: "c", id: "k", revision: rev, messageIds: [], meta: ["memos", "oocLog"] }],
        }).chatRows?.[0];
        expect(hydrated && "metaFields" in hydrated).toBe(true);
        if (!hydrated || !("metaFields" in hydrated)) throw new Error("expected metaFields");
        expect(Object.keys((hydrated.metaFields?.set.memos ?? {}) as Record<string, unknown>)).toEqual([
            "memo1",
            "memo2",
        ]);
        expect(Object.keys((hydrated.metaFields?.set.oocLog ?? {}) as Record<string, unknown>)).toEqual(["ooc1"]);
    });

    it("reports zero memoCount and oocCount when absent or null", () => {
        const store = memoryStore();
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { name: "Plain", message: [m("a", "A")] } as never }])],
        });
        const win = store.readRefsWithinBudget(
            [],
            { chatWindows: [{ characterId: "c", id: "k", omitHeavyMeta: true }] },
            100_000,
        ).chatWindows?.[0];
        expect(win && "totalMessages" in win).toBe(true);
        if (!win || !("totalMessages" in win)) throw new Error("expected window");
        expect(win.memoCount).toBe(0);
        expect(win.oocCount).toBe(0);
    });
});

describe("targeted metadata writes", () => {
    it("patches targeted fields without disturbing cold metadata or untouched summary fields, honors expectFolderId, and publishes field deltas", () => {
        const feed = createChangeFeed();
        const store = fileStore(tempDir(), "targeted.sqlite", feed);
        const hugeMemos = Object.fromEntries(
            Array.from({ length: 20 }, (_, i) => [
                `memo-${i}`,
                { text: "M".repeat(2000), createdAt: i + 1, updatedAt: i + 1 },
            ]),
        );
        const created = store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: {
                            name: "Original Name",
                            note: "Original Note",
                            folderId: "folder-a",
                            fmIndex: 2,
                            message: [m("a", "A")],
                            memos: hugeMemos,
                        } as never,
                    },
                ]),
            ],
        });
        const rev1 = created.chats[0].revision!;

        // 1. Targeted write with a stale base revision (patchBase === null) must preserve untouched summary fields.
        const revAfterAppend = store.applyChanges({
            chats: [group("k", rev1, [{ op: "append", anchor: { end: true }, messages: [m("b", "B")] }])],
        }).chats[0].revision!;
        const rev2 = store.applyChanges({
            chats: [
                group("k", rev1, [{ op: "meta", set: { note: "Updated Note" }, unset: [], merge: {}, mergeUnset: {} }]),
            ],
        }).chats[0].revision!;
        expect(rev2).not.toBe(revAfterAppend);
        const summaryAfterStaleBase = store.readRefs([], { chatSummaries: [{ characterId: "c", id: "k" }] })
            .chatSummaries?.[0];
        expect(summaryAfterStaleBase).toMatchObject({
            name: "Original Name",
            folderId: "folder-a",
            fmIndex: 2,
        });

        // 2. expectFolderId only unsets folderId when folderId matches.
        const skipped = store.applyChanges({
            chats: [
                group("k", rev2, [
                    {
                        op: "meta",
                        expectFolderId: "wrong-folder",
                        set: {},
                        unset: ["folderId"],
                        merge: {},
                        mergeUnset: {},
                    },
                ]),
            ],
        });
        expect(skipped.chats[0].revision).toBe(rev2);
        expect(chat(store, "k")!.data.folderId).toBe("folder-a");

        const events: unknown[] = [];
        const stop = feed.subscribe((event) => events.push(event));
        const applied = store.applyChanges({
            chats: [
                group("k", rev2, [
                    {
                        op: "meta",
                        set: { name: "Renamed" },
                        unset: [],
                        merge: {},
                        mergeUnset: {},
                    },
                ]),
            ],
        });
        stop();
        expect(applied.chats[0].revision).not.toBe(rev2);
        expect(chat(store, "k")!.data.name).toBe("Renamed");
        expect(chat(store, "k")!.data.note).toBe("Updated Note");
        expect(chat(store, "k")!.data.folderId).toBe("folder-a");
        expect(Object.keys(chat(store, "k")!.data.memos ?? {})).toHaveLength(20);

        // Feed entry should carry compact metaFields delta, not the 40KB cold memos blob.
        const serialized = JSON.stringify(events);
        expect(serialized).toContain("Renamed");
        expect(serialized).toContain("metaFields");
        expect(serialized.length).toBeLessThan(2000);
        expect(rev1).not.toBe(applied.chats[0].revision);
    });
});
