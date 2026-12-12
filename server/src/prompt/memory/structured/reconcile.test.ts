// @vitest-environment node
import { createHash } from "node:crypto";
import { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import {
    coveredMessages,
    type MemoryEvent,
    type MemoryPage,
    type MemoryPageHistoryEntry,
    type MemoryThread,
} from "../../../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../data/kinds.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { createResourceStore } from "../../../data/resourceStore.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import { inheritedRecords } from "./inherit.ts";
import { castSlice, newScenePage, type PageChanges, revertChange, rewriteScene } from "./pages.ts";
import {
    automaticRerecords,
    unmarkedRepairGaps,
    reconcileEvents,
    reconcileMessageChanges,
    removeRetractedEvents,
    retireRerecorded,
    withRetractedEvidence,
} from "./reconcile.ts";
import { parseRestoredRecords } from "./restore.ts";

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function messageStore(messages: Message[]) {
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const store = createResourceStore({ file: ":memory:", kinds });
    onTestFinished(() => store.close());
    store.applyChanges({
        ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c" } }],
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "K", note: "", localLore: [], message: messages } }],
            },
        ],
    });
    return store;
}

it("retires pending patches with the old event and keeps only the replacement's own pending patches", () => {
    const store = messageStore([]);
    for (const ownPending of [false, true]) {
        const [old, replacement] = memoryRecords([`old-${ownPending}`, `replacement-${ownPending}`]).events;
        old.rerecord = true;
        old.pendingPatch = { targets: [{ pageId: "old-page", reason: "Old update" }] };
        if (ownPending) replacement.pendingPatch = { targets: [{ pageId: "new-page", reason: "New update" }] };
        writeMemory(store, "c", "k", { events: [old] });
        const changes = retireRerecorded(
            store,
            { chaId: "c", chatId: "k" },
            { rerecords: old.id },
            { events: [replacement] },
        );
        expect(changes).not.toBeNull();
        writeMemory(store, "c", "k", changes!);
        const retired = store.memory.readRecord("c", "k", "events", old.id)!.data;
        expect(retired.status).toBe("retracted");
        expect(retired).not.toHaveProperty("pendingPatch");
        const recorded = store.memory.readRecord("c", "k", "events", replacement.id)!.data;
        if (ownPending) {
            expect(recorded.pendingPatch).toStrictEqual({ targets: [{ pageId: "new-page", reason: "New update" }] });
        } else {
            expect(recorded).not.toHaveProperty("pendingPatch");
        }
    }
});

it("commits corrected event text with the new recording's key lines and other recording fields", () => {
    const store = messageStore([]);
    const [old, replacement] = memoryRecords(["old", "replacement"]).events;
    Object.assign(old, {
        title: "The gate stayed closed",
        summary: "Mira could not enter.",
        userCorrected: true,
        rerecord: true,
        keyLines: [{ speaker: "Mira", text: "Old quote" }],
        sources: [{ messageId: "a", index: 1, hash: "old hash" }],
    });
    Object.assign(replacement, {
        title: "Writer's new title",
        summary: "Writer's new summary",
        keyLines: [{ speaker: "Mira", text: "The lock would not turn." }],
        sources: [{ messageId: "a", index: 1, hash: "new hash" }],
        grade: 4,
    });
    writeMemory(store, "c", "k", { events: [old] });
    const changes = retireRerecorded(
        store,
        { chaId: "c", chatId: "k" },
        { rerecords: "old" },
        { events: [replacement] },
    );
    expect(changes).not.toBeNull();
    writeMemory(store, "c", "k", changes!);
    expect(store.memory.readRecord("c", "k", "events", "replacement")!.data).toEqual({
        ...replacement,
        createdRevision: 2,
        title: "The gate stayed closed",
        summary: "Mira could not enter.",
        userCorrected: true,
    });
});

