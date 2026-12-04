// @vitest-environment node
import { copyFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { MAX_CHAT_GROUP_IDS } from "../data/chatStore.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    registerChatStoreHooks,
    bumped,
    characters,
    chat,
    conflictsOf,
    counter,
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
    stores,
    tempDir,
    text,
} from "./chatStoreHarness.ts";

// Server chat store replays, including missing targets and group idempotency IDs.

registerChatStoreHooks();

describe("idempotent replay", () => {
    it("replays an immutable batch: appends and single removes are no-ops, edits are idempotent, and destructive ops conflict", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const appendBatch = {
            chats: [
                group("k", tokens.chat, [
                    { op: "append", messages: [m("d", "D"), m("e", "E")], anchor: { after: "b" } },
                ] as ChatOp[]),
            ],
        };
        const first = store.applyChanges(appendBatch).chats[0].revision!;
        expect(first).toBe(bumped(tokens.chat, 1));
        const writes = store.writeCount();
        const state = store.readKinds([characters], { chats: true });
        // An exact replay publishes a reference at the unchanged chat revision without a chat write.
        expect(store.applyChanges(appendBatch).chats[0].revision).toBe(first);
        expect(store.writeCount()).toBe(writes);
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 1 });
        // Partly landed: the missing one is inserted at the anchor, the present one is skipped.
        const partial = store.applyChanges({
            chats: [
                group("k", tokens.chat, [
                    { op: "append", messages: [m("d", "D"), m("f", "F")], anchor: { after: "b" } },
                ]),
            ],
        }).chats[0].revision!;
        expect(partial).toBe(bumped(first, 1));
        expect(messageIds(store, "k")).toEqual(["a", "b", "f", "d", "e", "c"]);
        // Different content under an existing id is a conflict.
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [
                        group("k", tokens.chat, [
                            { op: "append", messages: [m("d", "changed")], anchor: { end: true } },
                        ]),
                    ],
                }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: partial }]);

        // A single missing remove is a no-op; the same remove of several ids conflicts.
        const removeBatch = { chats: [group("k", tokens.chat, [{ op: "remove", ids: ["f"] }] as ChatOp[])] };
        const removed = store.applyChanges(removeBatch).chats[0].revision!;
        expect(removed).toBe(bumped(partial, 1));
        expect(store.applyChanges(removeBatch).chats[0].revision).toBe(removed);
        expect(store.writeCount()).toBe(writes + 2);
        expect(
            conflictsOf(() =>
                store.applyChanges({ chats: [group("k", removed, [{ op: "remove", ids: ["f", "e"] }])] }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: removed }]);

        // Edits replay to the same content.
        const editBatch = {
            chats: [
                group("k", tokens.chat, [
                    { op: "meta", set: { note: "n" }, unset: ["name"] },
                    { op: "setText", id: "a", text: "A2" },
                    { op: "setMessage", message: m("b", "B2") },
                ] as ChatOp[]),
            ],
        };
        const edited = store.applyChanges(editBatch).chats[0].revision!;
        const content = JSON.stringify(chat(store, "k")!.data);
        expect(store.applyChanges(editBatch).chats[0].revision).toBe(bumped(edited, 3));
        expect(JSON.stringify(chat(store, "k")!.data)).toBe(content);

        // Create, delete, replace, and reorder replays conflict, so the client reads back and compares.
        const createBatch = {
            chats: [group("n", null, [{ op: "create", chat: { message: [m("x")] } as never }] as ChatOp[])],
        };
        const created = store.applyChanges(createBatch);
        expect(conflictsOf(() => store.applyChanges(createBatch))).toEqual([
            { kind: "chat", characterId: "c", id: "n", revision: created.chats[0].revision },
        ]);
        const orderBatch = { chatOrders: [order(created.chatOrders[0].revision, ["n", "k"])] };
        const reordered = store.applyChanges(orderBatch);
        expect(conflictsOf(() => store.applyChanges(orderBatch))).toEqual([
            { kind: "chatOrder", characterId: "c", revision: reordered.chatOrders[0].revision },
        ]);
        const replaceBatch = {
            chats: [
                group("n", created.chats[0].revision, [
                    { op: "replace", chat: { message: [m("x")] } as never },
                ] as ChatOp[]),
            ],
        };
        const replaced = store.applyChanges(replaceBatch).chats[0].revision;
        expect(conflictsOf(() => store.applyChanges(replaceBatch))).toEqual([
            { kind: "chat", characterId: "c", id: "n", revision: replaced },
        ]);
        // A delete group is refused (deletion goes through the trash); once the trash deleted the chat,
        // the same group conflicts as gone.
        const deleteBatch = { chats: [group("n", replaced, [{ op: "delete" }] as ChatOp[])] };
        expect(conflictsOf(() => store.applyChanges(deleteBatch))).toEqual([
            { kind: "chat", characterId: "c", id: "n", revision: replaced, reason: "useTrash" },
        ]);
        expect(chat(store, "n")!.revision).toBe(replaced);
        deleteChatThroughTrash(store, "c", "n");
        expect(conflictsOf(() => store.applyChanges(deleteBatch))).toEqual([
            { kind: "chat", characterId: "c", id: "n", revision: null },
        ]);
    });
});

