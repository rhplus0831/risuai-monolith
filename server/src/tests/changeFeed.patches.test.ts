// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { HIDDEN_HYDRATION_KINDS } from "../../../shared/jobs.ts";
import { MAX_FEED_PATCH_BYTES, MAX_FEED_PUBLICATION_PATCH_BYTES, type ChangeSet } from "../../../shared/resources.ts";
import { textHash } from "../../../shared/textHash.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS, type ResourceKind } from "../data/kinds.ts";
import { ResourceBatchConflictError, type ResourceStore, ResourceValidationError } from "../data/resourceStore.ts";
import { characters, chatCreate, createChangeFeedHarness, empty, kinds, modules } from "./changeFeedHarness.ts";

const { setup, openStore } = createChangeFeedHarness();

// A `patch` batch op publishes its change set entry with a `RecordFieldPatch` (`feedPatch`): every
// top-level field whose stored JSON value differs between the old and the new stored record
// (normalization included) and the base revision one write earlier. None (a plain ref) for a kind
// with `project`, a hidden hydration kind, a changed `__proto__`, or a patch over
// `MAX_FEED_PATCH_BYTES` (UTF-8 bytes of its JSON); nothing for a batch that rolls back.
describe("field patches in the feed", () => {
    const plain: ResourceKind = { name: "plain", schemaVersion: 1, normalize: (input) => input };
    /** A normalizer with side effects outside the patch: `temp` dropped, `count` derived. */
    const counted: ResourceKind = {
        name: "counted",
        schemaVersion: 1,
        normalize: (input) => {
            const out = { ...(input as Record<string, unknown>) };
            delete out.temp;
            out.count = Object.keys(out).filter((key) => key !== "count").length;
            return out;
        },
    };
    const masked: ResourceKind = {
        name: "masked",
        schemaVersion: 1,
        normalize: (input) => input,
        project: (data) => ({ ...(data as object), secret: "***" }),
    };
    const hidden: ResourceKind = { name: HIDDEN_HYDRATION_KINDS[0], schemaVersion: 1, normalize: (input) => input };
    /** A normalizer that stores an own `__proto__` key when asked to. */
    const proto: ResourceKind = {
        name: "proto",
        schemaVersion: 1,
        normalize: (input) => {
            const out = { ...(input as Record<string, unknown>) };
            if (out.addProto === true) {
                Object.defineProperty(out, "__proto__", {
                    value: 1,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }
            return out;
        },
    };
    function patchSetup() {
        const feed = createChangeFeed();
        const store = openStore({
            file: ":memory:",
            kinds: createKindRegistry([plain, counted, masked, hidden, proto]),
            feed,
        });
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        /** The resource entries of the one change published since the last call. */
        const published = () => {
            expect(events).toHaveLength(1);
            const [event] = events.splice(0);
            expect(event.type).toBe("change");
            return (event as Extract<ChangeFeedEvent, { type: "change" }>).changes.resources;
        };
        return { store, events, published };
    }
    const patch = (
        store: ResourceStore,
        kind: ResourceKind,
        id: string,
        fields: { set?: Record<string, unknown>; remove?: string[] },
    ) =>
        store.applyChanges({
            ops: [{ kind, id, baseRevision: store.revisionOf(kind, id), patch: fields }],
        }).results[0].revision!;

    it("carries exactly the fields whose stored value changed, normalization included, and the base one write earlier", () => {
        const { store, published } = patchSetup();
        const base = store.put(plain, "a", { same: 1, change: 2, drop: 3, deep: { k: [1] } }, null).revision;
        published();
        const next = patch(store, plain, "a", {
            set: { same: 1, change: 20, added: null, deep: { k: [1] } },
            remove: ["drop", "never-there"],
        });
        expect(next).toBe(base.replace(/:1$/, ":2"));
        expect(published()).toEqual([
            {
                kind: "plain",
                id: "a",
                revision: next,
                patch: { baseRevision: base, set: { change: 20, added: null }, remove: ["drop"] },
            },
        ]);
        expect(store.get(plain, "a")!.data).toEqual({ same: 1, change: 20, deep: { k: [1] }, added: null });

        // A patch that changes nothing still advances the revision: an empty patch, applied without a read.
        const unchanged = patch(store, plain, "a", { set: { change: 20 } });
        expect(published()).toEqual([
            { kind: "plain", id: "a", revision: unchanged, patch: { baseRevision: next, set: {}, remove: [] } },
        ]);

        // The normalizer's side effects are in the patch (`count`), a field it dropped is not (`temp`).
        const c = store.put(counted, "c", { x: 1 }, null).revision;
        published();
        const patched = patch(store, counted, "c", { set: { temp: "x", y: 2 } });
        expect(published()).toEqual([
            {
                kind: "counted",
                id: "c",
                revision: patched,
                patch: { baseRevision: c, set: { y: 2, count: 2 }, remove: [] },
            },
        ]);
        expect(store.get(counted, "c")!.data).toEqual({ x: 1, count: 2, y: 2 });
    });

    it("publishes a plain ref for a hidden hydration kind or a changed __proto__, without the data; a kind that projects takes no patch", () => {
        const { store, published, events } = patchSetup();
        store.put(hidden, "r", { secret: "value", n: 1 }, null);
        published();
        const next = patch(store, hidden, "r", { set: { n: 2, secret: "changed" } });
        expect(published()).toEqual([{ kind: hidden.name, id: "r", revision: next }]);
        expect(store.get(hidden, "r")!.data).toEqual({ secret: "changed", n: 2 });
        // A projecting kind's stored data never reaches a client, so a client could not patch it
        // against what it holds: the store refuses the op, and
        // nothing is published.
        const masking = store.put(masked, "r", { secret: "value", n: 1 }, null).revision;
        published();
        expect(() => patch(store, masked, "r", { set: { n: 2 } })).toThrow(
            new ResourceValidationError("ops[0]: masked takes no patch"),
        );
        expect(events).toEqual([]);
        expect(store.get(masked, "r")).toEqual({ revision: masking, data: { secret: "value", n: 1 } });
        store.put(proto, "p", { n: 1 }, null);
        published();
        const added = patch(store, proto, "p", { set: { addProto: true } });
        expect(published()).toEqual([{ kind: "proto", id: "p", revision: added }]);
        expect(Object.hasOwn(store.get(proto, "p")!.data as object, "__proto__")).toBe(true);
        // Unchanged afterwards: the own `__proto__` is kept as it was, so the patch names only `n`.
        const kept = patch(store, proto, "p", { set: { n: 2 } });
        expect(published()).toEqual([
            { kind: "proto", id: "p", revision: kept, patch: { baseRevision: added, set: { n: 2 }, remove: [] } },
        ]);
    });

    it("carries a patch up to 64 KiB of UTF-8 JSON and a plain ref above it", () => {
        const { store, published } = patchSetup();
        store.put(plain, "big", { n: 1 }, null);
        published();
        const base = store.revisionOf(plain, "big")!;
        const overhead = Buffer.byteLength(JSON.stringify({ baseRevision: base, set: { blob: "" }, remove: [] }));
        const atLimit = "a".repeat(MAX_FEED_PATCH_BYTES - overhead);
        const limit = patch(store, plain, "big", { set: { blob: atLimit } });
        expect(published()).toEqual([
            {
                kind: "plain",
                id: "big",
                revision: limit,
                patch: { baseRevision: base, set: { blob: atLimit }, remove: [] },
            },
        ]);
        const over = patch(store, plain, "big", { set: { blob: `${atLimit}b` } });
        expect(published()).toEqual([{ kind: "plain", id: "big", revision: over }]);
        // Bytes, not characters: a string shorter than the limit in characters but longer in UTF-8.
        const multibyte = "€".repeat(Math.ceil(MAX_FEED_PATCH_BYTES / 3));
        expect(multibyte.length).toBeLessThan(MAX_FEED_PATCH_BYTES);
        const wide = patch(store, plain, "big", { set: { blob: multibyte } });
        expect(published()).toEqual([{ kind: "plain", id: "big", revision: wide }]);
        expect(store.get(plain, "big")!.data).toEqual({ n: 1, blob: multibyte });
    });

    it("publishes nothing for a patch batch that rolls back: a stale chat group beside it, or a result the kind refuses", () => {
        const { store, events } = setup();
        store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [chatCreate("k")] }],
        });
        const k = store.chatRevision("c", "k")!;
        store.applyChanges({
            chats: [{ characterId: "c", chatId: "k", baseRevision: k, ops: [{ op: "meta", set: { name: "K2" } }] }],
        } as never);
        const before = store.get(characters, "c")!;
        events.length = 0;
        expect(() =>
            store.applyChanges({
                ops: [{ kind: characters, id: "c", baseRevision: before.revision, patch: { set: { name: "C2" } } }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: k,
                        ops: [{ op: "replace", chat: { id: "k", name: "K3", note: "", localLore: [], message: [] } }],
                    },
                ],
            } as never),
        ).toThrow(ResourceBatchConflictError);
        // The character normalizer refuses the result inside the transaction (`chaId` is the id).
        expect(() =>
            store.applyChanges({
                ops: [{ kind: characters, id: "c", baseRevision: before.revision, patch: { remove: ["chaId"] } }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: store.chatRevision("c", "k"),
                        ops: [{ op: "meta", set: { name: "K4" } }],
                    },
                ],
            } as never),
        ).toThrow(new ResourceValidationError("ops[0]: character.chaId must equal the resource id"));
        expect(events).toEqual([]);
        expect(store.get(characters, "c")).toEqual(before);
        expect(store.chatMeta("c", "k")!.data.name).toBe("K2");

        // A character field patch (a client's save) publishes the one field over the normalized record.
        const stamped = store.applyChanges(
            {
                ops: [
                    {
                        kind: characters,
                        id: "c",
                        baseRevision: before.revision,
                        patch: { set: { lastInteraction: 1234 } },
                    },
                ],
            },
            { epoch: store.epoch() },
        ).results[0].revision;
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    resources: [
                        {
                            kind: "characters",
                            id: "c",
                            revision: stamped,
                            patch: { baseRevision: before.revision, set: { lastInteraction: 1234 }, remove: [] },
                        },
                    ],
                    chats: [],
                    chatOrders: [],
                },
            },
        ]);
    });
});

