// @vitest-environment node
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import type { Chat, Message } from "../../../shared/database.ts";
import {
    memoryChapterMark,
    storedMemoryGreeting,
    type MemoryChapter,
    type MemoryEvent,
} from "../../../shared/structuredMemory.ts";
import { createCheckpointService } from "../data/checkpointService.ts";
import { greetingSourceHash, messageSourceHash, projectChatMemory, type MemoryChanges } from "../data/memoryStore.ts";
import {
    createResourceStore,
    ResourceConflictError,
    ResourceEpochError,
    type ResourceStore,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { chapterUnits } from "../prompt/memory/structured/chapters.ts";
import { readRecordSet, rebuildChanges, rebuildStore } from "../prompt/memory/structured/rebuild.ts";
import { reconcileEvents, reconcileMessageChanges } from "../prompt/memory/structured/reconcile.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import {
    auxiliaryRun,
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
    token,
    write,
} from "./memoryStoreHarness.ts";
import { installSnapshot, stageSnapshot } from "./stagedRestore.ts";

const { fileStore, readers, stores } = createMemoryStoreHarness();

/** Deletes `c/k` through the trash, beside a spare active chat that lets it go there. */
function deleteChat(store: ResourceStore) {
    store.applyChanges({ chats: [group(null, [{ op: "create", chat: {} as never }], "c", "spare")] });
    deleteChatThroughTrash(store, "c", "k");
}

function eventCiting(id: string, messageIds: string[]) {
    return {
        ...records([id]).events[0],
        sources: messageIds.map((messageId, index) => ({
            messageId,
            index,
            hash: messageSourceHash({ role: "user", data: messageId }),
        })),
    };
}

function sourceRows(db: DatabaseSync, table = "memory_event_sources") {
    return db.prepare(`SELECT chatSeq, messageId, eventId FROM ${table} ORDER BY chatSeq, messageId, eventId`).all();
}

function chapter(id: string, ...events: MemoryEvent[]): MemoryChapter {
    return {
        id,
        title: `Chapter ${id}`,
        synopsis: "The gate opens.",
        events: events.map(({ id, title, summary, storyTime }) => ({
            id,
            mark: memoryChapterMark(title, summary, storyTime.date),
        })),
    };
}

it("orders chapter events by their earliest current message and excludes retracted and unplaced events before grouping", () => {
    const { store } = fileStore();
    seed(store);
    const messages = Array.from({ length: 20 }, (_, i) => ({ chatId: `m${i}`, role: "user" as const, data: `m${i}` }));
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "append", anchor: { end: true }, messages }])],
    });
    const placed = messages.map(({ chatId }, i) => eventCiting(`e${i}`, i === 0 ? ["m19", chatId] : [chatId]));
    placed[2].status = "stale";
    write(store, contents(store).revision, {
        events: [
            { ...eventCiting("retracted", ["m0"]), status: "retracted" },
            eventCiting("unplaced", ["gone"]),
            ...placed.toReversed(),
        ],
    });
    expect(chapterUnits(store, { chaId: "c", chatId: "k" })?.map((unit) => unit.map(({ id }) => id))).toEqual([
        placed.slice(0, 10).map(({ id }) => id),
    ]);
});

it("adds chapters only for current, unretracted, unclaimed events in the current epoch", () => {
    const { store } = fileStore();
    seed(store);
    const [claimed, free, edited, retracted, missing] = records([
        "claimed",
        "free",
        "edited",
        "retracted",
        "missing",
    ]).events;
    claimed.storyTime.date = { month: 4, day: 3 };
    const revision = write(store, contents(store).revision, {
        events: [
            claimed,
            free,
            { ...edited, summary: "Changed since the chapter was written." },
            { ...retracted, status: "retracted" },
        ],
    });
    const chapters = store.memory.chapters;
    const epoch = store.epoch();
    const saved = chapter("saved", claimed);
    chapters.add("c", "k", epoch, saved);
    for (const invalid of [missing, retracted, edited, claimed]) {
        expect(
            () => chapters.add("c", "k", epoch, chapter("candidate", free, invalid)),
            `Chapter containing the ${invalid.id} event should be refused`,
        ).toThrow(ResourceValidationError);
    }
    expect(() => chapters.add("c", "k", "old-epoch", chapter("candidate", free))).toThrow(ResourceEpochError);
    expect(chapters.list("c", "k")).toEqual({ revision, chapters: [saved] });
    expect(contents(store).revision).toBe(revision);
});

it("copies chapters only in the current epoch and preserves both memory revisions", () => {
    const { store } = fileStore();
    seed(store);
    store.applyChanges({ chats: [group(null, [{ op: "create", chat }], "c", "branch")] });
    const events = records(["opening"]).events;
    const sourceRevision = write(store, contents(store).revision, { events });
    const targetRevision = write(store, contents(store, "c", "branch").revision, { events }, "c", "branch");
    const saved = chapter("arrival", ...events);
    const chapters = store.memory.chapters;
    chapters.add("c", "k", store.epoch(), saved);
    const copy = (epoch: string) =>
        store.memory.write("c", "branch", { epoch, baseRevision: targetRevision, copyChaptersFromChatId: "k" }, {});
    const before = store.writeCount();

    expect(() => copy("old-epoch")).toThrow(ResourceEpochError);
    expect(store.writeCount()).toBe(before);
    expect(chapters.list("c", "branch")).toEqual({ revision: targetRevision, chapters: [] });

    expect(copy(store.epoch())).toBe(targetRevision);
    expect(store.writeCount()).toBe(before + 1);
    expect(chapters.list("c", "branch")).toEqual({
        revision: targetRevision,
        chapters: [{ ...saved, id: expect.any(String) }],
    });
    expect(chapters.list("c", "k")).toEqual({ revision: sourceRevision, chapters: [saved] });
});