describe("missing targets", () => {
    const tr = (source: string, text = "translated"): MessageTranslation => ({
        text,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
    });
    const patch = (id: string, set: Record<string, unknown>): ChatOp => ({ op: "patchMessage", id, set }) as ChatOp;
    /** A feed-backed store with `k` (a, b, c), a generation `gb` open on `b`, and `c` removed on the current revision. */
    function setup() {
        const feed = createChangeFeed();
        const store = createResourceStore({ file: ":memory:", kinds, feed });
        stores.push(store);
        const events: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        feed.subscribe((event) => {
            if (event.type === "change") events.push(event);
        });
        const base = seed(store).chat;
        const begun = store.applyChanges({ chats: [group("k", base, [{ op: "begin", id: "b", generationId: "gb" }])] })
            .chats[0].revision!;
        const current = store.applyChanges({ chats: [group("k", begun, [{ op: "remove", ids: ["c"] }])] }).chats[0]
            .revision!;
        return { store, events, base, current };
    }

    it("reports a gone message per op in op order, aligned with the checkpoint and translation outcomes, and commits the group's other ops", () => {
        const { store, events, base, current } = setup();
        const result = store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "setText", id: "c", text: "gone", generation: { id: "gc", seq: 1 } },
                    { op: "append", messages: [m("d", "D")], anchor: { end: true } },
                    { op: "setText", id: "b", text: "B2", generation: { id: "gb", seq: 1 } },
                    patch("c", { disabled: true }),
                    { op: "setTranslation", id: "c", translation: null },
                    { op: "setTranslation", id: "b", translation: tr("B2") },
                    { op: "setMessage", message: m("c", "C2") },
                    { op: "setText", id: "a", text: "A2" },
                ]),
            ],
        }).chats[0];
        expect(result).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(current, 4),
            stale: true,
            checkpoints: ["ignored", "applied"],
            translations: ["ignored", "applied"],
            targets: ["missing", "applied", "missing", "missing", "applied", "missing", "applied"],
        });
        expect(chat(store, "k")!.data.message).toEqual([
            m("a", "A2"),
            { ...m("b", "B2"), translation: tr("B2") },
            m("d", "D"),
        ]);
        // The feed patch carries the rows the group changed, from the actual base; nothing of `c`.
        expect(events.at(-1)!.changes.chats).toEqual([
            {
                characterId: "c",
                id: "k",
                revision: result.revision,
                trashedAt: null,
                summary: {
                    characterId: "c",
                    id: "k",
                    revision: result.revision,
                    name: "K",
                    fmIndex: -1,
                    lastMessagePreview: "D",
                },
                patch: {
                    baseRevision: current,
                    count: 3,
                    messages: [
                        { after: null, message: m("a", "A2") },
                        { after: "a", message: { ...m("b", "B2"), translation: tr("B2") } },
                        { after: "b", message: m("d", "D") },
                    ],
                },
            },
        ]);
    });

    it("publishes a plain reference at the unchanged chat revision when every target is gone", () => {
        const { store, events, base, current } = setup();
        const state = store.readKinds([characters], { chats: true });
        const writes = store.writeCount();
        const ops: ChatOp[] = [
            { op: "setText", id: "c", text: "gone" },
            patch("c", { disabled: true }),
            { op: "setTranslation", id: "c", translation: null },
            { op: "setMessage", message: m("c", "C2") },
        ];
        expect(store.applyChanges({ chats: [group("k", base, ops)] }).chats[0]).toEqual({
            characterId: "c",
            id: "k",
            revision: current,
            stale: true,
            translations: ["ignored"],
            targets: ["missing", "missing", "missing", "missing"],
        });
        expect(store.applyChanges({ chats: [group("k", current, ops)] }).chats[0]).toEqual({
            characterId: "c",
            id: "k",
            revision: current,
            translations: ["ignored"],
            targets: ["missing", "missing", "missing", "missing"],
        });
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 2 });
        expect(store.writeCount()).toBe(writes);
        expect(events.slice(-2).map(({ cursor, changes }) => ({ cursor, chats: changes.chats }))).toEqual(
            [1, 2].map((advance) => ({
                cursor: state.cursor + advance,
                chats: [{ characterId: "c", id: "k", revision: current, trashedAt: null }],
            })),
        );
    });

    it("still rolls the whole group back for an append after a gone anchor, a multi-id remove with a gone id, and a begin of a gone message", () => {
        const { store, base, current } = setup();
        const state = snapshotState(store);
        const writes = store.writeCount();
        for (const ops of [
            [
                { op: "setText", id: "c", text: "gone" },
                { op: "append", messages: [m("d", "D")], anchor: { after: "c" } },
            ],
            [
                { op: "setText", id: "a", text: "A2" },
                { op: "remove", ids: ["a", "c"] },
            ],
            [
                { op: "setText", id: "a", text: "A2" },
                { op: "begin", id: "c", generationId: "gc" },
            ],
        ] as ChatOp[][]) {
            for (const revision of [base, current]) {
                expect(
                    conflictsOf(() => store.applyChanges({ chats: [group("k", revision, ops)] })),
                    JSON.stringify(ops),
                ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: current }]);
            }
        }
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
    });
});

