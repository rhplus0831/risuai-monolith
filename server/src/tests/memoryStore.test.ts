// @vitest-environment node
import path from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { MAX_READ_RESPONSE_BYTES } from "../../../shared/resources.ts";
import {
    MEMORY_HEALTH_ROUND_BYTES,
    STRUCTURED_MEMORY_LIMITS,
    isWriterRun,
    sealHypaV3Data,
    type MemoryPage,
    type MemoryRun,
} from "../../../shared/structuredMemory.ts";
import { createCheckpointService } from "../data/checkpointService.ts";
import { walkMemorySnapshot, type MemoryChanges } from "../data/memoryStore.ts";
import {
    createResourceStore,
    ResourceConflictError,
    ResourceEpochError,
    type ResourceStore,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { memoryFact } from "./memoryFixtures.ts";
import {
    auxiliaryRun,
    characters,
    chat,
    chatSeq,
    contents,
    createMemoryStoreHarness,
    editFile,
    group,
    kinds,
    memoryRows,
    recordKinds,
    records,
    seed,
    tables,
    token,
    write,
} from "./memoryStoreHarness.ts";
import { installSnapshot } from "./stagedRestore.ts";

const { fileStore, stores } = createMemoryStoreHarness();

const emptyContents = (revision: string) => ({
    revision,
    pages: [],
    trash: [],
    events: [],
    threads: [],
    facts: [],
    runs: [],
});
const removal = (ids: string[]) => ({ pages: ids, events: ids, threads: ids, facts: ids, runs: ids });

function expectConflict(action: () => unknown, current: string | null) {
    let caught: unknown;
    try {
        action();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(ResourceConflictError);
    expect((caught as ResourceConflictError).current).toBe(current);
}

const dropMemoryTables = [
    ...tables,
    "memory_facts",
    "memory_rebuilds",
    "memory_staged_pages",
    "memory_staged_events",
    "memory_staged_threads",
    "memory_staged_facts",
    "memory_staged_runs",
    "memory_event_sources",
    "memory_staged_event_sources",
    "memory_chapters",
]
    .map((table) => `DROP TABLE ${table};`)
    .join("\n");

it("starts at revision zero, ignores empty writes and distinguishes missing chats", () => {
    const { store, db } = fileStore();
    seed(store);
    const zero = token(store, db, 0);
    expect(contents(store)).toEqual(emptyContents(zero));
    const writes = store.writeCount();
    for (const changes of [{}, { pages: [], events: [], threads: [], runs: [], remove: removal([]) }]) {
        expect(write(store, zero, changes)).toBe(zero);
    }
    expect(store.writeCount()).toBe(writes);
    expect(memoryRows(db)).toEqual(Object.fromEntries(tables.map((table) => [table, []])));

    for (const [characterId, chatId] of [
        ["c", "missing"],
        ["missing", "k"],
    ]) {
        expect(store.memory.readContents(characterId, chatId)).toBeNull();
        for (const kind of recordKinds) {
            expect(store.memory.readRecord(characterId, chatId, kind, "z")).toBeNull();
            expect(store.memory.readRecord("c", "k", kind, "z")).toBeNull();
        }
        expectConflict(() => write(store, zero, records(["z"]), characterId, chatId), null);
    }
    const one = write(store, zero, records(["z"]));
    expect(one).toBe(token(store, db, 1));
    const before = memoryRows(db);
    expectConflict(() => write(store, zero, {}), one);
    expect(write(store, one, {})).toBe(one);
    expect(memoryRows(db)).toEqual(before);
    expect(store.writeCount()).toBe(writes + 1);
});

it("commits all kinds with one memory revision and one snapshot write without changing the chat or feed", () => {
    const { store, db, events } = fileStore();
    seed(store);
    const beforeChat = store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats;
    const chatRevision = store.chatRevision("c", "k");
    const writes = store.writeCount();
    events.length = 0;
    const input = records(["z", "a"]);
    const first = write(store, contents(store).revision, input);
    expect(first).toBe(token(store, db, 1));
    for (const kind of recordKinds) {
        for (const record of input[kind]) {
            expect(store.memory.readRecord("c", "k", kind, record.id)).toEqual({
                revision: first,
                data: kind === "events" ? { ...record, createdRevision: 1 } : record,
            });
        }
        expect(db.prepare(`SELECT DISTINCT chatSeq FROM memory_${kind}`).all()).toEqual([{ chatSeq: chatSeq(db) }]);
    }
    expect(store.writeCount()).toBe(writes + 1);
    const second = write(store, first, records(["z", "a"], "Changed"));
    expect(second).toBe(token(store, db, 2));
    expect(db.prepare("SELECT revision FROM memory_state").all()).toEqual([{ revision: 2 }]);
    expect(store.writeCount()).toBe(writes + 2);
    expect(events).toEqual([]);
    expect(store.chatRevision("c", "k")).toBe(chatRevision);
    expect(store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats).toEqual(beforeChat);
});

it("refuses stale revisions without merging any kind or applying removals", () => {
    const { store, db, events } = fileStore();
    seed(store);
    const stale = write(store, contents(store).revision, records(["z", "a"]));
    const current = write(store, stale, { pages: records(["z"], "Winner").pages });
    const before = memoryRows(db);
    const writes = store.writeCount();
    events.length = 0;
    expectConflict(() => write(store, stale, { ...records(["z", "new"], "Loser"), remove: removal(["a"]) }), current);
    expect(memoryRows(db)).toEqual(before);
    expect(contents(store).revision).toBe(current);
    expect(store.writeCount()).toBe(writes);
    expect(events).toEqual([]);
});

it("refuses missing and stale epochs before applying memory writes", () => {
    const { store, db, events } = fileStore();
    seed(store);
    const current = write(store, contents(store).revision, records(["z", "a"]));
    const before = memoryRows(db);
    const writes = store.writeCount();
    events.length = 0;
    for (const epoch of [undefined, "00000000-0000-4000-8000-000000000000"]) {
        expect(() =>
            store.memory.write(
                "c",
                "k",
                { epoch, baseRevision: current },
                {
                    ...records(["z", "new"], "Refused"),
                    remove: removal(["a"]),
                },
            ),
        ).toThrow(ResourceEpochError);
        expect(memoryRows(db)).toEqual(before);
    }
    expect(store.writeCount()).toBe(writes);
    expect(events).toEqual([]);
});

it("prunes Page Trash at the inclusive cutoff, leaves no-op revisions alone, and can empty the rest", () => {
    const { store, db } = fileStore();
    seed(store);
    const epoch = store.epoch();
    const now = 10_000;
    const maxAgeMs = 5_000;
    const {
        pages: [cutoff, newer, newest, live],
        events: [event],
        threads: [thread],
    } = records(["cutoff", "newer", "newest", "live"]);
    cutoff.trashedAt = 5_000;
    newer.trashedAt = 5_001;
    newest.trashedAt = 6_000;
    event.stateChanges = [
        { pageId: cutoff.id, section: "Gate", before: "closed", after: "open", quote: "The gate opens." },
    ];
    thread.who = [cutoff.id, newer.id];
    const initial = write(store, contents(store).revision, {
        pages: [cutoff, newer, newest, live],
        events: [event],
        threads: [thread],
    });
    const writes = store.writeCount();
    const remainingBytes = [newer, newest].reduce((sum, page) => sum + Buffer.byteLength(JSON.stringify(page)), 0);
    expect(contents(store).trash.map(({ id }) => id)).toEqual([cutoff.id, newer.id, newest.id]);
    const afterAge = token(store, db, 2);

    expect(store.memory.pruneTrash("c", "k", { epoch, baseRevision: initial, maxAgeMs, now })).toEqual({
        revision: afterAge,
        removed: 1,
        trashBytes: remainingBytes,
    });
    expect(store.writeCount()).toBe(writes + 1);
    expect(store.memory.readRecord("c", "k", "pages", cutoff.id)).toBeNull();
    expect(store.memory.readRecord("c", "k", "pages", newer.id)).toEqual({ revision: afterAge, data: newer });

    expect(store.memory.pruneTrash("c", "k", { epoch, baseRevision: afterAge, maxAgeMs, now })).toEqual({
        revision: afterAge,
        removed: 0,
        trashBytes: remainingBytes,
    });
    expect(contents(store).revision).toBe(afterAge);
    expect(store.writeCount()).toBe(writes + 1);

    const afterAll = token(store, db, 3);
    expect(store.memory.pruneTrash("c", "k", { epoch, baseRevision: afterAge, purgeAll: true })).toEqual({
        revision: afterAll,
        removed: 2,
        trashBytes: 0,
    });
    expect(store.writeCount()).toBe(writes + 2);
    expect(store.memory.trashStats("c", "k")).toEqual({ count: 0, trashBytes: 0 });
    expect(store.memory.readRecord("c", "k", "pages", newer.id)).toBeNull();
    expect(store.memory.readRecord("c", "k", "pages", newest.id)).toBeNull();
    expect(store.memory.readRecord("c", "k", "pages", live.id)).toEqual({ revision: afterAll, data: live });
    expect(store.memory.readRecord("c", "k", "events", event.id)).toEqual({
        revision: afterAll,
        data: { ...event, createdRevision: 1 },
    });
    expect(store.memory.readRecord("c", "k", "threads", thread.id)).toEqual({ revision: afterAll, data: thread });
});

it("refuses Page Trash pruning at a wrong epoch, a stale revision, or during a rebuild", () => {
    const { store } = fileStore();
    seed(store);
    const epoch = store.epoch();
    const stale = contents(store).revision;
    const [page] = records(["trash"]).pages;
    page.trashedAt = 1;
    const current = write(store, stale, { pages: [page] });
    const policy = { epoch, baseRevision: current, purgeAll: true } as const;
    const writes = store.writeCount();

    expect(() => store.memory.pruneTrash("c", "k", { ...policy, epoch: "old-epoch" })).toThrow(ResourceEpochError);
    expectConflict(() => store.memory.pruneTrash("c", "k", { ...policy, baseRevision: stale }), current);
    expect(store.memory.pruneTrash("c", "missing", policy)).toBeNull();
    expect(store.writeCount()).toBe(writes);

    store.memory.rebuild.begin("c", "k", { epoch, mode: "rebuild", plan: [["m"]] }, {});
    const rebuildWrites = store.writeCount();
    expectConflict(() => store.memory.pruneTrash("c", "k", policy), current);
    expect(store.memory.readRecord("c", "k", "pages", page.id)).toEqual({ revision: current, data: page });
    expect(store.writeCount()).toBe(rebuildWrites);
});

it("rolls back all kinds and removals when a database failure interrupts a write", () => {
    const { store, db, file, events } = fileStore();
    seed(store);
    const current = write(store, contents(store).revision, records(["z", "a"]));
    const before = memoryRows(db);
    const writes = store.writeCount();
    events.length = 0;
    // Fail after removals and earlier kinds have reached SQLite, rather than during validation.
    editFile(
        file,
        `CREATE TRIGGER refuse_thread BEFORE INSERT ON memory_threads
        WHEN NEW.id = 'new' BEGIN SELECT RAISE(ABORT, 'injected memory write failure'); END;`,
    );
    const changes = { ...records(["z", "new"], "Changed"), remove: removal(["a"]) };
    expect(() => write(store, current, changes)).toThrow("injected memory write failure");
    expect(memoryRows(db)).toEqual(before);
    expect(contents(store).revision).toBe(current);
    expect(store.writeCount()).toBe(writes);
    expect(events).toEqual([]);
    editFile(file, "DROP TRIGGER refuse_thread");
    const next = write(store, current, changes);
    expect(next).toBe(token(store, db, 2));
    for (const kind of recordKinds) {
        expect(contents(store)[kind].map((row) => row.id)).toEqual(["z", "new"]);
        expect(store.memory.readRecord("c", "k", kind, "a")).toBeNull();
        expect(store.memory.readRecord("c", "k", kind, "new")?.data).toEqual(
            kind === "events" ? { ...changes.events[1], createdRevision: 2 } : changes[kind][1],
        );
    }
    expect(store.writeCount()).toBe(writes + 1);
});

it("keeps insertion order on update, owns event creation revisions and removes records by id", () => {
    const { store, db } = fileStore();
    seed(store);
    const first = write(store, contents(store).revision, records(["z", "a"]));
    const positions = recordKinds.map((kind) => db.prepare(`SELECT id, seq FROM memory_${kind} ORDER BY seq`).all());
    const changed = records(["z", "new"], "Updated");
    changed.events[0].createdRevision = -10;
    const second = write(store, first, changed);
    expect(second).toBe(token(store, db, 2));
    for (const [index, kind] of recordKinds.entries()) {
        expect(contents(store)[kind].map((row) => row.id)).toEqual(["z", "a", "new"]);
        expect(db.prepare(`SELECT id, seq FROM memory_${kind} WHERE id != 'new' ORDER BY seq`).all()).toEqual(
            positions[index],
        );
        expect(store.memory.readRecord("c", "k", kind, "z")).toEqual({
            revision: second,
            data: kind === "events" ? { ...changed.events[0], createdRevision: 1 } : changed[kind][0],
        });
    }
    expect(store.memory.readRecord("c", "k", "events", "new")?.data.createdRevision).toBe(2);
    expect(db.prepare("SELECT id, createdRevision FROM memory_events ORDER BY seq").all()).toEqual([
        { id: "z", createdRevision: 1 },
        { id: "a", createdRevision: 1 },
        { id: "new", createdRevision: 2 },
    ]);
    const third = write(store, second, { remove: removal(["z"]) });
    expect(third).toBe(token(store, db, 3));
    for (const kind of recordKinds) {
        expect(contents(store)[kind].map((row) => row.id)).toEqual(["a", "new"]);
        expect(store.memory.readRecord("c", "k", kind, "z")).toBeNull();
        expect(store.memory.readRecord("c", "k", kind, "a")?.revision).toBe(third);
    }
});

it.each(["written twice", "removed twice", "written and removed"] as const)(
    "refuses an id %s in any kind without changing the batch",
    (duplicate) => {
        const { store, db } = fileStore();
        seed(store);
        const current = write(store, contents(store).revision, records(["z"]));
        const before = memoryRows(db);
        const writes = store.writeCount();
        for (const kind of recordKinds) {
            const input = records(["z"], "Refused");
            const changes: MemoryChanges =
                duplicate === "written twice"
                    ? { ...input, [kind]: [input[kind][0], input[kind][0]] }
                    : duplicate === "removed twice"
                      ? { ...records(["new"]), remove: { [kind]: ["z", "z"] } }
                      : { ...input, remove: { [kind]: ["z"] } };
            expect(() => write(store, current, changes)).toThrow(ResourceValidationError);
            expect(memoryRows(db)).toEqual(before);
            expect(contents(store).revision).toBe(current);
        }
        expect(store.writeCount()).toBe(writes);
    },
);

it.each([
    { label: "an empty record id", kind: "pages", field: "id", value: "" },
    { label: "an invalid removal id", kind: "pages", field: "remove", value: ".." },
    { label: "a non-string title", kind: "pages", field: "title", value: 42 },
    { label: "an unknown page type", kind: "pages", field: "type", value: "unknown" },
    { label: "an unknown event status", kind: "events", field: "status", value: "unknown" },
    { label: "an unknown thread state", kind: "threads", field: "state", value: "unknown" },
    { label: "an unknown run result", kind: "runs", field: "result", value: "unknown" },
] as const)("refuses $label after valid entries without changing memory", ({ kind, field, value }) => {
    const { store, db, events } = fileStore();
    seed(store);
    const current = write(store, contents(store).revision, records(["z", "a"]));
    const before = memoryRows(db);
    const writes = store.writeCount();
    events.length = 0;
    const changes = { ...records(["z", "new"], "Refused"), remove: removal(["a"]) };
    if (field === "remove") changes.remove[kind].push(value);
    // Deliberately malformed runtime input follows a valid update in the same record list.
    else Object.assign(changes[kind][1], { [field]: value });

    expect(() => write(store, current, changes)).toThrow(ResourceValidationError);
    expect(memoryRows(db)).toEqual(before);
    expect(contents(store).revision).toBe(current);
    expect(store.writeCount()).toBe(writes);
    expect(events).toEqual([]);
});

it.each(["pages", "events"] as const)(
    "accepts exactly the stored byte budget for %s and refuses one byte more",
    (kind) => {
        const { store, db } = fileStore();
        seed(store);
        const make = (body: string) => records(["z"], body)[kind][0];
        const stored = (record: ReturnType<typeof make>) =>
            kind === "events" ? { ...record, createdRevision: 1 } : record;
        const prefix = "한😀";
        const padding = MAX_READ_RESPONSE_BYTES - Buffer.byteLength(JSON.stringify(stored(make(prefix))), "utf8");
        const body = prefix + "x".repeat(padding);
        const exact = make(body);
        expect(Buffer.byteLength(JSON.stringify(stored(exact)), "utf8")).toBe(MAX_READ_RESPONSE_BYTES);
        const current = write(store, contents(store).revision, { [kind]: [exact] });
        expect(contents(store)[kind][0].bytes).toBe(MAX_READ_RESPONSE_BYTES);
        const text = (db.prepare(`SELECT data FROM memory_${kind}`).get() as { data: string }).data;
        expect(Buffer.byteLength(text, "utf8")).toBe(MAX_READ_RESPONSE_BYTES);
        expect(JSON.parse(text)).toEqual(stored(exact));
        const over = make(body + "x");
        expect(Buffer.byteLength(JSON.stringify(stored(over)), "utf8")).toBe(MAX_READ_RESPONSE_BYTES + 1);
        const writes = store.writeCount();
        expect(() => write(store, current, { [kind]: [over] })).toThrow(ResourceValidationError);
        expect(contents(store).revision).toBe(current);
        expect(store.memory.readRecord("c", "k", kind, "z")).toEqual({ revision: current, data: stored(exact) });
        expect(store.writeCount()).toBe(writes);
    },
);

it("derives stored columns and contents from the serialized page when toJSON changes its id, title and type", () => {
    const { store, db } = fileStore();
    seed(store);
    const serializedPage: MemoryPage = {
        ...records(["after"]).pages[0],
        title: "After serialization",
        type: "concept",
    };
    const page = { ...records(["before"]).pages[0], toJSON: () => serializedPage };
    const current = write(store, contents(store).revision, { pages: [page] });
    const text = JSON.stringify(serializedPage);

    expect(db.prepare("SELECT id, title, type, data FROM memory_pages").get()).toEqual({
        id: "after",
        title: "After serialization",
        type: "concept",
        data: text,
    });
    expect(contents(store)).toEqual({
        ...emptyContents(current),
        pages: [{ id: "after", title: "After serialization", type: "concept", bytes: Buffer.byteLength(text, "utf8") }],
    });
    expect(store.memory.readRecord("c", "k", "pages", "after")).toEqual({
        revision: current,
        data: serializedPage,
    });
    expect(store.memory.readRecord("c", "k", "pages", "before")).toBeNull();
});

it("selects contents without body columns and reads bodies by id with the current memory token", () => {
    const { store, db } = fileStore();
    seed(store);
    const input = records(["z"], "한😀".repeat(4096));
    input.pages[0].type = "concept";
    input.events[0].status = "retracted";
    input.threads[0].state = "paused";
    input.runs[0].result = "failed";
    const first = write(store, contents(store).revision, input);
    const expectedData = { ...input, events: [{ ...input.events[0], createdRevision: 1 }] };
    const bytes = Object.fromEntries(
        recordKinds.map((kind) => {
            const text = (db.prepare(`SELECT data FROM memory_${kind}`).get() as { data: string }).data;
            expect(JSON.parse(text)).toEqual(expectedData[kind][0]);
            return [kind, Buffer.byteLength(text, "utf8")];
        }),
    );
    // Observe the actual SQLite result, so selecting data and stripping it in JS still fails.
    const selected: Record<string, unknown>[] = [];
    const all = StatementSync.prototype.all;
    const spy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args) {
        const rows = Reflect.apply(all, this, args);
        selected.push(...rows);
        return rows;
    });
    const listing = contents(store);
    spy.mockRestore();
    expect(listing).toEqual({
        revision: first,
        pages: [{ id: "z", title: "Gate z", type: "concept", bytes: bytes.pages }],
        trash: [],
        events: [{ id: "z", title: "Opening z", status: "retracted", bytes: bytes.events }],
        threads: [{ id: "z", title: input.threads[0].title, state: "paused", bytes: bytes.threads }],
        facts: [],
        runs: [{ id: "z", result: "failed", bytes: bytes.runs }],
    });
    const listedRows = selected.filter((row) => "bytes" in row);
    expect(listedRows).toHaveLength(4);
    for (const row of listedRows) expect(row).not.toHaveProperty("data");
    const current = write(store, first, { threads: records(["another"]).threads });
    for (const kind of recordKinds) {
        expect(store.memory.readRecord("c", "k", kind, "z")).toEqual({
            revision: current,
            data: expectedData[kind][0],
        });
        expect(store.memory.readRecord("c", "k", kind, "missing")).toBeNull();
    }
});

