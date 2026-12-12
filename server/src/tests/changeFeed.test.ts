// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { MAX_FEED_PUBLICATION_PATCH_BYTES } from "../../../shared/resources.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import {
    CommittedWriteError,
    JobTokenError,
    ResourceBatchConflictError,
    ResourceConflictError,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { characters, chatCreate, createChangeFeedHarness, empty, kinds, modules } from "./changeFeedHarness.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { installSnapshot, stageSnapshot } from "./stagedRestore.ts";

// The publisher of the live updates: the resource store publishes one change set per committed
// outer write (`put`, `delete`, `applyChanges`, `transaction`) after the commit, with side effects
// (a character's order on create, its chats and order on delete), a record's final revision when it
// changed twice, nothing for a rolled-back write or a 409, and `replaceAll`'s new epoch after it is
// installed. The socket that carries it is in `events.test.ts`.

const { setup, openStore, makeTempDir } = createChangeFeedHarness();
const plugins = kinds.get("plugins")!;
const ui = kinds.get("ui")!;

describe("the change feed", () => {
    it("keeps the trash mark on a coalesced live entry even when its summary exceeds the publication budget", () => {
        const { store, events } = setup();
        const ref = { characterId: "c", chatId: "k" };
        const id = { characterId: "c", id: "k" };
        store.put(characters, "c", { chaId: "c" }, null);
        store.applyChanges({
            chats: ["k", "spare"].map((chatId) => ({
                ...ref,
                chatId,
                baseRevision: null,
                ops: [chatCreate(chatId)],
            })),
        });
        const entries = () => events.flatMap((event) => (event.type === "change" ? event.changes.chats : []));
        const stamp = Date.UTC(2026, 4, 1);
        vi.useFakeTimers({ toFake: ["Date"], now: stamp });
        try {
            const change = (action: "trash" | "restore" | "delete", held = false) =>
                store.changeChatTrash(
                    action,
                    { ...ref, revision: store.chatRevision("c", "k")! },
                    store.epoch(),
                    () => held,
                );
            events.length = 0;
            const small = change("trash");
            expect(entries()).toMatchObject([
                {
                    ...id,
                    revision: small.revision,
                    trashedAt: stamp,
                    summary: { ...id, revision: small.revision, trashedAt: stamp, name: "k" },
                },
            ]);
            const active = change("restore");
            events.length = 0;
            // Two commits in the same publication, as happens when a nested write joins an outer one.
            store.applyChanges({
                get chats() {
                    store.applyChanges({
                        chats: [
                            {
                                ...ref,
                                baseRevision: active.revision,
                                ops: [{ op: "meta", set: { name: "x".repeat(MAX_FEED_PUBLICATION_PATCH_BYTES) } }],
                            },
                        ],
                    });
                    change("trash");
                    return [];
                },
            });
            const marked = store.chatRevision("c", "k")!;
            expect(events).toHaveLength(1);
            expect(entries()).toEqual([{ ...id, revision: marked, trashedAt: stamp }]);
            const writes = store.writeCount();
            events.length = 0;
            expect(change("trash", true)).toMatchObject({ revision: marked, trashedAt: stamp });
            expect(change("delete", true)).toMatchObject({ error: "generating", revision: marked });
            expect(store.writeCount()).toBe(writes);
            expect(events).toEqual([]);
            const restored = change("restore", true);
            expect(restored).toMatchObject({ ...id, trashedAt: null });
            expect(events).toHaveLength(1);
            expect(entries()).toMatchObject([{ ...id, revision: restored.revision, trashedAt: null }]);
            events.length = 0;
            const restoredWrites = store.writeCount();
            expect(change("restore", true)).toEqual(restored);
            expect(store.writeCount()).toBe(restoredWrites);
            expect(events).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("coalesces summary knowledge across writes and nested scopes at the final revision", () => {
        // `last: "deletion"`: the chat is trashed and permanently deleted after `first`, ending as a tombstone.
        const cases: {
            first: ChatOp;
            last: ChatOp | "deletion";
            known: "summary" | "base" | "unknown";
            name?: string;
            preview?: string;
        }[] = [
            {
                first: { op: "meta", set: { name: "Renamed" } },
                last: { op: "setText", id: "m", text: "checkpoint" },
                known: "summary",
                name: "Renamed",
                preview: "checkpoint",
            },
            {
                first: { op: "setText", id: "m", text: " M" },
                last: { op: "setText", id: "m", text: "M " },
                known: "base",
            },
            {
                first: { op: "meta", set: { name: "First" } },
                last: { op: "meta", set: { name: "Last" } },
                known: "summary",
                name: "Last",
                preview: "M",
            },
            {
                first: { op: "meta", set: { name: "First" } },
                last: { op: "replace", chat: { id: "k", name: "Unknown", note: "", localLore: [], message: [] } },
                known: "unknown",
            },
            {
                first: {
                    op: "replace",
                    chat: {
                        id: "k",
                        name: "Unknown",
                        note: "",
                        localLore: [],
                        message: [{ chatId: "m", data: "M", role: "char" }],
                    },
                },
                last: { op: "setText", id: "m", text: "M " },
                known: "unknown",
            },
            { first: { op: "meta", set: { name: "First" } }, last: "deletion", known: "unknown" },
        ];
        for (const nested of [false, true])
            for (const { first, last, known, name, preview } of cases) {
                const { store, events } = setup();
                store.put(characters, "c", { chaId: "c" }, null);
                store.applyChanges({
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k",
                            baseRevision: null,
                            ops: [chatCreate("k", [{ chatId: "m", data: "M", role: "char" }])],
                        },
                        // Another active chat lets `k` go to the trash.
                        { characterId: "c", chatId: "j", baseRevision: null, ops: [chatCreate("j")] },
                    ],
                });
                const base = store.chatRevision("c", "k");
                const group = (op: ChatOp) => ({
                    characterId: "c",
                    chatId: "k",
                    baseRevision: store.chatRevision("c", "k"),
                    ops: [op],
                });
                events.length = 0;
                // Input evaluation supplies independently committed writes in one publication scope. A
                // deletion has no batch form, so it always commits inside the scope.
                store.applyChanges({
                    get chats() {
                        store.applyChanges({ chats: [group(first)] });
                        if (last === "deletion") deleteChatThroughTrash(store, "c", "k");
                        else if (nested) store.applyChanges({ chats: [group(last)] });
                        expect(events).toEqual([]);
                        return nested || last === "deletion" ? [] : [group(last)];
                    },
                });
                const revision = store.chatRevision("c", "k");
                expect(events).toHaveLength(1);
                const event = events[0];
                if (event.type !== "change") throw new Error("expected a committed change");
                expect(
                    event.changes.chats,
                    `${nested}: ${first.op} then ${last === "deletion" ? last : last.op}`,
                ).toEqual([
                    {
                        characterId: "c",
                        id: "k",
                        revision,
                        // A tombstone carries no trash mark.
                        ...(revision === null ? {} : { trashedAt: null }),
                        ...(known === "base" ? { summaryBase: base } : {}),
                        ...(known === "summary"
                            ? {
                                  summary: {
                                      characterId: "c",
                                      id: "k",
                                      revision,
                                      name,
                                      fmIndex: -1,
                                      lastMessagePreview: preview,
                                  },
                              }
                            : {}),
                    },
                ]);
            }
    });

    it("delivers reentrant publications to every listener in publish order even when a listener throws", () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const feed = createChangeFeed();
        const seen: string[] = [];
        const failure = new Error("listener failed");
        feed.subscribe((event) => {
            seen.push(`a:${event.epoch}`);
            if (event.epoch === "e1") {
                feed.publish({ type: "epoch", epoch: "e2" });
                feed.publish({ type: "epoch", epoch: "e3" });
            }
        });
        feed.subscribe((event) => {
            seen.push(`throwing:${event.epoch}`);
            throw failure;
        });
        feed.subscribe((event) => {
            seen.push(`b:${event.epoch}`);
            if (event.epoch === "e1") feed.publish({ type: "epoch", epoch: "e4" });
        });

        expect(() => feed.publish({ type: "epoch", epoch: "e1" })).not.toThrow();
        expect(seen).toEqual([
            "a:e1",
            "throwing:e1",
            "b:e1",
            "a:e2",
            "throwing:e2",
            "b:e2",
            "a:e3",
            "throwing:e3",
            "b:e3",
            "a:e4",
            "throwing:e4",
            "b:e4",
        ]);
        expect(logged).toHaveBeenCalledTimes(4);
        for (const call of logged.mock.calls) expect(call).toContain(failure);
    });

    it("delivers to every listener, removes one on unsubscribe, and keeps going when a listener throws", () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const feed = createChangeFeed();
        const seen: string[] = [];
        feed.subscribe(() => {
            throw new Error("listener failed");
        });
        const off = feed.subscribe((event) => seen.push(`a:${event.epoch}`));
        feed.subscribe((event) => seen.push(`b:${event.epoch}`));
        feed.publish({ type: "epoch", epoch: "e1" });
        off();
        feed.publish({ type: "epoch", epoch: "e2" });
        expect(seen).toEqual(["a:e1", "b:e1", "b:e2"]);
        expect(console.error).toHaveBeenCalledTimes(2);
    });
});