it("replaces an existing chapter atomically under a fresh id at the end of storage order", () => {
    const { store, file } = fileStore();
    seed(store);
    const events = records(["first", "second", "third"]).events;
    const revision = write(store, contents(store).revision, { events });
    const chapters = store.memory.chapters;
    const epoch = store.epoch();
    const old = chapter("z-old", events[0]);
    const kept = chapter("m-kept", events[1]);
    const fresh = chapter("a-new", events[0], events[2]);
    chapters.add("c", "k", epoch, old);
    chapters.add("c", "k", epoch, kept);
    expect(() => chapters.replace("c", "k", "old-epoch", old.id, fresh)).toThrow(ResourceEpochError);
    expect(() => chapters.remove("c", "k", "old-epoch", [old.id])).toThrow(ResourceEpochError);
    expect(() => chapters.replace("c", "k", epoch, old.id, { ...fresh, id: old.id })).toThrow(ResourceValidationError);
    expect(() => chapters.replace("c", "k", epoch, "missing", chapter("unused", events[2]))).toThrow(
        ResourceValidationError,
    );
    expect(() => chapters.replace("c", "k", epoch, old.id, chapter("overlap", events[1]))).toThrow(
        ResourceValidationError,
    );

    editFile(
        file,
        "CREATE TRIGGER refuse_chapter BEFORE INSERT ON memory_chapters BEGIN SELECT RAISE(ABORT, 'chapter insert failed'); END;",
    );
    expect(() => chapters.replace("c", "k", epoch, old.id, fresh)).toThrow("chapter insert failed");
    expect(chapters.list("c", "k")).toEqual({ revision, chapters: [old, kept] });
    editFile(file, "DROP TRIGGER refuse_chapter");
    chapters.replace("c", "k", epoch, old.id, fresh);
    expect(chapters.list("c", "k")).toEqual({ revision, chapters: [kept, fresh] });
});

it("cascades chapter deletion only to rows owned by the deleted chat", () => {
    const { store, db } = fileStore();
    const events = records(["opening"]).events;
    const saved = chapter("arrival", ...events);
    for (const characterId of ["c", "other"]) {
        seed(store, characterId);
        write(store, contents(store, characterId).revision, { events }, characterId);
        store.memory.chapters.add(characterId, "k", store.epoch(), saved);
    }
    deleteChat(store);
    expect(db.prepare("SELECT chatSeq, id FROM memory_chapters").all()).toEqual([
        { chatSeq: chatSeq(db, "other"), id: saved.id },
    ]);
});

it("restores events and chapters from a native snapshot", async () => {
    const { store, dir } = fileStore();
    seed(store);
    const events = records(["opening"]).events;
    write(store, contents(store).revision, { events });
    const saved = chapter("arrival", ...events);
    store.memory.chapters.add("c", "k", store.epoch(), saved);
    const snapshot = path.join(dir, "chapters.sqlite");
    await store.backupTo(snapshot);
    const backup = new DatabaseSync(snapshot, { readOnly: true });
    readers.push(backup);
    expect(backup.prepare("SELECT id FROM memory_chapters").all()).toEqual([{ id: saved.id }]);
    write(store, contents(store).revision, { remove: { events: ["opening"] } });
    await installSnapshot(store, snapshot, kinds);
    const restored = contents(store);
    expect(restored.events.map(({ id }) => id)).toEqual(["opening"]);
    expect(store.memory.chapters.list("c", "k")).toEqual({ revision: restored.revision, chapters: [saved] });
});

it("opens a database from before chapters and can summarize its existing events", () => {
    const { store, file } = fileStore();
    seed(store);
    const events = records(["opening"]).events;
    const revision = write(store, contents(store).revision, { events });
    store.close();
    editFile(file, "DROP TABLE memory_chapters");
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    const saved = chapter("arrival", ...events);
    reopened.memory.chapters.add("c", "k", reopened.epoch(), saved);
    expect(reopened.memory.chapters.list("c", "k")).toEqual({ revision, chapters: [saved] });
});

it("deletes a chat's chapters with the write that asks for it, and with no other write", () => {
    const { store } = fileStore();
    seed(store);
    const { events } = records(["a", "b"]);
    write(store, contents(store).revision, { events });
    const chapters = store.memory.chapters;
    chapters.add("c", "k", store.epoch(), chapter("saved", events[0]));
    write(store, contents(store).revision, { remove: { events: ["b"] } });
    expect(chapters.list("c", "k")).toMatchObject({ chapters: [{ id: "saved" }] });
    // A stale write that asks rolls back whole, chapters included.
    expect(() =>
        store.memory.write(
            "c",
            "k",
            { epoch: store.epoch(), baseRevision: "stale", dropChapters: true },
            {
                remove: { events: ["a"] },
            },
        ),
    ).toThrow(ResourceConflictError);
    expect(chapters.list("c", "k")).toMatchObject({ chapters: [{ id: "saved" }] });
    store.memory.write(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: contents(store).revision, dropChapters: true },
        { remove: { events: ["a"] } },
    );
    expect(chapters.list("c", "k")).toMatchObject({ chapters: [] });
});

it.each(["live", "staged"] as const)(
    "maintains %s event citations through insert, source updates and removal",
    (target) => {
        const { store, db } = fileStore();
        seed(store);
        seed(store, "other");
        if (target === "staged") {
            for (const characterId of ["c", "other"]) {
                store.memory.rebuild.begin(
                    characterId,
                    "k",
                    {
                        epoch: store.epoch(),
                        mode: "rebuild",
                        plan: [["m", "next"]],
                    },
                    {},
                );
            }
        }
        const memory = target === "live" ? store.memory : store.memory.rebuild.staged;
        const table = target === "live" ? "memory_event_sources" : "memory_staged_event_sources";
        const save = (changes: MemoryChanges, characterId = "c") =>
            memory.write(
                characterId,
                "k",
                {
                    epoch: store.epoch(),
                    baseRevision: memory.readContents(characterId, "k")!.revision,
                },
                changes,
            );
        const shared = eventCiting("shared", ["m", "next"]);
        save({ ...records(["shared", "overlap"]), events: [shared, eventCiting("overlap", ["m", "other"])] });
        save({ events: [eventCiting("shared", ["foreign"])] }, "other");
        const seq = chatSeq(db);
        const otherSeq = chatSeq(db, "other");
        expect(sourceRows(db, table)).toEqual([
            { chatSeq: seq, messageId: "m", eventId: "overlap" },
            { chatSeq: seq, messageId: "m", eventId: "shared" },
            { chatSeq: seq, messageId: "next", eventId: "shared" },
            { chatSeq: seq, messageId: "other", eventId: "overlap" },
            { chatSeq: otherSeq, messageId: "foreign", eventId: "shared" },
        ]);
        const all = memory.readContents("c", "k")!;
        expect(memory.readContents("c", "k", { citing: ["next"] })).toEqual({ ...all, events: [all.events[0]] });
        for (const citing of [["m"], ["next", "m", "next", "missing"]]) {
            expect(memory.readContents("c", "k", { citing })).toEqual(all);
        }
        for (const citing of [[], ["missing"], ["foreign"]]) {
            expect(memory.readContents("c", "k", { citing })).toEqual({ ...all, events: [] });
        }
        expect(memory.readContents("other", "k", { citing: ["m"] })!.events).toEqual([]);

        save({ events: [eventCiting("shared", ["next", "new"])] });
        expect(sourceRows(db, table)).toEqual([
            { chatSeq: seq, messageId: "m", eventId: "overlap" },
            { chatSeq: seq, messageId: "new", eventId: "shared" },
            { chatSeq: seq, messageId: "next", eventId: "shared" },
            { chatSeq: seq, messageId: "other", eventId: "overlap" },
            { chatSeq: otherSeq, messageId: "foreign", eventId: "shared" },
        ]);
        expect(memory.readContents("c", "k", { citing: ["m"] })!.events.map(({ id }) => id)).toEqual(["overlap"]);
        expect(memory.readContents("c", "k", { citing: ["next", "new"] })!.events.map(({ id }) => id)).toEqual([
            "shared",
        ]);
        save({ remove: { events: ["shared"] } });
        expect(sourceRows(db, table)).toEqual([
            { chatSeq: seq, messageId: "m", eventId: "overlap" },
            { chatSeq: seq, messageId: "other", eventId: "overlap" },
            { chatSeq: otherSeq, messageId: "foreign", eventId: "shared" },
        ]);
        expect(memory.readContents("c", "k", { citing: ["next", "new"] })!.events).toEqual([]);
        expect(memory.readContents("c", "k", { citing: ["other"] })!.events.map(({ id }) => id)).toEqual(["overlap"]);
    },
);

