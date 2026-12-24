// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import {
    normalizeStructuredMemorySettings,
    reconcileMemoryEvents,
    type MemoryEvent,
    type MemoryPage,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemorySource,
    type MemoryThread,
} from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { applyPageEdit } from "./edits.ts";
import { writerGreeting } from "./window.ts";
import { inheritedRecords } from "./inherit.ts";
import {
    addPage,
    applyPageTool,
    changeEntry,
    changeRelationship,
    changeSection,
    newScenePage,
    revertChange,
    type PageChanges,
    type PageStamp,
} from "./pages.ts";
import { prepareRetrieval } from "./retrieve.ts";

const message = (chatId: string, data: string, role: Message["role"] = "char"): Message => ({ chatId, data, role });
const hashOf = ({ role, data }: Message) => JSON.stringify([role, data]);
const anchor = (m: Message, index: number): MemorySource => ({ messageId: m.chatId!, index, hash: hashOf(m) });
const event = (id: string, sources: MemorySource[]): MemoryEvent => ({
    ...memoryRecords([id]).events[0],
    createdRevision: 7,
    sources,
});
const page = (id: string): MemoryPage => ({ ...memoryRecords([id]).pages[0], sections: [] });
const stamp = (e: MemoryEvent, at: number): PageStamp => ({
    eventId: e.id,
    sources: e.sources,
    at,
    newId: () => `history-${at}`,
});
function change(p: MemoryPage, heading: string, body: string | null, e: MemoryEvent, at: number): MemoryPage {
    const changes: PageChanges = new Map();
    changeSection(changes, p, { heading, body, kind: "change" }, stamp(e, at));
    return changes.get(p.id)!.page;
}

it("rewinds a writer-converted relationship across both per-target and legacy changes", () => {
    const sourceMessages = [
        message("first", "An introduction"),
        message("later", "Friends"),
        message("last", "Allies"),
    ];
    const events = sourceMessages.map((m, index) => event(m.chatId!, [anchor(m, index)]));
    const ada: MemoryPage = { ...page("ada"), type: "character" };
    const first = change(ada, "relationships", "- Ben: Stranger", events[0], 1);
    const later = change(first, "relationships", "- Ben: Friend", events[1], 2);
    let n = 0;
    const changes: PageChanges = new Map();
    changeRelationship(
        changes,
        later,
        { kind: "change", target: { kind: "name", name: "Ben" }, standing: "Ally" },
        { ...stamp(events[2], 3), newId: () => `rel-${++n}` },
        [later],
        new Map(),
    );
    const converted = changes.get(ada.id)!.page;
    const branch = (length: number) =>
        inheritedRecords({
            pages: [converted],
            threads: [],
            events,
            sourceMessages,
            messages: sourceMessages.slice(0, length),
            hashOf,
        }).pages![0];
    expect(branch(2).relationships).toMatchObject([{ standing: "Friend", provenance: ["later"] }]);
    const early = branch(1);
    expect(early.sections).toEqual([]);
    expect(early.relationships).toMatchObject([{ standing: "Stranger", provenance: ["first"] }]);
    expect(branch(0).relationships).toEqual([]);
    expect(converted.relationships).toMatchObject([{ standing: "Ally" }]);
});