it("transfers re-recorded thread ownership and ended moves so retracting the replacement reconciles them", () => {
    const store = messageStore([]);
    const [opening, old, replacement] = memoryRecords(["opening", "old", "replacement"]).events;
    old.rerecord = true;
    old.openThreads = {
        add: [
            { title: "Opened by old", who: [] },
            { title: "done", who: [] },
        ],
        close: ["closed", "overridden"],
        transitions: [
            { threadId: "done", to: "done" },
            { threadId: "cancelled", to: "cancelled" },
        ],
    };
    replacement.openThreads.transitions = [{ threadId: "overridden", to: "progress" }];
    const threads: MemoryThread[] = [
        { id: "opened", title: "Opened by old", who: [], state: "open", openedBy: "old" },
        ...(["closed", "done", "cancelled", "overridden"] as const).map((id): MemoryThread => ({
            id,
            title: id,
            who: [],
            state: id === "cancelled" ? "cancelled" : "done",
            openedBy: id === "done" ? "old" : "opening",
            closedBy: "old",
        })),
    ];
    writeMemory(store, "c", "k", { events: [opening, old], threads });
    const written: MemoryThread[] = [
        { ...threads[2], title: "Updated completion" },
        { id: "overridden", title: "overridden", who: [], state: "progress", openedBy: "opening" },
    ];

    const changes = retireRerecorded(
        store,
        { chaId: "c", chatId: "k" },
        { rerecords: "old" },
        {
            events: [replacement],
            threads: written,
        },
    );
    expect(changes).not.toBeNull();
    writeMemory(store, "c", "k", changes!);

    const saved = store.memory.readRecord("c", "k", "events", "replacement")!.data;
    expect(store.memory.readRecord("c", "k", "events", "old")!.data.status).toBe("retracted");
    expect(saved.openThreads).toEqual({
        add: [],
        close: ["closed"],
        transitions: [
            { threadId: "overridden", to: "progress" },
            { threadId: "done", to: "done" },
            { threadId: "cancelled", to: "cancelled" },
        ],
    });
    const committed = [
        { ...threads[0], openedBy: "replacement" },
        { ...threads[1], closedBy: "replacement" },
        { ...threads[2], title: "Updated completion", openedBy: "replacement", closedBy: "replacement" },
        { ...threads[3], closedBy: "replacement" },
        written[1],
    ];
    for (const thread of committed) {
        expect(store.memory.readRecord("c", "k", "threads", thread.id)!.data).toEqual(thread);
    }

    writeMemory(
        store,
        "c",
        "k",
        withRetractedEvidence(
            store,
            { chaId: "c", chatId: "k" },
            {
                events: [{ ...saved, status: "retracted" }],
            },
        ),
    );
    expect(store.memory.readRecord("c", "k", "threads", "opened")).toBeNull();
    expect(store.memory.readRecord("c", "k", "threads", "done")).toBeNull();
    for (const { closedBy, ...thread } of [committed[1], committed[3], committed[4]]) {
        expect(store.memory.readRecord("c", "k", "threads", thread.id)!.data).toEqual({ ...thread, state: "open" });
    }
});

it("keeps a thread reminder when re-recording transfers its closing event", () => {
    const store = messageStore([]);
    const [old, replacement] = memoryRecords(["old", "replacement"]).events;
    old.rerecord = true;
    old.openThreads.close = ["return"];
    const thread: MemoryThread = {
        id: "return",
        title: "Return",
        who: [],
        state: "done",
        closedBy: "old",
        reminder: "never",
    };
    writeMemory(store, "c", "k", { events: [old], threads: [thread] });

    const changes = retireRerecorded(
        store,
        { chaId: "c", chatId: "k" },
        { rerecords: "old" },
        { events: [replacement] },
    );

    expect(changes?.threads).toStrictEqual([{ ...thread, closedBy: "replacement" }]);
});

it("leaves a retired event's non-ended transition out of its replacement and preserves that thread on retraction", () => {
    const store = messageStore([]);
    const [opening, old, replacement] = memoryRecords(["opening", "old", "replacement"]).events;
    old.rerecord = true;
    old.openThreads.transitions = [{ threadId: "promise", to: "progress" }];
    const thread: MemoryThread = {
        id: "promise",
        title: "Return",
        who: [],
        state: "progress",
        openedBy: "opening",
    };
    writeMemory(store, "c", "k", { events: [opening, old], threads: [thread] });

    const changes = retireRerecorded(
        store,
        { chaId: "c", chatId: "k" },
        { rerecords: "old" },
        {
            events: [replacement],
        },
    );
    expect(changes).not.toBeNull();
    writeMemory(store, "c", "k", changes!);
    const saved = store.memory.readRecord("c", "k", "events", "replacement")!.data;
    expect(saved.openThreads).toEqual({ add: [], close: [], transitions: [] });

    writeMemory(
        store,
        "c",
        "k",
        withRetractedEvidence(
            store,
            { chaId: "c", chatId: "k" },
            {
                events: [{ ...saved, status: "retracted" }],
            },
        ),
    );
    expect(store.memory.readRecord("c", "k", "threads", "promise")!.data).toEqual(thread);
});

