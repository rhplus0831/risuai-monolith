import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createDraftJournal,
    JOURNAL_DB_NAME,
    MAX_JOURNAL_ENTRY_BYTES,
    MAX_JOURNAL_TOTAL_BYTES,
    type ComposerMatch,
    type ComposerSend,
    type ConflictDraft,
    type DraftJournal,
    type JournalWrite,
} from "../draftJournal";
import { createFakeLockManager } from "./fakeLockManager";
import { writeEntries } from "./journalWrites";

const chatKey = "c\0k";
const record = { epoch: "epoch", scope: "record" as const, target: "characters\0c" };
const latest = (text: string) => ({ op: "update" as const, baseRevision: "r1", text });
const editable = { input: "newer draft", translate: "", files: [], writerId: "tab-b", writerVersion: 2 };
const send = { input: "sent text", translate: "", files: [], state: "sending" as const, userMessageId: "message" };
let factory: IDBFactory;
let locks: ReturnType<typeof createFakeLockManager>;
let journals: DraftJournal[];
let nextId: number;

async function start() {
    const journal = createDraftJournal({
        indexedDB: factory,
        locks,
        storage: () => sessionStorage,
        now: () => 1_700_000_000_000,
        newId: () => `durability-${++nextId}`,
        report: () => {},
    });
    journals.push(journal);
    expect(await journal.start()).toBe(true);
    return journal;
}