it("replaces event citations when loading a checkpoint", () => {
    const { store, db } = fileStore();
    seed(store);
    const saved = eventCiting("saved", ["m"]);
    write(store, contents(store).revision, { events: [saved] });
    const checkpoint = store.checkpoints.save("c", "k", "Saved citations", "manual")!;
    write(store, contents(store).revision, {
        events: [eventCiting("saved", ["changed"]), eventCiting("later", ["later-message"])],
    });
    const loaded = createCheckpointService({ store, busy: () => false, memoryTasks: null }).load({
        epoch: store.epoch(),
        body: { characterId: "c", chatId: "k", id: checkpoint.id, chatBaseRevision: store.chatRevision("c", "k") },
    });
    expect(loaded.status).toBe(200);
    expect(sourceRows(db)).toEqual([{ chatSeq: chatSeq(db), messageId: "m", eventId: "saved" }]);
    expect(store.memory.readContents("c", "k", { citing: ["m"] })!.events.map(({ id }) => id)).toEqual(["saved"]);
    expect(store.memory.readContents("c", "k", { citing: ["changed", "later-message"] })!.events).toEqual([]);
    expect(store.memory.readRecord("c", "k", "events", "saved")!.data).toEqual({ ...saved, createdRevision: 1 });
});

it("derives event citations while staging and installing a backup snapshot", async () => {
    const { store, db, dir } = fileStore();
    seed(store);
    const saved = eventCiting("saved", ["m", "next"]);
    write(store, contents(store).revision, { events: [saved] });
    const snapshot = path.join(dir, "citations.sqlite");
    await store.backupTo(snapshot);
    write(store, contents(store).revision, {
        events: [eventCiting("saved", ["changed"]), eventCiting("later", ["later-message"])],
    });
    const prepared = await stageSnapshot(snapshot, kinds);
    const stagedDb = new DatabaseSync(prepared.file, { readOnly: true });
    try {
        expect(sourceRows(stagedDb)).toEqual([
            { chatSeq: chatSeq(stagedDb), messageId: "m", eventId: "saved" },
            { chatSeq: chatSeq(stagedDb), messageId: "next", eventId: "saved" },
        ]);
    } finally {
        stagedDb.close();
    }
    store.replaceAll(prepared.file, prepared.report);
    expect(sourceRows(db)).toEqual([
        { chatSeq: chatSeq(db), messageId: "m", eventId: "saved" },
        { chatSeq: chatSeq(db), messageId: "next", eventId: "saved" },
    ]);
    expect(store.memory.readContents("c", "k", { citing: ["m", "next"] })!.events.map(({ id }) => id)).toEqual([
        "saved",
    ]);
    expect(store.memory.readContents("c", "k", { citing: ["changed", "later-message"] })!.events).toEqual([]);
    expect(store.memory.readRecord("c", "k", "events", "saved")!.data).toEqual({ ...saved, createdRevision: 1 });
});

it("lists pending patch marks from stored event JSON in live, citing and staged contents", () => {
    const { store } = fileStore();
    seed(store);
    const pendingPatch = { targets: [{ pageId: "harbor", reason: "Arrival" }, { pageId: "scene" }] };
    const events: MemoryEvent[] = [
        { ...eventCiting("pending", ["m"]), pendingPatch },
        eventCiting("plain", ["m"]),
        { ...eventCiting("retracted", ["m"]), status: "retracted", pendingPatch },
        { ...eventCiting("stale", ["m"]), status: "stale", pendingPatch },
    ];
    write(store, contents(store).revision, { events });
    store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
    const staged = store.memory.rebuild.staged;
    staged.write("c", "k", { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision }, { events });
    const expected = [
        { id: "pending", pendingPatch: true },
        { id: "plain" },
        { id: "retracted", pendingPatch: true },
        { id: "stale", pendingPatch: true },
    ];
    for (const memory of [store.memory, staged]) {
        for (const options of [undefined, { citing: ["m"] }]) {
            const rows = memory.readContents("c", "k", options)!.events;
            expect(rows.map(({ title, status, bytes, ...row }) => row)).toStrictEqual(expected);
        }
    }
    for (const memory of [store.memory, staged]) {
        expect(memory.readRecord("c", "k", "events", "pending")!.data.pendingPatch).toStrictEqual(pendingPatch);
    }
});

it("counts only live active events with pending patches and omits a zero count", () => {
    const { store } = fileStore();
    seed(store);
    const refs = [{ characterId: "c", chatId: "k" }];
    expect(store.memory.readHealth(refs)[0]).not.toHaveProperty("pendingPatches");
    const pendingPatch = { targets: [{ pageId: "harbor" }, { pageId: "scene" }] };
    const events: MemoryEvent[] = [
        { ...eventCiting("active", ["missing-message"]), pendingPatch },
        { ...eventCiting("another", ["m"]), pendingPatch },
        { ...eventCiting("retracted", ["m"]), status: "retracted", pendingPatch },
        { ...eventCiting("stale", ["m"]), status: "stale", pendingPatch },
        eventCiting("plain", ["m"]),
    ];
    write(store, contents(store).revision, { events });
    store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision },
        {
            events: [{ ...eventCiting("staged-only", ["m"]), pendingPatch }],
        },
    );
    expect(store.memory.readHealth(refs)[0]).toMatchObject({ pendingPatches: 2 });
    write(store, contents(store).revision, { remove: { events: ["active", "another"] } });
    expect(store.memory.readHealth(refs)[0]).not.toHaveProperty("pendingPatches");
});