it.each(["chat", "character"] as const)(
    "cascades a deleted %s and refuses tokens from its old chat incarnation",
    (owner) => {
        const { store, db } = fileStore();
        const seeded = seed(store);
        store.applyChanges({ chats: [group(null, [{ op: "create", chat }], "c", "sibling")] });
        seed(store, "other");
        const zero = contents(store).revision;
        const oldSeq = chatSeq(db);
        const siblingSeq = chatSeq(db, "c", "sibling");
        const old = write(store, zero, records(["z"]));
        write(store, contents(store, "c", "sibling").revision, records(["z"]), "c", "sibling");
        const other = write(store, contents(store, "other").revision, records(["z"]), "other");
        if (owner === "chat") deleteChatThroughTrash(store, "c", "k");
        else store.delete(characters, "c", seeded.results[0].revision!);
        expect(store.memory.readContents("c", "k")).toBeNull();
        for (const table of tables) {
            expect(db.prepare(`SELECT * FROM ${table} WHERE chatSeq = ?`).all(oldSeq)).toEqual([]);
            expect(db.prepare(`SELECT * FROM ${table} WHERE chatSeq = ?`).all(siblingSeq)).toHaveLength(
                owner === "chat" ? 1 : 0,
            );
        }
        for (const kind of recordKinds) {
            expect(store.memory.readRecord("c", "k", kind, "z")).toBeNull();
            expect(store.memory.readRecord("other", "k", kind, "z")?.revision).toBe(other);
        }
        if (owner === "chat") store.applyChanges({ chats: [group(null, [{ op: "create", chat }])] });
        else seed(store);
        expect(chatSeq(db)).not.toBe(oldSeq);
        const freshZero = token(store, db, 0);
        expect(contents(store)).toEqual(emptyContents(freshZero));
        expectConflict(() => write(store, zero, records(["old"])), freshZero);
        const freshOne = write(store, freshZero, records(["new"]));
        // Both incarnations now have revision 1; the incarnation alone must refuse the old writer.
        expectConflict(() => write(store, old, records(["old"])), freshOne);
        for (const kind of recordKinds) expect(contents(store)[kind].map((row) => row.id)).toEqual(["new"]);
    },
);