it.each([
    { label: "one live event body", staged: false },
    { label: "one live and one staged event body", staged: true },
])("reads $label for a one-message rewrite among 1,000 distinct events", ({ staged }) => {
    const messages: Message[] = Array.from({ length: 1000 }, (_, index) => ({
        chatId: `message-${index}`,
        role: "user",
        data: `Message ${index}`,
    }));
    const store = messageStore(messages);
    const events = memoryRecords(messages.map((_, index) => `event-${index}`)).events.map((event, index) => ({
        ...event,
        // Only event-500's source is older than its message, so only it reads the rewrite as changed.
        sources: [
            {
                messageId: messages[index].chatId!,
                index,
                hash: messageSourceHash(index === 500 ? { ...messages[index], data: "Before" } : messages[index]),
            },
        ],
    }));
    writeMemory(store, "c", "k", { events });
    if (staged) {
        store.memory.rebuild.begin(
            "c",
            "k",
            {
                epoch: store.epoch(),
                mode: "rebuild",
                plan: [messages.map((message) => message.chatId!)],
            },
            {},
        );
        store.memory.rebuild.staged.write(
            "c",
            "k",
            {
                epoch: store.epoch(),
                baseRevision: store.memory.rebuild.staged.readContents("c", "k")!.revision,
            },
            { events },
        );
    }
    const liveRead = vi.spyOn(store.memory, "readRecord");
    const stagedRead = vi.spyOn(store.memory.rebuild.staged, "readRecord");
    const messageRead = vi.spyOn(store, "readMessagesById");
    const listings = vi.spyOn(StatementSync.prototype, "all");
    reconcileMessageChanges(store, {
        epoch: store.epoch(),
        characterId: "c",
        id: "k",
        rewritten: ["message-500"],
        retracted: [],
    });
    const listed = listings.mock.contexts.flatMap((statement) => {
        const table = /\bFROM\s+(memory_(?:staged_)?(?:pages|events|threads|runs|facts))\b/i.exec(
            (statement as StatementSync).sourceSQL,
        );
        return table ? [table[1]] : [];
    });
    listings.mockRestore();
    expect(listed).toEqual(staged ? ["memory_events", "memory_staged_events"] : ["memory_events"]);
    const eventReads = (calls: typeof liveRead.mock.calls) => calls.filter(([, , kind]) => kind === "events");
    expect(eventReads(liveRead.mock.calls)).toHaveLength(1);
    expect(eventReads(stagedRead.mock.calls)).toHaveLength(staged ? 1 : 0);
    expect(eventReads(liveRead.mock.calls)).toEqual([["c", "k", "events", "event-500"]]);
    expect(eventReads(stagedRead.mock.calls)).toEqual(staged ? [["c", "k", "events", "event-500"]] : []);
    expect(messageRead.mock.calls).toEqual([["c", "k", ["message-500"]]]);
    liveRead.mockRestore();
    stagedRead.mockRestore();

    for (const memory of staged ? [store.memory, store.memory.rebuild.staged] : [store.memory]) {
        expect(memory.readContents("c", "k")!.events.map(({ id }) => id)).toEqual(events.map(({ id }) => id));
        for (const event of events) {
            expect(memory.readRecord("c", "k", "events", event.id)!.data).toEqual({
                ...event,
                createdRevision: 1,
                ...(event.id === "event-500" ? { rerecord: true } : {}),
            });
        }
    }
});

it.each(["rewrite", "confirmed delete"] as const)(
    "handles an event citing two changed messages once during a %s",
    (change) => {
        const messages: Message[] = ["first", "second", "other"].map((chatId) => ({
            chatId,
            role: "user",
            data: chatId,
        }));
        const store = messageStore(messages);
        const [shared, unrelated] = memoryRecords(["shared", "unrelated"]).events;
        shared.sources = messages.slice(0, 2).map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: messageSourceHash({ ...message, data: `${message.data} before` }),
        }));
        unrelated.sources = [{ messageId: "other", index: 2, hash: messageSourceHash(messages[2]) }];
        writeMemory(store, "c", "k", { events: [shared, unrelated] });
        const read = vi.spyOn(store.memory, "readRecord");
        reconcileMessageChanges(store, {
            epoch: store.epoch(),
            characterId: "c",
            id: "k",
            rewritten: change === "rewrite" ? ["first", "second"] : [],
            retracted: change === "confirmed delete" ? ["first", "second"] : [],
        });
        expect(read.mock.calls.filter(([, , kind]) => kind === "events")).toHaveLength(1);
        expect(read.mock.calls.filter(([, , kind]) => kind === "events")).toEqual([["c", "k", "events", "shared"]]);
        read.mockRestore();
        expect(store.memory.readRecord("c", "k", "events", "shared")!.data).toEqual({
            ...shared,
            createdRevision: 1,
            ...(change === "rewrite" ? { rerecord: true } : { status: "retracted" }),
        });
        expect(store.memory.readRecord("c", "k", "events", "unrelated")!.data).toEqual({
            ...unrelated,
            createdRevision: 1,
        });
    },
);

it("reconciles changed, missing, inserted and moved sources on a copy and recovers restored evidence", () => {
    const messages: Message[] = [
        { chatId: "before", role: "user", data: "Earlier" },
        { chatId: "u", role: "user", data: "Open the gate" },
        { chatId: "a", role: "char", data: "The gate opens" },
    ];
    const event: MemoryEvent = {
        ...memoryRecords(["gate"]).events[0],
        createdRevision: 1,
        sources: messages
            .slice(1)
            .map((message, i) => ({ messageId: message.chatId!, index: i + 1, hash: messageSourceHash(message) })),
    };
    const before = structuredClone(event);
    const [prefix, user, reply] = messages;
    const cases = [
        { reason: "changed", messages: [prefix, user, { ...reply, data: "The gate stays shut" }] },
        { reason: "missing", messages: [prefix, user] },
        {
            reason: "inserted",
            messages: [prefix, user, { chatId: "inserted", role: "user" as const, data: "Wait" }, reply],
        },
        { reason: "moved", messages: [prefix, reply, user] },
    ];
    for (const row of cases) {
        const input = structuredClone(row.messages);
        const [read] = reconcileEvents([event], row.messages);
        expect(read, row.reason).toEqual({ ...before, status: "stale", staleReason: row.reason });
        expect([...coveredMessages([read]).messages], row.reason).toEqual([]);
        expect(event).toEqual(before);
        expect(row.messages).toEqual(input);
        expect(reconcileEvents([event], messages)).toEqual([before]);
    }
    for (const harmless of [
        messages.slice(1),
        [{ chatId: "extra", role: "user" as const, data: "Earlier still" }, ...messages],
        [prefix, { ...user, disabled: true }, { ...reply, generationInfo: { model: "new receipt", inputTokens: 5 } }],
    ]) {
        expect(reconcileEvents([event], harmless)).toEqual([before]);
    }
    expect(event).toEqual(before);
});