it("lists events whose stored text SQLite cannot parse without a pending patch mark", () => {
    const { store, db, file } = fileStore();
    seed(store);
    const event = {
        ...eventCiting("deep", ["m"]),
        pendingPatch: { targets: [{ pageId: "harbor" }] },
    };
    write(store, contents(store).revision, { events: [event] });
    store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "rebuild", plan: [["m"]] }, {});
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision },
        { events: [event] },
    );
    const legacy: unknown = JSON.parse("[".repeat(1001) + "0" + "]".repeat(1001));
    const stored = JSON.stringify({ ...event, createdRevision: 1, legacy });
    const raw = new DatabaseSync(file);
    try {
        for (const table of ["memory_events", "memory_staged_events"]) {
            raw.prepare(`UPDATE ${table} SET data = ?`).run(stored);
        }
    } finally {
        raw.close();
    }
    expect(db.prepare("SELECT json_valid(data) AS valid FROM memory_events").get()).toEqual({ valid: 0 });
    for (const memory of [store.memory, staged]) {
        const rows = memory.readContents("c", "k")!.events;
        expect(rows.map(({ id }) => id)).toEqual(["deep"]);
        expect(rows[0]).not.toHaveProperty("pendingPatch");
    }
});

it.each([false, true])("reads only chapter members for a rebuild remap (has chapter %s)", (claimed) => {
    const { store } = fileStore();
    seed(store);
    const epoch = store.epoch();
    const events = ["one", "two", "three"].map((id) => eventCiting(id, [id]));
    const baseRevision = write(store, contents(store).revision, { events });
    if (claimed) store.memory.chapters.add("c", "k", epoch, chapter("saved", events[1]));
    store.memory.rebuild.begin("c", "k", { epoch, mode: "rebuild", plan: [["m"]] }, {});
    const get = vi.spyOn(StatementSync.prototype, "get");
    store.memory.rebuild.swap(
        "c",
        "k",
        { epoch, baseRevision },
        {
            events: events.map(({ id }) => eventCiting(`new-${id}`, [id])),
            remove: { events: events.map(({ id }) => id) },
        },
    );
    expect(
        get.mock.contexts.filter(
            (stmt) => stmt instanceof StatementSync && /SELECT data FROM memory_events/.test(stmt.sourceSQL),
        ),
    ).toHaveLength(claimed ? 1 : 0);
    expect(store.memory.chapters.list("c", "k")).toMatchObject({
        chapters: claimed ? [{ events: [{ id: "new-two" }] }] : [],
    });
});

it("moves rebuilt event citations into live memory and clears staged citations on swap", () => {
    const { store, db } = fileStore();
    seed(store);
    write(store, contents(store).revision, {
        events: [eventCiting("shared", ["m"]), eventCiting("removed", ["old-message"])],
    });
    store.memory.rebuild.begin(
        "c",
        "k",
        {
            epoch: store.epoch(),
            mode: "rebuild",
            plan: [["next", "new-message"]],
        },
        {},
    );
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        {
            epoch: store.epoch(),
            baseRevision: staged.readContents("c", "k")!.revision,
            advance: true,
        },
        { events: [eventCiting("shared", ["next"]), eventCiting("new", ["new-message"])] },
    );
    expect(staged.readContents("c", "k", { citing: ["next", "new-message"] })!.events.map(({ id }) => id)).toEqual([
        "shared",
        "new",
    ]);
    expect(store.memory.readContents("c", "k", { citing: ["next", "new-message"] })!.events).toEqual([]);
    store.memory.rebuild.swap(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: contents(store).revision },
        {
            events: readRecordSet(staged, "c", "k")!.events,
            remove: { events: ["removed"] },
        },
    );
    expect(sourceRows(db)).toEqual([
        { chatSeq: chatSeq(db), messageId: "new-message", eventId: "new" },
        { chatSeq: chatSeq(db), messageId: "next", eventId: "shared" },
    ]);
    expect(sourceRows(db, "memory_staged_event_sources")).toEqual([]);
    expect(
        store.memory.readContents("c", "k", { citing: ["next", "new-message"] })!.events.map(({ id }) => id),
    ).toEqual(["shared", "new"]);
    expect(store.memory.readContents("c", "k", { citing: ["m", "old-message"] })!.events).toEqual([]);
    expect(store.memory.rebuild.status("c", "k")).toBeNull();
});

it("deletes live and staged citations only for the deleted chat incarnation", () => {
    const { store, db } = fileStore();
    for (const characterId of ["c", "other"]) {
        seed(store, characterId);
        write(store, contents(store, characterId).revision, { events: [eventCiting("shared", ["m"])] }, characterId);
        store.memory.rebuild.begin(
            characterId,
            "k",
            {
                epoch: store.epoch(),
                mode: "rebuild",
                plan: [["next"]],
            },
            {},
        );
        const staged = store.memory.rebuild.staged;
        staged.write(
            characterId,
            "k",
            {
                epoch: store.epoch(),
                baseRevision: staged.readContents(characterId, "k")!.revision,
            },
            { events: [eventCiting("shared", ["next"])] },
        );
    }
    const oldSeq = chatSeq(db);
    const otherSeq = chatSeq(db, "other");
    deleteChat(store);
    expect(sourceRows(db)).toEqual([{ chatSeq: otherSeq, messageId: "m", eventId: "shared" }]);
    expect(sourceRows(db, "memory_staged_event_sources")).toEqual([
        { chatSeq: otherSeq, messageId: "next", eventId: "shared" },
    ]);
    store.applyChanges({ chats: [group(null, [{ op: "create", chat }])] });
    expect(chatSeq(db)).not.toBe(oldSeq);
    write(store, contents(store).revision, { events: [eventCiting("shared", ["fresh"])] });
    expect(store.memory.readContents("c", "k", { citing: ["m", "next"] })!.events).toEqual([]);
    expect(store.memory.readContents("c", "k", { citing: ["fresh"] })!.events.map(({ id }) => id)).toEqual(["shared"]);
    expect(store.memory.readContents("other", "k", { citing: ["m"] })!.events.map(({ id }) => id)).toEqual(["shared"]);
    expect(
        store.memory.rebuild.staged.readContents("other", "k", { citing: ["next"] })!.events.map(({ id }) => id),
    ).toEqual(["shared"]);
});