// A tiny unreadable row occupies the size index without allocating a 64 MiB fixture.
async function occupyBudget(size: number) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(JOURNAL_DB_NAME);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    try {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("entries", "readwrite");
            tx.objectStore("entries").put({ format: 99, size }, "opaque");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    sessionStorage.clear();
    factory = new IDBFactory();
    locks = createFakeLockManager();
    journals = [];
    nextId = 0;
});
afterEach(async () => {
    await Promise.all(journals.map((journal) => journal.close()));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("composer ownership", () => {
    it("lists active and displaced sends and excludes resource recovery drafts", async () => {
        const journal = await start();
        expect(await journal.putDraft({ ...record, layers: { latest: latest("edit") } })).not.toBeNull();
        const next = { ...send, userMessageId: "next", files: ["attachment"] };
        await journal.putComposerSend(chatKey, send);
        await journal.putComposerSend(chatKey, next);
        const values = await journal.listComposerValues();
        expect(values).toHaveLength(2);
        expect(values).toEqual(expect.arrayContaining([next, send]));
        for (const value of values!) value.files.push("caller-only attachment");
        expect(await journal.listComposerValues()).toEqual(expect.arrayContaining([next, send]));
    });

    it("leaves another tab's live hand-off alone until that tab closes", async () => {
        const sender = await start();
        const reader = await start();
        const pending = { ...send, requestId: "request", requestEpoch: "epoch" };
        await sender.putComposerSend(chatKey, pending);
        expect(await reader.readComposerSend(chatKey)).toBeNull();
        expect(await reader.listComposerValues()).toEqual([pending]);
        expect(await sender.readComposerSend(chatKey)).toEqual(pending);
        await sender.close();
        expect(await reader.readComposerSend(chatKey)).toEqual(pending);
    });

    it.each([undefined, { requestId: "request", requestEpoch: "epoch" }])(
        "releases a failed send only for the matching tab, even with unchanged identity %j",
        async (retained) => {
            const sender = await start();
            const reader = await start();
            const pending = { ...send, ...retained };
            await sender.putComposerSend(chatKey, pending);
            await reader.updateComposerRequest(chatKey, pending, retained);
            expect(await reader.readComposerSend(chatKey)).toBeNull();
            await sender.updateComposerRequest(chatKey, pending, retained);
            expect(await reader.readComposerSend(chatKey)).toEqual(pending);
        },
    );

    it.each([
        { writerId: "tab-a", writerVersion: 2 },
        { writerId: "tab-b", writerVersion: 1 },
        { writerId: "tab-b", writerVersion: 2 },
    ])("consumes only the observed editable version when sending: %j", async (expected) => {
        const journal = await start();
        expect(await journal.putComposer(chatKey, editable)).toBe("written");
        expect(await journal.putComposerSend(chatKey, send, undefined, expected)).toBe("written");
        expect(await journal.readComposerSend(chatKey)).toEqual(send);
        expect(await journal.readComposer(chatKey)).toEqual(
            expected.writerId === editable.writerId && expected.writerVersion === editable.writerVersion
                ? null
                : editable,
        );
    });

    it.each([
        undefined,
        { writerId: "tab-a", writerVersion: 2 },
        { writerId: "tab-b", writerVersion: 1 },
        { writerId: "tab-b", writerVersion: 2 },
    ] satisfies (ComposerMatch | undefined)[])("clears only the observed editable version: %j", async (expected) => {
        const journal = await start();
        await journal.putComposer(chatKey, editable);
        await journal.removeComposer(chatKey, expected ? { expected } : undefined);
        expect(await journal.readComposer(chatKey)).toEqual(
            expected?.writerId === editable.writerId && expected.writerVersion === editable.writerVersion
                ? null
                : editable,
        );
    });

    it("compares the entire legacy snapshot before clearing an unstamped composer", async () => {
        const journal = await start();
        const legacy = { input: "legacy", draft: "draft", translate: "translation", files: ["first", "second"] };
        await journal.putComposer(chatKey, legacy);
        await journal.removeComposer(chatKey, { expected: { legacy: { ...legacy, files: ["second", "first"] } } });
        expect(await journal.readComposer(chatKey)).toEqual(legacy);
        await journal.removeComposer(chatKey, { expected: { legacy } });
        expect(await journal.readComposer(chatKey)).toBeNull();
    });

    it.each([1, 2])("rejects writer version %i after version 2 without replacing its text", async (writerVersion) => {
        const journal = await start();
        await journal.putComposer(chatKey, editable);
        expect(await journal.putComposer(chatKey, { ...editable, input: "stale", writerVersion })).toBe("stale");
        expect(await journal.readComposer(chatKey)).toEqual(editable);
    });
});

describe("sends held only in this page", () => {
    const displaced = { ...send, input: "displaced text", files: ["displaced-file"], userMessageId: "displaced" };
    const handoff = { ...send, input: "hand-off text", files: ["handoff-file"], userMessageId: "handoff" };
    const failWrites = (matches: (row: { value?: { state?: string } }) => boolean) => {
        const put = IDBObjectStore.prototype.put;
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
            if (matches(args[0])) throw new DOMException("No space left", "QuotaExceededError");
            return put.apply(this, args);
        });
    };
    /** Hands off the sends in order while the journal is full, so each stays on the page. */
    async function holdOnPage(journal: DraftJournal, ...sends: ComposerSend[]) {
        await occupyBudget(MAX_JOURNAL_TOTAL_BYTES);
        for (const value of sends) expect(await journal.putComposerSend(chatKey, value)).toBe("skipped");
    }

    it.each(["skipped", "failed", "stale", "written"] as const)(
        "gives up a send's page copies only for a written draft: %s",
        async (outcome) => {
            const journal = await start();
            await holdOnPage(journal, displaced, handoff);
            if (outcome !== "skipped") await occupyBudget(0);
            if (outcome === "stale") expect(await journal.putComposer(chatKey, editable)).toBe("written");
            if (outcome === "failed") failWrites(() => true);
            const draft = { ...editable, input: handoff.input, files: handoff.files };
            const last = {
                ...editable,
                input: displaced.input,
                files: displaced.files,
                writerVersion: outcome === "stale" ? editable.writerVersion : editable.writerVersion + 1,
            };
            expect(await journal.putComposer(chatKey, draft, handoff.userMessageId)).toBe(outcome);
            expect(await journal.putComposer(chatKey, last, displaced.userMessageId)).toBe(outcome);

            const values = await journal.listComposerValues();
            const recovered = (await journal.listDrafts()).flatMap((entry) =>
                entry.scope === "composer" ? [entry.value] : [],
            );
            if (outcome === "written") {
                expect(values).toEqual([last]);
                expect(recovered).toEqual([]);
                expect(await journal.readComposerSend(chatKey)).toBeNull();
            } else {
                expect(values).toEqual(expect.arrayContaining([handoff, displaced]));
                expect(recovered).toEqual([displaced]);
                expect(await journal.readComposerSend(chatKey)).toEqual(handoff);
            }
        },
    );

    it("without a journal drops the hand-off the composer took over and keeps a displaced send", async () => {
        const journal = createDraftJournal({ indexedDB: null, locks, storage: () => sessionStorage, report: () => {} });
        journals.push(journal);
        expect(await journal.start()).toBe(false);
        for (const value of [displaced, handoff]) expect(await journal.putComposerSend(chatKey, value)).toBe("off");
        expect(await journal.listComposerValues()).toEqual(expect.arrayContaining([displaced, handoff]));
        for (const { userMessageId } of [handoff, displaced])
            expect(await journal.putComposer(chatKey, editable, userMessageId)).toBe("off");
        expect(await journal.listComposerValues()).toEqual([displaced]);
    });

    it("keeps a newer hand-off that reuses the message id while the draft is being written", async () => {
        const journal = await start();
        failWrites((row) => row.value?.state === "sending");
        expect(await journal.putComposerSend(chatKey, handoff)).toBe("failed");
        const taking = journal.putComposer(chatKey, editable, handoff.userMessageId);
        const retry = { ...handoff, input: "retried text", files: ["retry-file"] };
        const retrying = journal.putComposerSend(chatKey, retry);
        expect(await taking).toBe("written");
        expect(await retrying).toBe("failed");
        expect(await journal.readComposerSend(chatKey)).toEqual(retry);
        expect(await journal.listComposerValues()).toEqual([editable, retry]);
    });

    it.each([
        ["hand-off", [handoff]],
        ["displaced send", [handoff, displaced]],
    ] as const)("adds, keeps and clears the request identity of an unwritten %s", async (_name, sends) => {
        const journal = await start();
        await holdOnPage(journal, ...sends);
        const { userMessageId } = handoff;
        const held = async () =>
            (await journal.listComposerValues())!.filter((value) => value.userMessageId === userMessageId);
        const identity = { requestId: "request", requestEpoch: "epoch" };
        await journal.updateComposerRequest(chatKey, { userMessageId }, identity);
        expect(await held()).toEqual([{ ...handoff, ...identity }]);
        await journal.updateComposerRequest(
            chatKey,
            { userMessageId, requestId: "request" },
            { ...identity, requestEpoch: "newer epoch" },
        );
        expect(await held()).toEqual([{ ...handoff, ...identity }]);
        await journal.updateComposerRequest(chatKey, { userMessageId, requestId: "another request" });
        expect(await held()).toEqual([{ ...handoff, ...identity }]);
        await journal.updateComposerRequest(chatKey, { userMessageId, requestId: "request" });
        expect(await held()).toEqual([handoff]);
    });
});