it("marks restored speaker corrections for reads and automatic repair in live and staged records", () => {
    for (const op of ["patchMessage", "setMessage"] as const) {
        for (const like of ["", "v2:", "v3:"]) {
            for (const changed of [true, false]) {
                const label = `${op}, ${like || "v1"}, changed=${changed}`;
                const messages: Message[] = [
                    { chatId: "u", role: "user", data: "Will you return?" },
                    {
                        chatId: "a",
                        role: "char",
                        data: "I promise to return.",
                        ...(changed ? { saying: "member-a" } : {}),
                    },
                ];
                const store = messageStore(messages);
                const records = memoryRecords(["cited", "unrelated"]);
                records.events[0].sources = messages.map((message, index) => ({
                    messageId: message.chatId!,
                    index,
                    hash: messageSourceHash(message, like),
                }));
                const restored = parseRestoredRecords(records);
                expect(restored, label).not.toBeNull();
                writeMemory(store, "c", "k", restored!);
                store.memory.rebuild.begin(
                    "c",
                    "k",
                    { epoch: store.epoch(), mode: "rebuild", plan: [["u", "a"]] },
                    restored!,
                );
                const before = store.memory.readRecord("c", "k", "events", "cited")!.data;
                const unrelated = store.memory.readRecord("c", "k", "events", "unrelated")!.data;
                store.onMessagesChanged((notice) => reconcileMessageChanges(store, notice));
                const saying = changed ? "member-b" : "";
                store.applyChanges({
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k",
                            baseRevision: store.chatRevision("c", "k"),
                            ops:
                                op === "patchMessage"
                                    ? [{ op, id: "a", set: { saying } }]
                                    : [{ op, message: { ...messages[1], saying } }],
                        },
                    ],
                });
                const current = store.readChatSource("c", "k").data!.message;
                for (const memory of [store.memory, store.memory.rebuild.staged]) {
                    const saved = memory.readRecord("c", "k", "events", "cited")!.data;
                    expect(saved, label).toEqual({
                        ...before,
                        ...(changed ? { rerecord: true } : {}),
                        ...(changed && like === "" ? { status: "stale", staleReason: "changed" } : {}),
                    });
                    expect(reconcileEvents([saved], current)[0], label).toMatchObject(
                        changed ? { status: "stale", staleReason: "changed" } : { status: "active" },
                    );
                    expect(
                        automaticRerecords([saved], current, { cadence: "everyTurn" }).map(({ id }) => id),
                        label,
                    ).toEqual(changed ? ["cited"] : []);
                    expect(memory.readRecord("c", "k", "events", "unrelated")!.data, label).toEqual(unrelated);
                }
            }
        }
    }
});

it("marks a rewritten source only when the message no longer hashes as its stored version read it", () => {
    const prose = "He opened the door.\n\nThe hall was dark.";
    const block = '<div class="am-illustration-projection"><img src="{{raw::한민재.__am__.chat.e6470a96}}"></div>';
    const marked = `He opened the door.\n\n${block}\n\nThe hall was dark.`;
    const original: Message = { chatId: "m", role: "char", data: prose };
    const sha = (fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields), "utf8").digest("hex");
    const hashes = {
        v1: sha(["char", prose]),
        v2: `v2:${sha(["char", prose, null])}`,
        v3: messageSourceHash(original),
    };
    const cases = [
        { label: "v3, markup only", hash: hashes.v3, data: marked, marks: false },
        {
            label: "v3, kept, markup only",
            hash: messageSourceHash({ ...original, data: "Older" }),
            data: marked,
            marks: false,
            keep: true,
        },
        { label: "v2, markup only", hash: hashes.v2, data: marked, marks: true },
        { label: "v1, markup only", hash: hashes.v1, data: marked, marks: true },
        { label: "v3, prose edit", hash: hashes.v3, data: marked.replace("dark", "lit"), marks: true },
        { label: "v3, message gone", hash: hashes.v3, data: null, marks: true },
    ];
    for (const { label, hash, data, marks, keep } of cases) {
        const store = messageStore([data === null ? { ...original, chatId: "other" } : { ...original, data }]);
        const [cited] = memoryRecords(["cited"]).events;
        cited.sources = [{ messageId: "m", index: 0, hash }];
        if (keep) {
            cited.keptState = JSON.stringify([["m", hashes.v3, 0]]);
        }
        writeMemory(store, "c", "k", { events: [cited] });
        reconcileMessageChanges(store, {
            epoch: store.epoch(),
            characterId: "c",
            id: "k",
            rewritten: ["m"],
            retracted: [],
        });
        expect(store.memory.readRecord("c", "k", "events", "cited")!.data, label).toEqual({
            ...cited,
            createdRevision: 1,
            ...(marks ? { rerecord: true } : {}),
        });
    }
});