it("backfills live and staged event citations when opening a file without the relation tables", () => {
    const { store, db, file } = fileStore();
    seed(store);
    write(store, contents(store).revision, {
        events: [eventCiting("shared", ["m", "next"]), eventCiting("unrelated", ["other"])],
    });
    store.memory.rebuild.begin(
        "c",
        "k",
        {
            epoch: store.epoch(),
            mode: "rebuild",
            plan: [["m", "next"]],
        },
        {},
    );
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        {
            epoch: store.epoch(),
            baseRevision: staged.readContents("c", "k")!.revision,
        },
        { events: [eventCiting("shared", ["m", "next"]), eventCiting("staged-only", ["staged-message"])] },
    );
    const before = memoryRows(db);
    const stagedBefore = readRecordSet(staged, "c", "k");
    const epoch = store.epoch();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    editFile(
        file,
        ["memory_event_sources", "memory_staged_event_sources"]
            .map(
                (table) =>
                    `DROP TABLE ${table};\n` +
                    ["insert", "update", "delete"].map((kind) => `DROP TRIGGER IF EXISTS ${table}_${kind};`).join("\n"),
            )
            .join("\n"),
    );
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    const seq = chatSeq(db);
    expect(sourceRows(db)).toEqual([
        { chatSeq: seq, messageId: "m", eventId: "shared" },
        { chatSeq: seq, messageId: "next", eventId: "shared" },
        { chatSeq: seq, messageId: "other", eventId: "unrelated" },
    ]);
    expect(sourceRows(db, "memory_staged_event_sources")).toEqual([
        { chatSeq: seq, messageId: "m", eventId: "shared" },
        { chatSeq: seq, messageId: "next", eventId: "shared" },
        { chatSeq: seq, messageId: "staged-message", eventId: "staged-only" },
    ]);
    for (const memory of [reopened.memory, reopened.memory.rebuild.staged]) {
        expect(memory.readContents("c", "k", { citing: ["m", "next"] })!.events.map(({ id }) => id)).toEqual([
            "shared",
        ]);
    }
    expect(reopened.epoch()).toBe(epoch);
    expect(memoryRows(db)).toEqual(before);
    expect(readRecordSet(reopened.memory.rebuild.staged, "c", "k")).toEqual(stagedBefore);
});

it("hashes role, stripped data and speaker with SHA-256 under version 3, keeps stored versions 1 and 2, and preserves field boundaries", () => {
    const message: Message = {
        role: "user",
        data: "The gate opens.",
        generationInfo: { model: "first", outputTokens: 1 },
    };
    const sha = (fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields), "utf8").digest("hex");
    const hash = messageSourceHash(message);
    expect(hash).toBe(`v3:${sha([message.role, message.data, null])}`);
    const v1 = sha([message.role, message.data]);
    expect(messageSourceHash(message, v1)).toBe(v1);
    const v2 = `v2:${sha([message.role, message.data, null])}`;
    expect(messageSourceHash(message, v2)).toBe(v2);
    expect(messageSourceHash({ ...message, generationInfo: { model: "second", outputTokens: 99 } } as Message)).toBe(
        hash,
    );
    expect(messageSourceHash({ ...message, role: "char" })).not.toBe(hash);
    expect(messageSourceHash({ ...message, data: "The gate closes." })).not.toBe(hash);
    // The two raw concatenations are identical; the helper must retain the field boundary.
    const left = { role: "user", data: "text" } as const;
    const right = { role: "use", data: "rtext" } as unknown as Pick<Message, "role" | "data">;
    expect(left.role + left.data).toBe(right.role + right.data);
    expect(messageSourceHash(left)).not.toBe(messageSourceHash(right));
});

it("keeps stored version 1 sources and their accepted source state active during reconciliation", () => {
    const { store } = fileStore();
    seed(store);
    const legacyHash = (data: string) =>
        createHash("sha256")
            .update(JSON.stringify([chat.message[0].role, data]), "utf8")
            .digest("hex");
    const currentHash = legacyHash(chat.message[0].data);
    const [unchanged, kept] = records(["unchanged", "kept"]).events;
    unchanged.sources = [{ messageId: "m", index: 0, hash: currentHash }];
    kept.sources = [{ messageId: "m", index: 0, hash: legacyHash("The gate was shut.") }];
    // A version 1 keep stores the current role/data hash even though its source cites older text.
    kept.keptState = JSON.stringify([["m", currentHash, 0]]);
    write(store, contents(store).revision, { events: [unchanged, kept] });
    const saved = ["unchanged", "kept"].map((id) => store.memory.readRecord("c", "k", "events", id)!.data);
    const messages = (store.readChatSource("c", "k").data as Chat).message;

    expect(reconcileEvents(saved, messages)).toEqual(saved);
    expect(projectChatMemory(saved, messages).summaries).toEqual(
        saved.map(({ summary }) => ({ text: summary, chatMemos: ["m"], isImportant: false })),
    );
});

it("makes a version 2 event stale when only its source speaker changes", () => {
    const { store } = fileStore();
    seed(store);
    const original: Message = { ...chat.message[0], role: "char", saying: "member-a" };
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "setMessage", message: original }])],
    });
    write(store, contents(store).revision, {
        events: [
            {
                ...records(["cited"]).events[0],
                sources: [{ messageId: "m", index: 0, hash: messageSourceHash(original) }],
            },
        ],
    });
    const saved = store.memory.readRecord("c", "k", "events", "cited")!.data;
    expect(reconcileEvents([saved], [original])).toEqual([saved]);
    store.applyChanges({
        chats: [group(store.chatRevision("c", "k"), [{ op: "patchMessage", id: "m", set: { saying: "member-b" } }])],
    });
    const messages = (store.readChatSource("c", "k").data as Chat).message;

    expect(messages).toEqual([{ ...original, saying: "member-b" }]);
    expect(reconcileEvents([saved], messages)).toEqual([{ ...saved, status: "stale", staleReason: "changed" }]);
    expect(projectChatMemory([saved], messages).summaries).toEqual([]);
});