it("adds memory tables when opening a store file from before structured memory", () => {
    const { store, db, file } = fileStore();
    seed(store);
    const before = store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats;
    const epoch = store.epoch();
    store.close();
    editFile(file, dropMemoryTables);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_%'").all()).toEqual(
        [],
    );
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    expect(reopened.epoch()).toBe(epoch);
    expect(reopened.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats).toEqual(before);
    expect(contents(reopened)).toEqual(emptyContents(token(reopened, db, 0)));
    expect(write(reopened, contents(reopened).revision, records(["z"]))).toBe(token(reopened, db, 1));
    for (const kind of recordKinds) expect(contents(reopened)[kind].map((row) => row.id)).toEqual(["z"]);
});

it.each(["with memory tables", "without memory tables"])(
    "restores the memory a snapshot %s holds and refuses old tokens",
    async (layout) => {
        const kept = layout === "with memory tables";
        const { store, db, dir } = fileStore();
        seed(store);
        const old = write(store, contents(store).revision, records(["z"]));
        const saved = contents(store);
        const oldEpoch = store.epoch();
        const beforeChat = store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data;
        const snapshot = path.join(dir, "snapshot.sqlite");
        await store.backupTo(snapshot);
        if (!kept) editFile(snapshot, dropMemoryTables);
        write(store, old, records(["live-only"]));
        store.applyChanges({
            chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { note: "After snapshot" } }])],
        });
        const restoredEpoch = await installSnapshot(store, snapshot, kinds);
        expect(restoredEpoch).not.toBe(oldEpoch);
        expect(store.epoch()).toBe(restoredEpoch);
        expect(store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data).toEqual(beforeChat);
        expect(contents(store)).toEqual(
            kept ? { ...saved, revision: token(store, db, 1) } : emptyContents(token(store, db, 0)),
        );
        if (!kept) expect(memoryRows(db)).toEqual(Object.fromEntries(tables.map((table) => [table, []])));
        expect(() => store.memory.write("c", "k", { epoch: oldEpoch, baseRevision: old }, records(["old"]))).toThrow(
            ResourceEpochError,
        );
        expectConflict(() => write(store, old, records(["old"])), contents(store).revision);
        expect(write(store, contents(store).revision, records(["fresh"]))).toBe(token(store, db, kept ? 2 : 1));
    },
);

it("answers whether the newest finished run failed, which a skipped run leaves as it was and a recorded one ends", () => {
    const { store } = fileStore();
    seed(store);
    const [recorded] = records(["r"]).runs;
    const lastRunFailed = () => {
        const [facts] = store.memory.readHealth([{ characterId: "c", chatId: "k" }]);
        return facts !== null && facts !== "unavailable" && facts.lastRunFailed;
    };
    expect(lastRunFailed()).toBe(false);
    for (const [id, result, failing] of [
        ["r1", "recorded", false],
        ["r2", "failed", true],
        ["r3", "skipped", true],
        ["r4", "recorded", false],
    ] as const) {
        write(store, contents(store).revision, { runs: [{ ...recorded, id, result }] });
        expect(lastRunFailed(), id).toBe(failing);
    }
});

it("counts only readable pending re-records when SQLite rejects an event's JSON", () => {
    const { store, file } = fileStore();
    seed(store);
    const events = records(["repair", "over-depth"]).events.map((event) => ({ ...event, rerecord: true }));
    write(store, contents(store).revision, { events });
    const nested = `${"[".repeat(1_001)}null${"]".repeat(1_001)}`;
    editFile(
        file,
        `UPDATE memory_events SET data = '{"summary":${nested},' || substr(data, 2) WHERE id = 'over-depth'`,
    );
    expect(store.memory.readRecord("c", "k", "events", "over-depth")?.data.rerecord).toBe(true);
    expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])).toMatchObject([{ pendingRepairs: 1 }]);
});

it("counts a 1520-character scene field within its health budget and flags one beyond 4000", () => {
    const { store } = fileStore();
    seed(store);
    for (const [length, overBudgetSections] of [
        [1520, 0],
        [4001, 1],
    ]) {
        const original = records(["scene"], "x".repeat(length)).pages[0];
        const page: MemoryPage = {
            ...original,
            type: "scene",
            participants: [],
            sections: [{ ...original.sections[0], heading: "state" }],
        };
        write(store, contents(store).revision, { pages: [page] });
        expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])).toEqual([
            {
                paused: false,
                lastRunFailed: false,
                storedStale: 0,
                pendingRepairs: 0,
                unsupportedSections: 0,
                overBudgetSections,
            },
        ]);
    }
});

it("counts character identity over 600 characters in health without flagging currentState under 1600", () => {
    const { store } = fileStore();
    seed(store);
    const base = records(["ada"], "Ada").pages[0];
    for (const [identityLength, stateLength, overBudgetSections] of [
        [601, 1200, 1],
        [600, 1200, 0],
    ]) {
        const page: MemoryPage = {
            ...base,
            type: "character",
            sections: [
                { ...base.sections[0], heading: "identity", body: "i".repeat(identityLength) },
                { ...base.sections[0], heading: "currentState", body: "c".repeat(stateLength) },
            ],
        };
        write(store, contents(store).revision, { pages: [page] });
        expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])).toEqual([
            {
                paused: false,
                lastRunFailed: false,
                storedStale: 0,
                pendingRepairs: 0,
                unsupportedSections: 0,
                overBudgetSections,
            },
        ]);
    }
});

it("validates the final scene set atomically while allowing rewrites and replacement", () => {
    const { store, db, events } = fileStore();
    seed(store);
    const scene = (id: string): MemoryPage => ({ ...records([id]).pages[0], type: "scene", participants: [] });
    for (const alreadyStored of [false, true]) {
        if (alreadyStored) write(store, contents(store).revision, { pages: [scene("scene")] });
        const revision = contents(store).revision;
        const before = memoryRows(db);
        const writes = store.writeCount();
        events.length = 0;
        const changes = {
            ...records(["unrelated"]),
            pages: alreadyStored ? [scene("second")] : [scene("scene"), scene("second")],
        };
        expect(() => write(store, revision, changes)).toThrow(ResourceValidationError);
        expect(memoryRows(db)).toEqual(before);
        expect(contents(store).revision).toBe(revision);
        expect(store.writeCount()).toBe(writes);
        expect(events).toEqual([]);
    }
    const rewritten = { ...scene("scene"), title: "Current scene" };
    write(store, contents(store).revision, { pages: [rewritten] });
    expect(store.memory.readRecord("c", "k", "pages", "scene")!.data).toEqual(rewritten);
    write(store, contents(store).revision, { remove: { pages: ["scene"] }, pages: [scene("replacement")] });
    expect(contents(store).pages.map(({ id }) => id)).toEqual(["replacement"]);
    seed(store, "other");
    write(store, contents(store, "other").revision, { pages: [scene("other-scene")] }, "other");
    expect(contents(store, "other").pages.map(({ id }) => id)).toEqual(["other-scene"]);
});