describe("conflict drafts", () => {
    it("fails a draft that cannot be cloned at its own index and commits the rest of the call", async () => {
        const journal = await start();
        const settled = { ...record, target: "characters\0settled", version: journal.nextVersion() };
        expect(await writeEntries(journal, [{ ...settled, layers: { latest: latest("settled") } }])).toEqual([
            "written",
        ]);
        const draft = (id: string, value = latest(id)): ConflictDraft => ({ ...record, id, layers: { latest: value } });
        const uncloneable = { ...latest("broken"), callback: () => {} };
        expect(
            await journal.write(
                [{ ...record, version: journal.nextVersion(), layers: { latest: latest("newer") } }],
                [settled],
                [draft("before"), draft("broken", uncloneable), draft("after")],
            ),
        ).toEqual({ committed: true, writes: ["written"], drafts: ["written", "failed", "written"] });
        const rows = await journal.readOwn();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ target: record.target, layers: { latest: { value: latest("newer") } } });
        const drafts = await journal.listDrafts();
        expect(drafts).toHaveLength(2);
        expect(drafts).toEqual(
            expect.arrayContaining(
                ["before", "after"].map((id) =>
                    expect.objectContaining({ id, layers: { latest: { version: 0, value: latest(id) } } }),
                ),
            ),
        );
    });
});

