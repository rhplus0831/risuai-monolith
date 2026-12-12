// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { ChatGroup } from "../../../shared/chats.ts";
import type { ChatWindowRequest, ResourceBatchResult, ResourceReadRefsResult } from "../../../shared/resources.ts";
import { createChangeFeed } from "../data/changeFeed.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import { registerResourceRoutes } from "../routes/resources.ts";
import type { AppEnv } from "../types.ts";
import {
    chat,
    createCharacter,
    fileStore,
    group,
    kinds,
    m,
    memoryStore,
    messageIds,
    registerChatStoreHooks,
    tempDir,
} from "./chatStoreHarness.ts";

registerChatStoreHooks();

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function resourcePost(store: ResourceStore) {
    const app = new Hono<AppEnv>();
    registerResourceRoutes(app, {
        store,
        kinds,
        auth: { checkAuth: async () => null } as unknown as Parameters<typeof registerResourceRoutes>[1]["auth"],
        limiter: async (_c, next) => {
            await next();
        },
        maintenance: { active: false, assertOpen() {}, enter: () => () => {} },
    });
    return (path: string, body: unknown) =>
        app.request(path, {
            method: "POST",
            headers: { "content-type": "application/json", "x-resource-epoch": store.epoch() },
            body: JSON.stringify(body),
        });
}

it.each(["kept", "duplicate"] as const)(
    "omits only unchanged message IDs on create, replace and retry with %s IDs",
    async (mode) => {
        const store = memoryStore();
        store.applyChanges({ ops: [createCharacter("c")] });
        const post = resourcePost(store);
        const send = async (change: ChatGroup) => {
            const response = await post("/api/resources/batch", { chats: [change] });
            expect(response.status).toBe(200);
            return ((await response.json()) as ResourceBatchResult).chats![0];
        };
        const attempts = [];
        for (const op of ["create", "replace"] as const) {
            const id = op === "create" ? "a" : "x";
            const message = [m(id, "first"), m(mode === "duplicate" ? id : "b", op)];
            const change: ChatGroup = {
                ...group("k", store.chatRevision("c", "k"), [
                    { op, chat: { name: "K", note: "", localLore: [], message } },
                ]),
                groupId: op,
                omitUnchangedMessageIds: true,
            };
            const applied = await send(change);
            attempts.push({ change, applied });
            expect(applied.revision).toBe(store.chatRevision("c", "k"));
            const ids = messageIds(store, "k");
            if (mode === "kept") {
                expect(ids).toEqual([id, "b"]);
                expect(applied, op).not.toHaveProperty("messageIds");
            } else {
                expect(ids).toEqual([id, expect.any(String)]);
                expect(ids[1]).not.toBe(id);
                expect(applied.messageIds, op).toEqual(ids);
            }
        }
        // The create receipt must still carry its original corrections after the transcript changed.
        for (const { change, applied } of attempts) {
            expect(await send({ ...change, retry: true }), change.groupId).toEqual(applied);
        }
    },
);