it("refuses losing or retyping an existing scene without partially writing the batch", () => {
    const { store, db, events } = fileStore();
    seed(store);
    // A chat may acquire ordinary memory before the writer creates its scene.
    write(store, contents(store).revision, records(["ordinary"]));
    const scene: MemoryPage = {
        ...records(["scene"]).pages[0],
        type: "scene",
        contextMode: "always",
        participants: [],
    };
    const revision = write(store, contents(store).revision, { pages: [scene] });
    const before = memoryRows(db);
    const writes = store.writeCount();
    events.length = 0;
    for (const changes of [
        { ...records(["unrelated"]), remove: { pages: ["scene"] } },
        { ...records(["unrelated"]), pages: [{ ...scene, type: "location" as const }] },
    ]) {
        expect(() => write(store, revision, changes)).toThrow(ResourceValidationError);
        expect(memoryRows(db)).toEqual(before);
        expect(contents(store).revision).toBe(revision);
        expect(store.writeCount()).toBe(writes);
        expect(events).toEqual([]);
    }
    write(store, revision, { remove: { pages: ["scene"] }, pages: [{ ...scene, id: "replacement" }] });
    expect(contents(store).pages.map(({ id, type }) => ({ id, type }))).toEqual([
        { id: "ordinary", type: "location" },
        { id: "replacement", type: "scene" },
    ]);
});

it("drops sealed fields from creates, replacements and stale metadata writes while saving their other changes", () => {
    const { store, db } = fileStore();
    seed(store);
    const ui = kinds.get("ui")!;
    store.put(ui, "main", { memoryAlgorithmType: "structuredMemory" }, store.get(ui, "main")!.revision);
    write(store, contents(store).revision, { events: records(["event"]).events });
    const hypaV3Data = sealHypaV3Data({ summaries: [{ text: "Projected", chatMemos: ["m"], isImportant: false }] });
    const stale = store.chatRevision("c", "k");
    store.applyChanges({ chats: [group(stale, [{ op: "meta", set: { name: "Newer title" } }])] });
    store.applyChanges({ chats: [group(stale, [{ op: "meta", set: { hypaV3Data, note: "Stale tab note" } }])] });
    expect(store.readChatSource("c", "k").data).toMatchObject({ name: "Newer title", note: "Stale tab note" });
    expect(store.readChatSource("c", "k").data).not.toHaveProperty("hypaV3Data");
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [
                { op: "replace", chat: { ...chat, hypaV3Data, note: "Replacement" } },
            ]),
        ],
    });
    expect(store.readChatSource("c", "k").data).toMatchObject({ note: "Replacement", message: chat.message });
    expect(store.readChatSource("c", "k").data).not.toHaveProperty("hypaV3Data");
    store.applyChanges({
        chats: [group(null, [{ op: "create", chat: { ...chat, hypaV3Data, note: "Copy" } }], "c", "copy")],
    });
    expect(store.readChatSource("c", "copy").data).toMatchObject({ note: "Copy", message: chat.message });
    expect(store.readChatSource("c", "copy").data).not.toHaveProperty("hypaV3Data");
    const checkpoint = store.checkpoints.save("c", "k", "Clean capture", "manual")!;
    const fields = JSON.parse(
        (db.prepare("SELECT fields FROM chatCheckpoints WHERE id = ?").get(checkpoint.id) as { fields: string }).fields,
    );
    expect(fields).toHaveProperty("note");
    expect(fields).not.toHaveProperty("hypaV3Data");
    const real = { summaries: [{ text: "Real HypaV3", chatMemos: [], isImportant: true }] };
    store.applyChanges({ chats: [group(null, [{ op: "create", chat: { ...chat, hypaV3Data: real } }], "c", "real")] });
    expect(store.readChatSource("c", "real").data!.hypaV3Data).toEqual(real);
});

it("drops a real hypaV3Data a replay or stale tab writes while the projection owns the field, and keeps one HypaV3 owns", () => {
    const { store } = fileStore();
    seed(store);
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "structuredMemory" } }])],
    });
    write(store, contents(store).revision, { events: records(["event"]).events });
    const real = { summaries: [{ text: "Replayed HypaV3", chatMemos: [], isImportant: false }] };
    const options = { memoryProjection: true, chats: [{ characterId: "c", id: "k" }] };
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [{ op: "meta", set: { hypaV3Data: real, note: "Replayed note" } }]),
        ],
    });
    expect(store.readChatSource("c", "k").data).toMatchObject({ note: "Replayed note" });
    expect(store.readChatSource("c", "k").data).not.toHaveProperty("hypaV3Data");
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [
                {
                    op: "replace",
                    chat: { ...chat, memoryMode: "structuredMemory", hypaV3Data: real, note: "Replaced" },
                },
            ]),
        ],
    });
    expect(store.readChatSource("c", "k").data).toMatchObject({ note: "Replaced", message: chat.message });
    expect(store.readChatSource("c", "k").data).not.toHaveProperty("hypaV3Data");
    expect(store.readRefs([], options).chats[0].data!.hypaV3Data).toMatchObject({ summaries: expect.any(Array) });
    // A chat with no event rows takes the value: it is what the adoption choice is about.
    seed(store, "d");
    store.applyChanges({
        chats: [
            group(
                store.chatRevision("d", "k"),
                [{ op: "meta", set: { memoryMode: "structuredMemory", hypaV3Data: real } }],
                "d",
            ),
        ],
    });
    expect(store.readChatSource("d", "k").data!.hypaV3Data).toEqual(real);
    // A create is a new chat, so its summaries stay for adoption, and HypaV3 then owns the field.
    store.applyChanges({
        chats: [
            group(
                null,
                [{ op: "create", chat: { ...chat, memoryMode: "structuredMemory", hypaV3Data: real } }],
                "c",
                "owned",
            ),
        ],
    });
    const later = { summaries: [{ text: "Later HypaV3", chatMemos: [], isImportant: false }] };
    store.applyChanges({
        chats: [group(store.chatRevision("c", "owned"), [{ op: "meta", set: { hypaV3Data: later } }], "c", "owned")],
    });
    expect(store.readChatSource("c", "owned").data!.hypaV3Data).toEqual(later);
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "hypaV3", hypaV3Data: real } }])],
    });
    expect(store.readChatSource("c", "k").data!.hypaV3Data).toEqual(real);
});

it("restores a checkpoint's real summaries to a chat the projection answers for", () => {
    const { store } = fileStore();
    seed(store);
    const real = { summaries: [{ text: "Captured HypaV3 memory", chatMemos: ["m"], isImportant: false }] };
    store.applyChanges({ chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { hypaV3Data: real } }])] });
    const checkpoint = store.checkpoints.save("c", "k", "Before adoption", "manual")!;
    write(store, contents(store).revision, { events: records(["adopted"]).events });
    const ui = kinds.get("ui")!;
    store.put(ui, "main", { memoryAlgorithmType: "structuredMemory" }, store.get(ui, "main")!.revision);
    store.applyChanges({ chats: [group(store.chatRevision("c", "k"), [{ op: "meta", unset: ["hypaV3Data"] }])] });
    expect(store.readChatSource("c", "k").data).not.toHaveProperty("hypaV3Data");
    const loaded = createCheckpointService({ store, busy: () => false, memoryTasks: null }).load({
        epoch: store.epoch(),
        body: { characterId: "c", chatId: "k", id: checkpoint.id, chatBaseRevision: store.chatRevision("c", "k") },
    });
    expect(loaded.status).toBe(200);
    expect(store.readChatSource("c", "k").data!.hypaV3Data).toEqual(real);
    expect(store.memory.readContents("c", "k")!.events).toEqual([]);
});

function seedMixedModes(store: ResourceStore) {
    seed(store);
    const memory = kinds.get("memoryTranslateMedia")!;
    const settings = store.get(memory, "main")!;
    store.put(memory, "main", { ...(settings.data as object), hypaV3: true }, settings.revision);
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [
                { op: "meta", set: { memoryMode: "structuredMemory", memoryEnabled: false } },
            ]),
            group(null, [{ op: "create", chat: { ...chat, memoryMode: "hypaV3" } }], "c", "hypa"),
        ],
    });
    for (const id of ["k", "hypa"])
        write(
            store,
            contents(store, "c", id).revision,
            { events: records(["event"], "The gate opens.").events },
            "c",
            id,
        );
}

it("projects only the Structured-mode chat in mixed-mode reads even with its memory switch off", () => {
    const { store } = fileStore();
    seedMixedModes(store);
    const refs = ["hypa", "k"].map((id) => ({ characterId: "c", id }));
    const revision = contents(store).revision;
    for (const algorithm of ["structuredMemory", "hypaV3"]) {
        const ui = kinds.get("ui")!;
        store.put(ui, "main", { memoryAlgorithmType: algorithm }, store.get(ui, "main")!.revision);
        const named = store.readRefs([], { chats: refs, chatCollections: ["c"], memoryProjection: true });
        for (const chats of [
            named.chats,
            named.chatCollections[0].chats,
            store.readKinds([characters], { chats: true, memoryProjection: true }).chats!,
        ]) {
            expect(chats.find(({ id }) => id === "k")!.data!.hypaV3Data).toMatchObject({
                summaries: [{ text: "The gate opens." }],
            });
            expect(chats.find(({ id }) => id === "hypa")!.data).not.toHaveProperty("hypaV3Data");
        }
        expect(store.memory.readProjection("c", "k")).toMatchObject({
            revision,
            data: { summaries: [{ text: "The gate opens." }] },
        });
        expect(store.memory.readProjection("c", "hypa")).toEqual({ revision: null, data: null });
        expect(
            store.memory.readProjectionRevisions(refs.map(({ id, characterId }) => ({ characterId, chatId: id }))),
        ).toEqual([null, revision]);
    }
});