it("hashes absent and empty speakers alike and excludes generation metadata and receipts in every version", () => {
    const message = chat.message[0];
    const legacy = createHash("sha256")
        .update(JSON.stringify([message.role, message.data]), "utf8")
        .digest("hex");
    const receipted: Message = {
        ...message,
        generationInfo: {
            model: "new-model",
            outputTokens: 99,
            memory: { state: "recorded", runId: "run", pages: [], refused: [], unverified: [], warnings: [] },
        },
    };
    for (const like of [undefined, legacy, `v2:${legacy}`]) {
        const hash = messageSourceHash(message, like);
        expect(messageSourceHash({ ...message, saying: "" }, like)).toBe(hash);
        expect(messageSourceHash(receipted, like)).toBe(hash);
    }
});

it("keeps a version 3 hash when display markup is inserted, while stored versions 1 and 2 still read it as a change", () => {
    const message: Message = { role: "char", data: "He opened the door.\n\nThe hall was dark.", saying: "member-a" };
    const block =
        '<div class="am-illustration-projection" data-am-slot-index="12"><span class="am-image">' +
        '<img class="am-image__media" src="{{raw::한민재.__am__.chat.e6470a96}}" width="832" alt=""></span></div>';
    const marked = { ...message, data: `He opened the door.\n\n${block}\n\nThe hall was dark.` };
    const v3 = messageSourceHash(message);
    expect(messageSourceHash(marked)).toBe(v3);
    expect(messageSourceHash({ ...marked, data: marked.data.replace("dark", "lit") })).not.toBe(v3);
    for (const like of [messageSourceHash(message, "legacy"), messageSourceHash(message, "v2:")]) {
        expect(messageSourceHash(message, like)).toBe(like);
        expect(messageSourceHash(marked, like)).not.toBe(like);
    }
    const event = { status: "active", sources: [{ messageId: "m", index: 0, hash: v3 }] } as const;
    const [placed] = reconcileEvents([event as unknown as MemoryEvent], [{ ...marked, chatId: "m" }]);
    expect(placed.status).toBe("active");
});

it("delivers message changes only after commit, isolates failed reactions, and leaves a job's unasked deletion missing", () => {
    const guard = createGenerationLock();
    const { store, db } = fileStore(guard);
    seed(store);
    const original = {
        ...records(["cited"]).events[0],
        sources: [{ messageId: "m", index: 0, hash: messageSourceHash(chat.message[0]) }],
    };
    write(store, contents(store).revision, { events: [original] });
    const saved = store.memory.readRecord("c", "k", "events", "cited")!.data;
    const notices: unknown[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    store.onMessagesChanged(() => {
        throw new Error("Memory reaction failed");
    });
    store.onMessagesChanged((notice) => {
        // A separate connection sees the committed message when the notice arrives.
        expect((db.prepare("SELECT data FROM messages WHERE id = 'm'").get() as { data: string }).data).toContain(
            "Edited",
        );
        notices.push(notice);
        reconcileMessageChanges(store, notice);
    });
    const edit = { chats: [group(store.chatRevision("c", "k"), [{ op: "setText", id: "m", text: "Edited" }])] };
    expect(() =>
        store.applyChanges(edit, {
            inTransaction: {
                after: () => {
                    throw new Error("Rollback");
                },
            },
        }),
    ).toThrow("Rollback");
    expect(notices).toEqual([]);
    expect(store.memory.readRecord("c", "k", "events", "cited")!.data).toEqual(saved);
    expect(() => store.applyChanges(edit)).not.toThrow();
    expect(notices).toEqual([{ epoch: store.epoch(), characterId: "c", id: "k", rewritten: ["m"], retracted: [] }]);
    expect(error).toHaveBeenCalled();
    expect(store.memory.readRecord("c", "k", "events", "cited")!.data).toEqual({ ...saved, rerecord: true });
    guard.addToken("job");
    const before = contents(store);
    store.applyChanges(
        { chats: [group(store.chatRevision("c", "k"), [{ op: "remove", ids: ["m"] }])] },
        { jobToken: "job" },
    );
    expect((store.readChatSource("c", "k").data as Chat).message).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(contents(store)).toEqual(before);
    expect(reconcileEvents([store.memory.readRecord("c", "k", "events", "cited")!.data], [])[0]).toMatchObject({
        status: "stale",
        staleReason: "missing",
    });
});

it("round-trips raw run greeting citations and lets readers ignore malformed ones", () => {
    const { store, file } = fileStore();
    seed(store);
    const valid = { fmIndex: 1, hash: "v3:stored-greeting" };
    const malformed = { fmIndex: "1", hash: "v3:stored-greeting" };
    const runs = records(["legacy", "valid", "malformed"]).runs;
    runs[1].greeting = valid;
    Object.assign(runs[2], { greeting: malformed });
    write(store, contents(store).revision, { runs });
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    for (const run of runs) {
        const saved = reopened.memory.readRecord("c", "k", "runs", run.id)!.data;
        expect(saved).toEqual(run);
        expect(storedMemoryGreeting(saved.greeting)).toEqual(run.id === "valid" ? valid : null);
    }
});

it("projects a greeting event before earlier message sources with a leading null memo", () => {
    const messages: Message[] = [
        { chatId: "early", role: "char", data: "Earlier reply" },
        { chatId: "late", role: "char", data: "Later reply" },
    ];
    const events = messages.map((message, index) => ({
        ...records([message.chatId!]).events[0],
        id: message.chatId!,
        summary: message.data,
        sources: [{ messageId: message.chatId!, index, hash: messageSourceHash(message) }],
        ...(index === 1 ? { greeting: { fmIndex: -1, hash: "recorded greeting" } } : {}),
    }));
    expect(projectChatMemory(events, messages).summaries).toEqual([
        { text: "Later reply", chatMemos: [null, "late"], isImportant: false },
        { text: "Earlier reply", chatMemos: ["early"], isImportant: false },
    ]);
});

const stagedTables = ["memory_rebuilds", ...recordKinds.map((kind) => `memory_staged_${kind}`)];
function beginRebuild(store: ResourceStore) {
    store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "rebuild", plan: [["m"], ["next"]] }, {});
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision, advance: true },
        records(["staged"]),
    );
}

it("keeps the chapter and its events when the rebuild swap rolls back", () => {
    const { store, file } = fileStore();
    seed(store);
    const events = records(["opening"]).events;
    const revision = write(store, contents(store).revision, { events });
    const saved = chapter("arrival", ...events);
    const epoch = store.epoch();
    store.memory.chapters.add("c", "k", epoch, saved);
    beginRebuild(store);
    store.memory.rebuild.advance("c", "k", epoch);
    editFile(
        file,
        "CREATE TRIGGER refuse_swap BEFORE DELETE ON memory_rebuilds BEGIN SELECT RAISE(ABORT, 'swap refused'); END;",
    );

    expect(() =>
        store.memory.rebuild.swap("c", "k", { epoch, baseRevision: revision }, { remove: { events: ["opening"] } }),
    ).toThrow("swap refused");
    expect(store.memory.chapters.list("c", "k")).toEqual({ revision, chapters: [saved] });
    expect(contents(store).events.map(({ id }) => id)).toEqual(["opening"]);
});