// An item `patch` op (`RecordItemPatch`, an array record with unique item ids such as
// `modules`) publishes what `diffItems` finds between the old and the stored list: a new item, or
// one whose `__proto__` changed, whole in `items`; another changed item's fields in `changes`; the
// id sequence in `order` when it changed. A plain ref over `MAX_FEED_PATCH_BYTES`; nothing for a
// batch the kind's normalizer refuses.
describe("item patches in the feed", () => {
    const list: ResourceKind = { name: "list", schemaVersion: 1, normalize: (input) => input };
    /** A normalizer with a side effect outside the patch: every item gets `count` = its field count. */
    const counted: ResourceKind = {
        name: "countedList",
        schemaVersion: 1,
        normalize: (input) =>
            (input as Record<string, unknown>[]).map((item) => ({
                ...item,
                count: Object.keys(item).filter((key) => key !== "count").length,
            })),
    };
    /** A normalizer that gives an item an own `__proto__` key when asked to. */
    const proto: ResourceKind = {
        name: "protoList",
        schemaVersion: 1,
        normalize: (input) =>
            (input as Record<string, unknown>[]).map((item) => {
                const out = { ...item };
                if (out.addProto === true) {
                    Object.defineProperty(out, "__proto__", {
                        value: 1,
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    });
                }
                return out;
            }),
    };
    const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, ...extra });
    function itemSetup() {
        const feed = createChangeFeed();
        const store = openStore({
            file: ":memory:",
            kinds: createKindRegistry([list, counted, proto, modules]),
            feed,
        });
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        const published = () => {
            expect(events).toHaveLength(1);
            const [event] = events.splice(0);
            expect(event.type).toBe("change");
            return (event as Extract<ChangeFeedEvent, { type: "change" }>).changes.resources;
        };
        return { store, events, published };
    }
    const patch = (store: ResourceStore, kind: ResourceKind, id: string, body: unknown) =>
        store.applyChanges({
            ops: [{ kind, id, baseRevision: store.revisionOf(kind, id), patch: body }],
        }).results[0].revision!;

    it("carries a changed item's fields, a new or __proto__-changed item whole, and the order when it changed, with the base one write earlier", () => {
        const { store, published } = itemSetup();
        const base = store.put(list, "l", [item("a", { n: 1 }), item("b"), item("c")], null).revision;
        published();
        // A field patch of one item, the same value set on another: only the changed field is carried.
        const first = patch(store, list, "l", {
            changes: [
                { id: "a", set: { n: 2, name: "a" }, remove: ["never-there"] },
                { id: "b", set: { name: "b" } },
            ],
        });
        expect(first).toBe(base.replace(/:1$/, ":2"));
        expect(published()).toEqual([
            {
                kind: "list",
                id: "l",
                revision: first,
                patch: { baseRevision: base, items: [], changes: [{ id: "a", set: { n: 2 }, remove: [] }] },
            },
        ]);
        // A whole item sent for an existing id is carried as its changed fields (the stored
        // difference, not the op's form); a new item whole; a dropped item only through the order.
        const second = patch(store, list, "l", {
            items: [{ id: "c", name: "c", replaced: true }, item("d")],
            order: ["d", "a", "c"],
        });
        expect(published()).toEqual([
            {
                kind: "list",
                id: "l",
                revision: second,
                patch: {
                    baseRevision: first,
                    items: [item("d")],
                    changes: [{ id: "c", set: { replaced: true }, remove: [] }],
                    order: ["d", "a", "c"],
                },
            },
        ]);
        // An order alone; a removal of a field; the same id sequence after a patch carries no order.
        const third = patch(store, list, "l", { order: ["a", "c", "d"] });
        expect(published()).toEqual([
            {
                kind: "list",
                id: "l",
                revision: third,
                patch: { baseRevision: second, items: [], changes: [], order: ["a", "c", "d"] },
            },
        ]);
        const fourth = patch(store, list, "l", { changes: [{ id: "c", remove: ["replaced"] }] });
        expect(published()).toEqual([
            {
                kind: "list",
                id: "l",
                revision: fourth,
                patch: { baseRevision: third, items: [], changes: [{ id: "c", set: {}, remove: ["replaced"] }] },
            },
        ]);
        // A patch that changes nothing still advances the revision: an empty patch.
        const unchanged = patch(store, list, "l", { changes: [{ id: "a", set: { n: 2 } }] });
        expect(published()).toEqual([
            { kind: "list", id: "l", revision: unchanged, patch: { baseRevision: fourth, items: [], changes: [] } },
        ]);
        // A cleared list.
        const cleared = patch(store, list, "l", { order: [] });
        expect(published()).toEqual([
            {
                kind: "list",
                id: "l",
                revision: cleared,
                patch: { baseRevision: unchanged, items: [], changes: [], order: [] },
            },
        ]);

        // The normalizer's side effects are in the patch: a new item with its `count`, a changed
        // item's `count` beside the changed field.
        const c = store.put(counted, "c", [item("a")], null).revision;
        published();
        const countedNext = patch(store, counted, "c", {
            items: [item("b")],
            changes: [{ id: "a", set: { extra: 1 } }],
            order: ["a", "b"],
        });
        expect(published()).toEqual([
            {
                kind: "countedList",
                id: "c",
                revision: countedNext,
                patch: {
                    baseRevision: c,
                    items: [{ id: "b", name: "b", count: 2 }],
                    changes: [{ id: "a", set: { extra: 1, count: 3 }, remove: [] }],
                    order: ["a", "b"],
                },
            },
        ]);

        // An item whose own `__proto__` changed goes whole (a field patch never names it); the whole
        // record still carries a patch, unlike a changed top-level `__proto__` of an object record.
        const p = store.put(proto, "p", [item("a"), item("b")], null).revision;
        published();
        const added = patch(store, proto, "p", { changes: [{ id: "a", set: { addProto: true } }] });
        const [entry] = published();
        expect(entry).toMatchObject({ kind: "protoList", id: "p", revision: added });
        const carried = (entry as { patch: { baseRevision: string; items: object[]; changes: unknown[] } }).patch;
        expect(carried.baseRevision).toBe(p);
        expect(carried.changes).toEqual([]);
        expect(carried.items).toHaveLength(1);
        expect(Object.hasOwn(carried.items[0], "__proto__")).toBe(true);
        expect(carried.items[0]).toMatchObject({ id: "a", addProto: true });
        // Unchanged afterwards: the own `__proto__` is kept, so a later change names only its field.
        const kept = patch(store, proto, "p", { changes: [{ id: "a", set: { n: 2 } }] });
        expect(published()).toEqual([
            {
                kind: "protoList",
                id: "p",
                revision: kept,
                patch: { baseRevision: added, items: [], changes: [{ id: "a", set: { n: 2 }, remove: [] }] },
            },
        ]);
    });

    it("carries an item patch up to 64 KiB and a plain ref above it, and publishes nothing for a modules patch the normalizer refuses", () => {
        const { store, published, events } = itemSetup();
        store.put(list, "big", [item("a")], null);
        published();
        const base = store.revisionOf(list, "big")!;
        const overhead = Buffer.byteLength(
            JSON.stringify({ baseRevision: base, items: [], changes: [{ id: "a", set: { blob: "" }, remove: [] }] }),
        );
        const atLimit = "a".repeat(MAX_FEED_PATCH_BYTES - overhead);
        const limit = patch(store, list, "big", { changes: [{ id: "a", set: { blob: atLimit } }] });
        expect(published()).toEqual([
            {
                kind: "list",
                id: "big",
                revision: limit,
                patch: { baseRevision: base, items: [], changes: [{ id: "a", set: { blob: atLimit }, remove: [] }] },
            },
        ]);
        const over = patch(store, list, "big", { changes: [{ id: "a", set: { blob: `${atLimit}b` } }] });
        expect(published()).toEqual([{ kind: "list", id: "big", revision: over }]);
        expect(store.get(list, "big")!.data).toEqual([{ id: "a", name: "a", blob: `${atLimit}b` }]);

        // The real `modules` kind: a patched module with a non-string name is refused inside the
        // transaction, with the other op, and nothing is published.
        const m = store.put(modules, "main", [item("a"), item("b")], null).revision;
        published();
        expect(() =>
            store.applyChanges({
                ops: [
                    { kind: list, id: "other", baseRevision: null, data: [] },
                    { kind: modules, id: "main", baseRevision: m, patch: { changes: [{ id: "a", set: { name: 1 } }] } },
                ],
            }),
        ).toThrow(new ResourceValidationError("ops[1]: modules[0]: a module's name must be a string"));
        expect(events).toEqual([]);
        expect(store.get(modules, "main")).toEqual({ revision: m, data: [item("a"), item("b")] });
        expect(store.get(list, "other")).toBeNull();
        // The same kind, a valid patch: carried as the changed fields.
        const renamed = patch(store, modules, "main", { changes: [{ id: "b", set: { name: "B" } }] });
        expect(published()).toEqual([
            {
                kind: "modules",
                id: "main",
                revision: renamed,
                patch: { baseRevision: m, items: [], changes: [{ id: "b", set: { name: "B" }, remove: [] }] },
            },
        ]);
    });
});