it("keeps independent edits and deletions when a branch rewinds converted relationships", () => {
    const sourceMessages = [message("early", "Arrival"), message("late", "Reunion")];
    const events = sourceMessages.map((m, index) => event(m.chatId!, [anchor(m, index)]));
    const ada: MemoryPage = { ...page("ada"), type: "character" };
    const early = change(ada, "relationships", "- Ben: Guide\n- Cora: Driver", events[0], 1);
    const late = change(early, "relationships", "- Ben: Friend\n- Cora: Partner", events[1], 2);
    let id = 0;
    const edit = { now: 3, newId: () => `id-${++id}` };
    const added = applyPageEdit(
        late,
        { kind: "relationshipAdd", pageId: ada.id, target: { kind: "name", name: "Lee" }, standing: "Pilot" },
        edit,
    )!;
    const [ben, cora] = added.relationships!;
    const edited = applyPageEdit(
        added,
        { kind: "relationshipEdit", pageId: ada.id, relationshipId: ben.id, standing: "Brother" },
        edit,
    )!;
    const deleted = applyPageEdit(
        edited,
        { kind: "relationshipDelete", pageId: ada.id, relationshipId: cora.id },
        edit,
    )!;
    const branch = inheritedRecords({
        pages: [deleted],
        events,
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(branch.pages![0].relationships).toMatchObject([
        { id: ben.id, standing: "Brother", userCorrected: true },
        { standing: "Pilot", userCorrected: true },
    ]);
});

it("rewinds the entries an old list section became to its lines at the branch point", () => {
    const sourceMessages = [message("early", "Arrival"), message("late", "Reunion"), message("last", "Farewell")];
    const events = sourceMessages.map((m, index) => event(m.chatId!, [anchor(m, index)]));
    const ada: MemoryPage = { ...page("ada"), type: "character" };
    const early = change(ada, "goals", "- Oath: Guard the harbor\n- Find the key", events[0], 1);
    const late = change(early, "goals", "- Oath: Leave the harbor\n- Find the key\n- Meet Ben", events[1], 2);
    let id = 0;
    const changes: PageChanges = new Map();
    changeEntry(
        changes,
        late,
        { target: { slot: "goals", label: "Letter" }, text: "Deliver it", kind: "create" },
        { ...stamp(events[2], 3), newId: () => `id-${++id}` },
    );
    const converted = changes.get(ada.id)!.page;
    const branch = (source: MemoryPage, length: number) => {
        const { sections, entries } = inheritedRecords({
            pages: [source],
            threads: [],
            events,
            sourceMessages,
            messages: sourceMessages.slice(0, length),
            hashOf,
        }).pages![0];
        return { sections, entries: entries?.map(({ label, text }) => `${label}: ${text}`) };
    };
    expect(branch(converted, 2)).toEqual({
        sections: [],
        entries: ["Oath: Leave the harbor", "Find the key: Find the key", "Meet Ben: Meet Ben"],
    });
    expect(branch(converted, 1)).toEqual({
        sections: [],
        entries: ["Oath: Guard the harbor", "Find the key: Find the key"],
    });
    expect(branch(converted, 0)).toEqual({ sections: [], entries: [] });

    // What a person did to a line after the conversion stands at any branch point.
    const [oath, key] = converted.entries!;
    const edit = { now: 4, newId: () => `id-${++id}` };
    const edited = applyPageEdit(
        converted,
        { kind: "entryEdit", pageId: ada.id, entryId: oath.id, text: "Guard the lighthouse" },
        edit,
    )!;
    const deleted = applyPageEdit(edited, { kind: "entryDelete", pageId: ada.id, entryId: key.id }, edit)!;
    expect(branch(deleted, 1)).toEqual({ sections: [], entries: ["Oath: Guard the lighthouse"] });
});

it("maps ids before positions, requires identical role and text, and never borrows another source message", () => {
    const sourceMessages = [
        message("same-id", "Edited since recording"),
        message("new-id", "Unchanged"),
        message("role", "Same words", "user"),
        message("text", "Old words"),
        message("first-ok", "ok"),
        message("second-ok", "ok"),
    ];
    const messages = [
        sourceMessages[0],
        message("copy-new-id", "Unchanged"),
        message("copy-role", "Same words", "char"),
        message("copy-text", "New words"),
        sourceMessages[5],
    ];
    const stored = anchor(message("same-id", "Originally recorded"), 12);
    const events = [
        event("by-id", [stored]),
        { ...event("retracted", [anchor(sourceMessages[1], 20)]), status: "retracted" as const },
        event("wrong-role", [anchor(sourceMessages[2], 2)]),
        event("wrong-text", [anchor(sourceMessages[3], 3)]),
        event("borrowed-ok", [anchor(sourceMessages[4], 4)]),
        event("moved-id", [anchor(sourceMessages[5], 5)]),
        event("partial", [stored, anchor(sourceMessages[3], 3)]),
        event("unanchored", [{ messageId: "same-id", hash: null, index: null }]),
    ];
    const before = structuredClone({ events, sourceMessages, messages });
    const result = inheritedRecords({ pages: [], threads: [], events, sourceMessages, messages, hashOf });
    expect(result.events).toEqual(
        [
            events[0],
            { ...events[1], sources: [{ messageId: "copy-new-id", index: 20, hash: '["char","Unchanged"]' }] },
            events[5],
        ].map(({ createdRevision, ...record }) => record),
    );
    expect({ events, sourceMessages, messages }).toEqual(before);
});

it("leaves rerecord requests in the source chat while copies and branches preserve the rest of each crossing event", () => {
    const sourceMessages = [message("early", "Edited wording"), message("late", "After the branch point")];
    const { createdRevision, ...record } = event("marked", [anchor(message("early", "Recorded wording"), 12)]);
    const preserved = {
        ...record,
        pendingPatch: { targets: [{ pageId: "harbor", reason: "Arrival" }, { pageId: "scene" }] },
        pinned: true,
        suppressed: true,
        userCorrected: true,
        keptState: JSON.stringify([["early", '["char","Kept wording"]', 0]]),
        status: "stale" as const,
        staleReason: "changed" as const,
    };
    const sourceEvent: MemoryEvent = { ...preserved, createdRevision, rerecord: true };
    const before = structuredClone(sourceEvent);

    for (const messages of [sourceMessages, [message("branch-early", "Edited wording")]]) {
        const result = inheritedRecords({
            pages: [],
            threads: [],
            events: [sourceEvent],
            sourceMessages,
            messages,
            hashOf,
        });
        expect(result.events).toStrictEqual([
            {
                ...preserved,
                sources: [{ messageId: messages[0].chatId!, index: 12, hash: '["char","Recorded wording"]' }],
            },
        ]);
        expect(sourceEvent).toStrictEqual(before);
    }
});

it("keeps recorded gaps so an inserted event still reconciles stale after ids change", () => {
    const sourceMessages = [message("a", "Before"), message("inserted", "New turn"), message("b", "After")];
    const e = event("spanning", [anchor(sourceMessages[0], 0), anchor(sourceMessages[2], 1)]);
    const messages = sourceMessages.map((m) => ({ ...m, chatId: `copy-${m.chatId}` }));
    let p = change(page("p"), "facts", "Old wording", e, 1);
    p = change(p, "facts", "New wording", e, 2);
    const result = inheritedRecords({ pages: [p], threads: [], events: [e], sourceMessages, messages, hashOf });
    expect(reconcileMemoryEvents([e], sourceMessages, hashOf)[0]).toMatchObject({
        status: "stale",
        staleReason: "inserted",
    });
    expect(reconcileMemoryEvents(result.events!, messages, hashOf)[0]).toMatchObject({
        status: "stale",
        staleReason: "inserted",
    });
    const expectedSources = [
        { messageId: "copy-a", hash: '["char","Before"]', index: 0 },
        { messageId: "copy-b", hash: '["char","After"]', index: 1 },
    ];
    expect(result.events![0].sources).toEqual(expectedSources);
    expect(result.pages![0].sections[0].sources).toEqual(expectedSources);
    expect(result.pages![0].history[1].before?.sources).toEqual(expectedSources);
});

it("does not rewind a full copy when an event has already lost its message", () => {
    const messages = [message("present", "Still here")];
    const kept = event("kept", [anchor(messages[0], 0)]);
    const dead = event("dead", [anchor(message("deleted", "Already gone"), 1)]);
    let p = addPage(new Map(), newScenePage("scene"), stamp(dead, 1));
    p = { ...change(p, "state", "Current scene", dead, 2), participants: ["alice"] };
    p = change(p, "place", "Current place", kept, 3);
    const thread: MemoryThread = {
        id: "t",
        title: "Finished",
        who: [],
        state: "done",
        openedBy: dead.id,
        closedBy: dead.id,
    };
    const result = inheritedRecords({
        pages: [p],
        events: [kept, dead],
        threads: [thread],
        sourceMessages: messages,
        messages,
        hashOf,
    });
    expect(result.pages).toEqual([
        {
            ...p,
            sections: [{ ...p.sections[0], provenance: [], sources: [], unsupported: true }, p.sections[1]],
        },
    ]);
    expect(result.threads).toEqual([thread]);
    expect(result.events?.map(({ id }) => id)).toEqual(["kept"]);
});

it("rewinds branch bodies from page history, removes later creations, and clears scene attendance", () => {
    const sourceMessages = [message("early", "At the gate"), message("late", "Inside the palace")];
    const early = event("early", [anchor(sourceMessages[0], 0)]);
    const late = event("late", [anchor(sourceMessages[1], 1)]);
    let p = change(page("place"), "state", "Gate closed", early, 1);
    p = change(p, "old", "Old sign", early, 2);
    p = change(p, "state", "Gate open", late, 3);
    // A different heading must keep its own history even after the state heading's cut.
    p = change(p, "unrelated", "Stone walls", early, 4);
    p = change(p, "new", "Palace secret", late, 5);
    p = change(p, "old", null, late, 6);
    p = applyPageEdit(
        p,
        { kind: "section", pageId: p.id, heading: "state", body: "Polished palace secret" },
        { now: 7, newId: () => "user-edit" },
    )!;
    p.sections[0] = { ...p.sections[0], locked: true, disputed: true, unsupported: true };
    p.links = ["palace", "scene"];
    const palace = change(addPage(new Map(), page("palace"), stamp(late, 8)), "facts", "Secret room", late, 9);
    const scene = {
        ...change(newScenePage("scene"), "state", "At the gate", early, 10),
        participants: ["palace"],
    };
    const pages = [p, palace, scene];
    const before = structuredClone(pages);
    const result = inheritedRecords({
        pages,
        events: [early, late],
        threads: [{ id: "t", title: "Visit", who: ["place", "palace"], state: "open" }],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(result.pages?.map(({ id }) => id)).toEqual(["place", "scene"]);
    expect(result.pages![0].sections).toEqual([
        {
            heading: "state",
            body: "Gate closed",
            provenance: ["early"],
            sources: early.sources,
            locked: true,
            userCorrected: true,
            updatedAt: 3,
        },
        {
            heading: "unrelated",
            body: "Stone walls",
            provenance: ["early"],
            sources: early.sources,
            locked: false,
            updatedAt: 4,
        },
        {
            heading: "old",
            body: "Old sign",
            provenance: ["early"],
            sources: early.sources,
            locked: false,
            updatedAt: 6,
        },
    ]);
    expect(result.pages![0].history.map(({ id }) => id)).toEqual(["history-1", "history-2", "history-4"]);
    expect(result.pages![0].links).toEqual(["scene"]);
    expect(result.pages![1]).toEqual({ ...scene, participants: [] });
    expect(result.threads![0].who).toEqual(["place"]);
    expect(result.events?.map(({ id }) => id)).toEqual(["early"]);
    expect(pages).toEqual(before);
});

it("keeps unsupported bodies when history is lost or no standing evidence crosses", () => {
    const sourceMessages = [message("early", "Before"), message("late", "After")];
    const early = event("early", [anchor(sourceMessages[0], 0)]);
    const late = event("late", [anchor(sourceMessages[1], 1)]);
    const retracted = { ...event("retracted", early.sources), status: "retracted" as const };
    let p = change(page("p"), "mixed", "Earlier account", early, 1);
    p = change(p, "mixed", "Earlier account", late, 2); // A repeat adds to the evidence; a new text replaces it.
    p = change(p, "retracted", "Retracted account", retracted, 3);
    p = change(p, "only-late", "Only later evidence", late, 4);
    p.history = []; // A bounded history can no longer hold the changes needed for a rewind.
    const result = inheritedRecords({
        pages: [p],
        events: [early, late, retracted],
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(result.pages![0].sections).toEqual([
        { ...p.sections[0], provenance: ["early"], sources: early.sources, unsupported: true },
        { ...p.sections[1], unsupported: true },
        { ...p.sections[2], provenance: [], sources: [], unsupported: true },
    ]);
    expect(result.events?.map(({ id, status }) => [id, status])).toEqual([
        ["early", "active"],
        ["retracted", "retracted"],
    ]);
});

it("drops later threads and restores moved threads from crossing events in recording order", () => {
    const sourceMessages = [message("early", "Before"), message("late", "After")];
    const first = event("first", [anchor(sourceMessages[0], 0)]);
    const second = event("second", first.sources);
    const late = event("late", [anchor(sourceMessages[1], 1)]);
    first.openThreads.close = ["reopened", "ended"];
    second.openThreads.transitions = [
        { threadId: "reopened", to: "paused" },
        { threadId: "ended", to: "cancelled" },
    ];
    late.openThreads.transitions = [
        { threadId: "reopened", to: "done" },
        { threadId: "ended", to: "open" },
    ];
    const threads: MemoryThread[] = [
        { id: "new", title: "Later question", who: [], state: "open", openedBy: "late" },
        { id: "reopened", title: "Pause", who: [], state: "done", openedBy: "first", closedBy: "late" },
        { id: "ended", title: "Cancel", who: [], state: "open", openedBy: "first" },
        { id: "closed-only", title: "Open again", who: [], state: "done", closedBy: "late" },
        { id: "untouched", title: "User decision", who: [], state: "paused" },
    ];
    const result = inheritedRecords({
        pages: [],
        events: [first, second, late],
        threads,
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(result.threads).toEqual([
        { id: "reopened", title: "Pause", who: [], state: "paused", openedBy: "first" },
        { id: "ended", title: "Cancel", who: [], state: "cancelled", openedBy: "first", closedBy: "second" },
        { id: "closed-only", title: "Open again", who: [], state: "open" },
        threads[4],
    ]);
});

it("keeps a thread reminder when branching rewinds a later closure", () => {
    const sourceMessages = [message("early", "Before"), message("late", "After")];
    const opening = event("opening", [anchor(sourceMessages[0], 0)]);
    const closing = event("closing", [anchor(sourceMessages[1], 1)]);
    closing.openThreads.close = ["return"];
    const open: MemoryThread = { id: "return", title: "Return", who: [], state: "open", openedBy: "opening" };
    const reminder = { from: "late" };

    const result = inheritedRecords({
        pages: [],
        events: [opening, closing],
        threads: [{ ...open, state: "done", closedBy: "closing", reminder }],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(result.threads).toStrictEqual([{ ...open, reminder }]);
});

it("leaves a thread open when a branch keeps a retracted closer and rewinds the active closure", () => {
    const sourceMessages = [message("first", "A promise"), message("old", "Mistaken closure"), message("last", "Done")];
    const opening = event("opening", [anchor(sourceMessages[0], 0)]);
    const retracted = { ...event("retracted", [anchor(sourceMessages[1], 1)]), status: "retracted" as const };
    const closing = event("closing", [anchor(sourceMessages[2], 2)]);
    const open: MemoryThread = { id: "promise", title: "A promise", who: [], state: "open", openedBy: opening.id };
    retracted.openThreads.close = closing.openThreads.close = [open.id];

    const result = inheritedRecords({
        pages: [],
        events: [opening, retracted, closing],
        threads: [{ ...open, state: "done", closedBy: closing.id }],
        sourceMessages,
        messages: sourceMessages.slice(0, 2),
        hashOf,
    });
    expect(result.events?.map(({ id }) => id)).toEqual([opening.id, retracted.id]);
    expect(result.threads).toStrictEqual([open]);
});

it("keeps a reshaped page's text and later creation across a branch while ordinary pages rewind", () => {
    const sourceMessages = [message("early", "Before branch"), message("late", "After branch")];
    const early = event("early", [anchor(sourceMessages[0], 0)]);
    const late = event("late", [anchor(sourceMessages[1], 1)]);
    const original = change(change(page("ordinary"), "Facts", "Before", early, 1), "Facts", "After", late, 2);
    const created = change(addPage(new Map(), page("created"), stamp(late, 3)), "Facts", "New page", late, 4);
    const reshaped = [
        { ...original, id: "merged", reshaped: true as const },
        { ...created, id: "split", reshaped: true as const },
    ];
    const inherited = inheritedRecords({
        pages: [original, created, ...reshaped],
        events: [early, late],
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(inherited.pages?.map(({ id }) => id)).toEqual(["ordinary", "merged", "split"]);
    expect(inherited.pages?.[0].sections[0].body).toBe("Before");
    expect(inherited.pages?.slice(1).map(({ sections }) => sections)).toEqual([
        [{ ...original.sections[0], provenance: [], sources: [], unsupported: true }],
        [{ ...created.sections[0], provenance: [], sources: [], unsupported: true }],
    ]);
});

it("carries greeting-only and mixed events through copies and branches even when the target greeting differs", () => {
    const owner = { firstMessage: "Original greeting", alternateGreetings: ["Target greeting"] };
    const sourceChat = { fmIndex: -1, message: [message("early", "Before"), message("late", "After")] };
    const greeting = writerGreeting(owner, sourceChat)!.source;
    const greetingKept = writerGreeting(owner, { ...sourceChat, fmIndex: 0 })!.source;
    const events = [event("greeting-only", []), event("mixed", [anchor(sourceChat.message[0], 0)])].map((record) => ({
        ...record,
        greeting,
        greetingKept,
    }));
    for (const length of [2, 1]) {
        for (const fmIndex of [-1, 0]) {
            const targetChat = {
                fmIndex,
                message: sourceChat.message.slice(0, length).map((m) => ({
                    ...m,
                    chatId: `copy-${m.chatId}`,
                })),
            };
            const result = inheritedRecords({
                pages: [],
                threads: [],
                events,
                sourceMessages: sourceChat.message,
                messages: targetChat.message,
                hashOf,
            });
            expect(result.events, `messages=${length}, fmIndex=${fmIndex}`).toEqual([
                { ...memoryRecords(["greeting-only"]).events[0], sources: [], greeting, greetingKept },
                {
                    ...memoryRecords(["mixed"]).events[0],
                    sources: [{ messageId: "copy-early", index: 0, hash: '["char","Before"]' }],
                    greeting,
                    greetingKept,
                },
            ]);
        }
    }
});

it("preserves a shared batch across a branch and rewinds a later pure-behind change on existing and batch-created pages", () => {
    const sourceMessages = ["base", "E1", "E2", "E3"].map((id) => message(id, id));
    const events = sourceMessages.map((m, i) => event(m.chatId!, [anchor(m, i)]));
    const [base, first, second, third] = events;
    const batch: PageStamp = {
        ...stamp(second, 2),
        provenance: [first.id, second.id],
        sources: [...first.sources, ...second.sources],
    };
    const existing = change(page("existing"), "Facts", "Before batch", base, 1);
    const created = addPage(new Map(), page("created"), batch);
    const changes: PageChanges = new Map();
    for (const p of [existing, created]) {
        changeSection(changes, p, { heading: "Facts", body: "E1 + E2", kind: "change" }, batch);
    }
    const pages = [...changes.values()].map(({ page }) => change(page, "Facts", "E3 only", third, 3));
    const before = structuredClone(pages);
    const result = inheritedRecords({
        pages,
        events,
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 2),
        hashOf,
    });
    expect(result.events?.map(({ id }) => id)).toEqual(["base", "E1"]);
    expect(
        result.pages?.map(({ id, sections }) => ({ id, body: sections[0]?.body, provenance: sections[0]?.provenance })),
    ).toEqual([
        { id: "existing", body: "E1 + E2", provenance: ["E1"] },
        { id: "created", body: "E1 + E2", provenance: ["E1"] },
    ]);
    // A second branch removes the final contributor even though E2's stamp already stayed behind.
    const further = inheritedRecords({
        pages: result.pages!,
        events: result.events!.map((event) => ({ ...event, createdRevision: 8 })),
        threads: [],
        sourceMessages: sourceMessages.slice(0, 2),
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    expect(further.pages?.map(({ id, sections }) => ({ id, body: sections[0]?.body }))).toEqual([
        { id: "existing", body: "Before batch" },
    ]);
    expect(pages).toEqual(before);
});

it.each(["change", "delete", "older merge", "delete then replace"] as const)(
    "keeps the merged target when a branch rewinds a relationship (%s)",
    async (scenario) => {
        const sourceMessages = [message("m0", "Meet"), message("m1", "Friends"), message("m2", "Rivals")];
        const events = sourceMessages.map((m, i) => event("e" + i, [anchor(m, i)]));
        const pages = ["Ada", "Robert", "Bob"].map((id): MemoryPage => ({
            ...page(id),
            title: id,
            type: "character",
            contextMode: "always",
        }));
        let seq = 0;
        const newId = () => `id-${++seq}`;
        const write = (index: number, name: string, standing: string | null, kind: "create" | "change" | "delete") => {
            const changes: PageChanges = new Map();
            changeRelationship(
                changes,
                pages[0],
                {
                    kind,
                    target: { kind: "page", pageId: name, fallbackName: name },
                    standing,
                },
                { ...stamp(events[index], index + 1), newId },
                pages,
                new Map(),
            );
            pages[0] = changes.get("Ada")!.page;
            return pages[0].history.at(-1)!;
        };
        write(0, "Robert", "Acquaintances", "create");
        write(1, "Robert", "Friends", "change");
        const change = scenario.startsWith("delete")
            ? write(2, "Robert", null, "delete")
            : write(2, "Robert", "Rivals", "change");
        if (scenario === "delete then replace") write(2, "Bob", "Rivals", "create");
        const { changes } = applyPageTool(
            {
                page: (id) => pages.find((p) => p.id === id),
                pages: () => pages,
                events: () => events,
                threads: () => [],
            },
            { kind: "merge", sourceId: "Robert", targetId: "Bob" },
            { now: 4, newId },
        );
        let ada = changes.pages!.find(({ id }) => id === "Ada") ?? pages[0];
        const bob = changes.pages!.find(({ id }) => id === "Bob")!;
        if (scenario === "older merge") {
            // Older stores kept the original target on the writer snapshot followed by a merge marker.
            ada = { ...ada, history: [...pages[0].history, ada.history.at(-1)!] };
            // A later removal leaves only the next snapshot to identify the merge destination.
            ada = applyPageEdit(
                ada,
                { kind: "relationshipDelete", pageId: ada.id, relationshipId: change.relationshipId! },
                { now: 5, newId },
            )!;
        } else {
            expect(ada.history.find(({ id }) => id === change.id)?.relationshipBefore?.target).toMatchObject({
                pageId: "Bob",
            });
        }
        const copy = (messages: Message[]) =>
            inheritedRecords({ pages: [ada, bob], events, threads: [], sourceMessages, messages, hashOf }).pages!;
        expect(copy(sourceMessages)[0].relationships).toEqual(ada.relationships);
        if (scenario === "delete then replace") {
            expect(() => revertChange(ada, change.id, { now: 5, newId })).toThrow(
                expect.objectContaining({ reason: "superseded" }),
            );
        }
        const branch = copy(sourceMessages.slice(0, 2));
        expect(branch[0].relationships).toMatchObject([
            {
                standing: "Friends",
                target: { kind: "page", pageId: "Bob", fallbackName: "Bob" },
                provenance: ["e1"],
                sources: events[1].sources,
            },
        ]);
        expect(branch[0].history.at(-1)?.relationshipBefore).toMatchObject({
            standing: "Acquaintances",
            target: { pageId: "Bob" },
        });
        const { required } = await prepareRetrieval({
            pages: branch,
            events: [],
            threads: [],
            stage: [],
            entries: [],
            window: { start: 0, dropped: new Set() },
            targets: { pages: 1000, flow: 0, events: 0, threads: 0, evidence: 0 },
            settings: normalizeStructuredMemorySettings({}),
        });
        expect(required.items.find(({ id }) => id === "Ada")?.line).toContain("Bob: Friends");
    },
);

it("rewinds structured relationships per relationshipId, maps dropped target pages to names, and flags behind provenance", () => {
    const sourceMessages = ["m0", "m1", "m2"].map((id) => message(id, id));
    const events = sourceMessages.map((m, i) => event(m.chatId!, [anchor(m, i)]));
    const [e0, e1, e2] = events;
    const droppedPage: MemoryPage = {
        ...page("dropped"),
        type: "character",
        title: "Ghost",
        sections: [
            {
                heading: "identity",
                body: "Created behind",
                provenance: ["m1"],
                sources: e1.sources,
                locked: false,
                updatedAt: 2,
            },
        ],
        history: [
            { id: "h-drop", heading: null, before: null, kind: "create", highlighted: false, eventId: "m1", at: 2 },
        ],
    };
    const relA: MemoryRelationship = {
        id: "rel-a",
        target: { kind: "page", pageId: "dropped", fallbackName: "Ghost" },
        standing: "Knows secret",
        locked: false,
        updatedAt: 1,
        provenance: ["m0"],
        sources: e0.sources,
    };
    const relB: MemoryRelationship = {
        id: "rel-b",
        target: { kind: "name", name: "Guard" },
        standing: "After m2",
        locked: false,
        updatedAt: 3,
        provenance: ["m2"],
        sources: e2.sources,
    };
    const ada: MemoryPage = {
        ...page("ada"),
        type: "character",
        title: "Ada",
        sections: [
            {
                heading: "identity",
                body: "Keeper",
                provenance: ["m0"],
                sources: e0.sources,
                locked: false,
                updatedAt: 1,
            },
        ],
        relationships: [relA, relB],
        history: [
            {
                id: "h-b-create",
                heading: "relationships",
                before: null,
                relationshipId: "rel-b",
                relationshipBefore: null,
                kind: "create",
                highlighted: false,
                eventId: "m2",
                at: 3,
            },
            {
                id: "h-a-edit",
                heading: "relationships",
                before: null,
                relationshipId: "rel-a",
                relationshipBefore: {
                    target: { kind: "page", pageId: "dropped", fallbackName: "Ghost" },
                    standing: "Old standing",
                    provenance: ["m0"],
                    sources: e0.sources,
                },
                kind: "edit",
                highlighted: false,
                at: 4,
            },
        ],
    };

    const result = inheritedRecords({
        pages: [ada, droppedPage],
        events,
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    const inheritedAda = result.pages!.find(({ id }) => id === "ada")!;
    // rel-b created by behind event m2 was rewound away; rel-a stayed and converted dropped pageId -> name.
    expect(inheritedAda.relationships).toEqual([
        {
            ...relA,
            target: { kind: "name", name: "Ghost" },
        },
    ]);
    // History entry's relationshipBefore evidence was filtered too.
    expect(inheritedAda.history.map(({ id }) => id)).toEqual(["h-a-edit"]);
    expect(inheritedAda.history[0].relationshipBefore?.sources).toEqual(e0.sources);

    // On a reshaped page, relationships are not rewound and behind provenance flags unsupported.
    const reshapedResult = inheritedRecords({
        pages: [{ ...ada, reshaped: true }, droppedPage],
        events,
        threads: [],
        sourceMessages,
        messages: sourceMessages.slice(0, 1),
        hashOf,
    });
    const reshapedAda = reshapedResult.pages!.find(({ id }) => id === "ada")!;
    expect(reshapedAda.relationships?.find(({ id }) => id === "rel-b")?.unsupported).toBe(true);
});

it("keeps only live location links when branching and reverting an inherited scene", () => {
    const sourceMessages = [message("arrival", "Harbor"), message("move", "Tavern")];
    const events = sourceMessages.map((m, i) => event(m.chatId!, [anchor(m, i)]));
    const arrival = { ...change(newScenePage("scene"), "place", "Harbor", events[0], 1), placePageId: "harbor" };
    const moved = { ...change(arrival, "place", "Tavern", events[1], 2), placePageId: "tavern" };

    const inherit = (messages: Message[], locations: string[]) =>
        inheritedRecords({
            pages: [moved, ...locations.map(page)],
            events,
            threads: [],
            sourceMessages,
            messages,
            hashOf,
        }).pages!.find(({ id }) => id === "scene")!;
    const intact = inherit(sourceMessages, ["harbor", "tavern"]);
    expect(intact.history.at(-1)?.placePageIdBefore).toBe("harbor");

    // After Harbor's page is gone, its name still survives in place history.
    const branch = inherit(sourceMessages.slice(0, 1), ["tavern"]);
    expect(branch.sections).toMatchObject([{ heading: "place", body: "Harbor" }]);
    expect(branch.placePageId).toBeUndefined();

    const copy = inherit(sourceMessages, ["tavern"]);
    expect(copy.placePageId).toBe("tavern");
    const move = copy.history.at(-1)!;
    expect.soft(move.placePageIdBefore).toBeNull();
    const restored = revertChange(copy, move.id, { now: 3, newId: () => "undo" })!.page;
    expect(restored.sections).toMatchObject([{ heading: "place", body: "Harbor" }]);
    expect(restored.placePageId).toBeUndefined();
    expect(moved.history.at(-1)?.placePageIdBefore).toBe("harbor");
});

it("drops post-branch holder acquisitions unless protected or re-granted by crossing events and flags orphaned facts", () => {
    const sourceMessages = [message("m0", "Crossing"), message("m1", "Later branch")];
    let scans = 0;
    const crossing = {
        ...event("e0", [anchor(sourceMessages[0], 0)]),
        knowledge: [
            {
                pageId: "ada",
                get fact() {
                    scans++;
                    return "Shared secret";
                },
                stance: "believes" as const,
                knowers: [],
                quote: "Crossing",
            },
        ],
    };
    const behind = {
        ...event("e1", [anchor(sourceMessages[1], 1)]),
        knowledge: [
            { pageId: "ben", fact: "Shared secret", stance: "knows" as const, knowers: [], quote: "Later branch" },
        ],
    };
    const ada = page("ada");
    const ben = page("ben");
    const unprotected = {
        id: "f-unprotected",
        fact: "Shared secret",
        visibility: "secret" as const,
        holders: [
            { pageId: "ada", stance: "knows" as const, sinceEventId: "e1" },
            { pageId: "ben", stance: "knows" as const, sinceEventId: "e1" },
        ],
        quote: "Crossing",
        provenance: ["e0", "e1"],
        sources: crossing.sources,
        locked: false,
        updatedAt: 2,
    };
    const protectedFact = {
        ...unprotected,
        id: "f-locked",
        locked: true,
        provenance: ["e1"],
    };

    const inherit = (messages: Message[]) =>
        inheritedRecords({
            pages: [ada, ben],
            events: [crossing, behind],
            threads: [],
            facts: [unprotected, protectedFact],
            sourceMessages,
            messages,
            hashOf,
        });
    expect(inherit(sourceMessages).facts).toEqual([unprotected, protectedFact]);
    expect.soft(scans).toBe(0);
    scans = 0;
    const result = inherit(sourceMessages.slice(0, 1));
    expect.soft(scans).toBe(1);
    expect(result.facts).toEqual([
        {
            ...unprotected,
            holders: [{ pageId: "ada", stance: "believes", sinceEventId: "e0" }],
            provenance: ["e0"],
            unsupported: true,
        },
        {
            ...protectedFact,
            holders: [
                { pageId: "ada", stance: "knows" },
                { pageId: "ben", stance: "knows" },
            ],
            provenance: [],
            unsupported: true,
        },
    ]);
});

describe("a branch that rewinds relationships onto targets other rows hold", () => {
    const sourceMessages = ["m0", "m1"].map((id) => message(id, id));
    const [kept, behind] = sourceMessages.map((m, i) => event(m.chatId!, [anchor(m, i)]));
    const standing = (name: string, text: string, marks: Partial<MemoryRelationship> = {}) => ({
        target: { kind: "name" as const, name },
        standing: text,
        provenance: [],
        sources: [],
        ...marks,
    });
    const row = (id: string, name: string, text: string, marks?: Partial<MemoryRelationship>): MemoryRelationship => ({
        ...standing(name, text, marks),
        id,
        locked: false,
        updatedAt: 1,
    });
    let at = 0;
    const entry = (
        relationshipId: string,
        kind: MemoryPageHistoryEntry["kind"],
        relationshipBefore: MemoryPageHistoryEntry["relationshipBefore"],
        by?: MemoryEvent,
    ): MemoryPageHistoryEntry => ({
        id: `${relationshipId}-${kind}`,
        heading: "relationships",
        before: null,
        relationshipId,
        relationshipBefore,
        kind,
        highlighted: false,
        ...(by ? { eventId: by.id } : {}),
        at: ++at,
    });
    const branch = (relationships: MemoryRelationship[], history: MemoryPageHistoryEntry[]) =>
        inheritedRecords({
            pages: [{ ...page("ada"), type: "character", relationships, history }],
            events: [kept, behind],
            threads: [],
            sourceMessages,
            messages: sourceMessages.slice(0, 1),
            hashOf,
        }).pages![0];
    const corrected = { userCorrected: true };

    it.each([
        {
            name: "a deleted relationship whose target a person added again",
            rows: [row("added", "Ben", "Rival", corrected)],
            history: [
                entry("old", "create", null, kept),
                entry("old", "delete", standing("Ben", "Friend", corrected), behind),
                entry("added", "create", null),
            ],
        },
        {
            name: "a corrected relationship that had moved off a target a person then added",
            rows: [row("moved", "Cora", "Partner", corrected), row("added", "Ben", "Rival")],
            history: [
                entry("moved", "create", null, kept),
                entry("moved", "change", standing("Ben", "Friend"), behind),
                entry("moved", "edit", standing("Cora", "Ally")),
                entry("added", "create", null),
            ],
        },
        {
            name: "a deleted relationship on a page a person filled to 64",
            rows: ["added", ...Array.from({ length: 63 }, (_, i) => `other-${i}`)].map((id) => row(id, id, "Known")),
            history: [
                entry("old", "create", null, kept),
                entry("old", "delete", standing("Ben", "Friend", corrected), behind),
                entry("added", "create", null),
            ],
        },
    ])("drops $name, with its history, and keeps every untouched row", ({ rows, history }) => {
        const branched = branch(rows, history);
        const untouched = rows.filter(({ id }) => id !== "moved");
        expect(branched.relationships).toEqual(untouched);
        expect(branched.history.map(({ id }) => id)).toEqual(["added-create"]);
    });

    it("keeps one of two rewound relationships for the same target, and only that one's history", () => {
        const branched = branch(
            [row("second", "Ben", "Enemy")],
            [
                entry("first", "create", null, kept),
                entry("first", "delete", standing("Ben", "Friend"), behind),
                entry("second", "create", null),
                entry("second", "change", standing("Ben", "Rival"), behind),
            ],
        );
        expect(branched.relationships).toHaveLength(1);
        const [{ id, target }] = branched.relationships!;
        expect(target).toEqual({ kind: "name", name: "Ben" });
        expect(branched.history.map(({ relationshipId }) => relationshipId)).toEqual([id]);
    });
});