it("charges only the Structured chat's event bytes for individual and collection reads", () => {
    const { store, db } = fileStore();
    seedMixedModes(store);
    store.put(characters, "sentinel", { chaId: "sentinel" }, null);
    const refs = [{ kind: characters, id: "sentinel" }];
    // The stored fixture sizes define the budget; only k's events belong in it.
    const size = (sql: string) => (db.prepare(sql).get() as { bytes: number }).bytes;
    const sentinelBytes = size(
        "SELECT octet_length(data) AS bytes FROM resources WHERE kind = 'characters' AND id = 'sentinel'",
    );
    const chatBytes =
        size(
            "SELECT SUM(octet_length(meta)) AS bytes FROM chats JOIN chatMetadata ON chatSeq = seq WHERE characterId = 'c'",
        ) +
        size(
            "SELECT SUM(octet_length(m.data)) AS bytes FROM messages m JOIN chats c ON c.seq = m.chatSeq WHERE c.characterId = 'c'",
        );
    const eventBytes = size(
        "SELECT SUM(octet_length(e.data)) AS bytes FROM memory_events e JOIN chats c ON c.seq = e.chatSeq WHERE c.characterId = 'c' AND c.id = 'k'",
    );
    const orderBytes = size("SELECT octet_length(ids) AS bytes FROM chatOrders WHERE characterId = 'c'");
    for (const algorithm of ["structuredMemory", "hypaV3"]) {
        const ui = kinds.get("ui")!;
        store.put(ui, "main", { memoryAlgorithmType: algorithm }, store.get(ui, "main")!.revision);
        for (const collection of [false, true]) {
            const options = {
                memoryProjection: true,
                ...(collection
                    ? { chatCollections: ["c"] }
                    : {
                          chats: [
                              { characterId: "c", id: "hypa" },
                              { characterId: "c", id: "k" },
                          ],
                      }),
            };
            const budget = sentinelBytes + chatBytes + eventBytes + (collection ? orderBytes : 0);
            const fits = store.readRefsWithinBudget(refs, options, budget);
            expect(fits.unanswered, `${algorithm}, collection=${collection}`).toBeUndefined();
            const short = store.readRefsWithinBudget(refs, options, budget - 1);
            if (collection) {
                expect(short.chatCollections).toEqual([]);
                expect(short.unanswered?.chatCollections).toEqual(["c"]);
            } else {
                expect(short.chats.map(({ id }) => id)).toEqual(["hypa"]);
                expect(short.unanswered?.chats).toEqual([{ characterId: "c", id: "k" }]);
            }
        }
    }
});

it("guards hypaV3Data using the mode left by the same metadata operation", () => {
    const { store } = fileStore();
    seedMixedModes(store);
    const summaries = { summaries: [{ text: "A new HypaV3 journey", chatMemos: ["m"], isImportant: false }] };
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "hypaV3", hypaV3Data: summaries } }]),
        ],
    });
    expect(store.chatMeta("c", "k")!.data.hypaV3Data).toEqual(summaries);
    store.applyChanges({
        chats: [
            group(
                store.chatRevision("c", "hypa"),
                [{ op: "meta", set: { memoryMode: "structuredMemory", hypaV3Data: { lastSelectedSummaries: [] } } }],
                "c",
                "hypa",
            ),
        ],
    });
    expect(store.chatMeta("c", "hypa")!.data).not.toHaveProperty("hypaV3Data");
    // Subsequent writes follow the stored mode too, preserving the summary owner's data.
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "hypa"), [{ op: "meta", set: { hypaV3Data: summaries } }], "c", "hypa"),
            group(store.chatRevision("c", "k"), [{ op: "meta", set: { hypaV3Data: summaries } }]),
        ],
    });
    expect(store.chatMeta("c", "hypa")!.data).not.toHaveProperty("hypaV3Data");
    expect(
        store.readRefs([], { chats: [{ characterId: "c", id: "k" }], memoryProjection: true }).chats[0].data!
            .hypaV3Data,
    ).toEqual(summaries);
    expect(contents(store).events.map(({ id }) => id)).toEqual(["event"]);
});

it("holds a rebuild's generation lock only while that chat resolves to Structured Memory", () => {
    const { store } = fileStore();
    seedMixedModes(store);
    for (const chatId of ["k", "hypa"])
        store.memory.rebuild.begin("c", chatId, { epoch: store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
    expect(store.memory.rebuild.rebuilding("c", "k")).toBe(true);
    expect(store.memory.rebuild.rebuilding("c", "hypa")).toBe(false);
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "hypaV3" } }])],
    });
    expect(store.memory.rebuild.rebuilding("c", "k")).toBe(false);
    expect(store.memory.rebuild.status("c", "k")).toMatchObject({ mode: "rebuild", done: 0, total: 1 });
});

it.each([undefined, "hypaV3"] as const)(
    "projects nothing and reads no event bodies for resource reads when memoryMode is %s",
    (memoryMode) => {
        const { store } = fileStore();
        seed(store);
        write(store, contents(store).revision, { events: records(["event"]).events });
        if (memoryMode !== undefined) {
            store.applyChanges({
                chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode } }])],
            });
        }
        const accessed: string[] = [];
        for (const method of ["get", "all", "iterate"] as const) {
            const original = StatementSync.prototype[method];
            vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
                this: StatementSync,
                ...args: unknown[]
            ) {
                if (/\bmemory_/.test(this.sourceSQL)) accessed.push(this.sourceSQL);
                return Reflect.apply(original, this, args);
            });
        }
        const options = { memoryProjection: true, chats: [{ characterId: "c", id: "k" }], chatCollections: ["c"] };
        expect(store.readRefs([], options).chats[0].data).not.toHaveProperty("hypaV3Data");
        expect(
            store.readKinds([characters], { chats: true, memoryProjection: true }).chats![0].data,
        ).not.toHaveProperty("hypaV3Data");
        expect(store.readRefsWithinBudget([], options, 100_000).chats[0].data).not.toHaveProperty("hypaV3Data");
        // Only the per-chat byte charge may query memory tables when no chat selects Structured Memory.
        expect(accessed.filter((sql) => !/^SELECT COALESCE\(SUM\(octet_length\(e\.data\)\), 0\)/.test(sql))).toEqual(
            [],
        );
    },
);

it("charges event bytes to budgeted chat and collection reads", () => {
    const { store } = fileStore();
    seed(store);
    seed(store, "d");
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "structuredMemory" } }], "c"),
            group(store.chatRevision("d", "k"), [{ op: "meta", set: { memoryMode: "structuredMemory" } }], "d"),
        ],
    });
    const large = records(["large"], "Short summary").events[0];
    large.keyLines = [{ speaker: "Character", text: "x".repeat(16_000) }];
    write(store, contents(store, "d").revision, { events: [large] }, "d");
    for (const options of [
        {
            chats: [
                { characterId: "c", id: "k" },
                { characterId: "d", id: "k" },
            ],
        },
        { chatCollections: ["c", "d"] },
    ]) {
        const stored = store.readRefsWithinBudget([], options, 8_000);
        expect(stored).not.toHaveProperty("unanswered");
        const projected = store.readRefsWithinBudget([], { ...options, memoryProjection: true }, 8_000);
        if (options.chats) {
            expect(projected.chats.map(({ characterId }) => characterId)).toEqual(["c"]);
            expect(projected.unanswered?.chats).toEqual([{ characterId: "d", id: "k" }]);
        } else {
            expect(projected.chatCollections.map(({ characterId }) => characterId)).toEqual(["c"]);
            expect(projected.unanswered?.chatCollections).toEqual(["d"]);
        }
    }
});

it("checks ordered projection revisions without messages and answers null under another algorithm", () => {
    const { store, db } = fileStore();
    seed(store);
    store.applyChanges({
        chats: [
            group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "structuredMemory" } }], "c"),
            group(null, [{ op: "create", chat: { ...chat, memoryMode: "structuredMemory" } }], "c", "empty"),
            group(
                null,
                [
                    {
                        op: "create",
                        chat: {
                            ...chat,
                            memoryMode: "structuredMemory",
                            hypaV3Data: { summaries: [{ text: "Real", chatMemos: [], isImportant: false }] },
                        },
                    },
                ],
                "c",
                "owned",
            ),
        ],
    });
    const retracted = { ...records(["event"]).events[0], status: "retracted" as const };
    write(store, contents(store).revision, { events: [retracted] });
    write(store, contents(store, "c", "owned").revision, { events: [retracted] }, "c", "owned");
    const expected = token(store, db, 1);
    const refs = ["owned", "k", "empty", "missing", "k"].map((chatId) => ({ characterId: "c", chatId }));
    const accessed: string[] = [];
    for (const method of ["get", "all", "iterate"] as const) {
        const original = StatementSync.prototype[method];
        vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            accessed.push(this.sourceSQL);
            return Reflect.apply(original, this, args);
        });
    }
    expect(store.memory.readProjectionRevisions(refs)).toEqual([null, expected, null, null, expected]);
    expect(accessed.filter((sql) => /\bmessages\b/.test(sql))).toEqual([]);
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { memoryMode: "hypaV3" } }], "c")],
    });
    accessed.length = 0;
    expect(store.memory.readProjectionRevisions(refs)).toEqual(refs.map(() => null));
    expect(accessed.filter((sql) => /\bmessages\b/.test(sql))).toEqual([]);
});

it("persists a one-way decline at revision one and repeats without a write", () => {
    const { store, db } = fileStore();
    seed(store);
    const beforeChat = store.readChatSource("c", "k");
    const writes = store.writeCount();
    expect(db.prepare("SELECT * FROM memory_state").all()).toEqual([]);
    const declined = write(store, contents(store).revision, { adoptionDeclined: true });
    expect(declined).toBe(token(store, db, 1));
    expect(contents(store)).toEqual({ ...emptyContents(declined), adoptionDeclined: true });
    expect(db.prepare("SELECT revision, adoptionDeclined FROM memory_state").all()).toEqual([
        { revision: 1, adoptionDeclined: 1 },
    ]);
    expect(store.writeCount()).toBe(writes + 1);
    expect(write(store, declined, { adoptionDeclined: true })).toBe(declined);
    expect(store.writeCount()).toBe(writes + 1);
    const recorded = write(store, declined, records(["after-decline"]));
    expect(recorded).toBe(token(store, db, 2));
    expect(contents(store).adoptionDeclined).toBe(true);
    write(store, recorded, { remove: removal(["after-decline"]) });
    expect(contents(store)).toEqual({ ...emptyContents(token(store, db, 3)), adoptionDeclined: true });
    expect(store.readChatSource("c", "k")).toEqual(beforeChat);
});