describe("record recovery ownership", () => {
    it("accepts a new write when orphan adoption aborts before committing the reservation", async () => {
        const old = await start();
        await writeEntries(old, [{ ...record, version: old.nextVersion(), layers: { latest: latest("last copy") } }]);
        await old.close();
        sessionStorage.clear();
        const journal = await start();
        const put = IDBObjectStore.prototype.put;
        const abort = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
            const request = put.apply(this, args);
            request.addEventListener("success", () => this.transaction.abort());
            return request;
        });
        expect(await journal.adoptOrphans()).toBe(0);
        expect(abort).toHaveBeenCalledOnce();
        abort.mockRestore();
        expect(await journal.readOwn()).toEqual([]);
        expect(
            await writeEntries(journal, [
                { ...record, version: journal.nextVersion(), layers: { latest: latest("newer") } },
            ]),
        ).toEqual(["written"]);
    });

    it.each([
        ["restart", "release"],
        ["restart", "move"],
        ["adopt", "release"],
        ["adopt", "move"],
    ] as const)("reserves a %s record until committed %s", async (arrival, finish) => {
        const old = await start();
        await writeEntries(old, [{ ...record, version: old.nextVersion(), layers: { latest: latest("last copy") } }]);
        await old.close();
        if (arrival === "adopt") sessionStorage.clear();
        const journal = await start();
        if (arrival === "adopt") expect(await journal.adoptOrphans()).toBe(1);
        const reserved = await journal.readOwn();
        expect(reserved).toHaveLength(1);
        expect(
            await writeEntries(journal, [
                { ...record, version: journal.nextVersion(), layers: { latest: latest("newer") } },
            ]),
        ).toEqual(["skipped"]);
        await journal.write([], [{ ...record, version: journal.nextVersion() }], []);
        expect(await journal.readOwn()).toEqual(reserved);
        if (finish === "release") expect(await journal.release([record])).toEqual([null]);
        else {
            const [id] = await journal.moveToDrafts([{ ...record, version: journal.nextVersion() }]);
            expect(id).toEqual(expect.any(String));
            expect(await journal.readOwn()).toEqual([]);
            expect(await journal.listDrafts()).toMatchObject([{ id, layers: reserved[0].layers }]);
        }
        expect(
            await writeEntries(journal, [
                { ...record, version: journal.nextVersion(), layers: { latest: latest("released") } },
            ]),
        ).toEqual(["written"]);
        await journal.write([], [{ ...record, version: journal.nextVersion() }], []);
        expect(await journal.readOwn()).toEqual([]);
    });

    it("keeps a record reserved and intact after its draft transaction aborts", async () => {
        const old = await start();
        await writeEntries(old, [{ ...record, version: old.nextVersion(), layers: { latest: latest("last copy") } }]);
        await old.close();
        const journal = await start();
        const reserved = await journal.readOwn();
        const put = IDBObjectStore.prototype.put;
        const abort = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
            const request = put.apply(this, args);
            this.transaction.abort();
            return request;
        });
        expect(await journal.moveToDrafts([{ ...record, version: journal.nextVersion() }])).toEqual([null]);
        abort.mockRestore();
        expect(await journal.listDrafts()).toEqual([]);
        expect(
            await writeEntries(journal, [
                { ...record, version: journal.nextVersion(), layers: { latest: latest("newer") } },
            ]),
        ).toEqual(["skipped"]);
        expect(await journal.readOwn()).toEqual(reserved);
    });

    describe("once recovery has ended without an answer for a row", () => {
        async function leftBehind() {
            const old = await start();
            await writeEntries(old, [
                { ...record, version: old.nextVersion(), layers: { latest: latest("last copy") } },
            ]);
            await old.close();
            const journal = await start();
            const reserved = await journal.readOwn();
            journal.yieldReserved();
            return { journal, reserved };
        }
        const write = (journal: DraftJournal, text: string) =>
            journal.write(
                [{ ...record, version: journal.nextVersion(), layers: { latest: latest(text) } }],
                [{ ...record, version: journal.nextVersion(), layers: ["sent"] }],
                [],
            );

        it("gives its key to a newer write and keeps the old row as a draft", async () => {
            const { journal, reserved } = await leftBehind();
            // A removal alone still leaves it alone: only newer work can take its place.
            await journal.write([], [{ ...record, version: journal.nextVersion() }], []);
            expect(await journal.readOwn()).toEqual(reserved);
            expect(await write(journal, "newer")).toMatchObject({ writes: ["written"], displaced: 1 });
            expect(await journal.readOwn()).toMatchObject([{ layers: { latest: { value: latest("newer") } } }]);
            expect(await journal.listDrafts()).toMatchObject([
                { target: record.target, createdAt: reserved[0].createdAt, layers: reserved[0].layers },
            ]);
            expect(journal.reserved.size).toBe(0);
            expect(await write(journal, "newest")).not.toHaveProperty("displaced");
            await journal.write([], [{ ...record, version: journal.nextVersion() }], []);
            expect(await journal.readOwn()).toEqual([]);
            expect(await journal.listDrafts()).toHaveLength(1);
        });

        it.each(["has no room", "aborts"] as const)(
            "keeps the old row in place when the newer write %s",
            async (how) => {
                const { journal, reserved } = await leftBehind();
                if (how === "has no room") await occupyBudget(MAX_JOURNAL_TOTAL_BYTES - reserved[0].size);
                else {
                    const put = IDBObjectStore.prototype.put;
                    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(function (...args) {
                        const request = put.apply(this, args);
                        this.transaction.abort();
                        return request;
                    });
                }
                expect((await write(journal, "newer")).writes).toEqual([how === "has no room" ? "skipped" : "failed"]);
                expect(await journal.readOwn()).toEqual(reserved);
                expect(await journal.listDrafts()).toEqual([]);
                expect(journal.reserved.size).toBe(1);
            },
        );

        it("does not evict the draft it just made for a later write of the same batch", async () => {
            const { journal, reserved } = await leftBehind();
            const other = { ...record, target: "characters\0other" };
            const fill = latest("x".repeat(MAX_JOURNAL_ENTRY_BYTES / 2));
            await occupyBudget(MAX_JOURNAL_TOTAL_BYTES - MAX_JOURNAL_ENTRY_BYTES / 2);
            expect(
                await writeEntries(journal, [
                    { ...record, version: journal.nextVersion(), layers: { latest: latest("newer") } },
                    { ...other, version: journal.nextVersion(), layers: { latest: fill } },
                ]),
            ).toEqual(["written", "skipped"]);
            expect(await journal.listDrafts()).toMatchObject([{ layers: reserved[0].layers }]);
        });
    });
});