it("persists greeting-bearing rebuild entries and reads legacy id arrays unchanged after reopen", () => {
    const greeting = { fmIndex: 1, hash: greetingSourceHash("Welcome") };
    for (const plan of [
        [{ ids: [], greeting }, ["m"], ["next"]],
        [{ ids: ["m"], greeting }, ["next"]],
        [["m"], ["next"]],
    ]) {
        const { store, file } = fileStore();
        seed(store);
        store.memory.rebuild.begin("c", "k", { epoch: store.epoch(), mode: "backfill", plan }, {});
        store.close();
        stores.splice(stores.indexOf(store), 1);
        const reopened = createResourceStore({ file, kinds });
        stores.push(reopened);
        expect(reopened.memory.rebuild.plan("c", "k")).toEqual(plan);
    }
});

it("backfills a stable run identity for a legacy rebuild without losing staged progress", () => {
    const { store, db, file } = fileStore();
    seed(store);
    beginRebuild(store);
    const staged = store.memory.rebuild.staged.readContents("c", "k");
    store.close();
    stores.splice(stores.indexOf(store), 1);

    // Recreate a pre-identity database while keeping the active run and its staged records.
    const columns = db.prepare("PRAGMA table_info(memory_rebuilds)").all();
    if (columns.some(({ name }) => name === "runId")) {
        editFile(file, "ALTER TABLE memory_rebuilds DROP COLUMN runId");
    }
    const migrated = createResourceStore({ file, kinds });
    stores.push(migrated);
    const status = migrated.memory.rebuild.status("c", "k");
    expect(status).toMatchObject({ runId: expect.stringMatching(/\S/), done: 1, total: 2, resumable: true });
    expect(migrated.memory.rebuild.staged.readContents("c", "k")).toEqual(staged);
    migrated.close();
    stores.pop();

    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    expect(reopened.memory.rebuild.status("c", "k")).toEqual(status);
    expect(reopened.memory.rebuild.staged.readContents("c", "k")).toEqual(staged);
});

it("persists staged progress across reopen and swaps all live records once, rolling back a failed swap", () => {
    const { store, db, file, events } = fileStore();
    seed(store);
    const revision = write(store, contents(store).revision, { ...records(["live"]), adoptionDeclined: true });
    const live = memoryRows(db);
    const chatBefore = store.readChatSource("c", "k");
    events.length = 0;
    beginRebuild(store);
    store.memory.rebuild.noteStop("c", "k", { epoch: store.epoch(), reason: "cancelled", error: "Stopped by person" });
    const stagedBefore = store.memory.rebuild.staged.readContents("c", "k");
    expect(memoryRows(db)).toEqual(live);
    expect(events).toEqual([]);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    expect(reopened.memory.rebuild.status("c", "k")).toEqual({
        runId: expect.any(String),
        mode: "rebuild",
        done: 1,
        total: 2,
        resumable: true,
        reason: "cancelled",
        error: "Stopped by person",
    });
    expect(reopened.memory.rebuild.plan("c", "k")).toEqual([["m"], ["next"]]);
    expect(reopened.memory.rebuild.staged.readContents("c", "k")).toEqual(stagedBefore);
    const { runs: _runs, ...replacement } = records(["staged"]);
    const changes = { ...replacement, remove: { pages: ["live"], events: ["live"], threads: ["live"] } };
    editFile(
        file,
        "CREATE TRIGGER refuse_swap BEFORE INSERT ON memory_threads BEGIN SELECT RAISE(ABORT, 'swap blocked'); END;",
    );
    expect(() =>
        reopened.memory.rebuild.swap("c", "k", { epoch: reopened.epoch(), baseRevision: revision }, changes),
    ).toThrow("swap blocked");
    expect(memoryRows(db)).toEqual(live);
    expect(reopened.memory.rebuild.staged.readContents("c", "k")).toEqual(stagedBefore);
    editFile(file, "DROP TRIGGER refuse_swap;");
    const swapped = reopened.memory.rebuild.swap(
        "c",
        "k",
        { epoch: reopened.epoch(), baseRevision: revision },
        changes,
    );
    expect(swapped).toBe(token(reopened, db, 2));
    expect(contents(reopened).adoptionDeclined).toBe(true);
    for (const kind of ["pages", "events", "threads"] as const)
        expect(contents(reopened)[kind].map(({ id }) => id)).toEqual(["staged"]);
    expect(contents(reopened).runs.map(({ id }) => id)).toEqual(["live", "staged"]);
    expect(reopened.memory.readRecord("c", "k", "events", "staged")?.data.createdRevision).toBe(2);
    expect(reopened.readChatSource("c", "k")).toEqual(chatBefore);
    expect(reopened.memory.rebuild.status("c", "k")).toBeNull();
    for (const table of stagedTables) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    expect(() =>
        reopened.memory.rebuild.swap("c", "k", { epoch: reopened.epoch(), baseRevision: swapped }, changes),
    ).toThrow(ResourceConflictError);
    expect(contents(reopened).revision).toBe(swapped);
});

it("keeps a replaced run nonresumable after reopen and removes staging on abandon or chat deletion", () => {
    const { store, file, db } = fileStore();
    seed(store);
    write(store, contents(store).revision, records(["live"]));
    beginRebuild(store);
    store.applyChanges({ chats: [group(store.chatRevision("c", "k"), [{ op: "replace", chat }])] });
    const live = memoryRows(db);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const reopened = createResourceStore({ file, kinds });
    stores.push(reopened);
    expect(reopened.memory.rebuild.status("c", "k")).toMatchObject({ resumable: false, done: 1, total: 2 });
    expect(reopened.memory.rebuild.abandon("c", "k", reopened.epoch())).toBe(true);
    expect(memoryRows(db)).toEqual(live);
    for (const table of stagedTables) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    beginRebuild(reopened);
    deleteChat(reopened);
    expect(reopened.memory.rebuild.status("c", "k")).toBeNull();
    for (const table of stagedTables) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
});