it("opens the two-column memory state in place without changing existing reads or writes and opens again safely", () => {
    const { store, db, file } = fileStore();
    seed(store);
    seed(store, "empty");
    write(store, contents(store).revision, records(["kept"]));
    const beforeChat = store.readChatSource("c", "k");
    const beforeMemory = contents(store);
    const beforeRecord = store.memory.readRecord("c", "k", "events", "kept");
    const epoch = store.epoch();
    store.close();
    editFile(
        file,
        `
        ALTER TABLE memory_state RENAME TO previous_memory_state;
        CREATE TABLE memory_state (
            chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
            revision INTEGER NOT NULL
        ) STRICT;
        INSERT INTO memory_state SELECT chatSeq, revision FROM previous_memory_state;
        DROP TABLE previous_memory_state;
    `,
    );
    expect(
        db
            .prepare("PRAGMA table_info(memory_state)")
            .all()
            .map((column) => column.name),
    ).toEqual(["chatSeq", "revision"]);
    for (let start = 0; start < 2; start++) {
        const reopened = createResourceStore({ file, kinds });
        stores.push(reopened);
        expect(reopened.epoch()).toBe(epoch);
        expect(reopened.readChatSource("c", "k")).toEqual(beforeChat);
        expect(contents(reopened)).toEqual(beforeMemory);
        expect(reopened.memory.readRecord("c", "k", "events", "kept")).toEqual(beforeRecord);
        expect(contents(reopened, "empty").adoptionDeclined).toBeUndefined();
        expect(db.prepare("SELECT revision, adoptionDeclined FROM memory_state").all()).toEqual([
            { revision: 1, adoptionDeclined: 0 },
        ]);
        if (start === 1) {
            expect(write(reopened, beforeMemory.revision, records(["new"]))).toBe(token(reopened, db, 2));
            expect(reopened.memory.readRecord("c", "k", "events", "kept")?.data).toEqual(beforeRecord?.data);
            expect(contents(reopened).adoptionDeclined).toBeUndefined();
            expect(write(reopened, contents(reopened, "empty").revision, records(["first"]), "empty")).toBe(
                token(reopened, db, 1, "empty"),
            );
        }
        reopened.close();
    }
});

it("reads only live flagged page ids in contents order, once per page and within the requested chat", () => {
    const { store } = fileStore();
    seed(store);
    store.applyChanges({ chats: [group(null, [{ op: "create", chat }], "c", "other")] });
    const pages = records(["z", "clear", "a", "false", "trash"]).pages;
    pages[0].sections = [
        { ...pages[0].sections[0], unsupported: true },
        { ...pages[0].sections[0], heading: "Second", unsupported: true },
    ];
    pages[2].sections[0].unsupported = true;
    pages[3].sections[0].unsupported = false;
    pages[4] = { ...pages[4], sections: [{ ...pages[4].sections[0], unsupported: true }], trashedAt: 1 };
    write(store, contents(store).revision, { pages });
    write(store, contents(store, "c", "other").revision, { pages: [{ ...pages[0], id: "foreign" }] }, "c", "other");
    expect(store.memory.readUnsupportedPages("c", "k")).toEqual(["z", "a"]);
    expect(store.memory.readUnsupportedPages("c", "other")).toEqual(["foreign"]);
    expect(store.memory.readUnsupportedPages("c", "missing")).toEqual([]);
    write(store, contents(store).revision, { pages: [{ ...pages[0], sections: [] }] });
    expect(store.memory.readUnsupportedPages("c", "k")).toEqual(["a"]);
});

it("counts unsupported structured relationships in health and readUnsupportedPages without inflating overBudgetSections", () => {
    const { store } = fileStore();
    seed(store);
    const base = records(["char-rel", "char-clean", "sec-flag", "trashed-rel"]).pages;
    const relPage: MemoryPage = {
        ...base[0],
        type: "character",
        sections: [{ ...base[0].sections[0], heading: "identity", body: "Scout" }],
        relationships: [
            {
                id: "r1",
                target: { kind: "page", pageId: "ada", fallbackName: "Ada" },
                standing: "x".repeat(2500),
                locked: false,
                updatedAt: 10,
                provenance: [],
                sources: [],
                unsupported: true,
            },
            {
                id: "r2",
                target: { kind: "name", name: "Gatekeeper" },
                standing: "Friendly",
                locked: false,
                updatedAt: 11,
                provenance: [],
                sources: [],
                unsupported: true,
            },
        ],
    };
    const cleanRelPage: MemoryPage = {
        ...base[1],
        type: "character",
        sections: [{ ...base[1].sections[0], heading: "identity", body: "Guard" }],
        relationships: [
            {
                id: "r3",
                target: { kind: "name", name: "Bram" },
                standing: "y".repeat(2500),
                locked: false,
                updatedAt: 12,
                provenance: [],
                sources: [],
                unsupported: false,
            },
        ],
    };
    const sectionFlagPage: MemoryPage = {
        ...base[2],
        sections: [{ ...base[2].sections[0], unsupported: true }],
    };
    const trashedRelPage: MemoryPage = {
        ...base[3],
        type: "character",
        sections: [],
        relationships: [{ ...relPage.relationships![0], id: "r4", unsupported: true }],
        trashedAt: 100,
    };
    // Keep a legacy page without relationships to verify SQL CASE guards against missing $.relationships.
    const legacyPage = records(["legacy-no-rel"]).pages[0];
    write(store, contents(store).revision, {
        pages: [relPage, cleanRelPage, sectionFlagPage, trashedRelPage, legacyPage],
    });

    expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])).toEqual([
        {
            paused: false,
            lastRunFailed: false,
            storedStale: 0,
            pendingRepairs: 0,
            unsupportedSections: 3,
            overBudgetSections: 0,
        },
    ]);
    expect(store.memory.readUnsupportedPages("c", "k")).toEqual(["char-rel", "sec-flag"]);
    expect(store.memory.readOverBudgetPages("c", "k")).toEqual([]);
    expect(store.memory.readContentsHealth("c", "k", MEMORY_HEALTH_ROUND_BYTES)?.overBudgetPages).toEqual([]);
});