describe("atomic refusal replacement", () => {
    it.each(["entry", "total"] as const)(
        "rolls back a swap exceeding the %s budget without fencing the compact source",
        async (budget) => {
            const journal = await start();
            const address = { epoch: "epoch", scope: "chat" as const, target: chatKey };
            const refused = {
                ops: [{ op: "setText" as const, id: "m", text: "last copy" }],
                create: false,
                delete: false,
                reason: "refused",
            };
            expect(
                await writeEntries(journal, [{ ...address, version: journal.nextVersion(), layers: { refused } }]),
            ).toEqual(["written"]);
            const source = await journal.readOwn();
            if (budget === "total") await occupyBudget(MAX_JOURNAL_TOTAL_BYTES - source[0].size);
            const version = journal.nextVersion();
            const replacement: JournalWrite = {
                ...address,
                version,
                layers: {
                    pending: {
                        baseRevision: "r1",
                        groupId: "retry",
                        ops: [
                            {
                                op: {
                                    op: "setText",
                                    id: "m",
                                    text: "x".repeat(budget === "entry" ? MAX_JOURNAL_ENTRY_BYTES : 4096),
                                },
                            },
                        ],
                    },
                },
            };
            expect(await writeEntries(journal, [replacement], [{ ...address, version, layers: ["refused"] }])).toEqual([
                "skipped",
            ]);
            expect(await journal.readOwn()).toEqual(source);
            if (budget === "total") await occupyBudget(0);
            // Reuse the refused swap's version: an accidentally raised fence would reject it.
            expect(
                await writeEntries(journal, [
                    { ...address, version, layers: { refused: { ...refused, reason: "retry" } } },
                ]),
            ).toEqual(["written"]);
            await journal.write([], [{ ...address, version, layers: ["refused"] }], []);
            expect(await journal.readOwn()).toEqual([]);
        },
    );
});