function tailFixture() {
    const store = messageStore([]);
    const events = memoryRecords(["standing", "tail-one", "tail-two", "already-retracted"]).events.map(
        (event, index) => ({
            ...event,
            sources: [{ messageId: event.id, index, hash: "recorded-hash" }],
        }),
    );
    events[3].status = "retracted";
    const page = memoryRecords(["place"]).pages[0];
    page.sections[0] = { ...page.sections[0], provenance: ["tail-two"], sources: events[2].sources };
    return { store, events, page };
}
const writerEntry = (
    id: string,
    heading: string | null,
    eventId = "tail-one",
    before: MemoryPageHistoryEntry["before"] = null,
    kind: MemoryPageHistoryEntry["kind"] = "change",
): MemoryPageHistoryEntry => ({ id, heading, eventId, before, kind, highlighted: false, at: 10 });
function deleteRecorded(store: ReturnType<typeof messageStore>, retracted = ["tail-one", "tail-two"]) {
    reconcileMessageChanges(store, { epoch: store.epoch(), characterId: "c", id: "k", rewritten: [], retracted });
}

it("rewinds only uninterrupted tail writer history, restoring evidence and live trust on live and staged pages", () => {
    const { store, events, page } = tailFixture();
    const before = { body: "Before the turn", provenance: ["standing"], sources: events[0].sources };
    const live = {
        ...page.sections[0],
        locked: true,
        pinned: true,
        suppressed: true,
        userCorrected: true,
        disputed: true,
        unsupported: true,
    };
    page.sections = [
        live,
        { ...live, heading: "New" },
        { ...live, heading: "Person edit" },
        { ...live, heading: "Person revert" },
        { ...live, heading: "Other writer" },
    ];
    const retained = writerEntry("prior", "Gate", "standing");
    const unrelated = writerEntry("unrelated", "Unrelated", "standing");
    const blocked = [
        writerEntry("edit-cut", "Person edit", "tail-one", before),
        { ...writerEntry("person-edit", "Person edit", "tail-two"), kind: "edit" as const },
        writerEntry("revert-cut", "Person revert", "tail-one", before),
        { ...writerEntry("person-revert", "Person revert", "tail-two"), kind: "revert" as const },
        writerEntry("other-cut", "Other writer", "tail-one", before),
        writerEntry("other-writer", "Other writer", "standing"),
    ];
    page.history = [
        retained,
        writerEntry("cut", "Gate", "tail-one", before),
        unrelated,
        writerEntry("later", "Gate", "tail-two", before),
        writerEntry("compacted", "Gate", "tail-two", before, "compact"),
        writerEntry("added", "New"),
        writerEntry("deleted", "Deleted", "tail-one", before, "delete"),
        ...blocked,
    ];
    const unchanged = { ...page, id: "unchanged", sections: [live], history: [] };
    const pages = [page, unchanged];
    writeMemory(store, "c", "k", { events, pages });
    store.memory.rebuild.begin(
        "c",
        "k",
        { epoch: store.epoch(), mode: "rebuild", plan: [["tail-one", "tail-two"]] },
        {},
    );
    const staged = store.memory.rebuild.staged;
    staged.write(
        "c",
        "k",
        { epoch: store.epoch(), baseRevision: staged.readContents("c", "k")!.revision },
        { events, pages },
    );
    const reads = [store.memory, staged].map((memory) => ({
        listings: vi.spyOn(memory, "readContents"),
        records: vi.spyOn(memory, "readRecord"),
    }));
    deleteRecorded(store);
    for (const { listings, records } of reads) {
        expect({
            listings: listings.mock.calls.map(([, , options]) => options?.kinds),
            pages: records.mock.calls.filter(([, , kind]) => kind === "pages").map(([, , , id]) => id),
        }).toEqual({
            listings: [["events"], ["pages", "events", "threads", "facts"]],
            pages: [page.id, unchanged.id],
        });
    }
    const { disputed, unsupported, ...trust } = live;
    const expected: MemoryPage = {
        ...page,
        sections: [
            { ...trust, ...before, updatedAt: 10 },
            ...page.sections.slice(2),
            { heading: "Deleted", ...before, locked: false, updatedAt: 10 },
        ],
        history: [retained, unrelated, ...blocked],
    };
    for (const memory of [store.memory, staged]) {
        expect(memory.readRecord("c", "k", "pages", page.id)!.data).toEqual(expected);
        expect(memory.readRecord("c", "k", "pages", unchanged.id)!.data).toEqual(unchanged);
        expect(memory.readContents("c", "k")!.events.map(({ status }) => status)).toEqual([
            "active",
            "retracted",
            "retracted",
            "retracted",
        ]);
    }
});