describe("windowed chat reads and byte budget", () => {
    it.each(["matching revision", "omitAllMeta"] as const)(
        "omits every metadata field at zero byte cost with %s, while ordinary and mismatched reads retain it",
        (mode) => {
            const store = memoryStore();
            const meta = {
                id: "k",
                name: "Memory",
                note: "keep",
                localLore: [],
                fmIndex: -1,
                supaMemoryData: "S".repeat(1024 * 1024),
                hypaV3Data: { summaries: [{ text: "H".repeat(1024 * 1024), chatMemos: ["a"], isImportant: false }] },
                memos: { memo: { text: "Memo", createdAt: 1, updatedAt: 1 } },
                oocLog: { q: { id: "q", segment: "s", anchorMessageId: null, question: "Q", answer: "A", time: 1 } },
            };
            const messages = [m("a", "界"), m("b", "文"), m("c", "語")];
            const created = store.applyChanges({
                ops: [createCharacter("c")],
                chats: [group("k", null, [{ op: "create", chat: { ...meta, message: messages } }])],
            });
            const revision = created.chats[0].revision!;
            const read = (flags: Partial<ChatWindowRequest>, budget: number) =>
                store.readRefsWithinBudget(
                    [],
                    { chatWindows: [{ characterId: "c", id: "k", startIndex: 0, limit: 3, ...flags }] },
                    budget,
                ).chatWindows![0];
            const twoRows = jsonBytes(messages[0]) + jsonBytes(messages[1]);
            const flags: Partial<ChatWindowRequest> =
                mode === "matching revision"
                    ? { metaIfNotRevision: revision, omitHeavyMeta: true }
                    : { omitAllMeta: true, metaIfNotRevision: "different-revision", omitMeta: ["memos"] };
            const omitted = read(flags, twoRows);
            expect(omitted).toMatchObject({
                revision,
                trashedAt: null,
                metaOmitted: true,
                omittedMeta: [],
                memoCount: 1,
                oocCount: 1,
                totalMessages: 3,
                startIndex: 0,
                hasOlder: false,
                hasNewer: true,
            });
            expect(omitted.data).toEqual({ message: messages.slice(0, 2) });
            expect(read(flags, twoRows - 1).data).toEqual({ message: [messages[0]] });

            for (const ordinary of [{}, { omitAllMeta: false }, { metaIfNotRevision: "different-revision" }]) {
                const answer = read(ordinary, jsonBytes(meta) + twoRows);
                expect(answer).not.toHaveProperty("metaOmitted");
                expect(answer.data).toEqual({ ...meta, message: messages.slice(0, 2) });
                // The same row-only allowance cannot pay for metadata and a second row.
                expect(read(ordinary, twoRows).data?.message).toEqual([messages[0]]);
            }
        },
    );

    it("validates and honors metadata omission flags on the resource read route", async () => {
        const store = memoryStore();
        const created = store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    { op: "create", chat: { id: "k", name: "K", note: "", localLore: [], message: [m("a")] } },
                ]),
            ],
        });
        const revision = created.chats[0].revision!;
        const post = resourcePost(store);
        const read = (flags: object) =>
            post("/api/resources/read", { refs: [], chatWindows: [{ characterId: "c", id: "k", ...flags }] });
        for (const flags of [
            { omitAllMeta: "true" },
            { omitAllMeta: 0 },
            { omitAllMeta: null },
            { metaIfNotRevision: true },
            { metaIfNotRevision: null },
            { metaIfNotRevision: "" },
            { metaIfNotRevision: "r".repeat(257) },
        ])
            expect((await read(flags)).status, JSON.stringify(flags)).toBe(400);
        for (const [flags, omitted] of [
            [{ omitAllMeta: false }, false],
            [{ omitAllMeta: true }, true],
            [{ metaIfNotRevision: "r".repeat(256) }, false],
            [{ metaIfNotRevision: revision }, true],
        ] as const) {
            const response = await read(flags);
            expect(response.status).toBe(200);
            const answer = ((await response.json()) as ResourceReadRefsResult).chatWindows![0];
            if (omitted) {
                expect(answer).toMatchObject({ revision, metaOmitted: true });
                expect(answer.data).toEqual({ message: [m("a")] });
            } else {
                expect(answer).not.toHaveProperty("metaOmitted");
                expect(answer.data?.name).toBe("K");
            }
        }
    });

    it("starts at fromMessageId and falls back to a clamped index or the last 80 rows after deletion", () => {
        const store = memoryStore();
        const messages = Array.from({ length: 90 }, (_, i) => m(`m-${i}`));
        const created = store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { message: messages } as never }])],
        });
        const read = (request: Partial<ChatWindowRequest>) =>
            store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", fromMessageId: "m-5", ...request }] })
                .chatWindows?.[0];

        expect(read({})).toMatchObject({
            startIndex: 5,
            totalMessages: 90,
            hasOlder: true,
            hasNewer: true,
            data: { message: messages.slice(5, 85) },
        });
        // A surviving anchor wins over startIndex; beforeIndex remains an exclusive end.
        expect(read({ startIndex: 1, beforeIndex: 8, limit: 10 })).toMatchObject({
            startIndex: 5,
            hasNewer: true,
            data: { message: messages.slice(5, 8) },
        });
        expect(read({ beforeIndex: 8, limit: 2 })).toMatchObject({
            startIndex: 5,
            data: { message: messages.slice(5, 7) },
        });

        store.applyChanges({ chats: [group("k", created.chats[0].revision!, [{ op: "remove", ids: ["m-5"] }])] });
        expect(read({ startIndex: 4, beforeIndex: 7, limit: 10 })).toMatchObject({
            startIndex: 4,
            totalMessages: 89,
            hasOlder: true,
            hasNewer: true,
            data: { message: [messages[4], messages[6], messages[7]] },
        });
        expect(read({})).toMatchObject({
            startIndex: 9,
            totalMessages: 89,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(10) },
        });
        expect(read({ startIndex: -1, limit: 2 })).toMatchObject({
            startIndex: 0,
            hasOlder: false,
            hasNewer: true,
            data: { message: messages.slice(0, 2) },
        });
        expect(read({ startIndex: 100 })).toMatchObject({
            startIndex: 89,
            hasOlder: true,
            hasNewer: false,
            data: { message: [] },
        });
    });

    it("admits fromMessageId rows forward to the byte boundary and keeps an oversized first row", () => {
        const store = memoryStore();
        const meta = { id: "k", name: "Forward", note: "", localLore: [], fmIndex: -1 };
        const messages = Array.from({ length: 5 }, (_, i) => m(`m-${i}`, "界"));
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { ...meta, message: messages } }])],
        });
        const read = (budget: number) =>
            store.readRefsWithinBudget(
                [],
                { chatWindows: [{ characterId: "c", id: "k", fromMessageId: "m-1", limit: 4 }] },
                budget,
            ).chatWindows?.[0];
        const twoRows = jsonBytes(meta) + jsonBytes(messages[1]) + jsonBytes(messages[2]);

        expect(read(twoRows)).toMatchObject({
            startIndex: 1,
            totalMessages: 5,
            hasOlder: true,
            hasNewer: true,
            data: { message: messages.slice(1, 3) },
        });
        for (const budget of [twoRows - 1, 1]) {
            expect(read(budget), `budget ${budget}`).toMatchObject({
                startIndex: 1,
                hasOlder: true,
                hasNewer: true,
                data: { message: [messages[1]] },
            });
        }
    });

    it("keeps tailFromMessageId through a burst over 80 rows and uses the bounded tail after deletion", () => {
        const store = memoryStore();
        const messages = Array.from({ length: 86 }, (_, i) => m(`m-${i}`));
        const created = store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { message: messages.slice(0, 3) } as never }])],
        });
        const appended = store.applyChanges({
            chats: [
                group("k", created.chats[0].revision!, [
                    { op: "append", anchor: { end: true }, messages: messages.slice(3) },
                ]),
            ],
        });
        const read = (limit?: number) =>
            store.readRefsWithinBudget(
                [],
                { chatWindows: [{ characterId: "c", id: "k", tailFromMessageId: "m-1", limit }] },
                100_000,
            ).chatWindows?.[0];

        expect(read()).toMatchObject({
            startIndex: 1,
            totalMessages: 86,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(1) },
        });
        expect(read(3)).toMatchObject({
            startIndex: 83,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(83) },
        });
        store.applyChanges({ chats: [group("k", appended.chats[0].revision!, [{ op: "remove", ids: ["m-1"] }])] });
        expect(read()).toMatchObject({
            startIndex: 5,
            totalMessages: 85,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(6) },
        });
        expect(read(3)).toMatchObject({
            startIndex: 82,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(83) },
        });
    });

    it("caps tailFromMessageId at the newest 2,000 rows when the anchor is farther back", () => {
        const store = memoryStore();
        const messages = Array.from({ length: 2002 }, (_, i) => m(`m-${i}`));
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { message: messages } as never }])],
        });
        const read = store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", tailFromMessageId: "m-1" }] });
        expect(read.chatWindows?.[0]).toMatchObject({
            startIndex: 2,
            totalMessages: 2002,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(2) },
        });
    });

    it("admits tailFromMessageId rows backward to the byte boundary and keeps an oversized newest row", () => {
        const store = memoryStore();
        const meta = { id: "k", name: "Tail", note: "", localLore: [], fmIndex: -1 };
        const messages = Array.from({ length: 5 }, (_, i) => m(`m-${i}`, "界"));
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { ...meta, message: messages } }])],
        });
        const read = (budget: number) =>
            store.readRefsWithinBudget(
                [],
                { chatWindows: [{ characterId: "c", id: "k", tailFromMessageId: "m-1" }] },
                budget,
            ).chatWindows?.[0];
        const twoRows = jsonBytes(meta) + jsonBytes(messages[3]) + jsonBytes(messages[4]);

        expect(read(twoRows)).toMatchObject({
            startIndex: 3,
            totalMessages: 5,
            hasOlder: true,
            hasNewer: false,
            data: { message: messages.slice(3) },
        });
        for (const budget of [twoRows - 1, 1]) {
            expect(read(budget), `budget ${budget}`).toMatchObject({
                startIndex: 4,
                hasOlder: true,
                hasNewer: false,
                data: { message: [messages[4]] },
            });
        }
    });

    it("omits exactly the selected metadata and charges only returned metadata and admitted rows", () => {
        const store = memoryStore();
        const base = { id: "k", name: "Meta", note: "keep 界", localLore: [], fmIndex: -1 };
        const memos = {
            a: { text: "메모", createdAt: 1, updatedAt: 1 },
            b: { text: "second", createdAt: 2, updatedAt: 2 },
        };
        const oocLog = { q: { id: "q", segment: "s", anchorMessageId: null, question: "Q", answer: "A", time: 1 } };
        const messages = [m("a", "界"), m("b", "문"), m("c", "界".repeat(100))];
        const nextMeta = { ...base, id: "next" };
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [{ op: "create", chat: { ...base, memos, oocLog, message: messages } }]),
                group("next", null, [{ op: "create", chat: { ...nextMeta, message: [] } }]),
            ],
        });
        const cases: { request: Partial<ChatWindowRequest>; omitted: string[]; meta: object }[] = [
            { request: { omitMeta: ["oocLog"], omitHeavyMeta: true }, omitted: ["oocLog"], meta: { ...base, memos } },
            { request: { omitMeta: ["memos"], omitHeavyMeta: true }, omitted: ["memos"], meta: { ...base, oocLog } },
            { request: { omitMeta: [], omitHeavyMeta: true }, omitted: [], meta: { ...base, memos, oocLog } },
            { request: { omitHeavyMeta: true }, omitted: ["memos", "oocLog"], meta: base },
            { request: {}, omitted: [], meta: { ...base, memos, oocLog } },
            { request: { omitMeta: ["oocLog", "memos", "oocLog"] }, omitted: ["memos", "oocLog"], meta: base },
        ];
        for (const { request, omitted, meta } of cases) {
            const label = JSON.stringify(request);
            const chatWindows = [
                { characterId: "c", id: "k", fromMessageId: "a", limit: 3, ...request },
                { characterId: "c", id: "next" },
            ];
            // Exactly two rows plus the next chat fit. The third candidate is larger than nextMeta.
            const budget = jsonBytes(meta) + jsonBytes(messages[0]) + jsonBytes(messages[1]) + jsonBytes(nextMeta);
            for (const spare of [0, -1]) {
                const read = store.readRefsWithinBudget([], { chatWindows }, budget + spare);
                expect(read.chatWindows?.[0], label).toMatchObject({
                    startIndex: 0,
                    totalMessages: 3,
                    hasOlder: false,
                    hasNewer: true,
                    omittedMeta: omitted,
                    memoCount: 2,
                    oocCount: 1,
                });
                expect(read.chatWindows?.[0].data, label).toEqual({ ...meta, message: messages.slice(0, 2) });
                expect(
                    read.chatWindows?.map((window) => window.id),
                    label,
                ).toEqual(spare === 0 ? ["k", "next"] : ["k"]);
                if (spare === 0) expect(read.unanswered, label).toBeUndefined();
                else expect(read.unanswered?.chatWindows, label).toEqual([chatWindows[1]]);
            }
        }
    });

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
