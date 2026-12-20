// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { MAX_GENERATION_HISTORY } from "../data/chatStore.ts";
import { nextRevision, type MessagesChanged } from "../data/resourceStore.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    registerChatStoreHooks,
    bumped,
    characters,
    chat,
    conflictsOf,
    counter,
    createCharacter,
    fileStore,
    group,
    kinds,
    m,
    memoryStore,
    messageIds,
    order,
    orderOf,
    rejects,
    seed,
    snapshotState,
    tempDir,
    text,
} from "./chatStoreHarness.ts";

registerChatStoreHooks();

it("reuses a preview across summary reads and metadata writes, then reads the new tail after an append", ({
    onTestFinished,
}) => {
    const prepare = DatabaseSync.prototype.prepare;
    let tailReads = 0;
    const statements = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
        this: DatabaseSync,
        sql,
    ) {
        const statement = prepare.call(this, sql);
        if (/FROM messages WHERE chatSeq = \? ORDER BY position DESC LIMIT 1/i.test(sql)) {
            const get = statement.get;
            statement.get = function (...args) {
                tailReads++;
                return Reflect.apply(get, this, args);
            };
        }
        return statement;
    });
    onTestFinished(() => statements.mockRestore());
    const store = memoryStore();
    seed(store);
    const read = () => store.chatSummary("c", "k")!;
    const first = read();
    expect(first.lastMessagePreview).toBe("C");
    expect(tailReads).toBe(1);
    expect(store.readKinds([], { chatSummaries: true }).chatSummaries).toEqual([first]);
    expect(tailReads).toBe(1);
    const rename = store.applyChanges({
        chats: [group("k", first.revision, [{ op: "meta", set: { name: "Renamed" } }])],
    });
    // The rename publishes a summary inside its transaction. The following read can still use the committed memo.
    const afterRename = tailReads;
    expect(read()).toMatchObject({ name: "Renamed", lastMessagePreview: "C" });
    expect(tailReads).toBe(afterRename);

    store.applyChanges({
        chats: [
            group("k", rename.chats[0].revision, [{ op: "append", anchor: { end: true }, messages: [m("d", "D")] }]),
        ],
    });
    // The writer also reads the old and new tail transactionally to decide what the feed carries.
    tailReads = 0;
    expect(read().lastMessagePreview).toBe("D");
    expect(
        store.readRefs([], { chatSummaryCollections: ["c"] }).chatSummaryCollections![0].chats[0].lastMessagePreview,
    ).toBe("D");
    expect(tailReads).toBe(1);
});

it("opens a pre-trash database and keeps plugin trashedAt metadata separate across edits and replacement", () => {
    const dir = tempDir();
    const original = fileStore(dir);
    const { chat: revision } = seed(original);
    original.close();
    const db = new DatabaseSync(path.join(dir, "live.sqlite"));
    try {
        db.exec("DROP INDEX IF EXISTS chats_active_character_seq; DROP INDEX IF EXISTS chats_trashed");
        db.exec("ALTER TABLE chats DROP COLUMN trashedAt");
    } finally {
        db.close();
    }

    const store = fileStore(dir);
    const migrated = new DatabaseSync(path.join(dir, "live.sqlite"), { readOnly: true });
    try {
        expect(migrated.prepare("PRAGMA table_info(chats)").all()).toContainEqual(
            expect.objectContaining({ name: "trashedAt", type: "INTEGER", notnull: 0 }),
        );
        const indexes = (
            migrated
                .prepare(
                    "SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN ('chats_active_character_seq', 'memory_pages_chat_seq', 'memory_events_chat_seq') ORDER BY name",
                )
                .all() as { name: string }[]
        ).map(({ name }) => name);
        expect(indexes).toEqual(["chats_active_character_seq", "memory_events_chat_seq", "memory_pages_chat_seq"]);
    } finally {
        migrated.close();
    }
    expect(chat(store, "k")).toMatchObject({ revision, trashedAt: null, data: { name: "K" } });
    store.applyChanges({ chats: [group("k", revision, [{ op: "meta", set: { trashedAt: 41 } }])] });
    const edited = chat(store, "k")!;
    expect(edited).toMatchObject({ trashedAt: null, data: { trashedAt: 41 } });
    const replacement = { ...edited.data, trashedAt: 73 };
    store.applyChanges({ chats: [group("k", edited.revision, [{ op: "replace", chat: replacement }])] });
    const finalChat = chat(store, "k")!;
    expect(finalChat).toMatchObject({ trashedAt: null, data: { trashedAt: 73 } });
    expect(
        store.readRefs([], { chatSummaryCollections: ["c"] }).chatSummaryCollections![0].chats[0],
    ).not.toHaveProperty("trashedAt");
    store.close();

    // Reopening a migrated database is idempotent and preserves records, revisions, and a single index definition.
    const reopened = fileStore(dir);
    expect(chat(reopened, "k")).toMatchObject({
        revision: finalChat.revision,
        trashedAt: null,
        data: { trashedAt: 73 },
    });
    const afterReopen = new DatabaseSync(path.join(dir, "live.sqlite"), { readOnly: true });
    try {
        const activeIndexes = afterReopen
            .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'chats_active_character_seq'")
            .all();
        expect(activeIndexes).toHaveLength(1);
    } finally {
        afterReopen.close();
    }
});