it("restores only live memory from mid-run snapshots and snapshots predating the staging tables", async () => {
    const { store, dir, db } = fileStore();
    seed(store);
    write(store, contents(store).revision, records(["live"]));
    beginRebuild(store);
    const saved = contents(store);
    const snapshot = path.join(dir, "mid-run.sqlite");
    await store.backupTo(snapshot);
    for (const legacy of [false, true]) {
        if (legacy) editFile(snapshot, stagedTables.map((table) => `DROP TABLE ${table};`).join("\n"));
        await installSnapshot(store, snapshot, kinds);
        expect(contents(store)).toEqual({ ...saved, revision: token(store, db, 1) });
        expect(store.memory.readRecord("c", "k", "events", "live")?.data.summary).toBe("문이 열린다 😀");
        expect(store.memory.rebuild.status("c", "k")).toBeNull();
        for (const table of stagedTables) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
});

it("retains trash through checkpoint capture, snapshot restoration and a rebuild swap", async () => {
    const { store, dir } = fileStore();
    seed(store);
    const trash = { ...records(["trash"]).pages[0], trashedAt: 123 };
    write(store, contents(store).revision, { pages: [trash] });
    expect(contents(store)).toMatchObject({ pages: [], trash: [{ id: "trash" }] });
    const checkpoint = store.checkpoints.save("c", "k", "Trash retained", "manual")!;
    const captured = store.checkpoints.readMemory("c", "k", checkpoint.id)!;
    expect(captured.captured).toBe(true);
    if (!captured.captured) throw new Error("Checkpoint did not capture memory");
    expect(captured.texts.pages.map((text) => JSON.parse(text))).toEqual([trash]);
    const snapshot = path.join(dir, "trash.sqlite");
    await store.backupTo(snapshot);
    write(store, contents(store).revision, { remove: { pages: ["trash"] } });
    await installSnapshot(store, snapshot, kinds);
    expect(store.memory.readRecord("c", "k", "pages", "trash")?.data).toEqual(trash);
    expect(contents(store)).toMatchObject({ pages: [], trash: [{ id: "trash" }] });
    const live = readRecordSet(store.memory, "c", "k")!;
    expect(live.pages).toEqual([]);
    const changes = rebuildChanges("rebuild", live, {
        pages: [],
        events: [{ ...records(["new"]).events[0], createdRevision: 1 }],
        threads: [],
    })!;
    write(store, contents(store).revision, changes);
    expect(store.memory.readRecord("c", "k", "pages", "trash")?.data).toEqual(trash);
    expect(contents(store)).toMatchObject({ pages: [], trash: [{ id: "trash" }] });
});

it("advances rebuild windows only for recorded writer runs", () => {
    const { store } = fileStore();
    seed(store);
    const liveRevision = contents(store).revision;
    const epoch = store.epoch();
    store.memory.rebuild.begin("c", "k", { epoch, mode: "rebuild", plan: [["m"], ["next"]] }, {});
    const staged = rebuildStore(store).memory;
    for (const kind of ["flush", "chapter", "threadReview"] as const) {
        staged.write(
            "c",
            "k",
            { epoch, baseRevision: staged.readContents("c", "k")!.revision },
            {
                runs: [auxiliaryRun(kind, { kind })],
            },
        );
        expect(store.memory.rebuild.status("c", "k")?.done).toBe(0);
        expect(staged.readContents("c", "k")!.runs.at(-1)?.kind).toBe(kind);
    }
    for (const kind of [undefined, "record"] as const) {
        staged.write(
            "c",
            "k",
            { epoch, baseRevision: staged.readContents("c", "k")!.revision },
            {
                runs: [{ ...records([`writer-${kind}`]).runs[0], kind }],
            },
        );
    }
    expect(store.memory.rebuild.status("c", "k")?.done).toBe(2);
    expect(contents(store).revision).toBe(liveRevision);
});

it("accepts a native snapshot predating memory_chapters", async () => {
    const { store, dir } = fileStore();
    seed(store);
    write(store, contents(store).revision, { events: records(["opening"]).events });
    const snapshot = path.join(dir, "pre-chapters.sqlite");
    await store.backupTo(snapshot);
    editFile(snapshot, "DROP TABLE memory_chapters");
    await installSnapshot(store, snapshot, kinds);
    expect(contents(store).events.map(({ id }) => id)).toEqual(["opening"]);
    expect(store.memory.chapters.list("c", "k")).toMatchObject({ chapters: [] });
});

it.each(["invalid JSON", "wrong id", "invalid members"])("rejects a snapshot chapter with %s", async (corruption) => {
    const { store, dir } = fileStore();
    seed(store);
    const events = records(["opening"]).events;
    write(store, contents(store).revision, { events });
    const saved = chapter("arrival", ...events);
    store.memory.chapters.add("c", "k", store.epoch(), saved);
    const snapshot = path.join(dir, "corrupt-chapter.sqlite");
    await store.backupTo(snapshot);
    const db = new DatabaseSync(snapshot);
    try {
        const data =
            corruption === "invalid JSON"
                ? "{"
                : JSON.stringify({
                      ...saved,
                      ...(corruption === "wrong id" ? { id: "different" } : { events: [{ id: "opening" }] }),
                  });
        db.prepare("UPDATE memory_chapters SET data = ?").run(data);
    } finally {
        db.close();
    }
    await expect(installSnapshot(store, snapshot, kinds)).rejects.toThrow(ResourceValidationError);
    expect(store.memory.chapters.list("c", "k")).toMatchObject({ chapters: [saved] });
});

it("remaps chapter members only after a rebuild write succeeds", () => {
    const { store } = fileStore();
    seed(store);
    const old = eventCiting("old", ["m1"]);
    const replacement = eventCiting("new", ["m1"]);
    const revision = write(store, contents(store).revision, { events: [old] });
    const saved = chapter("arrival", old);
    const epoch = store.epoch();
    store.memory.chapters.add("c", "k", epoch, saved);
    beginRebuild(store);
    const changes = { events: [replacement], remove: { events: [old.id] } };
    expect(() => store.memory.rebuild.swap("c", "k", { epoch, baseRevision: "stale" }, changes)).toThrow(
        ResourceConflictError,
    );
    expect(store.memory.chapters.list("c", "k")).toEqual({ revision, chapters: [saved] });
    const written = store.memory.rebuild.swap("c", "k", { epoch, baseRevision: revision }, changes);
    expect(store.memory.chapters.list("c", "k")).toEqual({
        revision: written,
        chapters: [{ ...saved, events: [{ ...saved.events[0], id: "new" }] }],
    });
    expect(contents(store).events.map(({ id }) => id)).toEqual(["new"]);
});