it("uses full contents order to flag middle deletions and rewinds only newly retracted tail events", () => {
    const { store, events, page } = tailFixture();
    // Source indices disagree with contents order; even an uncited stale event is a standing barrier.
    events[0].status = "stale";
    events[0].sources[0].index = 99;
    events[2].sources[0].index = 0;
    const ordered = [events[1], events[0], events[2], events[3]];
    page.sections = ["Middle", "Tail", "Previously retracted"].map((heading, index) => ({
        ...page.sections[0],
        heading,
        provenance: [events[index + 1].id],
        sources: events[index + 1].sources,
    }));
    page.history = [
        writerEntry("middle", "Middle"),
        writerEntry("tail", "Tail", "tail-two"),
        writerEntry("old", "Previously retracted", "already-retracted"),
    ];
    writeMemory(store, "c", "k", { events: ordered, pages: [page] });
    deleteRecorded(store, ["tail-one", "tail-two", "already-retracted"]);
    expect(store.memory.readRecord("c", "k", "pages", page.id)!.data).toEqual({
        ...page,
        sections: [
            { ...page.sections[0], unsupported: true },
            { ...page.sections[2], unsupported: true },
        ],
        history: [page.history[0], page.history[2]],
    });
});

it("trashes tail-created pages intact, rewinds the scene and clears attendance, but leaves reshaped and trashed text", () => {
    const { store, events, page } = tailFixture();
    page.history = [writerEntry("created", null, "tail-one", null, "create"), writerEntry("added", "Gate")];
    const created = {
        ...page,
        sections: [{ ...page.sections[0], userCorrected: true }],
        history: [...page.history, { ...writerEntry("person", "Gate"), kind: "edit" as const }],
    };
    const scene: MemoryPage = { ...page, id: "scene", type: "scene", contextMode: "always", participants: ["place"] };
    const reshaped: MemoryPage = { ...page, id: "reshaped", reshaped: true };
    const trash = { ...page, id: "trash", trashedAt: 5 };
    writeMemory(store, "c", "k", { events, pages: [created, scene, reshaped, trash] });
    deleteRecorded(store);
    const read = (id: string) => store.memory.readRecord("c", "k", "pages", id)!.data;
    expect(read("place")).toEqual({ ...created, trashedAt: Date.now() });
    expect(read("scene")).toEqual({ ...scene, sections: [], history: [scene.history[0]], participants: [] });
    expect(read("reshaped")).toEqual({ ...reshaped, sections: [{ ...reshaped.sections[0], unsupported: true }] });
    expect(read("trash")).toEqual(trash);
    expect(store.memory.readContents("c", "k")!.trash.map(({ id }) => id)).toEqual(["place", "trash"]);
});

it.each<[string, string | undefined, string, string | undefined]>([
    ["Harbor", "harbor", "Tavern", "tavern"],
    ["Harbor", "harbor", "Open road", undefined],
    ["Open road", undefined, "Tavern", "tavern"],
    ["Downtown", "harbor", "Downtown", "tavern"],
])("restores the previous place and writer cast after leaving %s (%s) for %s (%s)", (from, origin, to, destination) => {
    const messages: Message[] = [from, to].map((data, i) => ({ role: "char", chatId: "m" + i, data }));
    const store = messageStore(messages);
    const locations = memoryRecords(["harbor", "tavern"]).pages;
    const events = memoryRecords(["arrival", "move"]).events.map((event, index) => ({
        ...event,
        createdRevision: index + 1,
        sources: [{ messageId: "m" + index, hash: messageSourceHash(messages[index]), index }],
    }));
    let scene = newScenePage("scene");
    for (const [i, { id, sources }] of events.entries()) {
        const changes: PageChanges = new Map();
        rewriteScene(
            changes,
            scene,
            { participants: [], place: messages[i].data, placePageId: i ? destination : origin, time: "", state: "" },
            { eventId: id, sources, at: i, newId: () => "h" + i },
        );
        scene = changes.get("scene")!.page;
    }
    const records = parseRestoredRecords({ pages: [scene, ...locations], events, threads: [] })!;
    writeMemory(store, "c", "k", records);
    const read = () => store.memory.readRecord("c", "k", "pages", "scene")!.data;
    const moved = read();
    expect(moved.placePageId).toBe(destination);
    const check = (page: MemoryPage) => {
        expect.soft(page.sections.find(({ heading }) => heading === "place")?.body).toBe(from);
        expect.soft(page.placePageId).toBe(origin);
        expect.soft(castSlice([page, ...locations], []).map(({ id }) => id)).toEqual(origin ? [origin] : []);
    };
    const branch = inheritedRecords({
        ...records,
        events,
        sourceMessages: messages,
        messages: messages.slice(0, 1),
        hashOf: messageSourceHash,
    });
    check(branch.pages!.find(({ id }) => id === "scene")!);
    deleteRecorded(store, ["m1"]);
    check(read());
    check(revertChange(moved, "h1", { now: 3, newId: () => "undo" })!.page);
});