describe("creating characters and chats", () => {
    it("creates a character with its initial chats and order in one batch, normalizing message ids", () => {
        const store = memoryStore();
        const before = store.writeCount();
        const result = store.applyChanges({
            ops: [createCharacter("c", { name: "C" })],
            chats: [
                group("k1", null, [
                    {
                        op: "create",
                        chat: {
                            id: "k1",
                            name: "Chat 1",
                            isStreaming: true,
                            message: [m("a", "hello"), { role: "char", data: "no id" } as never, m("a", "dup")],
                        } as never,
                    },
                    { op: "meta", set: { note: "first" } },
                ]),
                group("k0", null, [{ op: "create", chat: { name: "Chat 0" } as never, index: 0 }]),
                group("k9", null, [{ op: "create", chat: {} as never, index: 99 }]),
            ],
        });
        // Revision 1 of a new incarnation; the seq comes after the materialized rows.
        expect(result.results).toEqual([{ kind: "characters", id: "c", revision: expect.stringMatching(/:\d+:1$/) }]);
        expect(result.chats).toHaveLength(3);
        const [k1, k0, k9] = result.chats;
        expect(k1).toMatchObject({ characterId: "c", id: "k1", revision: expect.stringMatching(/:1:2$/) });
        expect(k1.messageIds).toHaveLength(3);
        expect(k1.messageIds![0]).toBe("a");
        expect(k1.messageIds![1]).toMatch(/^[0-9a-f-]{36}$/);
        expect(k1.messageIds![2]).toMatch(/^[0-9a-f-]{36}$/);
        expect(k1.checkpoints).toBeUndefined();
        expect(k0.revision).toMatch(/:2:1$/);
        expect(k9.revision).toMatch(/:3:1$/);
        // One order result, after all three creates: index 0 goes first, an index past the end goes last.
        expect(result.chatOrders).toEqual([
            { characterId: "c", revision: expect.stringMatching(/:1:4$/), ids: ["k0", "k1", "k9"] },
        ]);
        expect(store.writeCount()).toBe(before + 1 + 4);

        const read = store.readKinds([characters], { chats: true });
        expect(read.kinds.characters).toEqual([
            { id: "c", revision: result.results[0].revision, data: normalizeCharacter({ chaId: "c", name: "C" }) },
        ]);
        expect(read.chats!.map((c) => c.id)).toEqual(["k1", "k0", "k9"]);
        const stored = read.chats![0];
        expect(stored.revision).toBe(k1.revision);
        expect(stored.data).toEqual({
            id: "k1",
            name: "Chat 1",
            note: "first",
            localLore: [],
            fmIndex: -1,
            message: [
                m("a", "hello"),
                { role: "char", data: "no id", chatId: k1.messageIds![1] },
                { ...m("a", "dup"), chatId: k1.messageIds![2] },
            ],
        });
        expect(read.chats![1].data).toEqual({
            id: "k0",
            name: "Chat 0",
            note: "",
            localLore: [],
            fmIndex: -1,
            message: [],
        });
        expect(read.chatOrders).toEqual(result.chatOrders);
        // Without the flag the chat tables are not read.
        expect(store.readKinds([characters])).not.toHaveProperty("chats");
    });

    it("gives a character created with put an empty order, and refuses a chat under a missing or duplicate parent", () => {
        const store = memoryStore();
        store.put(characters, "c", { chaId: "c" }, null);
        expect(orderOf(store)).toEqual({ characterId: "c", revision: expect.stringMatching(/:1:1$/), ids: [] });
        expect(store.readRefs([], { chatCollections: ["c", "nobody"] }).chatCollections).toEqual([
            { characterId: "c", order: orderOf(store), chats: [] },
            { characterId: "nobody", order: null, chats: [] },
        ]);
        const before = store.writeCount();
        expect(
            conflictsOf(() =>
                store.applyChanges({ chats: [group("k", null, [{ op: "create", chat: {} as never }], "ghost")] }),
            ),
        ).toEqual([{ kind: "chat", characterId: "ghost", id: "k", revision: null }]);
        const created = store.applyChanges({ chats: [group("k", null, [{ op: "create", chat: {} as never }])] })
            .chats[0];
        expect(
            conflictsOf(() => store.applyChanges({ chats: [group("k", null, [{ op: "create", chat: {} as never }])] })),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: created.revision }]);
        // The same chat id under another character is a different chat.
        store.put(characters, "d", { chaId: "d" }, null);
        expect(
            store.applyChanges({ chats: [group("k", null, [{ op: "create", chat: {} as never }], "d")] }).chats[0]
                .revision,
        ).toMatch(/:2:1$/);
        // Two chat creates and the second character's put; the conflicts counted nothing.
        expect(store.writeCount()).toBe(before + 3);
        expect(chat(store, "missing")).toBeNull();
        expect(store.readRefs([], { chats: [{ characterId: "c", id: "missing" }] }).chats[0]).toEqual({
            characterId: "c",
            id: "missing",
            revision: null,
            data: null,
        });
    });
});