describe("the store publishes committed changes", () => {
    it("logs independent nested commits once and publishes their newest cursor even when the enclosing write fails", () => {
        for (const outcome of ["commit", "input throw", "rollback"] as const) {
            const { store, events } = setup();
            const epoch = store.epoch();
            const before = store.get(ui, "main")!;
            let nested!: string;
            const write = () =>
                store.applyChanges({
                    get ops() {
                        nested = store.put(modules, "main", [], null).revision;
                        expect(store.cursor()).toBe(1);
                        expect(store.listChanges(0, 1, epoch)).toEqual({
                            epoch,
                            cursor: 1,
                            changes: { ...empty, resources: [{ kind: "modules", id: "main", revision: nested }] },
                        });
                        expect(events).toEqual([]);
                        if (outcome === "input throw") throw new Error("input failed");
                        return [
                            { kind: ui, id: "main", baseRevision: before.revision, data: { language: "de" } },
                            ...(outcome === "rollback"
                                ? [{ kind: modules, id: "main", baseRevision: null, data: [] }]
                                : []),
                        ];
                    },
                });
            if (outcome === "commit") write();
            else expect(write).toThrow(outcome === "input throw" ? "input failed" : ResourceBatchConflictError);
            const cursor = outcome === "commit" ? 2 : 1;
            const resources = [
                { kind: "modules", id: "main", revision: nested },
                ...(outcome === "commit"
                    ? [{ kind: "ui", id: "main", revision: store.get(ui, "main")!.revision }]
                    : []),
            ];
            expect(store.cursor()).toBe(cursor);
            expect(store.listChanges(0, cursor, epoch)).toEqual({ epoch, cursor, changes: { ...empty, resources } });
            expect(events).toEqual([{ type: "change", epoch, cursor, changes: { ...empty, resources } }]);
        }
    });

    it("keeps each publication's committed cursor during reentrant writes and omits it from streaming-only frames", () => {
        const { store, feed, events } = setup();
        let nested = false;
        feed.subscribe((event) => {
            if (event.type === "change" && !nested) {
                nested = true;
                store.put(plugins, "main", [], null);
            }
        });
        const observed: ChangeFeedEvent[] = [];
        feed.subscribe((event) => observed.push(event));
        store.put(modules, "main", [], null);
        expect(store.cursor()).toBe(2);
        expect(observed).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: 1,
                changes: {
                    ...empty,
                    resources: [{ kind: "modules", id: "main", revision: store.get(modules, "main")!.revision }],
                },
            },
            {
                type: "change",
                epoch: store.epoch(),
                cursor: 2,
                changes: {
                    ...empty,
                    resources: [{ kind: "plugins", id: "main", revision: store.get(plugins, "main")!.revision }],
                },
            },
        ]);
        const streaming = [{ characterId: "c", id: "k", streaming: [] }];
        store.publishStreaming(streaming);
        expect(events.at(-1)).toEqual({ type: "change", epoch: store.epoch(), changes: empty, streaming });
        expect(store.cursor()).toBe(2);
    });

    it("publishes an independently committed input write when the outer batch throws or rolls back", () => {
        for (const failure of ["input throw", "transaction rollback"] as const) {
            const { store, events } = setup();
            const before = store.get(ui, "main")!;
            let nestedRevision: string | null = null;
            expect(() =>
                store.applyChanges({
                    get ops() {
                        nestedRevision = store.put(modules, "main", [{ name: "nested" }], null).revision;
                        if (failure === "input throw") throw new Error("input failed");
                        return [
                            { kind: ui, id: "main", baseRevision: before.revision, data: { language: "de" } },
                            { kind: modules, id: "main", baseRevision: null, data: [] },
                        ];
                    },
                }),
            ).toThrow(failure === "input throw" ? "input failed" : ResourceBatchConflictError);

            expect(nestedRevision).not.toBeNull();
            expect(store.get(modules, "main")).toEqual({ revision: nestedRevision, data: [{ name: "nested" }] });
            expect(store.get(ui, "main")).toEqual(before);
            expect(events).toEqual([
                {
                    type: "change",
                    epoch: store.epoch(),
                    cursor: expect.any(Number),
                    changes: { ...empty, resources: [{ kind: "modules", id: "main", revision: nestedRevision }] },
                },
            ]);
        }
    });

    it("publishes a put's create and update with their revisions, after the commit (a listener reads and writes the committed state)", () => {
        const { feed, store, events } = setup();
        const observed: (string | null)[] = [];
        let wrote = false;
        feed.subscribe((event) => {
            observed.push(store.get(modules, "main")?.revision ?? null);
            if (!wrote) {
                // Outside the write's transaction and scope: a listener's own write commits and publishes.
                wrote = true;
                store.put(ui, "main", { language: "de" }, store.get(ui, "main")!.revision);
            }
        });
        const created = store.put(modules, "main", [{ name: "a" }], null).revision;
        expect(events[0]).toEqual({
            type: "change",
            epoch: store.epoch(),
            cursor: expect.any(Number),
            changes: { ...empty, resources: [{ kind: "modules", id: "main", revision: created }] },
        });
        expect(observed[0]).toBe(created);
        // The listener's write published after the first event.
        expect(events[1]).toMatchObject({ changes: { resources: [{ kind: "ui", id: "main" }] } });
        const updated = store.put(modules, "main", [{ name: "b" }], created).revision;
        expect(events.at(-1)).toEqual({
            type: "change",
            epoch: store.epoch(),
            cursor: expect.any(Number),
            changes: { ...empty, resources: [{ kind: "modules", id: "main", revision: updated }] },
        });
    });

    it("publishes nothing for a put or delete that conflicts", () => {
        const { store, events } = setup();
        const first = store.put(modules, "main", [], null).revision;
        store.put(modules, "main", [{ name: "x" }], first);
        events.length = 0;
        expect(() => store.put(modules, "main", [], first)).toThrow(ResourceConflictError);
        expect(() => store.put(modules, "main", [], null)).toThrow(ResourceConflictError);
        expect(() => store.delete(characters, "missing", first)).toThrow(ResourceConflictError);
        expect(() => store.put(modules, "other", [], null)).toThrow(ResourceValidationError);
        expect(events).toEqual([]);
    });

    it("publishes a character's create with its new chat order, and its delete with every chat and the order", () => {
        const { store, events } = setup();
        const created = store.put(characters, "c", { chaId: "c", name: "C" }, null).revision;
        const order = store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].order!;
        expect(events.at(-1)).toEqual({
            type: "change",
            epoch: store.epoch(),
            cursor: expect.any(Number),
            changes: {
                resources: [{ kind: "characters", id: "c", revision: created }],
                chats: [],
                chatOrders: [{ characterId: "c", revision: order.revision }],
            },
        });
        store.applyChanges({
            chats: [
                { characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] },
                { characterId: "c", chatId: "j", baseRevision: null, ops: [chatCreate("j")] },
            ],
        });
        events.length = 0;
        store.delete(characters, "c", created);
        expect(events).toHaveLength(1);
        const changes = (events[0] as Extract<ChangeFeedEvent, { type: "change" }>).changes;
        expect(changes.resources).toEqual([{ kind: "characters", id: "c", revision: null }]);
        expect(changes.chats).toEqual(
            expect.arrayContaining([
                { characterId: "c", id: "k", revision: null },
                { characterId: "c", id: "j", revision: null },
            ]),
        );
        expect(changes.chats).toHaveLength(2);
        expect(changes.chatOrders).toEqual([{ characterId: "c", revision: null }]);
    });

    it("publishes a batch's resources, chat groups, and final order revisions; a batch deleting a character cascades", () => {
        const { store, events } = setup();
        const applied = store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [chatCreate("k", [{ chatId: "a", data: "A", role: "user" }])],
                },
                { characterId: "c", chatId: "j", baseRevision: null, ops: [chatCreate("j")] },
            ],
        });
        const order = store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].order!;
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    resources: [{ kind: "characters", id: "c", revision: applied.results[0].revision }],
                    chats: applied.chats.map((chat) => ({
                        characterId: "c",
                        id: chat.id,
                        revision: chat.revision,
                        trashedAt: null,
                    })),
                    // The order the character's create made, then the creates: one entry, the final revision.
                    chatOrders: [{ characterId: "c", revision: order.revision }],
                },
            },
        ]);
        events.length = 0;
        const k = store.chatRevision("c", "k")!;
        const reordered = store.applyChanges({
            chats: [{ characterId: "c", chatId: "k", baseRevision: k, ops: [{ op: "setText", id: "a", text: "A2" }] }],
            chatOrders: [{ characterId: "c", baseRevision: order.revision, ids: ["j", "k"] }],
        });
        // A by-id write carries its feed patch: the stored row after the write, from the revision before it.
        const stored = (
            store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data as {
                message: { chatId: string; data: string }[];
            }
        ).message;
        expect(stored.map((message) => [message.chatId, message.data])).toEqual([["a", "A2"]]);
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    resources: [],
                    chats: [
                        {
                            characterId: "c",
                            id: "k",
                            revision: reordered.chats[0].revision,
                            trashedAt: null,
                            patch: { baseRevision: k, messages: [{ after: null, message: stored[0] }], count: 1 },
                            summary: {
                                characterId: "c",
                                id: "k",
                                revision: reordered.chats[0].revision,
                                name: "k",
                                fmIndex: -1,
                                lastMessagePreview: "A2",
                            },
                        },
                    ],
                    chatOrders: [{ characterId: "c", revision: reordered.chatOrders[0].revision }],
                },
            },
        ]);
        events.length = 0;
        const character = store.get(characters, "c")!.revision;
        store.applyChanges({ ops: [{ kind: characters, id: "c", baseRevision: character, delete: true }] });
        const changes = (events[0] as Extract<ChangeFeedEvent, { type: "change" }>).changes;
        expect(changes.resources).toEqual([{ kind: "characters", id: "c", revision: null }]);
        expect(changes.chats).toEqual(
            expect.arrayContaining([
                { characterId: "c", id: "k", revision: null },
                { characterId: "c", id: "j", revision: null },
            ]),
        );
        expect(changes.chatOrders).toEqual([{ characterId: "c", revision: null }]);
    });

    it("publishes nothing for a batch with an applied op and a stale one (409), a stale chat group, or an invalid batch", () => {
        const { store, events } = setup();
        const stale = store.put(modules, "main", [], null).revision;
        store.put(modules, "main", [{ name: "newer" }], stale);
        store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] }],
        });
        const k = store.chatRevision("c", "k")!;
        store.applyChanges({
            chats: [{ characterId: "c", chatId: "k", baseRevision: k, ops: [{ op: "meta", set: { name: "K2" } }] }],
        } as never);
        events.length = 0;
        expect(() =>
            store.applyChanges({
                ops: [
                    { kind: ui, id: "main", baseRevision: store.get(ui, "main")!.revision, data: { language: "fr" } },
                    { kind: modules, id: "main", baseRevision: stale, data: [] },
                ],
            }),
        ).toThrow(ResourceBatchConflictError);
        expect(() =>
            store.applyChanges({
                ops: [{ kind: plugins, id: "main", baseRevision: null, data: [] }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: k,
                        ops: [{ op: "replace", chat: { id: "k", name: "x", note: "", localLore: [], message: [] } }],
                    },
                ],
            } as never),
        ).toThrow(ResourceBatchConflictError);
        expect(() => store.applyChanges({ ops: [{ kind: characters, id: "", baseRevision: null, data: [] }] })).toThrow(
            ResourceValidationError,
        );
        expect(events).toEqual([]);
        expect(store.get(plugins, "main")).toBeNull();
    });

    it("publishes a job's in-process write with a live token, and nothing for an expired token or another epoch", () => {
        const { lock, store, events } = setup();
        store.put(characters, "c", { chaId: "c", name: "C" }, null);
        events.length = 0;
        lock.addToken("T");
        const applied = store.applyChanges(
            { chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] }] },
            { epoch: store.epoch(), jobToken: "T" },
        );
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            changes: { chats: [{ characterId: "c", id: "k", revision: applied.chats[0].revision }] },
        });
        lock.endJob("T");
        events.length = 0;
        expect(() =>
            store.applyChanges(
                { chats: [{ characterId: "c", chatId: "j", baseRevision: null, ops: [chatCreate("j")] }] },
                { epoch: store.epoch(), jobToken: "T" },
            ),
        ).toThrow(JobTokenError);
        expect(() =>
            store.applyChanges(
                { chats: [{ characterId: "c", chatId: "j", baseRevision: null, ops: [chatCreate("j")] }] },
                { epoch: "another" },
            ),
        ).toThrow();
        expect(events).toEqual([]);
    });

    it("publishes a transaction once after its commit with each record's final revision", () => {
        const { store, events } = setup();
        let insideCount = -1;
        const result = store.transaction(() => {
            const a = store.put(modules, "main", [{ name: "1" }], null).revision;
            store.put(modules, "main", [{ name: "2" }], a);
            store.put(characters, "c", { chaId: "c", name: "C" }, null);
            insideCount = events.length;
            return "ok";
        });
        expect(result).toBe("ok");
        expect(insideCount).toBe(0);
        expect(events).toHaveLength(1);
        const order = store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].order!;
        expect(events[0]).toEqual({
            type: "change",
            epoch: store.epoch(),
            cursor: expect.any(Number),
            changes: {
                resources: [
                    { kind: "modules", id: "main", revision: store.get(modules, "main")!.revision },
                    { kind: "characters", id: "c", revision: store.get(characters, "c")!.revision },
                ],
                chats: [],
                chatOrders: [{ characterId: "c", revision: order.revision }],
            },
        });
    });

    it("publishes nothing for a transaction that rolls back: a thrown body, or an inner success then a caught conflict", () => {
        const { store, events } = setup();
        const base = store.put(modules, "main", [], null).revision;
        store.put(modules, "main", [{ name: "newer" }], base);
        events.length = 0;
        expect(() =>
            store.transaction(() => {
                store.put(plugins, "main", [], null);
                throw new Error("body failed");
            }),
        ).toThrow("body failed");
        expect(() =>
            store.transaction(() => {
                store.put(plugins, "main", [], null);
                try {
                    store.put(modules, "main", [], base);
                } catch {
                    // Caught: the transaction still fails with the conflict and rolls back.
                }
                return "swallowed";
            }),
        ).toThrow(ResourceConflictError);
        expect(store.get(plugins, "main")).toBeNull();
        expect(events).toEqual([]);
        // The store publishes again afterwards (the scope was cleared).
        store.put(plugins, "main", [], null);
        expect(events).toHaveLength(1);
    });

    it("keeps a committed write when a listener throws", () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { feed, store, events } = setup();
        feed.subscribe(() => {
            throw new Error("listener failed");
        });
        const saved = store.put(modules, "main", [{ name: "kept" }], null);
        expect(store.get(modules, "main")).toEqual({ revision: saved.revision, data: [{ name: "kept" }] });
        expect(events).toHaveLength(1);
    });

    it("publishes `replaceAll`'s new epoch after it is installed, and later changes carry it", async () => {
        const { feed, store, events } = setup();
        const before = store.epoch();
        const installed: string[] = [];
        feed.subscribe((event) => {
            if (event.type === "epoch") {
                installed.push(store.epoch());
            }
        });
        const dir = makeTempDir("risu-change-feed-");
        const backup = path.join(dir, "empty.sqlite");
        await store.backupTo(backup);
        const next = await installSnapshot(store, backup, kinds);
        expect(next).not.toBe(before);
        expect(events.filter((event) => event.type === "epoch")).toEqual([{ type: "epoch", epoch: next }]);
        expect(installed).toEqual([next]);
        events.length = 0;
        store.put(modules, "main", [], null);
        expect(events[0]).toMatchObject({ type: "change", epoch: next });
    });

    it("lists every record's, chat's, and order's current revision without data", () => {
        const { store } = setup();
        const p = store.put(modules, "main", [], null).revision;
        const applied = store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] }],
        });
        const listing = store.listRevisions();
        expect(listing.epoch).toBe(store.epoch());
        expect(listing.resources).toEqual(
            expect.arrayContaining([
                { kind: "modules", id: "main", revision: p },
                { kind: "characters", id: "c", revision: applied.results[0].revision },
            ]),
        );
        expect(listing.resources.every((entry) => Object.keys(entry).sort().join() === "id,kind,revision")).toBe(true);
        expect(listing.chats).toEqual([
            { characterId: "c", id: "k", revision: applied.chats[0].revision, trashedAt: null },
        ]);
        expect(listing.chatOrders).toEqual([
            {
                characterId: "c",
                revision: store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].order!.revision,
            },
        ]);
    });
});