it("keeps page text and history when a tail event is retracted by a repair or retired by a re-record", () => {
    for (const action of ["repair", "retire"] as const) {
        const { store, events, page } = tailFixture();
        page.history = [writerEntry("writer", "Gate", "tail-two")];
        events[2].rerecord = action === "retire";
        writeMemory(store, "c", "k", { events, pages: [page] });
        const tail = store.memory.readRecord("c", "k", "events", "tail-two")!.data;
        const listings = vi.spyOn(store.memory, "readContents");
        const changes =
            action === "repair"
                ? withRetractedEvidence(
                      store,
                      { chaId: "c", chatId: "k" },
                      { events: [{ ...tail, status: "retracted" }] },
                  )
                : retireRerecorded(
                      store,
                      { chaId: "c", chatId: "k" },
                      { rerecords: "tail-two" },
                      { events: memoryRecords(["replacement"]).events },
                  )!;
        expect.soft(listings, action).toHaveBeenCalledTimes(1);
        writeMemory(store, "c", "k", changes);
        expect(store.memory.readRecord("c", "k", "pages", page.id)!.data, action).toEqual({
            ...page,
            sections: [{ ...page.sections[0], unsupported: true }],
        });
    }
});

it("rewinds E3 before preserving shared batch pages, then rewinds or trashes after E1 is deleted", () => {
    const messages: Message[] = ["base", "E1", "E2", "E3"].map((chatId) => ({ chatId, role: "char", data: chatId }));
    const store = messageStore(messages);
    const events = memoryRecords(messages.map(({ chatId }) => chatId!)).events.map((event, index) => ({
        ...event,
        sources: [{ messageId: event.id, index, hash: messageSourceHash(messages[index]) }],
    }));
    const before = { body: "Before batch", provenance: ["base"], sources: events[0].sources };
    const batch = { body: "E1 + E2", provenance: ["E1", "E2"], sources: [...events[1].sources, ...events[2].sources] };
    const pages = memoryRecords(["existing", "created"]).pages.map((page, index) => ({
        ...page,
        sections: [{ ...page.sections[0], body: "E3 only", provenance: ["E3"], sources: events[3].sources }],
        history: [
            ...(index ? [writerEntry("creation", null, "E2", null, "create")] : []),
            writerEntry("batch", "Gate", "E2", index ? null : before),
            writerEntry("later", "Gate", "E3", batch),
        ],
    }));
    writeMemory(store, "c", "k", { events, pages });
    const remove = (ids: string[]) => {
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: store.chatRevision("c", "k"),
                    ops: [{ op: "remove", ids }],
                },
            ],
        });
        deleteRecorded(store, ids);
    };
    const read = (id: string) => store.memory.readRecord("c", "k", "pages", id)!.data;
    remove(["E2", "E3"]);
    for (const id of ["existing", "created"]) {
        expect(read(id)).not.toHaveProperty("trashedAt");
        expect(read(id).sections).toEqual([expect.objectContaining(batch)]);
        expect(read(id).history.map(({ id }) => id)).not.toContain("later");
    }
    remove(["E1"]);
    expect(read("existing").sections).toEqual([expect.objectContaining(before)]);
    expect(read("existing").history).toEqual([]);
    expect(read("created").trashedAt).toBe(Date.now());
    expect(store.memory.readContents("c", "k")!.events.map(({ status }) => status)).toEqual([
        "active",
        "retracted",
        "retracted",
        "retracted",
    ]);
});

it.each(["never", { from: "message" }] as const)(
    "preserves manual reminder %j when its sole opening event is retracted",
    (reminder) => {
        const store = messageStore([]);
        const opening = memoryRecords(["opening"]).events[0];
        opening.openThreads.close = ["reminded", "ordinary"];
        const reminded: MemoryThread = {
            id: "reminded",
            title: "Return",
            who: [],
            state: "done",
            openedBy: opening.id,
            closedBy: opening.id,
            reminder,
        };
        const manual: MemoryThread = { ...reminded, id: "manual", state: "paused", closedBy: undefined };
        const { reminder: _, ...ordinary } = { ...reminded, id: "ordinary" };
        writeMemory(store, "c", "k", { events: [opening], threads: [reminded, manual, ordinary] });
        writeMemory(
            store,
            "c",
            "k",
            withRetractedEvidence(
                store,
                { chaId: "c", chatId: "k" },
                { events: [{ ...opening, status: "retracted" }] },
            ),
        );
        expect(store.memory.readRecord("c", "k", "threads", "reminded")?.data).toEqual({
            id: "reminded",
            title: "Return",
            who: [],
            state: "open",
            reminder,
        });
        expect(store.memory.readRecord("c", "k", "threads", "manual")!.data).toEqual(manual);
        expect(store.memory.readRecord("c", "k", "threads", "ordinary")).toBeNull();
    },
);