describe("atomicity and cascades", () => {
    it("applies resource ops, chat groups, and reorders as one unit: any conflict rolls everything back and every conflict is listed", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const before = snapshotState(store);
        const writes = store.writeCount();

        // A stale resource op: the valid chat edit and reorder are not written either.
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    ops: [
                        {
                            kind: characters,
                            id: "c",
                            baseRevision: bumped(tokens.character, 5),
                            data: { chaId: "c", name: "x" },
                        },
                    ],
                    chats: [group("k", tokens.chat, [{ op: "meta", set: { note: "n" } }])],
                    chatOrders: [order(tokens.order, ["k"])],
                }),
            ),
        ).toEqual([{ kind: "characters", id: "c", revision: tokens.character }]);
        expect(snapshotState(store)).toBe(before);
        expect(store.writeCount()).toBe(writes);

        // A stale chat replace: the valid character write is rolled back; the order and chat conflicts are all listed.
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    ops: [
                        { kind: characters, id: "c", baseRevision: tokens.character, data: { chaId: "c", name: "x" } },
                    ],
                    chats: [
                        group("k", bumped(tokens.chat, -1), [{ op: "replace", chat: { message: [] } as never }]),
                        group("other", null, [{ op: "create", chat: {} as never }]),
                    ],
                    chatOrders: [order(bumped(tokens.order, 1), ["k"])],
                }),
            ),
        ).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: tokens.chat },
            { kind: "chatOrder", characterId: "c", revision: tokens.order },
        ]);
        expect(snapshotState(store)).toBe(before);
        expect(store.writeCount()).toBe(writes);
        expect(chat(store, "other")).toBeNull();

        // A validation failure inside the transaction (a meta value the normalizer refuses) rolls back too.
        rejects(
            () =>
                store.applyChanges({
                    ops: [
                        { kind: characters, id: "c", baseRevision: tokens.character, data: { chaId: "c", name: "x" } },
                    ],
                    chats: [
                        group("k", tokens.chat, [
                            { op: "meta", set: { note: "ok" } },
                            { op: "meta", set: { name: 5 } },
                        ]),
                    ],
                }),
            "chats[0].ops[1]: chat.name and chat.note must be strings",
        );
        expect(snapshotState(store)).toBe(before);
        expect(store.writeCount()).toBe(writes);

        // The same batch with current tokens lands, counting every applied op.
        const applied = store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: tokens.character, data: { chaId: "c", name: "x" } }],
            chats: [
                group("k", tokens.chat, [
                    { op: "meta", set: { note: "n" } },
                    { op: "remove", ids: ["a"] },
                ]),
                group("other", null, [{ op: "create", chat: {} as never }]),
            ],
            chatOrders: [order(tokens.order, ["other", "k"])],
        });
        expect(applied.results[0].revision).toBe(bumped(tokens.character, 1));
        expect(applied.chats.map((c) => [c.id, c.revision])).toEqual([
            ["k", bumped(tokens.chat, 2)],
            ["other", expect.stringMatching(/:2:1$/)],
        ]);
        // The create bumped the order once, the reorder once more.
        expect(applied.chatOrders).toEqual([
            { characterId: "c", revision: bumped(tokens.order, 2), ids: ["other", "k"] },
        ]);
        expect(store.writeCount()).toBe(writes + 1 + 3 + 1);
        expect(messageIds(store, "k")).toEqual(["b", "c"]);
    });

    it("reads recent messages of an active chat, none while it is in the trash, and the same ones after restore", () => {
        const store = memoryStore();
        seed(store);
        // The last active chat cannot be trashed.
        store.applyChanges({ chats: [group("k2", null, [{ op: "create", chat: { message: [m("x")] } as never }])] });
        const recent = () => store.readRecentMessages("c", "k", 2, 1);
        const changeTrash = (action: "trash" | "restore") => {
            const target = { characterId: "c", chatId: "k", revision: chat(store, "k")!.revision };
            expect(store.changeChatTrash(action, target, store.epoch(), () => false)).not.toHaveProperty("error");
        };
        expect(recent()).toEqual([m("a", "A"), m("b", "B")]);
        changeTrash("trash");
        expect(recent()).toBeNull();
        changeTrash("restore");
        expect(recent()).toEqual([m("a", "A"), m("b", "B")]);
    });

    it("deletes a character's chats, messages, and order with the character, through delete and through a batch", () => {
        const store = memoryStore();
        const tokens = seed(store);
        store.applyChanges({ chats: [group("k2", null, [{ op: "create", chat: { message: [m("x")] } as never }])] });
        store.put(characters, "d", { chaId: "d" }, null);
        const dChat = store.applyChanges({
            chats: [group("k", null, [{ op: "create", chat: { message: [m("y")] } as never }], "d")],
        });
        expect(store.readKinds([characters], { chats: true }).chats).toHaveLength(3);

        store.delete(characters, "c", tokens.character);
        const afterDelete = store.readKinds([characters], { chats: true });
        expect(afterDelete.chats!.map((c) => [c.characterId, c.id])).toEqual([["d", "k"]]);
        expect(afterDelete.chatOrders!.map((o) => o.characterId)).toEqual(["d"]);
        expect(orderOf(store)).toBeNull();
        expect(chat(store, "k", "d")!.data.message).toEqual([m("y")]);
        // The rows are gone from the file, not only from the reads.
        const dir = tempDir();
        const fs = fileStore(dir);
        const fsTokens = seed(fs);
        fs.applyChanges({ ops: [{ kind: characters, id: "c", baseRevision: fsTokens.character, delete: true }] });
        expect(fs.readKinds([characters], { chats: true })).toEqual({
            epoch: fs.epoch(),
            cursor: 6,
            kinds: { characters: [] },
            chats: [],
            chatOrders: [],
        });
        const db = new DatabaseSync(path.join(dir, "live.sqlite"));
        try {
            expect(db.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
            expect(db.prepare("SELECT COUNT(*) AS n FROM chats").get()).toEqual({ n: 0 });
            expect(db.prepare("SELECT COUNT(*) AS n FROM chatOrders").get()).toEqual({ n: 0 });
        } finally {
            db.close();
        }

        // A stale character delete rolls its cascade back with it.
        const state = snapshotState(store);
        const dRevision = store.get(characters, "d")!.revision;
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    ops: [{ kind: characters, id: "d", baseRevision: bumped(dRevision, 1), delete: true }],
                }),
            ),
        ).toEqual([{ kind: "characters", id: "d", revision: dRevision }]);
        expect(() => store.transaction(() => store.delete(characters, "d", bumped(dRevision, 1)))).toThrow();
        expect(snapshotState(store)).toBe(state);

        // A batch that deletes a character and also names its chats or order is malformed.
        rejects(
            () =>
                store.applyChanges({
                    ops: [{ kind: characters, id: "d", baseRevision: dRevision, delete: true }],
                    chats: [group("k", dChat.chats[0].revision, [{ op: "meta", set: { note: "x" } }], "d")],
                }),
            "the batch deletes character d and also changes its chats",
        );
        rejects(
            () =>
                store.applyChanges({
                    ops: [{ kind: characters, id: "d", baseRevision: dRevision, delete: true }],
                    chatOrders: [order(dChat.chatOrders[0].revision, ["k"], "d")],
                }),
            "the batch deletes character d and also changes its chats",
        );
        expect(snapshotState(store)).toBe(state);
    });
});