// A generation job's write runs `committed` after the commit and before the change is
// published, and the lists it returns ride on that change as `streaming`; a job's end publishes
// its released locks without a write (`publishStreaming`).
describe("the store publishes generation locks", () => {
    const lockOf = (messageId: string, generationId: string, seq = 0) => [
        { characterId: "c", id: "k", streaming: [{ messageId, generationId, seq }] },
    ];
    const setupChat = (file?: string) => {
        const context = setup(file);
        context.store.put(characters, "c", { chaId: "c", name: "C" }, null);
        context.store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [chatCreate("k", [{ chatId: "r", data: "", role: "char" }])],
                },
            ],
        });
        context.lock.addToken("T");
        context.events.length = 0;
        return context;
    };
    const change = (event: ChangeFeedEvent | undefined) => {
        if (event?.type !== "change") throw new Error("expected a committed change");
        return event;
    };

    it("runs `committed` after the commit and before publication, and the published change carries its lists", () => {
        const file = path.join(makeTempDir("risu-committed-"), "live.sqlite");
        const { store, events } = setupChat(file);
        const hookSaw: { revision: string | null; text: unknown; published: number }[] = [];
        const applied = store.applyChanges(
            {
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: store.chatRevision("c", "k"),
                        ops: [
                            { op: "begin", id: "r", generationId: "g1" },
                            { op: "setText", id: "r", text: "one", generation: { id: "g1", seq: 1 } },
                        ],
                    },
                ],
            },
            {
                epoch: store.epoch(),
                jobToken: "T",
                committed: (result) => {
                    // Only a different connection distinguishes a commit from the writer's own uncommitted row.
                    const reader = new DatabaseSync(file, { readOnly: true });
                    try {
                        const message = reader
                            .prepare("SELECT json_extract(data, '$.data') AS text FROM messages WHERE id = ?")
                            .get("r");
                        hookSaw.push({
                            revision: result.chats[0].revision,
                            text: message?.text,
                            published: events.length,
                        });
                    } finally {
                        reader.close();
                    }
                    return lockOf("r", "g1", 1);
                },
            },
        );
        expect(hookSaw).toEqual([{ revision: applied.chats[0].revision, text: "one", published: 0 }]);
        expect(applied.chats[0].revision).toBe(store.chatRevision("c", "k"));
        expect(events).toHaveLength(1);
        expect(change(events[0])).toEqual({
            type: "change",
            epoch: store.epoch(),
            cursor: expect.any(Number),
            changes: {
                resources: [],
                chats: [expect.objectContaining({ characterId: "c", id: "k", revision: applied.chats[0].revision })],
                chatOrders: [],
            },
            streaming: lockOf("r", "g1", 1),
        });
        // A write whose hook returns no lists publishes a plain change (no `streaming` key at all).
        events.length = 0;
        const final = store.applyChanges(
            {
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: store.chatRevision("c", "k"),
                        ops: [{ op: "setText", id: "r", text: "two", generation: { id: "g1", seq: 2, final: true } }],
                    },
                ],
            },
            { epoch: store.epoch(), jobToken: "T", committed: () => [] },
        );
        expect(final.chats[0].checkpoints).toEqual(["applied"]);
        expect(events).toHaveLength(1);
        expect(change(events[0])).not.toHaveProperty("streaming");
        expect(change(events[0])).toMatchObject({
            epoch: store.epoch(),
            cursor: store.cursor(),
            changes: { ...empty, chats: [{ characterId: "c", id: "k", revision: final.chats[0].revision }] },
        });
    });

    it("runs `committed` without a feed attached (the job's bookkeeping does not depend on one)", () => {
        const lock = createGenerationLock();
        const store = openStore({ file: ":memory:", kinds, guard: lock });
        store.put(characters, "c", { chaId: "c", name: "C" }, null);
        lock.addToken("T");
        const committed = vi.fn(() => lockOf("r", "g1"));
        store.applyChanges(
            { chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] }] },
            { epoch: store.epoch(), jobToken: "T", committed },
        );
        expect(committed).toHaveBeenCalledTimes(1);
        expect(store.chatRevision("c", "k")).not.toBeNull();
    });

    it("a `committed` that throws: the change is still published without lists, the write stands, and `CommittedWriteError` carries the cause", () => {
        const { store, events } = setupChat();
        const base = store.chatRevision("c", "k")!;
        const failure = new Error("bookkeeping failed");
        expect(() =>
            store.applyChanges(
                {
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k",
                            baseRevision: base,
                            ops: [{ op: "setText", id: "r", text: "one" }],
                        },
                    ],
                },
                {
                    epoch: store.epoch(),
                    jobToken: "T",
                    committed: () => {
                        throw failure;
                    },
                },
            ),
        ).toThrow(CommittedWriteError);
        const revision = store.chatRevision("c", "k")!;
        expect(revision).not.toBe(base);
        expect(events).toHaveLength(1);
        expect(change(events[0]).changes.chats).toEqual([expect.objectContaining({ id: "k", revision })]);
        expect(change(events[0])).not.toHaveProperty("streaming");
        // The marker never fails to construct, whatever was thrown: the cause is kept untouched.
        for (const cause of [failure, Object.create(null), "text", undefined]) {
            let caught: unknown;
            try {
                store.applyChanges(
                    {
                        chats: [
                            {
                                characterId: "c",
                                chatId: "k",
                                baseRevision: store.chatRevision("c", "k"),
                                ops: [{ op: "meta", set: { note: String(Math.random()) } }],
                            },
                        ],
                    } as never,
                    {
                        epoch: store.epoch(),
                        jobToken: "T",
                        committed: () => {
                            throw cause;
                        },
                    },
                );
            } catch (error) {
                caught = error;
            }
            expect(caught).toBeInstanceOf(CommittedWriteError);
            expect((caught as CommittedWriteError).cause).toBe(cause);
            expect((caught as CommittedWriteError).message).toBe("The write committed, but its follow-up failed");
        }
        // A conflict (a stale whole-chat replace) throws before the hook: nothing published, the hook never ran.
        events.length = 0;
        const committed = vi.fn(() => lockOf("r", "g1"));
        expect(() =>
            store.applyChanges(
                {
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k",
                            baseRevision: base,
                            ops: [
                                { op: "replace", chat: { id: "k", name: "x", note: "", localLore: [], message: [] } },
                            ],
                        },
                    ],
                } as never,
                { epoch: store.epoch(), jobToken: "T", committed },
            ),
        ).toThrow(ResourceBatchConflictError);
        expect(committed).not.toHaveBeenCalled();
        expect(events).toEqual([]);
    });

    it("`publishStreaming` publishes a change with no refs, nothing for an empty list, and folds into an open transaction (gone with its rollback)", () => {
        const { store, events } = setupChat();
        store.publishStreaming([]);
        expect(events).toEqual([]);
        store.publishStreaming([{ characterId: "c", id: "k", streaming: [] }]);
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                changes: empty,
                streaming: [{ characterId: "c", id: "k", streaming: [] }],
            },
        ]);
        events.length = 0;
        // Inside a transaction: one frame, the write's refs with the lists; the last list of a chat wins.
        store.transaction(() => {
            store.publishStreaming(lockOf("r", "g1"));
            store.put(ui, "main", { language: "de" }, store.get(ui, "main")!.revision);
            store.publishStreaming(lockOf("r", "g2"));
            expect(events).toEqual([]);
        });
        expect(events).toHaveLength(1);
        expect(change(events[0]).changes.resources).toEqual([expect.objectContaining({ kind: "ui", id: "main" })]);
        expect(change(events[0]).streaming).toEqual(lockOf("r", "g2"));
        events.length = 0;
        expect(() =>
            store.transaction(() => {
                store.publishStreaming(lockOf("r", "g3"));
                throw new Error("rolled back");
            }),
        ).toThrow("rolled back");
        expect(events).toEqual([]);
    });
});

