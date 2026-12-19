import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createDraftJournal,
    JOURNAL_DB_NAME,
    MAX_JOURNAL_ENTRY_BYTES,
    MAX_JOURNAL_TOTAL_BYTES,
    type ComposerMatch,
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