describe("revision rules", () => {
    it("applies by-id ops on a stale revision when the target exists, needs the current one for replace and multi-id remove, and refuses delete at any revision", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const stale = tokens.chat;
        // Another tab moves the chat on.
        let current = store.applyChanges({ chats: [group("k", stale, [{ op: "meta", set: { note: "tab 2" } }])] })
            .chats[0].revision!;
        expect(current).toBe(bumped(stale, 1));

        const tolerant = store.applyChanges({
            chats: [
                group("k", stale, [
                    { op: "meta", set: { name: "renamed" }, unset: ["note"] },
                    { op: "append", messages: [m("d", "D")], anchor: { end: true } },
                    { op: "setMessage", message: m("a", "A2", "char") },
                    { op: "setText", id: "b", text: "B2" },
                    { op: "remove", ids: ["c"] },
                ]),
            ],
        }).chats[0];
        expect(tolerant.revision).toBe(bumped(current, 5));
        current = tolerant.revision!;
        const record = chat(store, "k")!;
        expect(record.data).toMatchObject({ name: "renamed", note: "" });
        expect(record.data.message).toEqual([m("a", "A2", "char"), m("b", "B2"), m("d", "D")]);

        const writes = store.writeCount();
        const state = store.readKinds([characters], { chats: true });
        // A delete group is refused whatever its revision: deletion goes through the trash.
        expect(conflictsOf(() => store.applyChanges({ chats: [group("k", stale, [{ op: "delete" }])] }))).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: current, reason: "useTrash" },
        ]);
        for (const ops of [
            [{ op: "replace", chat: { message: [] } }],
            [{ op: "remove", ids: ["a", "b"] }],
            // A group mixing a tolerant op with a destructive one is judged as a whole.
            [
                { op: "meta", set: { note: "x" } },
                { op: "remove", ids: ["a", "b"] },
            ],
        ] as ChatOp[][]) {
            expect(
                conflictsOf(() => store.applyChanges({ chats: [group("k", stale, ops)] })),
                JSON.stringify(ops),
            ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: current }]);
        }
        // A begin of a gone message and an append after a gone anchor conflict even on a stale
        // revision, and roll back the group's earlier op with them.
        for (const ops of [
            [{ op: "begin", id: "c", generationId: "g" }],
            [{ op: "append", messages: [m("e")], anchor: { after: "c" } }],
            [
                { op: "meta", set: { note: "applied first" } },
                { op: "append", messages: [m("e")], anchor: { after: "c" } },
            ],
        ] as ChatOp[][]) {
            expect(
                conflictsOf(() => store.applyChanges({ chats: [group("k", stale, ops)] })),
                JSON.stringify(ops),
            ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: current }]);
        }
        expect(store.readKinds([characters], { chats: true })).toEqual(state);
        expect(store.writeCount()).toBe(writes);
        // A setText or setMessage of a gone message is reported `missing` and publishes the current revision.
        for (const ops of [
            [{ op: "setText", id: "c", text: "gone" }],
            [{ op: "setMessage", message: m("c") }],
        ] as ChatOp[][]) {
            expect(store.applyChanges({ chats: [group("k", stale, ops)] }).chats[0], JSON.stringify(ops)).toEqual({
                characterId: "c",
                id: "k",
                revision: current,
                stale: true,
                targets: ["missing"],
            });
        }
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 2 });
        expect(store.writeCount()).toBe(writes);
        // With another op in the group, that one commits.
        const partly = store.applyChanges({
            chats: [
                group("k", stale, [
                    { op: "meta", set: { note: "applied first" } },
                    { op: "setText", id: "c", text: "gone" },
                ]),
            ],
        }).chats[0];
        expect(partly).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(current, 1),
            stale: true,
            targets: ["missing"],
        });
        current = partly.revision!;
        expect(chat(store, "k")!.data).toMatchObject({ note: "applied first" });
        expect(messageIds(store, "k")).toEqual(["a", "b", "d"]);

        // With the current revision the destructive ops land.
        current = store.applyChanges({ chats: [group("k", current, [{ op: "remove", ids: ["a", "b"] }])] }).chats[0]
            .revision!;
        expect(messageIds(store, "k")).toEqual(["d"]);
        const replaced = store.applyChanges({
            chats: [
                group("k", current, [
                    { op: "replace", chat: { name: "R", message: [m("z", "Z"), m("z", "Z2")] } as never },
                ]),
            ],
        }).chats[0];
        expect(replaced.messageIds![0]).toBe("z");
        expect(replaced.messageIds![1]).toMatch(/^[0-9a-f-]{36}$/);
        expect(chat(store, "k")!.data).toEqual({
            id: "k",
            name: "R",
            note: "",
            localLore: [],
            fmIndex: -1,
            message: [m("z", "Z"), { ...m("z", "Z2"), chatId: replaced.messageIds![1] }],
        });
        // A delete on the current revision is refused too, and changes nothing.
        const replacedState = snapshotState(store);
        expect(
            conflictsOf(() => store.applyChanges({ chats: [group("k", replaced.revision!, [{ op: "delete" }])] })),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: replaced.revision, reason: "useTrash" }]);
        expect(snapshotState(store)).toBe(replacedState);
        // The trash deletes it, which needs another active chat of the character.
        store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
        deleteChatThroughTrash(store, "c", "k");
        expect(chat(store, "k")).toBeNull();
        expect(orderOf(store)!.ids).toEqual(["j"]);
    });

    it("rejects tokens of another incarnation or epoch, even for stale-tolerant ops", () => {
        const store = memoryStore();
        const tokens = seed(store);
        // A sibling (seq 2) keeps the character an active chat while k goes through the trash.
        store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
        deleteChatThroughTrash(store, "c", "k");
        const recreated = store.applyChanges({
            chats: [group("k", null, [{ op: "create", chat: { message: [m("a")] } as never }])],
        }).chats[0].revision!;
        expect(recreated).toMatch(/:3:1$/);
        expect(tokens.chat).toMatch(/:1:1$/);
        const otherEpoch = recreated.replace(/^[0-9a-f-]{36}/, "00000000-0000-4000-8000-000000000000");
        for (const token of [tokens.chat, otherEpoch, "garbage", "", `${recreated}:1`]) {
            expect(
                conflictsOf(() =>
                    store.applyChanges({ chats: [group("k", token, [{ op: "setText", id: "a", text: "x" }])] }),
                ),
                token,
            ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: recreated }]);
        }
        expect(
            conflictsOf(() =>
                store.applyChanges({ chats: [group("gone", tokens.chat, [{ op: "setText", id: "a", text: "x" }])] }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "gone", revision: null }]);
        const orderToken = orderOf(store)!.revision;
        for (const token of [orderToken.replace(/^[0-9a-f-]{36}/, "00000000-0000-4000-8000-000000000000"), "x"]) {
            expect(
                conflictsOf(() => store.applyChanges({ chatOrders: [order(token, ["k"])] })),
                token,
            ).toEqual([{ kind: "chatOrder", characterId: "c", revision: orderToken }]);
        }
        expect(conflictsOf(() => store.applyChanges({ chatOrders: [order(orderToken, [], "nobody")] }))).toEqual([
            { kind: "chatOrder", characterId: "nobody", revision: null },
        ]);
    });

    it("checks a reorder against the pre-batch order revision and the post-batch membership, and reports committed revisions", () => {
        const store = memoryStore();
        const tokens = seed(store);
        // Create + reorder in one batch: the reorder names the pre-batch order and the new membership.
        const first = store.applyChanges({
            chats: [group("k2", null, [{ op: "create", chat: {} as never }])],
            chatOrders: [order(tokens.order, ["k2", "k"])],
        });
        expect(first.chatOrders).toEqual([{ characterId: "c", revision: bumped(tokens.order, 2), ids: ["k2", "k"] }]);
        const committed = first.chatOrders[0].revision;

        // A stale reorder with a tentative create: the conflict names the committed revision, and the
        // create is rolled back.
        const state = snapshotState(store);
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [group("k3", null, [{ op: "create", chat: {} as never }])],
                    chatOrders: [order(tokens.order, ["k3", "k2", "k"])],
                }),
            ),
        ).toEqual([{ kind: "chatOrder", characterId: "c", revision: committed }]);
        expect(snapshotState(store)).toBe(state);
        expect(chat(store, "k3")).toBeNull();

        // A stale delete (refused: deletion goes through the trash) with its dependent reorder is a 409
        // naming the chat, not a permutation error.
        const kRevision = chat(store, "k")!.revision;
        store.applyChanges({ chats: [group("k", kRevision, [{ op: "meta", set: { note: "moved on" } }])] });
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [group("k", kRevision, [{ op: "delete" }])],
                    chatOrders: [order(committed, ["k2"])],
                }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: bumped(kRevision, 1), reason: "useTrash" }]);
        // The same with a stale resource op instead.
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    ops: [createCharacter("c")],
                    chatOrders: [order(committed, [])],
                }),
            ),
        ).toEqual([{ kind: "characters", id: "c", revision: tokens.character }]);
        // Without any conflict, a list that is not a permutation is a client error.
        for (const ids of [[], ["k"], ["k", "k2", "k3"], ["k", "k3"]]) {
            rejects(
                () => store.applyChanges({ chatOrders: [order(committed, ids)] }),
                "chatOrders for c: ids must be a permutation of the character's chats",
            );
        }
        expect(orderOf(store)).toEqual({ characterId: "c", revision: committed, ids: ["k2", "k"] });
        // A reorder alone advances the order once; two batches from the same base conflict on the second.
        const reordered = store.applyChanges({ chatOrders: [order(committed, ["k", "k2"])] });
        expect(reordered.chatOrders).toEqual([{ characterId: "c", revision: bumped(committed, 1), ids: ["k", "k2"] }]);
        expect(reordered.chats).toEqual([]);
        expect(conflictsOf(() => store.applyChanges({ chatOrders: [order(committed, ["k2", "k"])] }))).toEqual([
            { kind: "chatOrder", characterId: "c", revision: bumped(committed, 1) },
        ]);
    });
});