it("lists live over-budget pages in seq order via readContentsHealth and readOverBudgetPages", () => {
    const { store } = fileStore();
    seed(store);
    store.applyChanges({ chats: [group(null, [{ op: "create", chat }], "c", "other")] });
    const base = records(["z-char", "ok-char", "a-loc", "entry-only", "trashed-over"]).pages;
    const zChar: MemoryPage = {
        ...base[0],
        type: "character",
        sections: [{ ...base[0].sections[0], heading: "identity", body: "x".repeat(601) }],
    };
    const okChar: MemoryPage = {
        ...base[1],
        type: "character",
        sections: [
            { ...base[1].sections[0], heading: "identity", body: "x".repeat(600) },
            { ...base[1].sections[0], heading: "currentState", body: "y".repeat(1600) },
        ],
    };
    const aLoc: MemoryPage = {
        ...base[2],
        type: "location",
        sections: [{ ...base[2].sections[0], heading: "overview", body: "z".repeat(1201) }],
    };
    const entryOnly: MemoryPage = {
        ...base[3],
        type: "character",
        sections: [{ ...base[3].sections[0], heading: "currentState", body: "short" }],
        relationships: [
            {
                id: "r1",
                target: { kind: "name", name: "Bram" },
                standing: "r".repeat(2500),
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
        ],
        entries: [
            {
                id: "e1",
                slot: "goals",
                label: "Goal",
                text: "e".repeat(2500),
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
        ],
    };
    const trashedOver: MemoryPage = {
        ...base[4],
        type: "character",
        sections: [{ ...base[4].sections[0], heading: "currentState", body: "t".repeat(1601) }],
        trashedAt: 100,
    };
    write(store, contents(store).revision, { pages: [zChar, okChar, aLoc, entryOnly, trashedOver] });
    write(store, contents(store, "c", "other").revision, { pages: [{ ...aLoc, id: "foreign-over" }] }, "c", "other");

    const contentsHealth = store.memory.readContentsHealth("c", "k", MEMORY_HEALTH_ROUND_BYTES);
    expect(contentsHealth?.health).not.toBe("unavailable");
    if (contentsHealth && contentsHealth.health !== "unavailable") {
        expect(contentsHealth.health.overBudgetSections).toBe(2);
    }
    expect(contentsHealth?.overBudgetPages).toEqual(["z-char", "a-loc"]);
    expect(store.memory.readOverBudgetPages("c", "k")).toEqual(["z-char", "a-loc"]);
    expect(store.memory.readOverBudgetPages("c", "other")).toEqual(["foreign-over"]);
    expect(store.memory.readOverBudgetPages("c", "missing")).toEqual([]);
    expect(store.memory.readContentsHealth("c", "k", 0)).toEqual({
        health: "unavailable",
        unsupportedPages: [],
        overBudgetPages: [],
    });
});

const heldCandidates = [
    {
        id: "h1",
        type: "location" as const,
        title: "Silver Bridge",
        aliases: ["Old Bridge"],
        reason: "Crossing into the upper ward",
        bestConfidence: 0.7,
        lastConfidence: 0.7,
        mentions: 2,
        firstAt: 10,
        lastAt: 20,
    },
];

it("persists heldCandidates across reopen and migrates a three-column memory_state table cleanly", () => {
    const { store, db, file } = fileStore();
    seed(store);
    const held = heldCandidates;
    const rev1 = write(store, contents(store).revision, { heldCandidates: held });
    expect(contents(store).heldCandidates).toEqual(held);
    // Writing the exact same list is a no-op that does not bump revision.
    expect(write(store, rev1, { heldCandidates: held })).toBe(rev1);
    store.close();

    // Reopen reads persisted heldCandidates intact.
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    expect(contents(reopened).heldCandidates).toEqual(held);
    reopened.close();

    // Simulate a pre-heldCandidates three-column memory_state table and verify migration.
    editFile(
        file,
        `
        ALTER TABLE memory_state RENAME TO legacy_memory_state;
        CREATE TABLE memory_state (
            chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
            revision INTEGER NOT NULL,
            adoptionDeclined INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        INSERT INTO memory_state SELECT chatSeq, revision, adoptionDeclined FROM legacy_memory_state;
        DROP TABLE legacy_memory_state;
    `,
    );
    const migrated = createResourceStore({ file, kinds });
    stores.push(migrated);
    expect(
        db
            .prepare("PRAGMA table_info(memory_state)")
            .all()
            .map((col) => col.name),
    ).toContain("heldCandidates");
    expect(contents(migrated).heldCandidates).toBeUndefined();
});

it("appends auxiliary runs without changing existing memory state, chat revisions, or the feed", () => {
    const { store, db, events } = fileStore();
    seed(store);
    write(store, contents(store).revision, {
        ...records(["original"]),
        adoptionDeclined: true,
        heldCandidates,
    });
    const before = contents(store);
    const state = db.prepare("SELECT * FROM memory_state").all();
    const chatRevision = store.chatRevision("c", "k");
    const writes = store.writeCount();
    events.length = 0;
    const run = auxiliaryRun("chapter");
    store.memory.appendRun("c", "k", store.epoch(), run);
    expect(store.memory.readRecord("c", "k", "runs", run.id)).toEqual({ revision: before.revision, data: run });
    expect(db.prepare("SELECT * FROM memory_state").all()).toEqual(state);
    expect(store.chatRevision("c", "k")).toBe(chatRevision);
    expect(store.writeCount()).toBe(writes + 1);
    expect(events).toEqual([]);
    expectConflict(() => store.memory.appendRun("c", "k", store.epoch(), run), before.revision);
});

it("creates snapshot-valid memory state at revision one for the first auxiliary run", () => {
    const { store, db } = fileStore();
    seed(store);
    const run = auxiliaryRun("first");
    store.memory.appendRun("c", "k", store.epoch(), run);
    expect(contents(store).revision).toBe(token(store, db, 1));
    const state = vi.fn();
    const record = vi.fn();
    walkMemorySnapshot(db, new Map([[chatSeq(db), "k"]]), { state, record });
    expect(state).toHaveBeenCalledWith({
        chatSeq: chatSeq(db),
        revision: 1,
        adoptionDeclined: 0,
        heldCandidates: "[]",
    });
    expect(record).toHaveBeenCalledWith("runs", chatSeq(db), [run.id, run.result, JSON.stringify(run)]);
});

it("refuses writer, pending, invalid, stale-epoch, missing-chat, and rebuild-held appends atomically", () => {
    const { store, db } = fileStore();
    seed(store);
    const epoch = store.epoch();
    const run = auxiliaryRun("candidate");
    const before = memoryRows(db);
    const writes = store.writeCount();
    for (const fields of [
        { kind: undefined },
        { kind: "record" },
        { result: "pending" },
        { id: "" },
        { input: "private" },
        { patchInput: "private" },
        { error: "x".repeat(MAX_READ_RESPONSE_BYTES) },
        { toJSON: () => ({ ...run, result: "pending" }) },
    ]) {
        expect(() => store.memory.appendRun("c", "k", epoch, { ...run, ...fields } as MemoryRun)).toThrow(
            ResourceValidationError,
        );
    }
    expect(() => store.memory.appendRun("c", "k", "old-epoch", run)).toThrow(ResourceEpochError);
    expectConflict(() => store.memory.appendRun("c", "missing", epoch, run), null);
    expect(memoryRows(db)).toEqual(before);
    expect(store.writeCount()).toBe(writes);
    store.memory.rebuild.begin("c", "k", { epoch, mode: "rebuild", plan: [["m"]] }, {});
    expectConflict(() => store.memory.appendRun("c", "k", epoch, run), contents(store).revision);
    expect(memoryRows(db)).toEqual(before);
});

it("refuses an auxiliary run for a trashed chat without adding or pruning receipts, and accepts it after restore", () => {
    const { store, db } = fileStore();
    seed(store);
    // The last active chat cannot be trashed.
    store.applyChanges({ chats: [group(null, [{ op: "create", chat }], "c", "other")] });
    // At the receipt cap, one more run would evict the oldest.
    write(store, contents(store).revision, {
        runs: Array.from({ length: 500 }, (_, i) => auxiliaryRun(`aux-${i}`)),
    });
    const changeTrash = (action: "trash" | "restore") => {
        const revision = store.chatRevision("c", "k")!;
        const target = { characterId: "c", chatId: "k", revision };
        expect(store.changeChatTrash(action, target, store.epoch(), () => false)).not.toHaveProperty("error");
    };
    changeTrash("trash");
    const before = memoryRows(db);
    const writes = store.writeCount();
    expectConflict(() => store.memory.appendRun("c", "k", store.epoch(), auxiliaryRun("late")), null);
    expect(memoryRows(db)).toEqual(before);
    expect(store.writeCount()).toBe(writes);

    changeTrash("restore");
    store.memory.appendRun("c", "k", store.epoch(), auxiliaryRun("late"));
    const ids = contents(store).runs.map(({ id }) => id);
    expect(ids).toHaveLength(500);
    expect([ids[0], ids.at(-1)]).toEqual(["aux-1", "late"]);
});

it("rolls back a new memory state and write count when appending the run fails", () => {
    const { store, db, file } = fileStore();
    seed(store);
    const writes = store.writeCount();
    editFile(
        file,
        "CREATE TRIGGER refuse_run BEFORE INSERT ON memory_runs BEGIN SELECT RAISE(ABORT, 'run insert failed'); END;",
    );
    expect(() => store.memory.appendRun("c", "k", store.epoch(), auxiliaryRun("broken"))).toThrow("run insert failed");
    expect(db.prepare("SELECT * FROM memory_state").all()).toEqual([]);
    expect(store.writeCount()).toBe(writes);
});

it("lists only known auxiliary kinds and preserves legacy and explicit writer row shapes", () => {
    const { store, file } = fileStore();
    seed(store);
    const kinds = [undefined, "record", "flush", "chapter", "threadReview", "future", null];
    const runs = kinds.map((kind, i) => ({ ...auxiliaryRun(`r${i}`), kind }) as MemoryRun);
    write(store, contents(store).revision, { runs });
    expect(contents(store).runs).toEqual(
        runs.map((run, i) => ({
            id: run.id,
            result: run.result,
            bytes: Buffer.byteLength(JSON.stringify(run)),
            ...(i >= 2 && i <= 4 ? { kind: run.kind } : {}),
        })),
    );
    editFile(file, "UPDATE memory_runs SET data = 'invalid' WHERE id = 'r0'");
    expect(contents(store).runs[0]).toEqual({ id: "r0", result: "recorded", bytes: 7 });
});

it("keeps retry prompts and writer health independent of auxiliary results", () => {
    const { store } = fileStore();
    seed(store);
    const writer = { ...records(["writer"]).runs[0], result: "failed" as const, patchInput: "retry patch" };
    const auxiliaries = (["flush", "chapter", "threadReview"] as const).map((kind) => ({ ...writer, id: kind, kind }));
    const save = (runs: MemoryRun[]) =>
        store.memory.write(
            "c",
            "k",
            { epoch: store.epoch(), baseRevision: contents(store).revision, pruneRunPrompts: true },
            { runs },
        );
    save([writer, ...auxiliaries]);
    expect(store.memory.readRecord("c", "k", "runs", writer.id)?.data).toEqual(writer);
    for (const run of auxiliaries) {
        const saved = store.memory.readRecord("c", "k", "runs", run.id)?.data;
        expect(saved).not.toHaveProperty("input");
        expect(saved).not.toHaveProperty("patchInput");
    }
    const health = () => store.memory.readHealth([{ characterId: "c", chatId: "k" }])[0];
    expect(health()).toMatchObject({ paused: false, lastRunFailed: true });
    save(
        Array.from({ length: STRUCTURED_MEMORY_LIMITS.consecutiveFailures - 1 }, (_, i) => ({
            ...writer,
            id: `failure${i}`,
        })),
    );
    save([auxiliaryRun("latest")]);
    expect(health()).toMatchObject({ paused: true, lastRunFailed: true });
});

it("preserves protected receipts beyond the cap and prunes them after references are released", () => {
    const { store, file } = fileStore();
    seed(store);
    const [patch, ...rest] = records(Array.from({ length: 16 }, (_, i) => `event-${i}`)).events;
    const reference = (runId: string) => ({ ...patch, pendingPatch: { targets: [], runId } });
    const runs = Array.from({ length: 502 }, (_, i) => auxiliaryRun(`aux-${i}`));
    const base = write(store, contents(store).revision, {
        runs: [auxiliaryRun(chat.note), ...runs, ...records(["writer"]).runs],
        events: [reference("aux-0"), ...rest],
    });
    let revision = write(store, base, { pages: records(["page"]).pages });
    const append = (id: string) => store.memory.appendRun("c", "k", store.epoch(), auxiliaryRun(id));
    for (const id of ["new-1", "new-2", "new-3"]) append(id);
    const writer = records(["next"]).runs[0];
    revision = write(store, revision, { runs: [{ ...writer, result: "pending" }] });
    revision = write(store, revision, { runs: [writer] });
    const ids = () => contents(store).runs.map(({ id }) => id);
    expect(ids().slice(0, 3)).toEqual([chat.note, "aux-0", "aux-5"]);
    expect(ids()).toHaveLength(504);
    // Release both protections and move the pending patch. The next prune must use the new references.
    store.applyChanges({ chats: [group(store.chatRevision("c", "k"), [{ op: "meta", set: { note: "aux-6" } }])] });
    revision = write(store, revision, { events: [reference("aux-5")] });
    append("new-4");
    expect(ids().slice(0, 3)).toEqual(["aux-0", "aux-5", "aux-6"]);
    write(store, revision, { remove: { events: [patch.id] } });
    append("new-5");
    expect(ids().slice(0, 2)).toEqual(["aux-6", "aux-7"]);
    // External writes bypass connection-local triggers.
    editFile(file, "UPDATE memory_events SET data = json_set(data, '$.pendingPatch.runId', 'aux-7')");
    append("new-6");
    expect(ids().slice(0, 3)).toEqual(["aux-6", "aux-7", "aux-8"]);
    expect(store.memory.summarizeRuns("c", "k")).toMatchObject({ totalRuns: 511 });
});

it.each([false, true])("preserves writer health and language through receipt eviction (recovered: %s)", (recovered) => {
    const { store } = fileStore();
    seed(store);
    const [recorded] = records(["recorded"]).runs;
    const failures = records(Array.from({ length: 5 }, (_, i) => `failed-${i}`)).runs;
    const revision = write(store, contents(store).revision, {
        runs: [
            { ...recorded, language: "Korean" },
            ...failures.map((run): MemoryRun => ({ ...run, result: "failed" })),
            ...(recovered ? [{ ...recorded, id: "recovered", language: "English" }] : []),
        ],
    });
    for (let i = 0; i < 501; i++) {
        store.memory.appendRun("c", "k", store.epoch(), auxiliaryRun(`aux-${i}`, { language: "French" }));
    }

    const saved = contents(store);
    expect(saved.revision).toBe(revision);
    expect(saved.runs.some(({ id }) => id === "aux-0")).toBe(false);
    expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])[0]).toMatchObject({
        paused: !recovered,
        lastRunFailed: !recovered,
    });
    const latest = saved.runs.findLast((run) => isWriterRun(run) && run.result === "recorded");
    expect(store.memory.readRecord("c", "k", "runs", latest?.id ?? "")?.data.language).toBe(
        recovered ? "English" : "Korean",
    );
});