describe("the publication patch budget", () => {
    const plain: ResourceKind = { name: "plain", schemaVersion: 1, normalize: (input) => input };
    const list: ResourceKind = { name: "list", schemaVersion: 1, normalize: (input) => input };
    const nearCap = 60 * 1024;
    const remainder = 16 * 1024; // Four 60 KiB patches leave exactly 16 KiB of the 256 KiB budget.

    function budgetSetup() {
        const feed = createChangeFeed();
        const store = openStore({
            file: ":memory:",
            kinds: createKindRegistry([...DEFAULT_RESOURCE_KINDS, plain, list]),
            feed,
        });
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        return { store, events };
    }

    const wireBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

    function publicationBytes({ resources, chats }: ChangeSet) {
        const payloads = [
            ...resources.flatMap(({ patch, entryPatch }) => [patch, entryPatch]),
            ...chats.flatMap(({ patch, delta, rowDelta, rows, summary, summaryBase }) => [
                patch,
                delta,
                rowDelta,
                rows,
                summary,
                summaryBase,
            ]),
        ];
        return payloads.reduce<number>((sum, value) => (value === undefined ? sum : sum + wireBytes(value)), 0);
    }

    /** Size the expected wire patch from the input, never from a published patch. */
    function sizedPatch<T>(bytes: number, make: (text: string) => T): T {
        const payloadBytes = bytes - wireBytes(make(""));
        const text = "€".repeat(Math.floor(payloadBytes / 3)) + "x".repeat(payloadBytes % 3);
        const patch = make(text);
        expect(wireBytes(patch)).toBe(bytes);
        expect(bytes).toBeLessThanOrEqual(MAX_FEED_PATCH_BYTES);
        return patch;
    }

    function publicationPatchBytes(events: ChangeFeedEvent[]) {
        expect(events).toHaveLength(1);
        const [event] = events;
        if (event.type !== "change") throw new Error("expected a committed change");
        return [...event.changes.resources, ...event.changes.chats].map((entry) =>
            entry.patch === undefined ? 0 : wireBytes(entry.patch),
        );
    }

    function field(store: ResourceStore, id: string, bytes = nearCap) {
        const baseRevision = store.put(plain, id, { blob: "" }, null).revision;
        const patch = sizedPatch(bytes, (blob) => ({ baseRevision, set: { blob }, remove: [] }));
        return {
            op: { kind: plain, id, baseRevision, patch: { set: patch.set } },
            patch,
            ref: () => ({ kind: plain.name, id, revision: store.revisionOf(plain, id) }),
        };
    }

    /** `bytes`: the patch's size, or a function of the chat's base revision that returns it. */
    function chat(store: ResourceStore, id: string, bytes: number | ((baseRevision: string) => number) = nearCap) {
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: id,
                    baseRevision: null,
                    ops: [chatCreate(id, [])],
                },
            ],
        });
        const baseRevision = store.chatRevision("c", id)!;
        const patch = sizedPatch(typeof bytes === "number" ? bytes : bytes(baseRevision), (data) => ({
            baseRevision,
            messages: [{ after: null, message: { chatId: "m", data, role: "char" as const } }],
            count: 1,
        }));
        return {
            group: {
                characterId: "c",
                chatId: id,
                baseRevision,
                // An inserted row: a whole-row patch is its only body, whatever its size.
                ops: [
                    { op: "append", anchor: { start: true }, messages: [patch.messages[0].message] },
                ] satisfies ChatOp[],
            },
            patch,
            ref: () => ({ characterId: "c", id, revision: store.chatRevision("c", id), trashedAt: null }),
        };
    }

    it.each([0, 1])("budgets a rowDelta at the remaining publication bytes plus %i", (excess) => {
        const { store, events } = budgetSetup();
        store.put(characters, "c", { chaId: "c" }, null);
        const data = "x".repeat(100 * 1024);
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [chatCreate("k", [{ chatId: "m", role: "char", data }])],
                },
            ],
        });
        const baseRevision = store.chatRevision("c", "k")!;
        const rowDelta = sizedPatch(remainder + excess, (text) => ({
            baseRevision,
            count: 1,
            rowDiffs: [
                { id: "m", text: { keep: data.length, text, base: { length: data.length, hash: textHash(data) } } },
            ],
        }));
        const records = ["a", "b", "c", "d"].map((id) => field(store, id));
        events.length = 0;
        store.applyChanges({
            ops: records.map((entry) => entry.op),
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision,
                    ops: [{ op: "setText", id: "m", text: data + rowDelta.rowDiffs[0].text.text }],
                },
            ],
        });
        expect(events).toHaveLength(1);
        const event = events[0];
        if (event.type !== "change") throw new Error("expected a committed change");
        expect(event.changes.resources).toEqual(records.map((entry) => ({ ...entry.ref(), patch: entry.patch })));
        expect(event.changes.chats).toEqual([
            {
                characterId: "c",
                id: "k",
                revision: store.chatRevision("c", "k"),
                trashedAt: null,
                // At the exact budget the body stays and leaves no room for summaryBase. An oversized
                // body is dropped, so the small summaryBase that follows still fits.
                ...(excess ? { summaryBase: baseRevision } : { rowDelta }),
            },
        ]);
        expect(publicationBytes(event.changes)).toBe(
            excess ? 4 * nearCap + wireBytes(baseRevision) : MAX_FEED_PUBLICATION_PATCH_BYTES,
        );
        expect(store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data!.message).toEqual([
            { chatId: "m", role: "char", data: data + rowDelta.rowDiffs[0].text.text },
        ]);
    });

    it.each([0, 1])("budgets a row manifest after a nested entry patch at 256 KiB plus %i", (excess) => {
        const { store, events } = budgetSetup();
        store.put(characters, "c", { chaId: "c" }, null);
        const chat = { characterId: "c", chatId: "k" };
        const initial = chatCreate("k", [{ chatId: "end", role: "char", data: "last" }]);
        store.applyChanges({ chats: [{ ...chat, baseRevision: null, ops: [initial] }] });
        const baseRevision = store.chatRevision("c", "k")!;
        // A new row too large for a body, inserted before the unchanged last message.
        const message = { chatId: "new", role: "char", data: "x".repeat(MAX_FEED_PATCH_BYTES) };
        const rows = { baseRevision, changed: ["new"], removed: [], count: 2, meta: [] };
        const records = ["a", "b", "c"].map((id) => field(store, id, MAX_FEED_PATCH_BYTES));
        const kind = kinds.get("pluginStorage")!;
        const base = store.put(kind, "main", { _ownedPluginStorage: { blob: "" } }, null).revision;
        const entryBytes = MAX_FEED_PATCH_BYTES - wireBytes(rows) + excess;
        const entryPatch = sizedPatch(entryBytes, (blob) => ({
            baseRevision: base,
            set: {},
            remove: [],
            nested: { _ownedPluginStorage: { set: { blob }, remove: [] } },
        }));
        events.length = 0;
        store.applyChanges({
            ops: [
                ...records.map(({ op }) => op),
                { kind, id: "main", baseRevision: base, patch: { nested: entryPatch.nested } },
            ],
            chats: [{ ...chat, baseRevision, ops: [{ op: "append", anchor: { start: true }, messages: [message] }] }],
        });

        expect(events).toHaveLength(1);
        const [event] = events;
        if (event.type !== "change") throw new Error("expected a committed change");
        expect(event.changes.resources).toEqual([
            ...records.map(({ ref, patch }) => ({ ...ref(), patch })),
            { kind: kind.name, id: "main", revision: store.revisionOf(kind, "main"), entryPatch },
        ]);
        const ref = { characterId: "c", id: "k", revision: store.chatRevision("c", "k"), trashedAt: null };
        // When the manifest misses by one byte, the smaller summary base still fits.
        expect(event.changes.chats).toEqual([{ ...ref, ...(excess ? { summaryBase: baseRevision } : { rows }) }]);
        expect(publicationBytes(event.changes)).toBe(
            excess ? 3 * MAX_FEED_PATCH_BYTES + entryBytes + wireBytes(baseRevision) : MAX_FEED_PUBLICATION_PATCH_BYTES,
        );
    });

    it("shares one budget across separately committed patches on reconnect replay", () => {
        const store = openStore({ file: ":memory:", kinds: createKindRegistry([plain]) });
        const kept = ["a", "b", "c", "d"].map((id) => field(store, id));
        const overflow = field(store, "overflow", remainder + 1);
        const tail = field(store, "tail", remainder);
        const since = store.cursor();
        for (const { op, ref, patch } of [...kept, overflow, tail]) {
            const before = store.cursor();
            store.applyChanges({ ops: [op] });
            expect(store.listChanges(before, store.cursor()).changes?.resources).toEqual([{ ...ref(), patch }]);
        }
        expect(store.listChanges(since, store.cursor()).changes?.resources).toEqual([
            ...kept.map(({ ref, patch }) => ({ ...ref(), patch })),
            overflow.ref(),
            { ...tail.ref(), patch: tail.patch },
        ]);
    });

    it("coalesces successive row deltas to the later revision without any body", () => {
        const { store, events } = budgetSetup();
        store.put(characters, "c", { chaId: "c" }, null);
        const data = "x".repeat(100 * 1024);
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [chatCreate("k", [{ chatId: "m", role: "char", data }])],
                },
            ],
        });
        const baseRevision = store.chatRevision("c", "k")!;
        const group = (text: string) => ({
            characterId: "c",
            chatId: "k",
            baseRevision: store.chatRevision("c", "k"),
            ops: [{ op: "setText", id: "m", text }] satisfies ChatOp[],
        });
        events.length = 0;
        store.applyChanges({
            get chats() {
                store.applyChanges({ chats: [group(data + " first")] });
                expect(events).toEqual([]);
                return [group(data + " first second")];
            },
        });
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    ...empty,
                    chats: [
                        {
                            characterId: "c",
                            id: "k",
                            revision: store.chatRevision("c", "k"),
                            trashedAt: null,
                            summaryBase: baseRevision,
                        },
                    ],
                },
            },
        ]);
        expect(store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data!.message).toEqual([
            { chatId: "m", role: "char", data: data + " first second" },
        ]);
    });

    it("shares the publication byte budget across patches, deltas, summaries and summary bases", () => {
        for (const excess of [0, 1]) {
            const { store, events } = budgetSetup();
            store.put(characters, "c", { chaId: "c" }, null);
            const memory = "m".repeat(100 * 1024);
            store.applyChanges({
                chats: ["delta", "summary", "dropped", "tail", "overflow"].map((id) => ({
                    characterId: "c",
                    chatId: id,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create" as const,
                            chat: {
                                id,
                                name: id,
                                note: "",
                                localLore: [],
                                message: [],
                                ...(["delta", "overflow"].includes(id) ? { supaMemoryData: memory } : {}),
                            },
                        },
                    ],
                })),
            });
            const base = (id: string) => store.chatRevision("c", id)!;
            const next = (id: string) => base(id).replace(/:(\d+)$/, (_, n) => `:${Number(n) + 1}`);
            const metaPatch = (id: string, name: string) => ({
                baseRevision: base(id),
                count: 0,
                meta: { id, name, note: "", localLore: [], fmIndex: -1 },
            });
            const summary = (id: string, name: string) => ({
                characterId: "c",
                id,
                revision: next(id),
                name,
                fmIndex: -1,
            });
            const note = "n".repeat(3000);
            const name = "한".repeat(400);
            const droppedName = "x".repeat(1000);
            const delta = { baseRevision: base("delta"), count: 0, metaFields: { set: { note }, remove: [] } };
            const keptSummary = summary("summary", name);
            const keptPatch = metaPatch("summary", name);
            const droppedPatch = metaPatch("dropped", droppedName);
            const tailPatch = {
                baseRevision: base("tail"),
                count: 0,
                meta: { id: "tail", name: "tail", note: "tail note", localLore: [], fmIndex: -1 },
            };
            const deltaBase = base("delta");
            const tailBase = base("tail");
            const remaining = [
                delta,
                deltaBase,
                keptPatch,
                keptSummary,
                droppedPatch,
                tailPatch,
                tailBase,
            ].reduce<number>((sum, value) => sum + wireBytes(value), 0);
            expect(wireBytes(summary("dropped", droppedName))).toBeGreaterThan(
                wireBytes(tailPatch) + wireBytes(tailBase),
            );
            const records = ["a", "b", "c"].map((id) => field(store, id, MAX_FEED_PATCH_BYTES));
            records.push(field(store, "d", MAX_FEED_PATCH_BYTES - remaining + excess));
            const groups = [
                { id: "delta", set: { note } },
                { id: "summary", set: { name } },
                { id: "dropped", set: { name: droppedName } },
                { id: "tail", set: { note: "tail note" } },
                { id: "overflow", set: { note: "cannot fit" } },
            ].map(({ id, set }) => ({
                characterId: "c",
                chatId: id,
                baseRevision: base(id),
                ops: [{ op: "meta" as const, set }],
            }));
            events.length = 0;
            store.applyChanges({ ops: records.map((entry) => entry.op), chats: groups });
            expect(events).toHaveLength(1);
            const event = events[0];
            if (event.type !== "change") throw new Error("expected a committed change");
            expect(event.changes.resources).toEqual(records.map((entry) => ({ ...entry.ref(), patch: entry.patch })));
            const ref = (id: string) => ({ characterId: "c", id, revision: base(id), trashedAt: null });
            expect(event.changes.chats).toEqual([
                { ...ref("delta"), delta, summaryBase: deltaBase },
                { ...ref("summary"), patch: keptPatch, summary: keptSummary },
                // A dropped changed projection is unknown, never an unchanged-base claim.
                { ...ref("dropped"), patch: droppedPatch },
                { ...ref("tail"), patch: tailPatch, ...(excess ? {} : { summaryBase: tailBase }) },
                ref("overflow"),
            ]);
            expect(publicationBytes(event.changes)).toBe(
                MAX_FEED_PUBLICATION_PATCH_BYTES + excess - (excess ? wireBytes(tailBase) : 0),
            );
        }
    });

    it("budgets mixed patches in wire order while preserving later fitting patches, refs, orders and locks", () => {
        const { store, events } = budgetSetup();
        expect(MAX_FEED_PUBLICATION_PATCH_BYTES).toBe(256 * 1024);
        const record = field(store, "record");
        const listBase = store.put(list, "items", [{ id: "item", blob: "" }], null).revision;
        const itemPatch = sizedPatch(nearCap, (blob) => ({
            baseRevision: listBase,
            items: [],
            changes: [{ id: "item", set: { blob }, remove: [] }],
        }));
        store.put(characters, "c", { chaId: "c", name: "C" }, null);
        const first = chat(store, "first");
        const second = chat(store, "second");
        const dropped = chat(store, "dropped");
        const expectedSummary = (id: string, baseRevision: string) => ({
            characterId: "c",
            id,
            revision: baseRevision.replace(/:1$/, ":2"),
            name: id,
            fmIndex: -1,
            lastMessagePreview: "€".repeat(119) + "…",
        });
        // Each append changes the preview. The small patch fills the space left by four 60 KiB
        // patches and all four summaries, including the summary whose patch is dropped.
        const priorSummaryBytes = [first, second, dropped].reduce(
            (sum, entry) => sum + wireBytes(expectedSummary(entry.group.chatId, entry.group.baseRevision)),
            0,
        );
        const smallBytes = (baseRevision: string) =>
            remainder - priorSummaryBytes - wireBytes(expectedSummary("small", baseRevision));
        const chats = [first, second, dropped, chat(store, "small", smallBytes)];
        const summaries = chats.map(({ group }) => expectedSummary(group.chatId, group.baseRevision));
        const order = store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].order!;
        const streaming = [
            {
                characterId: "c",
                id: "dropped",
                streaming: [
                    { messageId: "m", generationId: "g1", seq: 2 },
                    { messageId: "other", generationId: "g2", seq: 3 },
                ],
            },
            { characterId: "c", id: "small", streaming: [] },
        ];
        events.length = 0;

        const result = store.applyChanges(
            {
                get ops() {
                    // Chat writes happen first, but resources precede them on the wire.
                    store.applyChanges({ chats: chats.map((entry) => entry.group) });
                    expect(events).toEqual([]);
                    return [
                        record.op,
                        { kind: list, id: "items", baseRevision: listBase, patch: { changes: itemPatch.changes } },
                    ];
                },
                chatOrders: [
                    { characterId: "c", baseRevision: order.revision, ids: ["small", "dropped", "second", "first"] },
                ],
            },
            { committed: () => streaming },
        );

        const patchBytes = publicationPatchBytes(events);
        expect(patchBytes).toEqual([nearCap, nearCap, nearCap, nearCap, 0, smallBytes(chats[3].group.baseRevision)]);
        expect(
            patchBytes.reduce((sum, size) => sum + size, 0) +
                summaries.reduce((sum, summary) => sum + wireBytes(summary), 0),
        ).toBe(MAX_FEED_PUBLICATION_PATCH_BYTES);
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    resources: [
                        { ...record.ref(), patch: record.patch },
                        { kind: "list", id: "items", revision: result.results[1].revision, patch: itemPatch },
                    ],
                    chats: [
                        { ...chats[0].ref(), patch: chats[0].patch, summary: summaries[0] },
                        { ...chats[1].ref(), patch: chats[1].patch, summary: summaries[1] },
                        { ...chats[2].ref(), summary: summaries[2] },
                        { ...chats[3].ref(), patch: chats[3].patch, summary: summaries[3] },
                    ],
                    chatOrders: [{ characterId: "c", revision: result.chatOrders[0].revision }],
                },
                streaming,
            },
        ]);

        events.length = 0;
        const released = streaming.map((entry) => ({ ...entry, streaming: [] }));
        store.publishStreaming(released);
        expect(events).toEqual([{ type: "change", epoch: store.epoch(), changes: empty, streaming: released }]);
    });

    it("budgets only after nested scopes merge and repeated keys lose their patches", () => {
        const { store, events } = budgetSetup();
        const repeated = field(store, "repeated");
        const kept = ["a", "b", "c", "d"].map((id) => field(store, id));
        const dropped = field(store, "overflow", remainder + 1);
        const small = field(store, "small", remainder);
        events.length = 0;

        store.applyChanges({
            get ops() {
                // This nested scope alone exceeds the budget. Its last patch must survive until
                // the outer write coalesces `repeated`, freeing room for all four kept patches.
                store.applyChanges({ ops: [repeated.op, ...kept.map((entry) => entry.op)] });
                expect(events).toEqual([]);
                return [
                    {
                        ...repeated.op,
                        baseRevision: store.revisionOf(plain, "repeated"),
                        patch: { set: { blob: "again" } },
                    },
                    dropped.op,
                    small.op,
                ];
            },
        });

        expect(publicationPatchBytes(events)).toEqual([0, nearCap, nearCap, nearCap, nearCap, 0, remainder]);
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    ...empty,
                    resources: [
                        repeated.ref(),
                        ...kept.map((entry) => ({ ...entry.ref(), patch: entry.patch })),
                        dropped.ref(),
                        { ...small.ref(), patch: small.patch },
                    ],
                },
            },
        ]);
    });

    it("publishes only the final ref for a key patched in two independent nested commits", () => {
        const { store, events } = budgetSetup();
        const repeated = field(store, "repeated");
        const distinct = ["a", "b", "c", "d"].map((id) => field(store, id));
        events.length = 0;

        store.applyChanges({
            get ops() {
                const first = store.applyChanges({ ops: [{ ...repeated.op, patch: { set: { blob: "first" } } }] });
                store.applyChanges({
                    ops: [{ ...repeated.op, baseRevision: first.results[0].revision }, ...distinct.map(({ op }) => op)],
                });
                return [];
            },
        });

        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: store.cursor(),
                changes: {
                    ...empty,
                    resources: [repeated.ref(), ...distinct.map((entry) => ({ ...entry.ref(), patch: entry.patch }))],
                },
            },
        ]);
    });

    it("budgets committed nested writes together after the outer write rolls back", () => {
        const { store, events } = budgetSetup();
        const large = ["a", "b", "c", "d", "overflow"].map((id) => field(store, id));
        const small = field(store, "small", remainder);
        const rolledBack = field(store, "rolled-back", 1024);
        const before = store.get(plain, "rolled-back");
        events.length = 0;

        expect(() =>
            store.applyChanges({
                get ops() {
                    store.applyChanges({ ops: large.slice(0, 3).map((entry) => entry.op) });
                    store.applyChanges({ ops: [...large.slice(3).map((entry) => entry.op), small.op] });
                    expect(events).toEqual([]);
                    return [rolledBack.op, { kind: plain, id: "a", baseRevision: null, data: {} }];
                },
            }),
        ).toThrow(ResourceBatchConflictError);

        expect(store.get(plain, "rolled-back")).toEqual(before);
        expect(publicationPatchBytes(events)).toEqual([nearCap, nearCap, nearCap, nearCap, 0, remainder]);
        expect(events).toEqual([
            {
                type: "change",
                epoch: store.epoch(),
                cursor: expect.any(Number),
                changes: {
                    ...empty,
                    resources: [
                        ...large.slice(0, 4).map((entry) => ({ ...entry.ref(), patch: entry.patch })),
                        large[4].ref(),
                        { ...small.ref(), patch: small.patch },
                    ],
                },
            },
        ]);
    });
});