describe("memory evidence changes", () => {
    function setup(message: Message) {
        const store = memoryStore();
        store.applyChanges({
            ops: [
                createCharacter("c", {
                    type: "group",
                    characters: ["member-a", "member-b"],
                    characterTalks: [1, 1],
                    characterActive: [true, true],
                }),
            ],
            chats: [group("k", null, [{ op: "create", chat: { name: "Group", message: [message] } } as ChatOp])],
        });
        const notices: MessagesChanged[] = [];
        store.onMessagesChanged((notice) => notices.push(notice));
        return { store, notices };
    }

    it("reports speaker-only setMessage and patchMessage writes by a person as rewrites", () => {
        for (const op of ["setMessage", "patchMessage"] as const) {
            const original = { ...m("b", "B", "char"), saying: "member-a" };
            const { store, notices } = setup(original);
            const changed = { ...original, saying: "member-b" };
            const edit: ChatOp =
                op === "setMessage" ? { op, message: changed } : { op, id: "b", set: { saying: "member-b" } };
            store.applyChanges({ chats: [group("k", chat(store, "k")!.revision, [edit])] });

            expect(chat(store, "k")!.data.message, op).toEqual([changed]);
            expect(notices, op).toEqual([
                {
                    epoch: store.epoch(),
                    characterId: "c",
                    id: "k",
                    rewritten: ["b"],
                    retracted: [],
                    speakerChanged: ["b"],
                },
            ]);
        }
    });

    it("emits no rewrite notice when setMessage or patchMessage changes an absent speaker to empty", () => {
        for (const op of ["setMessage", "patchMessage"] as const) {
            const original = m("b", "B", "char");
            const { store, notices } = setup(original);
            const changed = { ...original, saying: "" };
            const edit: ChatOp = op === "setMessage" ? { op, message: changed } : { op, id: "b", set: { saying: "" } };
            store.applyChanges({ chats: [group("k", chat(store, "k")!.revision, [edit])] });

            expect(chat(store, "k")!.data.message, op).toEqual([changed]);
            expect(notices, op).toEqual([]);
        }
    });

    it("reports a person's markup-only data write as a rewrite: memory filters it by stored hash version", () => {
        const block = '<div class="am-illustration-projection"><img src="{{raw::한민재.__am__.chat.e6470a96}}"></div>';
        for (const op of ["setMessage", "patchMessage", "setText"] as const) {
            const original = m("b", "He opened the door.\n\nThe hall was dark.", "char");
            const data = `He opened the door.\n\n${block}\n\nThe hall was dark.`;
            const edit: ChatOp =
                op === "setMessage"
                    ? { op, message: { ...original, data } }
                    : op === "patchMessage"
                      ? { op, id: "b", set: { data } }
                      : { op, id: "b", text: data };
            const { store, notices } = setup(original);
            store.applyChanges({ chats: [group("k", chat(store, "k")!.revision, [edit])] });

            expect(chat(store, "k")!.data.message[0].data, op).toBe(data);
            expect(notices, op).toEqual([
                { epoch: store.epoch(), characterId: "c", id: "k", rewritten: ["b"], retracted: [] },
            ]);
        }
    });
});