it("summarizes all run kinds and stage usage once per run without multiplying totals", () => {
    const { store } = fileStore();
    seed(store);
    const legacy = records(["legacy"]).runs[0];
    const stage = { stage: "analysis" as const, calls: 2, inputTokens: 5, outputTokens: 3, durationMs: 10 };
    write(store, contents(store).revision, {
        runs: [
            legacy,
            auxiliaryRun("flush", {
                kind: "flush",
                result: "failed",
                usage: { stages: [stage, { ...stage, stage: "patch", status: "deferred" }] },
            }),
            auxiliaryRun("chapter", { usage: { stages: [{ ...stage, stage: "chapter" }] } }),
            auxiliaryRun("review", {
                kind: "threadReview",
                usage: { stages: [] },
                receipt: { patchDeferred: true } as MemoryRun["receipt"],
            }),
        ],
    });
    expect(store.memory.summarizeRuns("c", "missing")).toBeNull();
    expect(store.memory.summarizeRuns("c", "k")).toEqual({
        totalRuns: 4,
        inputTokens: 40,
        outputTokens: 80,
        durationMs: 120,
        failedRuns: 1,
        deferredRuns: 2,
        detailedRuns: 3,
        byKind: {
            record: { runs: 1, inputTokens: 10, outputTokens: 20 },
            flush: { runs: 1, inputTokens: 10, outputTokens: 20 },
            chapter: { runs: 1, inputTokens: 10, outputTokens: 20 },
            threadReview: { runs: 1, inputTokens: 10, outputTokens: 20 },
        },
        byStage: {
            analysis: { calls: 2, inputTokens: 5, outputTokens: 3 },
            patch: { calls: 2, inputTokens: 5, outputTokens: 3 },
            chapter: { calls: 2, inputTokens: 5, outputTokens: 3 },
        },
    });
});

it("counts a run with both deferred markers once", () => {
    const { store } = fileStore();
    seed(store);
    const [run] = records(["deferred"]).runs;
    run.receipt = { state: "recorded", patchDeferred: true, pages: [], refused: [], unverified: [], warnings: [] };
    run.usage = {
        stages: [{ stage: "patch", status: "deferred", calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 }],
    };
    write(store, contents(store).revision, { runs: [run] });
    expect(store.memory.summarizeRuns("c", "k")).toMatchObject({ totalRuns: 1, deferredRuns: 1 });
});

it("ignores malformed run metrics and stage entries while keeping readable totals", () => {
    const { store, file } = fileStore();
    seed(store);
    const malformed = {
        ...auxiliaryRun("malformed"),
        kind: "future",
        inputTokens: "12",
        outputTokens: -4,
        durationMs: null,
        receipt: { patchDeferred: "true" },
        usage: {
            stages: [
                ...[null, "text", 1, [], true],
                { stage: "unknown", calls: 90, inputTokens: 90 },
                { stage: "analysis", calls: "2", inputTokens: -5, outputTokens: true },
                { stage: "patch", calls: 1, inputTokens: 7, outputTokens: 4, status: "deferred" },
            ],
        },
    } as unknown as MemoryRun;
    write(store, contents(store).revision, {
        runs: [
            malformed,
            auxiliaryRun("bad-json"),
            {
                ...auxiliaryRun("bad-stages"),
                inputTokens: null,
                outputTokens: [],
                durationMs: -1,
                usage: { stages: { stage: "analysis", calls: 100 } },
            } as unknown as MemoryRun,
        ],
    });
    editFile(file, "UPDATE memory_runs SET data = 'invalid JSON' WHERE id = 'bad-json'");
    expect(store.memory.summarizeRuns("c", "k")).toEqual({
        totalRuns: 3,
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
        failedRuns: 0,
        deferredRuns: 1,
        detailedRuns: 1,
        byKind: {
            record: { runs: 2, inputTokens: 0, outputTokens: 0 },
            chapter: { runs: 1, inputTokens: 0, outputTokens: 0 },
        },
        byStage: {
            analysis: { calls: 0, inputTokens: 0, outputTokens: 0 },
            patch: { calls: 1, inputTokens: 7, outputTokens: 4 },
        },
    });
});

it("checks stored run bytes before aggregating and admits the exact budget boundary", () => {
    const { store, db } = fileStore();
    seed(store);
    write(store, contents(store).revision, { runs: [auxiliaryRun("bounded")] });
    const { bytes } = db.prepare("SELECT SUM(octet_length(data)) AS bytes FROM memory_runs").get() as { bytes: number };
    const all = vi.spyOn(StatementSync.prototype, "all");
    expect(store.memory.summarizeRuns("c", "k", bytes - 1)).toBe("unavailable");
    expect(all).not.toHaveBeenCalled();
    expect(store.memory.summarizeRuns("c", "k", bytes)).toMatchObject({ totalRuns: 1 });
    expect(all).toHaveBeenCalledTimes(1);
});

it("replaces legacy writer indexes once and excludes compact runs from writer queries after reopening", () => {
    const { store, db, file } = fileStore();
    seed(store);
    const writer = { ...records(["writer"]).runs[0], result: "failed" as const, patchInput: "Retry this writer" };
    write(store, contents(store).revision, { runs: [writer] });
    const writerIndexes = () =>
        db
            .prepare(
                "SELECT name, sql, rootpage FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_runs' AND name GLOB 'memory_runs_writer_*' ORDER BY name",
            )
            .all() as { name: string; sql: string; rootpage: number }[];
    const currentNames = writerIndexes().map(({ name }) => name);
    store.close();
    // Recreate the fixed-name partial indexes shipped before manual compact runs existed.
    const legacyWriter =
        "COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END, '') NOT IN ('flush','chapter','threadReview')";
    editFile(
        file,
        [
            ...currentNames.map((name) => `DROP INDEX "${name}";`),
            `CREATE INDEX memory_runs_writer_status ON memory_runs(chatSeq, seq) WHERE ${legacyWriter} AND result IN ('recorded','failed');`,
            `CREATE INDEX memory_runs_writer_retry ON memory_runs(chatSeq, seq) WHERE ${legacyWriter} AND result IN ('failed','skipped');`,
            `CREATE INDEX memory_runs_writer_unrecorded ON memory_runs(chatSeq, seq) WHERE ${legacyWriter} AND result != 'recorded';`,
        ].join("\n"),
    );
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    const revision = contents(reopened).revision;
    for (const result of ["recorded", "failed"] as const) {
        reopened.memory.appendRun(
            "c",
            "k",
            reopened.epoch(),
            auxiliaryRun(`compact-${result}`, {
                kind: "compact",
                result,
                inputTokens: 7,
                outputTokens: 3,
                usage: { stages: [{ stage: "compact", calls: 1, inputTokens: 7, outputTokens: 3, durationMs: 0 }] },
            }),
        );
    }
    expect(contents(reopened).revision).toBe(revision);
    expect(
        contents(reopened)
            .runs.filter(({ kind }) => kind === "compact")
            .map(({ id }) => id),
    ).toEqual(["compact-recorded", "compact-failed"]);
    expect(reopened.memory.summarizeRuns("c", "k")).toMatchObject({
        totalRuns: 3,
        byKind: {
            compact: { runs: 2, inputTokens: 14, outputTokens: 6 },
            record: { runs: 1, inputTokens: 10, outputTokens: 20 },
        },
        byStage: { compact: { calls: 2, inputTokens: 14, outputTokens: 6 } },
    });
    const indexes = writerIndexes();
    expect(indexes).toHaveLength(3);
    for (const oldName of ["memory_runs_writer_status", "memory_runs_writer_retry", "memory_runs_writer_unrecorded"]) {
        expect(indexes.some(({ name }) => name === oldName)).toBe(false);
    }
    for (const index of indexes) {
        const predicate = index.sql.split(/\bWHERE\b/i)[1];
        expect(db.prepare(`SELECT id FROM memory_runs INDEXED BY "${index.name}" WHERE ${predicate}`).all()).toEqual([
            { id: "writer" },
        ]);
    }
    reopened.memory.write("c", "k", { epoch: reopened.epoch(), baseRevision: revision, pruneRunPrompts: true }, {});
    expect(reopened.memory.readRecord("c", "k", "runs", "writer")?.data.patchInput).toBe("Retry this writer");
    expect(reopened.memory.readHealth([{ characterId: "c", chatId: "k" }])[0]).toMatchObject({
        paused: false,
        lastRunFailed: true,
    });
    reopened.close();
    const schemaVersion = db.prepare("PRAGMA schema_version").get();
    const twice = createResourceStore({ file, kinds });
    stores.push(twice);
    expect(writerIndexes()).toEqual(indexes);
    expect(db.prepare("PRAGMA schema_version").get()).toEqual(schemaVersion);
});

it("restores a legacy four-table memory snapshot lacking memory_facts tables and counts unsupportedFacts in health", async () => {
    const { store, dir } = fileStore();
    seed(store);
    const fact = (id: string) => ({ ...memoryFact(id), provenance: ["z"] });
    const rev1 = write(store, contents(store).revision, { ...records(["z"]), facts: [fact("supported")] });
    const snapshot = path.join(dir, "legacy-snapshot.sqlite");
    await store.backupTo(snapshot);
    editFile(snapshot, "DROP TABLE memory_facts; DROP TABLE memory_staged_facts;");

    const restoredEpoch = await installSnapshot(store, snapshot, kinds);
    expect(store.epoch()).toBe(restoredEpoch);
    expect(contents(store).facts).toEqual([]);
    expect(store.memory.readRecord("c", "k", "pages", "z")).not.toBeNull();
    expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])[0]).not.toHaveProperty("unsupportedFacts");

    const rev2 = write(store, contents(store).revision, {
        facts: [fact("supported"), { ...fact("orphan"), unsupported: true }],
    });
    expect(rev2).not.toBe(rev1);
    expect(store.memory.readHealth([{ characterId: "c", chatId: "k" }])[0]).toMatchObject({ unsupportedFacts: 1 });
    expect(store.memory.readRecord("c", "k", "facts", "orphan")?.data.unsupported).toBe(true);
});