it.each([false, true])(
    "publishes exactly one epoch after durable install even when DETACH fails (%s), and can install again",
    async (failDetach) => {
        const { store, feed, events } = setup();
        store.put(characters, "saved", { chaId: "saved", name: "Snapshot" }, null);
        const dir = makeTempDir("risu-detach-");
        const source = path.join(dir, "source.sqlite");
        await store.backupTo(source);
        const first = await stageSnapshot(source, kinds);
        const second = await stageSnapshot(source, kinds);
        store.put(characters, "live", { chaId: "live" }, null);
        events.length = 0;
        const exec = DatabaseSync.prototype.exec;
        let installedDb: DatabaseSync | undefined;
        let committed = false;
        let detachedInTransaction = false;
        let injected = false;
        vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
            if (sql.includes("INSERT INTO main.resources")) installedDb = this;
            if (sql === "DETACH DATABASE staged") {
                detachedInTransaction ||= this.isTransaction;
                if (failDetach && !injected) {
                    injected = true;
                    throw new Error("detach unavailable");
                }
            }
            exec.call(this, sql);
            if (this === installedDb && sql === "COMMIT") committed = true;
        });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const visible: unknown[] = [];
        feed.subscribe((event) => {
            if (event.type !== "epoch") return;
            visible.push({
                eventEpoch: event.epoch,
                epoch: store.epoch(),
                committed,
                persisted: installedDb!.prepare("SELECT value FROM meta WHERE key = 'epoch'").get()!.value,
                saved: store.get(characters, "saved")?.data,
                live: store.get(characters, "live"),
            });
        });
        const epoch = store.replaceAll(first.file, first.report);
        expect(events).toEqual([{ type: "epoch", epoch }]);
        expect(visible).toEqual([
            {
                eventEpoch: epoch,
                epoch,
                committed: true,
                persisted: epoch,
                saved: expect.objectContaining({ chaId: "saved", name: "Snapshot" }),
                live: null,
            },
        ]);
        expect(detachedInTransaction).toBe(false);
        expect(errors).toHaveBeenCalledTimes(failDetach ? 1 : 0);
        committed = false;
        const next = store.replaceAll(second.file, second.report);
        expect(next).not.toBe(epoch);
        expect(store.epoch()).toBe(next);
        expect(events).toEqual([
            { type: "epoch", epoch },
            { type: "epoch", epoch: next },
        ]);
        expect(visible[1]).toMatchObject({ epoch: next, persisted: next, committed: true });
    },
);