describe("generation fence", () => {
    const begin = (id: string, generationId: string): ChatOp => ({ op: "begin", id, generationId });
    const checkpoint = (id: string, generationId: string, seq: number, text: string, final = false): ChatOp => ({
        op: "setText",
        id,
        text,
        generation: { id: generationId, seq, final },
    });

    it("admits increasing checkpoints of the current open generation only, closes on final, and never counts an ignored one", () => {
        const store = memoryStore();
        const tokens = seed(store);
        // The reply row is appended and its generation begun in one group, on a stale revision.
        store.applyChanges({ chats: [group("k", tokens.chat, [{ op: "meta", set: { note: "other tab" } }])] });
        const started = store.applyChanges({
            chats: [
                group("k", tokens.chat, [
                    { op: "append", messages: [m("r", "", "char")], anchor: { end: true } },
                    begin("r", "g1"),
                    checkpoint("r", "g1", 1, "one"),
                ]),
            ],
        }).chats[0];
        expect(started.checkpoints).toEqual(["applied"]);
        expect(started.revision).toBe(bumped(tokens.chat, 4));
        let revision = started.revision!;
        const writes = store.writeCount();

        const mixed = store.applyChanges({
            chats: [
                group("k", tokens.chat, [
                    checkpoint("r", "g1", 1, "late duplicate"),
                    checkpoint("r", "g0", 99, "other generation"),
                    checkpoint("r", "g1", 3, "three"),
                    checkpoint("r", "g1", 2, "two arrives late"),
                    {
                        op: "setMessage",
                        message: m("r", "five", "char"),
                        generation: { id: "g1", seq: 5, final: true },
                    },
                    checkpoint("r", "g1", 6, "after final"),
                    checkpoint("r", "g1", 7, "after final too", true),
                ]),
            ],
        }).chats[0];
        // A replay of the current generation (seq not higher) is a duplicate: the generation still
        // owns the message. Another generation's write, or one after the final, is ignored.
        expect(mixed.checkpoints).toEqual([
            "duplicate",
            "ignored",
            "applied",
            "duplicate",
            "applied",
            "ignored",
            "ignored",
        ]);
        expect(mixed.revision).toBe(bumped(revision, 2));
        expect(store.writeCount()).toBe(writes + 2);
        expect(text(store, "k", "r")).toBe("five");
        revision = mixed.revision!;
        // Nothing but ignored checkpoints: no revision change, no write counted.
        const state = store.readKinds([characters], { chats: true });
        const ignored = store.applyChanges({
            chats: [group("k", revision, [checkpoint("r", "g1", 8, "x"), begin("r", "g1")])],
        }).chats[0];
        expect(ignored).toEqual({ characterId: "c", id: "k", revision, checkpoints: ["ignored"] });
        expect(store.writeCount()).toBe(writes + 2);
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 1 });
        // A checkpoint for a message without a fence is ignored too.
        expect(
            store.applyChanges({ chats: [group("k", revision, [checkpoint("a", "g1", 1, "x")])] }).chats[0].checkpoints,
        ).toEqual(["ignored"]);
    });

    it("lets a manual write close an open fence, a new generation take over on the current revision, and replays of known generations change nothing", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const original = tokens.chat;
        const firstBatch = { chats: [group("k", original, [begin("a", "g1"), checkpoint("a", "g1", 1, "partial")])] };
        let revision = store.applyChanges(firstBatch).chats[0].revision!;
        // Manual edits close the fence: the generation's later checkpoints are ignored.
        revision = store.applyChanges({ chats: [group("k", revision, [{ op: "setText", id: "a", text: "manual" }])] })
            .chats[0].revision!;
        let r = store.applyChanges({ chats: [group("k", revision, [checkpoint("a", "g1", 2, "late chunk")])] })
            .chats[0];
        expect(r.checkpoints).toEqual(["ignored"]);
        expect(text(store, "k", "a")).toBe("manual");
        // The replayed original batch does not reopen it: the begin is a known generation, and its
        // checkpoint (seq not higher than the closed fence's) is a duplicate. The group named an
        // older revision, so the result says so.
        r = store.applyChanges(firstBatch).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, checkpoints: ["duplicate"], stale: true });
        expect(text(store, "k", "a")).toBe("manual");

        // A new generation on an existing message needs the current revision (continue); at a stale one it conflicts.
        const state = snapshotState(store);
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [group("k", original, [begin("a", "g2"), checkpoint("a", "g2", 1, "x")])],
                }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision }]);
        expect(snapshotState(store)).toBe(state);
        // Current is judged before the group's own earlier ops advance the chat.
        r = store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "meta", set: { note: "n" } },
                    begin("a", "g2"),
                    checkpoint("a", "g2", 1, "two"),
                ]),
            ],
        }).chats[0];
        expect(r.checkpoints).toEqual(["applied"]);
        revision = r.revision!;
        // A takeover from an open generation (a tab that died mid-stream) works on the current revision.
        r = store.applyChanges({ chats: [group("k", revision, [begin("a", "g3"), checkpoint("a", "g3", 1, "three")])] })
            .chats[0];
        expect(r.checkpoints).toEqual(["applied"]);
        revision = r.revision!;
        // The displaced generation is remembered: its begin and checkpoints are ignored at any revision.
        const writes = store.writeCount();
        r = store.applyChanges({
            chats: [
                group("k", original, [
                    begin("a", "g2"),
                    checkpoint("a", "g2", 50, "obsolete"),
                    begin("a", "g1"),
                    checkpoint("a", "g1", 9, "older"),
                ]),
            ],
        }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, checkpoints: ["ignored", "ignored"], stale: true });
        expect(store.writeCount()).toBe(writes);
        expect(text(store, "k", "a")).toBe("three");
        // A manual setMessage closes the fence as well.
        revision = store.applyChanges({
            chats: [group("k", revision, [{ op: "setMessage", message: m("a", "full") }])],
        }).chats[0].revision!;
        expect(
            store.applyChanges({ chats: [group("k", original, [checkpoint("a", "g3", 2, "late")])] }).chats[0]
                .checkpoints,
        ).toEqual(["ignored"]);
        expect(text(store, "k", "a")).toBe("full");
    });

    it("remembers at most eight earlier generations; a forgotten one cannot reopen from a stale replay", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const original = tokens.chat;
        const firstBatch = { chats: [group("k", original, [begin("a", "g0"), checkpoint("a", "g0", 1, "OLD G0")])] };
        store.applyChanges(firstBatch);
        let revision = store.applyChanges({
            chats: [group("k", original, [checkpoint("a", "g0", 10, "FINAL 0", true)])],
        }).chats[0].revision!;
        for (let i = 1; i <= MAX_GENERATION_HISTORY + 1; i++) {
            revision = store.applyChanges({
                chats: [group("k", revision, [begin("a", `g${i}`), checkpoint("a", `g${i}`, 10, `FINAL ${i}`, true)])],
            }).chats[0].revision!;
        }
        // g1 is still remembered: a replay is a no-op. g0 is evicted: its stale replay conflicts.
        expect(
            store.applyChanges({ chats: [group("k", original, [begin("a", "g1"), checkpoint("a", "g1", 20, "x")])] })
                .chats[0].checkpoints,
        ).toEqual(["ignored"]);
        expect(conflictsOf(() => store.applyChanges(firstBatch))).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision },
        ]);
        expect(text(store, "k", "a")).toBe(`FINAL ${MAX_GENERATION_HISTORY + 1}`);
    });

    it("keeps the fences of messages surviving a replace, closed, and only lets a message inserted by the same group begin on a stale revision", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const original = tokens.chat;
        const firstBatch = { chats: [group("k", original, [begin("a", "g"), checkpoint("a", "g", 1, "OLD PARTIAL")])] };
        let revision = store.applyChanges(firstBatch).chats[0].revision!;
        revision = store.applyChanges({ chats: [group("k", revision, [checkpoint("a", "g", 10, "FINAL", true)])] })
            .chats[0].revision!;
        // A whole-chat replacement that keeps the message ids (a survivor reorder).
        const data = chat(store, "k")!.data;
        const replaced = store.applyChanges({
            chats: [
                group("k", revision, [
                    {
                        op: "replace",
                        chat: { ...data, message: [...data.message].reverse().concat(m("n", "", "char")) } as never,
                    },
                    begin("n", "gn"),
                    checkpoint("n", "gn", 1, "new"),
                ]),
            ],
        }).chats[0];
        expect(replaced.checkpoints).toEqual(["applied"]);
        revision = replaced.revision!;
        expect(messageIds(store, "k")).toEqual(["c", "b", "a", "n"]);
        // The replayed original batch is still recognized: its checkpoint is a duplicate of the
        // closed generation's, applied on an older revision.
        let r = store.applyChanges(firstBatch).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, checkpoints: ["duplicate"], stale: true });
        expect(text(store, "k", "a")).toBe("FINAL");
        // The replace closed the new message's open fence too: its late chunk is ignored.
        r = store.applyChanges({
            chats: [group("k", revision, [{ op: "replace", chat: chat(store, "k")!.data as never }])],
        }).chats[0];
        revision = r.revision!;
        expect(
            store.applyChanges({ chats: [group("k", revision, [checkpoint("n", "gn", 2, "late")])] }).chats[0]
                .checkpoints,
        ).toEqual(["ignored"]);

        // Same-group insertion: a stale append + begin on the new message is fine, a stale begin on an
        // existing message is not, and re-appending an existing message does not make it "inserted".
        r = store.applyChanges({
            chats: [
                group("k", original, [
                    { op: "append", messages: [m("f", "", "char")], anchor: { end: true } },
                    begin("f", "gf"),
                    checkpoint("f", "gf", 1, "fresh"),
                ]),
            ],
        }).chats[0];
        expect(r.checkpoints).toEqual(["applied"]);
        revision = r.revision!;
        const writes = store.writeCount();
        // The append alone must replay cleanly so a conflict below can only come from begin.
        const replay: ChatOp = { op: "append", messages: [m("f", "fresh", "char")], anchor: { end: true } };
        expect(store.applyChanges({ chats: [group("k", original, [replay])] }).chats[0].revision).toBe(revision);
        expect(store.writeCount()).toBe(writes);
        const state = snapshotState(store);
        const refused: ChatOp[][] = [
            [replay, begin("f", "gf2")],
            [{ op: "append", messages: [m("h", "", "char")], anchor: { end: true } }, begin("a", "ga")],
        ];
        for (const ops of refused) {
            expect(conflictsOf(() => store.applyChanges({ chats: [group("k", original, ops)] }))).toEqual([
                { kind: "chat", characterId: "c", id: "k", revision },
            ]);
            expect(store.writeCount()).toBe(writes);
            expect(snapshotState(store)).toBe(state);
        }
        // Create + begin + checkpoint with a null base.
        const created = store.applyChanges({
            chats: [
                group("k2", null, [
                    { op: "create", chat: { message: [m("x", "", "char")] } as never },
                    begin("x", "gx"),
                    checkpoint("x", "gx", 1, "created"),
                ]),
            ],
        }).chats[0];
        expect(created.checkpoints).toEqual(["applied"]);
        expect(created.revision).toMatch(/:2:3$/);
    });
});