describe("group idempotency ids", () => {
    const tr = (source: string, text = "translated"): MessageTranslation => ({
        text,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
    });
    /** A group as the tab sends it: with its id, and `retry` for a resend after a lost answer. */
    const identified = (
        chatId: string,
        baseRevision: string | null,
        ops: ChatOp[],
        groupId: string,
        retry = false,
    ) => ({
        ...group(chatId, baseRevision, ops),
        groupId,
        ...(retry ? { retry: true as const } : {}),
    });
    const note = (value: string): ChatOp => ({ op: "meta", set: { note: value }, unset: [] }) as ChatOp;
    /** A feed-backed store with `k` (a, b, c). */
    function setup() {
        const feed = createChangeFeed();
        const store = createResourceStore({ file: ":memory:", kinds, feed });
        stores.push(store);
        const events: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        feed.subscribe((event) => {
            if (event.type === "change") events.push(event);
        });
        return { store, events, base: seed(store).chat };
    }
    /** The remembered ids of the live file (its `chatGroups` rows), oldest first. */
    function rememberedIds(file: string): { chatSeq: number; groupId: string; revision: number }[] {
        const db = new DatabaseSync(file);
        try {
            return db.prepare("SELECT chatSeq, groupId, revision FROM chatGroups ORDER BY seq").all() as never;
        } finally {
            db.close();
        }
    }

    it("answers remembered edits and expired retries before refusing writes to a trashed chat", () => {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 4, 1) });
        onTestFinished(() => {
            vi.useRealTimers();
        });
        const { store, events, base } = setup();
        store.applyChanges({
            chats: [
                group("spare", null, [{ op: "create", chat: { name: "Spare", note: "", localLore: [], message: [] } }]),
            ],
        });
        const first = identified("k", base, [note("first")], "first");
        let revision = store.applyChanges({ chats: [first] }).chats[0].revision!;
        // Fill the receipt window with newer edits so the first retry really did land and expire.
        for (let i = 1; i < MAX_CHAT_GROUP_IDS; i++) {
            revision = store.applyChanges({ chats: [identified("k", revision, [note(String(i))], String(i))] }).chats[0]
                .revision!;
        }
        const last = identified("k", revision, [note("last")], "last");
        const applied = store.applyChanges({ chats: [last] }).chats[0];
        const marked = store.changeChatTrash(
            "trash",
            { characterId: "c", chatId: "k", revision: applied.revision! },
            store.epoch(),
            () => false,
        );
        expect(marked).not.toHaveProperty("error");
        const writes = store.writeCount();
        events.length = 0;
        expect(store.applyChanges({ chats: [{ ...last, retry: true }] }).chats).toEqual([applied]);
        // A receipt is keyed by group id and takes precedence even over the legacy delete refusal.
        expect(store.applyChanges({ chats: [{ ...last, ops: [{ op: "delete" }], retry: true }] }).chats).toEqual([
            applied,
        ]);
        expect(conflictsOf(() => store.applyChanges({ chats: [{ ...first, retry: true }] }))).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: marked.revision, reason: "expired" },
        ]);
        expect(chat(store, "k")).toMatchObject({ revision: marked.revision, data: { note: "last" } });
        expect(store.writeCount()).toBe(writes);
        expect(events).toEqual([]);
    });

    it("answers a replayed id with the earlier result and changes nothing: another writer's later edit stays, the revision and write count stay, and the feed carries nothing new", () => {
        const { store, events, base } = setup();
        const ops: ChatOp[] = [
            { op: "append", messages: [m("d", "D")], anchor: { end: true } },
            { op: "setText", id: "a", text: "mine" },
        ];
        const first = store.applyChanges({ chats: [identified("k", base, ops, "g1")] }).chats[0];
        expect(first).toEqual({ characterId: "c", id: "k", revision: bumped(base, 2) });
        // Another writer (a server job: no id) edits `a` after it.
        const theirs = store.applyChanges({
            chats: [group("k", first.revision!, [{ op: "setText", id: "a", text: "theirs" }])],
        }).chats[0].revision!;
        const state = snapshotState(store);
        const writes = store.writeCount();
        const published = events.length;
        // The resend after a lost answer, and a replay that is not in doubt: both answered as before.
        for (const retry of [true, false]) {
            expect(store.applyChanges({ chats: [identified("k", base, ops, "g1", retry)] }).chats[0]).toEqual(first);
        }
        expect(text(store, "k", "a")).toBe("theirs");
        expect(messageIds(store, "k")).toEqual(["a", "b", "c", "d"]);
        expect(chat(store, "k")!.revision).toBe(theirs);
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
        // Nothing is published: the feed already carried this group's ref when it applied.
        expect(events).toHaveLength(published);
        // The same ops under a fresh id are a new group: applied on the stale base, over the other writer.
        const fresh = store.applyChanges({ chats: [identified("k", base, ops, "g1-fresh")] }).chats[0];
        expect(fresh).toEqual({ characterId: "c", id: "k", revision: bumped(theirs, 1), stale: true });
        expect(text(store, "k", "a")).toBe("mine");
    });

    it("remembers stale, every checkpoint, the translation outcomes, and the missing targets, answering each checkpoint duplicate", () => {
        const { store, base } = setup();
        // Another writer removes `c` and opens a generation on `b` (a `begin` needs the current revision).
        const removed = store.applyChanges({ chats: [group("k", base, [{ op: "remove", ids: ["c"] }])] }).chats[0]
            .revision!;
        const current = store.applyChanges({
            chats: [group("k", removed, [{ op: "begin", id: "b", generationId: "g" }])],
        }).chats[0].revision!;
        const ops: ChatOp[] = [
            { op: "setText", id: "b", text: "one", generation: { id: "g", seq: 1 } },
            { op: "setTranslation", id: "a", translation: tr("A") },
            { op: "setTranslation", id: "b", translation: tr("not the stored text") },
            { op: "setText", id: "c", text: "gone" },
        ];
        const first = store.applyChanges({ chats: [identified("k", base, ops, "g2")] }).chats[0];
        expect(first.stale).toBe(true);
        expect(first.checkpoints).toEqual(["applied"]);
        expect(first.translations).toEqual(["applied", "ignored"]);
        expect(first.targets).toEqual(["applied", "applied", "applied", "missing"]);
        // The generation closes meanwhile; the replay is answered as the write it was.
        store.applyChanges({
            chats: [
                group("k", first.revision!, [
                    { op: "setText", id: "b", text: "final", generation: { id: "g", seq: 2, final: true } },
                ]),
            ],
        });
        const state = snapshotState(store);
        expect(store.applyChanges({ chats: [identified("k", base, ops, "g2", true)] }).chats[0]).toEqual({
            ...first,
            checkpoints: ["duplicate"],
        });
        expect(snapshotState(store)).toBe(state);
        expect(text(store, "k", "b")).toBe("final");
        expect(current).not.toBe(first.revision);
    });

    it("answers a replayed create with its message ids, also when the server renamed missing or duplicate ids, and creates no second chat", () => {
        const { store } = setup();
        const kept: ChatOp[] = [{ op: "create", chat: { name: "Two", message: [m("x", "X"), m("y", "Y")] } as never }];
        const renaming: ChatOp[] = [
            {
                op: "create",
                chat: {
                    name: "Three",
                    message: [m("x", "X"), m("x", "duplicate id"), { role: "user", data: "no id" }],
                },
            } as never,
        ];
        const two = store.applyChanges({ chats: [identified("k2", null, kept, "c1")] }).chats[0];
        expect(two.messageIds).toEqual(["x", "y"]);
        const three = store.applyChanges({ chats: [identified("k3", null, renaming, "c2")] }).chats[0];
        expect(three.messageIds).toHaveLength(3);
        expect(three.messageIds![0]).toBe("x");
        expect(three.messageIds![1]).not.toBe("x");
        expect(messageIds(store, "k3")).toEqual(three.messageIds);
        const state = snapshotState(store);
        const writes = store.writeCount();
        expect(store.applyChanges({ chats: [identified("k2", null, kept, "c1", true)] }).chats[0]).toEqual(two);
        expect(store.applyChanges({ chats: [identified("k3", null, renaming, "c2", true)] }).chats[0]).toEqual(three);
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
        expect(orderOf(store)!.ids).toEqual(["k", "k2", "k3"]);
        // The create under a fresh id is what it always was: a conflict with the existing chat.
        expect(conflictsOf(() => store.applyChanges({ chats: [identified("k2", null, kept, "c1-fresh")] }))).toEqual([
            { kind: "chat", characterId: "c", id: "k2", revision: two.revision },
        ]);
    });

    it("remembers a group that changed nothing, so its resend does not apply once another writer recreated its target", () => {
        const { store, base } = setup();
        const current = store.applyChanges({ chats: [group("k", base, [{ op: "remove", ids: ["c"] }])] }).chats[0]
            .revision!;
        const ops: ChatOp[] = [{ op: "setText", id: "c", text: "mine" }];
        const first = store.applyChanges({ chats: [identified("k", current, ops, "g3")] }).chats[0];
        expect(first).toEqual({ characterId: "c", id: "k", revision: current, targets: ["missing"] });
        // Another writer puts `c` back.
        store.applyChanges({
            chats: [group("k", current, [{ op: "append", messages: [m("c", "theirs")], anchor: { end: true } }])],
        });
        expect(store.applyChanges({ chats: [identified("k", current, ops, "g3", true)] }).chats[0]).toEqual(first);
        expect(text(store, "k", "c")).toBe("theirs");
    });

    it("remembers nothing of a batch another group's conflict rolled back", () => {
        const { store, base } = setup();
        const ops: ChatOp[] = [{ op: "setText", id: "a", text: "mine" }];
        const state = snapshotState(store);
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [identified("k", base, ops, "g4"), group("missing", base, [{ op: "delete" }])],
                }),
            ),
        ).toEqual([{ kind: "chat", characterId: "c", id: "missing", revision: null }]);
        expect(snapshotState(store)).toBe(state);
        // Not remembered: the resend applies as a first attempt.
        expect(store.applyChanges({ chats: [identified("k", base, ops, "g4", true)] }).chats[0]).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(base, 1),
        });
        expect(text(store, "k", "a")).toBe("mine");
    });

    it("answers a remembered id before the generation lock and the anchor check", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        const base = seed(store).chat;
        const ops: ChatOp[] = [
            { op: "append", messages: [m("d", "D")], anchor: { after: "b" } },
            { op: "setText", id: "a", text: "mine" },
        ];
        const first = store.applyChanges({ chats: [identified("k", base, ops, "g5")] }).chats[0];
        // A job takes `a`, and another writer removes the anchor `b`.
        lock.addToken("t");
        lock.acquire({ characterId: "c", chatId: "k", messageId: "a" }, { jobId: "J", generationId: "g", token: "t" });
        const current = store.applyChanges({ chats: [group("k", first.revision!, [{ op: "remove", ids: ["b"] }])] })
            .chats[0].revision!;
        const state = snapshotState(store);
        expect(store.applyChanges({ chats: [identified("k", base, ops, "g5", true)] }).chats[0]).toEqual(first);
        expect(snapshotState(store)).toBe(state);
        // The same ops as a new group meet the lock first (and the gone anchor after it).
        expect(conflictsOf(() => store.applyChanges({ chats: [identified("k", base, ops, "g5-fresh")] }))).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: current, reason: "generating", messageIds: ["a"] },
        ]);
    });

    it("remembers the newest 100 ids of a chat: an evicted retry conflicts as expired, a remembered one is answered, and a retry on a newer base or a fresh id applies", () => {
        const dir = tempDir();
        const store = fileStore(dir);
        const base = seed(store).chat;
        const revisions: string[] = [];
        let revision = base;
        for (let index = 1; index <= MAX_CHAT_GROUP_IDS + 1; index += 1) {
            revision = store.applyChanges({ chats: [identified("k", revision, [note(`n${index}`)], `g${index}`)] })
                .chats[0].revision!;
            revisions.push(revision);
        }
        const remembered = rememberedIds(path.join(dir, "live.sqlite"));
        expect(remembered).toHaveLength(MAX_CHAT_GROUP_IDS);
        expect(remembered[0]).toEqual({ chatSeq: 1, groupId: "g2", revision: counter(revisions[1]) });
        expect(remembered.at(-1)!.groupId).toBe(`g${MAX_CHAT_GROUP_IDS + 1}`);
        const current = revisions.at(-1)!;
        const state = snapshotState(store);
        // Evicted: its retry may have landed (it did), so it is refused as expired, not applied again.
        expect(
            conflictsOf(() => store.applyChanges({ chats: [identified("k", base, [note("n1")], "g1", true)] })),
        ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: current, reason: "expired" }]);
        // An unknown retry whose base is not newer than the oldest remembered group's revision: the same.
        for (const stale of [base, revisions[0], revisions[1]]) {
            expect(
                conflictsOf(() =>
                    store.applyChanges({ chats: [identified("k", stale, [note("x")], "unknown", true)] }),
                ),
            ).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: current, reason: "expired" }]);
        }
        // Still remembered: answered as it was.
        expect(
            store.applyChanges({ chats: [identified("k", revisions[0], [note("n2")], "g2", true)] }).chats[0],
        ).toEqual({ characterId: "c", id: "k", revision: revisions[1] });
        expect(snapshotState(store)).toBe(state);
        expect(chat(store, "k")!.data.note).toBe(`n${MAX_CHAT_GROUP_IDS + 1}`);
        // A retry on a base newer than the oldest remembered group would still be remembered had it
        // landed: it applies (stale). A group without `retry` is never refused as expired.
        expect(
            store.applyChanges({ chats: [identified("k", revisions[2], [note("newer base")], "unknown-newer", true)] })
                .chats[0],
        ).toEqual({ characterId: "c", id: "k", revision: bumped(current, 1), stale: true });
        expect(store.applyChanges({ chats: [identified("k", base, [note("n1 again")], "g1")] }).chats[0]).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(current, 2),
            stale: true,
        });
        expect(chat(store, "k")!.data.note).toBe("n1 again");
        expect(rememberedIds(path.join(dir, "live.sqlite"))).toHaveLength(MAX_CHAT_GROUP_IDS);
    });

    it("creates the table in a database from before it, keeps the ids across a reopen, drops them with the chat and on a restore, and restores snapshots with and without it", async () => {
        const dir = tempDir();
        const file = path.join(dir, "live.sqlite");
        const ops: ChatOp[] = [{ op: "setText", id: "a", text: "mine" }];
        let store = createResourceStore({ file, kinds });
        const base = seed(store).chat;
        store.close();
        // A database created before the `chatGroups` table existed: none.
        const db = new DatabaseSync(file);
        db.exec("DROP TABLE chatGroups");
        db.close();
        store = createResourceStore({ file, kinds });
        const first = store.applyChanges({ chats: [identified("k", base, ops, "g6")] }).chats[0];
        expect(first.revision).toBe(bumped(base, 1));
        expect(store.applyChanges({ chats: [identified("k", base, ops, "g6", true)] }).chats[0]).toEqual(first);
        store.close();
        expect(rememberedIds(file).map((row) => row.groupId)).toEqual(["g6"]);
        // Reopened: still remembered.
        store = createResourceStore({ file, kinds });
        expect(store.applyChanges({ chats: [identified("k", base, ops, "g6", true)] }).chats[0]).toEqual(first);
        expect(text(store, "k", "a")).toBe("mine");
        // A physical backup carries the table; a restore from it starts without ids (the chats are
        // deleted, which cascades), and old tokens are refused by the new epoch anyway.
        const snapshot = path.join(dir, "snapshot.sqlite");
        await store.backupTo(snapshot);
        expect(rememberedIds(snapshot).map((row) => row.groupId)).toEqual(["g6"]);
        store.applyChanges({ chats: [identified("k", first.revision!, [note("after the backup")], "g7")] });
        await installSnapshot(store, snapshot, kinds);
        store.close();
        expect(rememberedIds(file)).toEqual([]);
        store = createResourceStore({ file, kinds });
        expect(chat(store, "k")!.data.note).toBe("");
        // A snapshot from before the table restores as well.
        const older = path.join(dir, "older.sqlite");
        copyFileSync(snapshot, older);
        const olderDb = new DatabaseSync(older, { enableForeignKeyConstraints: false });
        olderDb.exec("DROP TABLE chatGroups");
        olderDb.close();
        const restoredBase = chat(store, "k")!.revision;
        store.applyChanges({ chats: [identified("k", restoredBase, [note("before the older restore")], "g8")] });
        await installSnapshot(store, older, kinds);
        expect(chat(store, "k")!.data.note).toBe("");
        // Deleting the chat drops its ids with it (another incarnation under the id remembers none):
        // the old group's base names the old incarnation, so it conflicts instead of applying.
        const k = chat(store, "k")!.revision;
        store.applyChanges({ chats: [identified("k", k, ops, "g9")] });
        store.close();
        expect(rememberedIds(file).map((row) => row.groupId)).toEqual(["g9"]);
        store = createResourceStore({ file, kinds });
        const deleted = chat(store, "k")!.revision;
        store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
        deleteChatThroughTrash(store, "c", "k");
        store.close();
        expect(rememberedIds(file)).toEqual([]);
        store = createResourceStore({ file, kinds });
        stores.push(store);
        const recreated = store.applyChanges({
            chats: [group("k", null, [{ op: "create", chat: { name: "K again", message: [m("a", "A")] } as never }])],
        }).chats[0];
        expect(conflictsOf(() => store.applyChanges({ chats: [identified("k", deleted, ops, "g9", true)] }))).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: recreated.revision },
        ]);
        expect(text(store, "k", "a")).toBe("A");
    });

    it("refuses a malformed groupId or retry before anything is written, naming the group", () => {
        const { store, base } = setup();
        const state = snapshotState(store);
        const writes = store.writeCount();
        const length = `groupId must be a string of 1 to 128 characters`;
        for (const [extra, message] of [
            [{ groupId: "" }, length],
            [{ groupId: "x".repeat(129) }, length],
            [{ groupId: 5 }, length],
            [{ groupId: null }, length],
            [{ retry: true }, "retry must be true and needs a groupId"],
            [{ groupId: "g", retry: false }, "retry must be true and needs a groupId"],
            [{ groupId: "g", retry: 1 }, "retry must be true and needs a groupId"],
        ] as [Record<string, unknown>, string][]) {
            rejects(
                () =>
                    store.applyChanges({
                        chats: [
                            group("k2", null, [{ op: "create", chat: {} as never }]),
                            { ...group("k", base, [note("x")]), ...extra } as never,
                        ],
                    }),
                `chats[1]: ${message}`,
            );
        }
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
        // The longest accepted id.
        expect(
            store.applyChanges({ chats: [identified("k", base, [note("x")], "x".repeat(128))] }).chats[0].revision,
        ).toBe(bumped(base, 1));
    });
});