it.each(["rewritten", "removed"])(
    "detects unmarked repair gaps after evidence is %s, including suppressed events",
    (change) => {
        const original: Message = { chatId: "m", role: "char", data: "Recorded reply" };
        const base = {
            ...memoryRecords(["gap"]).events[0],
            createdRevision: 1,
            sources: [{ messageId: "m", index: 0, hash: messageSourceHash(original) }],
        };
        const events: MemoryEvent[] = [
            base,
            { ...base, id: "suppressed", suppressed: true },
            { ...base, id: "queued", rerecord: true },
            { ...base, id: "retired", status: "retracted" },
        ];
        expect(unmarkedRepairGaps(events, [original])).toEqual([]);
        const messages = change === "removed" ? [] : [{ ...original, data: "Rerolled reply" }];
        expect(unmarkedRepairGaps(events, messages).map(({ id, staleReason }) => ({ id, staleReason }))).toEqual([
            { id: "gap", staleReason: change === "removed" ? "missing" : "changed" },
            { id: "suppressed", staleReason: change === "removed" ? "missing" : "changed" },
        ]);
        expect(events[0].status).toBe("active");
    },
);

it("rewinds tail relationship changes per relationshipId and strips removed retracted provenance from relationships", () => {
    const msgs: Message[] = [
        { chatId: "u1", role: "user", data: "hi" },
        { chatId: "a1", role: "char", data: "m1" },
        { chatId: "u2", role: "user", data: "next" },
        { chatId: "a2", role: "char", data: "m2" },
    ];
    const store = messageStore(msgs);
    const e1 = {
        ...memoryRecords(["e1"]).events[0],
        sources: [{ messageId: "a1", index: 1, hash: messageSourceHash(msgs[1]) }],
    };
    const e2 = {
        ...memoryRecords(["e2"]).events[0],
        sources: [{ messageId: "a2", index: 3, hash: messageSourceHash(msgs[3]) }],
    };
    const ada: MemoryPage = {
        ...memoryRecords(["ada"]).pages[0],
        type: "character",
        sections: [
            { heading: "identity", body: "Scout", provenance: ["e1"], sources: [], locked: false, updatedAt: 1 },
        ],
        relationships: [
            {
                id: "rel-keep",
                target: { kind: "name", name: "Ben" },
                standing: "Still true",
                locked: false,
                updatedAt: 1,
                provenance: ["e1", "e-dead"],
                sources: [],
            },
            {
                id: "rel-tail",
                target: { kind: "name", name: "Cora" },
                standing: "After e2",
                locked: false,
                updatedAt: 2,
                provenance: ["e2"],
                sources: [],
            },
        ],
        history: [
            {
                id: "h-tail",
                heading: "relationships",
                before: null,
                relationshipId: "rel-tail",
                relationshipBefore: {
                    target: { kind: "name", name: "Cora" },
                    standing: "Before e2",
                    provenance: ["e1"],
                    sources: [],
                },
                kind: "change",
                highlighted: false,
                eventId: "e2",
                at: 2,
            },
        ],
    };
    const dead = { ...memoryRecords(["e-dead"]).events[0], status: "retracted" as const, sources: [] };
    writeMemory(store, "c", "k", { pages: [ada], events: [e1, dead, e2] });

    // Confirmed delete of u2/a2 rewinds only rel-tail, leaving rel-keep untouched.
    store.applyChanges({
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: store.chatRevision("c", "k"),
                ops: [{ op: "remove", ids: ["u2", "a2"] }],
            },
        ],
    });
    reconcileMessageChanges(store, {
        epoch: store.epoch(),
        characterId: "c",
        id: "k",
        rewritten: [],
        retracted: ["u2", "a2"],
    });
    const afterRewind = store.memory.readRecord("c", "k", "pages", "ada")!.data;
    expect(afterRewind.relationships).toEqual([
        expect.objectContaining({ id: "rel-keep", standing: "Still true" }),
        expect.objectContaining({ id: "rel-tail", standing: "Before e2", provenance: ["e1"] }),
    ]);

    // Removing retracted event e-dead strips its id from rel-keep provenance.
    const removed = removeRetractedEvents(store, { chaId: "c", chatId: "k" }, ["e-dead"])!;
    writeMemory(store, "c", "k", removed.changes);
    expect(store.memory.readRecord("c", "k", "pages", "ada")!.data.relationships![0].provenance).toEqual(["e1"]);
});

it("does not rewrite provenance to the replacement event on retireRerecorded facts and flags orphaned facts unsupported", () => {
    const store = messageStore([{ chatId: "m0", role: "user", data: "Hello" }]);
    const oldEvent = {
        ...memoryRecords(["old-ev"]).events[0],
        rerecord: true,
        sources: [{ messageId: "m0", index: 0, hash: "h0" }],
    };
    const recordedEvent = {
        ...memoryRecords(["new-ev"]).events[0],
        sources: [{ messageId: "m0", index: 0, hash: "h0" }],
    };
    const existingFact = {
        id: "f-old",
        fact: "Harbor curfew at midnight",
        visibility: "common" as const,
        holders: [],
        quote: "Curfew starts at midnight.",
        provenance: ["old-ev"],
        sources: [],
        locked: false,
        updatedAt: 1,
    };
    writeMemory(store, "c", "k", { events: [oldEvent], facts: [existingFact] });
    const changes = retireRerecorded(
        store,
        { chaId: "c", chatId: "k" },
        { rerecords: "old-ev" },
        { events: [recordedEvent] },
    )!;
    expect(changes.facts).toEqual([{ ...existingFact, unsupported: true }]);
    expect(changes.facts![0].provenance).toEqual(["old-ev"]);
});