describe("revision counters", () => {
    it("nextRevision refuses to pass the safe-integer limit", () => {
        expect(nextRevision(0, 1)).toBe(1);
        expect(nextRevision(5, 0)).toBe(5);
        expect(nextRevision(Number.MAX_SAFE_INTEGER - 1, 1)).toBe(Number.MAX_SAFE_INTEGER);
        rejects(() => nextRevision(Number.MAX_SAFE_INTEGER, 1), "Revision counter exhausted");
        rejects(() => nextRevision(Number.MAX_SAFE_INTEGER - 1, 2), "Revision counter exhausted");
    });

    it("refuses a write that would overflow a restored chat, order, or resource counter, rolling back, and keeps reading", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        const tokens = seed(store);
        store.applyChanges({ chats: [group("k2", null, [{ op: "create", chat: {} as never }])] });
        await store.backupTo(path.join(dir, "snapshot.sqlite"));
        const limit = String(Number.MAX_SAFE_INTEGER);
        const db = new DatabaseSync(path.join(dir, "snapshot.sqlite"));
        db.exec(
            `UPDATE chats SET revision = ${limit} WHERE id = 'k'; UPDATE chatOrders SET revision = ${limit}; UPDATE resources SET revision = ${limit};`,
        );
        db.close();
        await installSnapshot(store, path.join(dir, "snapshot.sqlite"), kinds);
        const state = store.readKinds([characters], { chats: true });
        const writes = store.writeCount();
        const k = chat(store, "k")!.revision;
        const k2 = chat(store, "k2")!.revision;
        const orderToken = orderOf(store)!.revision;
        const character = store.get(characters, "c")!.revision;
        expect(counter(k)).toBe(Number.MAX_SAFE_INTEGER);
        expect(counter(orderToken)).toBe(Number.MAX_SAFE_INTEGER);
        expect(counter(character)).toBe(Number.MAX_SAFE_INTEGER);
        expect(tokens.chat).not.toBe(k);

        const exhausted = "Revision counter exhausted";
        // The chat counter, alone and beside an otherwise valid op (an error while a group applies
        // names the group and op, so the client quarantines that chat only).
        rejects(
            () => store.applyChanges({ chats: [group("k", k, [{ op: "meta", set: { note: "edit" } }])] }),
            `chats[0].ops[0]: ${exhausted}`,
        );
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k2", k2, [{ op: "meta", set: { note: "fine" } }]),
                        group("k", k, [{ op: "setText", id: "a", text: "x" }]),
                    ],
                }),
            `chats[1].ops[0]: ${exhausted}`,
        );
        expect(store.readKinds([characters], { chats: true })).toEqual(state);
        // A group of ignored checkpoints alone does not touch the counter.
        expect(
            store.applyChanges({
                chats: [group("k", k, [{ op: "setText", id: "a", text: "x", generation: { id: "g", seq: 1 } }])],
            }).chats[0].revision,
        ).toBe(k);
        // The order counter: a chat create and a reorder both bump it (the create fails inside a
        // group's op, the reorder outside any group); a permanent deletion is checked below.
        rejects(
            () => store.applyChanges({ chats: [group("k3", null, [{ op: "create", chat: {} as never }])] }),
            `chats[0].ops[0]: ${exhausted}`,
        );
        rejects(() => store.applyChanges({ chatOrders: [order(orderToken, ["k2", "k"])] }), exhausted);
        // The resource counter, through put and through a batch.
        rejects(() => store.put(characters, "c", { chaId: "c", name: "x" }, character), exhausted);
        rejects(
            () =>
                store.applyChanges({
                    ops: [{ kind: characters, id: "c", baseRevision: character, data: { chaId: "c", name: "x" } }],
                }),
            exhausted,
        );
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 1 });
        expect(store.writeCount()).toBe(writes);
        // Everything still reads, including through a reopen.
        store.close();
        const reopened = fileStore(dir);
        expect(reopened.readKinds([characters], { chats: true }).chats!.map((c) => c.id)).toEqual(["k", "k2"]);
        // A counter below the limit still moves: the new chat's own counter starts at 0.
        expect(
            reopened.applyChanges({ chats: [group("k2", k2, [{ op: "meta", set: { note: "ok" } }])] }).chats[0]
                .revision,
        ).toBe(bumped(k2, 1));
        // A permanent deletion bumps the order counter too: it is refused and rolled back, leaving the
        // chat in the trash.
        const trashed = reopened.changeChatTrash(
            "trash",
            { characterId: "c", chatId: "k2", revision: bumped(k2, 1) },
            reopened.epoch(),
            () => false,
        );
        if ("error" in trashed) throw new Error(JSON.stringify(trashed));
        const trashedState = snapshotState(reopened);
        const trashedWrites = reopened.writeCount();
        rejects(
            () =>
                reopened.changeChatTrash(
                    "delete",
                    { characterId: "c", chatId: "k2", revision: trashed.revision },
                    reopened.epoch(),
                    () => false,
                ),
            exhausted,
        );
        expect(snapshotState(reopened)).toBe(trashedState);
        expect(reopened.writeCount()).toBe(trashedWrites);
        expect(reopened.chatTrashState("c", "k2")).toEqual({
            revision: trashed.revision,
            trashedAt: trashed.trashedAt,
        });
        expect(orderOf(reopened)).toEqual({ characterId: "c", revision: orderToken, ids: ["k", "k2"] });
    });
});

describe("inline metadata schema upgrade", () => {
    /** Construct the earlier inline layout, including the optional trash column. */
    function legacyStore(beforeTrash = false) {
        const dir = tempDir();
        const store = fileStore(dir);
        const base = seed(store).chat;
        const epoch = store.epoch();
        const saved = chat(store, "k");
        store.close();
        const file = path.join(dir, "live.sqlite");
        const db = new DatabaseSync(file);
        try {
            db.exec(`
            DROP INDEX IF EXISTS chats_active_character_seq;
            DROP INDEX IF EXISTS chats_trashed;
            ALTER TABLE chats DROP COLUMN trashedAt;
            ALTER TABLE chats ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
            UPDATE chats SET meta = (SELECT meta FROM chatMetadata WHERE chatSeq = chats.seq);
            DROP TABLE chatMetadata;
            PRAGMA user_version = 3;
        `);
            if (!beforeTrash)
                db.exec(`
            ALTER TABLE chats ADD COLUMN trashedAt INTEGER;
            CREATE INDEX chats_active_character_seq ON chats (characterId, seq) WHERE trashedAt IS NULL;
        `);
        } finally {
            db.close();
        }
        return { dir, file, base, epoch, saved };
    }

    it.each([true, false])(
        "upgrades and restores inline metadata without losing chat identity or messages (pre-trash %s)",
        async (beforeTrash) => {
            const { dir, file, base, epoch, saved } = legacyStore(beforeTrash);
            const other = fileStore(dir, "copy.sqlite");
            await installSnapshot(other, file, kinds);
            expect(chat(other, "k")?.data).toEqual(saved!.data);
            const opened = fileStore(dir);
            expect(opened.epoch()).toBe(epoch);
            expect(chat(opened, "k")).toEqual(saved);
            const db = new DatabaseSync(file, { readOnly: true });
            try {
                expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
                expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
            } finally {
                db.close();
            }
            opened.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { note: "new" } }])] });
            expect(chat(opened, "k")?.data.note).toBe("new");
        },
    );

    it("rolls back the schema upgrade together with a failed summary rebuild", () => {
        const { dir, file } = legacyStore();
        const db = new DatabaseSync(file);
        try {
            db.exec("DROP TABLE chatSummaries; UPDATE chats SET meta = 'invalid'");
            expect(() => fileStore(dir)).toThrow(/summary/);
            expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
            expect(db.prepare("SELECT meta FROM chats").get()).toEqual({ meta: "invalid" });
            expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chatMetadata'").get()).toBeUndefined();
        } finally {
            db.close();
        }
    });

    it("reads character collections in chat and message order, including empty chats, and charges omitted-meta window budgets accurately", () => {
        const store = memoryStore();
        store.applyChanges({ ops: [createCharacter("c")] });
        store.applyChanges({
            chats: [
                group("one", null, [
                    {
                        op: "create",
                        chat: { name: "One", note: "", localLore: [], message: [m("a1", "first"), m("a2", "second")] },
                    },
                ]),
                group("empty", null, [{ op: "create", chat: { name: "Empty", note: "", localLore: [], message: [] } }]),
                group("three", null, [
                    {
                        op: "create",
                        chat: {
                            name: "Three",
                            note: "",
                            localLore: [],
                            memos: { m1: { text: "x".repeat(400), createdAt: 1, updatedAt: 1 } },
                            oocLog: {
                                q1: {
                                    id: "q1",
                                    segment: "s",
                                    anchorMessageId: null,
                                    question: "y".repeat(400),
                                    time: 1,
                                },
                            },
                            message: [m("c1", "alpha"), m("c2", "beta"), m("c3", "gamma")],
                        },
                    },
                ]),
            ],
        });

        const collection = store.readRefs([], { chatCollections: ["c"] }).chatCollections[0];
        expect(collection.order?.ids).toEqual(["one", "empty", "three"]);
        expect(
            collection.chats.map((entry) => ({
                id: entry.id,
                messages: entry.data.message.map((msg) => msg.chatId),
            })),
        ).toEqual([
            { id: "one", messages: ["a1", "a2"] },
            { id: "empty", messages: [] },
            { id: "three", messages: ["c1", "c2", "c3"] },
        ]);

        const omittedWindow = store.readRefsWithinBudget(
            [],
            {
                chatWindows: [
                    { characterId: "c", id: "three", omitHeavyMeta: true, limit: 2 },
                    { characterId: "c", id: "one", omitHeavyMeta: true, limit: 2 },
                ],
            },
            220,
        );
        expect(omittedWindow.chatWindows).toHaveLength(1);
        expect(omittedWindow.chatWindows![0]).toMatchObject({
            id: "three",
            omittedMeta: ["memos", "oocLog"],
            memoCount: 1,
            oocCount: 1,
        });
        expect(omittedWindow.chatWindows![0].data).not.toHaveProperty("memos");
        expect(omittedWindow.chatWindows![0].data).not.toHaveProperty("oocLog");
        expect(omittedWindow.unanswered?.chatWindows).toEqual([
            { characterId: "c", id: "one", omitHeavyMeta: true, limit: 2 },
        ]);
    });
});
