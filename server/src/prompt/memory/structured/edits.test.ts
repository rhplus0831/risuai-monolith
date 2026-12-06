// @vitest-environment node
import { expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import {
    coveredMessages,
    memoryAnchorState,
    STRUCTURED_MEMORY_LIMITS,
    type MemoryEvent,
    type MemoryPage,
    type MemoryThread,
    type MemoryThreadState,
} from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import {
    applyEventRelease,
    applyEventRepair,
    applyEventText,
    applyPageEdit,
    addedThread,
    applyThreadEdit,
    flagUnsupportedSections,
    MemoryEditRefusal,
    parseMemoryEdit,
} from "./edits.ts";
import { reconcileEvents } from "./reconcile.ts";

const page: MemoryPage = {
    id: "p",
    type: "location",
    title: "Gate",
    aliases: [],
    contextMode: "auto",
    sections: [{ heading: "Facts", body: "Closed", provenance: ["e"], sources: [], locked: false, updatedAt: 7 }],
    links: [],
    history: [{ id: "h", heading: "Facts", before: null, kind: "edit", highlighted: false, at: 7 }],
};
const stamp = { now: 20, newId: () => "edit-id" };

it("accepts trimmed event titles and intact summaries at their limits and refuses blank or oversized text", () => {
    const title = "t".repeat(STRUCTURED_MEMORY_LIMITS.eventTitleChars);
    const summary = `\n${"s".repeat(STRUCTURED_MEMORY_LIMITS.eventSummaryChars - 2)}\n`;
    const edit = { kind: "eventText", eventId: "e", title, summary };
    expect(parseMemoryEdit({ ...edit, title: ` ${title} ` })).toEqual(edit);
    for (const invalid of [
        { title: " \n\t" },
        { summary: " \n\t" },
        { title: `${title}x` },
        { summary: `${summary}x` },
    ]) {
        expect(parseMemoryEdit({ ...edit, ...invalid }), JSON.stringify(invalid)).toBeNull();
    }
});

it("corrects only an event's title, summary and user mark while preserving evidence and repair state", () => {
    const event: MemoryEvent = {
        ...memoryRecords(["e"]).events[0],
        createdRevision: 7,
        status: "stale",
        staleReason: "changed",
        sources: [{ messageId: "m", index: 2, hash: "recorded" }],
        keptState: "accepted sources",
        pendingPatch: { targets: [{ pageId: "p", reason: "Gate changed" }] },
        rerecord: true,
        grade: 3,
        pinned: true,
        suppressed: true,
    };
    const before = structuredClone(event);
    expect(
        applyEventText(event, { kind: "eventText", eventId: "e", title: "Gate closed", summary: "It stayed shut." }),
    ).toEqual({ ...before, title: "Gate closed", summary: "It stayed shut.", userCorrected: true });
    expect(event).toEqual(before);
});

it("refuses corrections to retracted events as invalid even when the text is unchanged", () => {
    const event: MemoryEvent = {
        ...memoryRecords(["e"]).events[0],
        createdRevision: 1,
        status: "retracted",
    };
    for (const title of ["Correction", event.title]) {
        expect(() => applyEventText(event, { kind: "eventText", eventId: "e", title, summary: event.summary })).toThrow(
            expect.objectContaining({ reason: "invalid" }),
        );
    }
});

it("leaves equal event text and releases of unmarked events unchanged", () => {
    const event = { ...memoryRecords(["e"]).events[0], createdRevision: 1 };
    const edit = { kind: "eventText" as const, eventId: "e", title: event.title, summary: event.summary };
    expect(applyEventText(event, edit)).toBeNull();
    expect(applyEventText({ ...event, userCorrected: true }, edit)).toBeNull();
    expect(applyEventRelease(event)).toBeNull();
});

it("releases only the event correction mark and keeps the corrected text and other fields", () => {
    const event: MemoryEvent = {
        ...memoryRecords(["e"]).events[0],
        createdRevision: 7,
        title: "Corrected title",
        summary: "Corrected summary",
        sources: [{ messageId: "m", index: 2, hash: "recorded" }],
        keptState: "accepted sources",
        rerecord: true,
        grade: 3,
        pinned: true,
    };
    expect(parseMemoryEdit({ kind: "eventRelease", eventId: "e" })).toEqual({ kind: "eventRelease", eventId: "e" });
    const marked = { ...event, userCorrected: true as const };
    expect(applyEventRelease(marked)).toEqual(event);
    expect(marked.userCorrected).toBe(true);
});

it("parses trimmed section additions at the text limits and refuses blank or oversized text", () => {
    const edit = {
        kind: "sectionAdd",
        pageId: "p",
        heading: "h".repeat(STRUCTURED_MEMORY_LIMITS.labelChars),
        body: "b".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars),
    };
    expect(parseMemoryEdit({ ...edit, heading: ` ${edit.heading} ` })).toEqual(edit);
    for (const field of ["heading", "body"] as const) {
        for (const value of [" \n\t", `${edit[field]}x`]) {
            expect(parseMemoryEdit({ ...edit, [field]: value }), field).toBeNull();
        }
    }
});

it("appends a personally corrected section with empty evidence and eventless edit history", () => {
    const note: MemoryPage = { ...page, type: "note" };
    const edit = parseMemoryEdit({ kind: "sectionAdd", pageId: "p", heading: "  Route  ", body: "Bring a map." });
    if (!edit || edit.kind !== "sectionAdd") throw new Error("A valid section addition was refused");
    expect(applyPageEdit(note, edit, stamp)).toStrictEqual({
        ...note,
        sections: [
            ...note.sections,
            {
                heading: "Route",
                body: "Bring a map.",
                provenance: [],
                sources: [],
                locked: false,
                userCorrected: true,
                updatedAt: 20,
            },
        ],
        history: [
            ...note.history,
            { id: "edit-id", heading: "Route", before: null, kind: "edit", highlighted: false, at: 20 },
        ],
    });
});

it("refuses added sections on scene pages, invalid typed slots, duplicate headings and full pages", () => {
    const edit = { kind: "sectionAdd", pageId: "p", heading: "Route", body: "Bring a map." } as const;
    const note: MemoryPage = { ...page, type: "note" };
    const full = {
        ...note,
        sections: Array.from({ length: STRUCTURED_MEMORY_LIMITS.sectionsPerPage }, (_, i) => ({
            ...note.sections[0],
            heading: `Section ${i}`,
        })),
    };
    const cases: [MemoryPage, typeof edit | { kind: "sectionAdd"; pageId: string; heading: string; body: string }][] = [
        [{ ...page, type: "character" }, edit],
        [page, edit],
        [
            { ...page, type: "character", sections: [] },
            { kind: "sectionAdd", pageId: "p", heading: "relationships", body: "- Ben: Ally" },
        ],
        [{ ...page, type: "scene" }, edit],
        [{ ...note, sections: [{ ...note.sections[0], heading: "Route" }] }, edit],
        [full, edit],
    ];
    for (const [targetPage, candidateEdit] of cases) {
        expect(() => applyPageEdit(targetPage, candidateEdit, stamp)).toThrow(
            expect.objectContaining({ reason: "invalid", constructor: MemoryEditRefusal }),
        );
    }
});

it("changes locks without history, marks and clears user grades, and keeps the scene context mode", () => {
    const locked = applyPageEdit(page, { kind: "sectionLock", pageId: "p", heading: "Facts", locked: true }, stamp)!;
    expect(locked).toEqual({ ...page, sections: [{ ...page.sections[0], locked: true }] });
    expect(
        parseMemoryEdit({ kind: "page", pageId: "p", grade: 0, gradeByUser: false, type: "scene", id: "forged" }),
    ).toEqual({ kind: "page", pageId: "p", grade: 0 });
    const graded = applyPageEdit(page, { kind: "page", pageId: "p", grade: 0 }, stamp)!;
    expect(graded).toEqual({ ...page, grade: 0, gradeByUser: true });
    expect(applyPageEdit(graded, { kind: "page", pageId: "p", grade: null }, stamp)).toEqual(page);
    expect(applyPageEdit(page, { kind: "page", pageId: "p", contextMode: "never" }, stamp)).toEqual({
        ...page,
        contextMode: "never",
    });
    const scene: MemoryPage = { ...page, type: "scene", contextMode: "always", participants: [] };
    for (const contextMode of ["auto", "never"] as const)
        expect(() => applyPageEdit(scene, { kind: "page", pageId: "p", contextMode }, stamp)).toThrow(
            MemoryEditRefusal,
        );
    expect(scene.contextMode).toBe("always");
});

it("lets threads enter every state and removes closing evidence when an ended thread reopens", () => {
    const states: MemoryThreadState[] = ["open", "progress", "partial", "done", "cancelled", "paused"];
    for (const from of states) {
        const ended = from === "done" || from === "cancelled";
        const thread: MemoryThread = {
            id: "t",
            title: "Promise",
            who: ["p"],
            state: from,
            openedBy: "opening",
            ...(ended ? { closedBy: "closing" } : {}),
        };
        for (const state of states) {
            expect(
                parseMemoryEdit({
                    kind: "thread",
                    threadId: "t",
                    state,
                    who: [],
                    openedBy: "forged",
                    closedBy: "forged",
                }),
            ).toEqual({ kind: "thread", threadId: "t", state });
            const expected: MemoryThread = { ...thread, state };
            if (ended && state !== "done" && state !== "cancelled") delete expected.closedBy;
            expect(applyThreadEdit(thread, { kind: "thread", threadId: "t", state })).toEqual(
                state === from ? null : expected,
            );
        }
        expect(thread.closedBy).toBe(ended ? "closing" : undefined);
    }
});

const promiseThread = memoryRecords(["t"]).threads[0];

it("trims and applies a title-only casing change at the title limit", () => {
    const title = "T".repeat(STRUCTURED_MEMORY_LIMITS.threadTitleChars);
    const thread = { ...promiseThread, title: title.toLowerCase() };
    const edit = { kind: "thread", threadId: thread.id, title } as const;

    expect(parseMemoryEdit({ ...edit, title: `  ${title}\n` })).toStrictEqual(edit);
    expect(applyThreadEdit(thread, edit, [thread])).toStrictEqual({ ...thread, title });
});

it("changes a thread's state, title and reminder together when the resulting state is ended", () => {
    const other: MemoryThread = { ...promiseThread, id: "other", title: "The sealed letter" };
    const edit = {
        kind: "thread",
        threadId: promiseThread.id,
        state: "done",
        title: "The sealed letter",
        reminder: "never",
    } as const;

    expect(parseMemoryEdit(edit)).toStrictEqual(edit);
    expect(applyThreadEdit(promiseThread, edit, [promiseThread, other])).toStrictEqual({
        ...promiseThread,
        state: "done",
        title: "The sealed letter",
        reminder: "never",
    });
});

it("refuses a rename to another unresolved thread's title after trimming and lowercasing", () => {
    const other: MemoryThread = { ...promiseThread, id: "other", title: "  THE SEALED LETTER ", state: "paused" };
    const edit = { kind: "thread", threadId: promiseThread.id, title: "The sealed letter" } as const;

    expect(() => applyThreadEdit(promiseThread, edit, [promiseThread, other])).toThrow(
        expect.objectContaining({ reason: "duplicateThreadTitle", constructor: MemoryEditRefusal }),
    );
});

it("refuses reopening an ended thread whose title is used by another unresolved thread", () => {
    const ended: MemoryThread = { ...promiseThread, id: "ended", state: "done", closedBy: "closing" };
    const edit = { kind: "thread", threadId: ended.id, state: "open" } as const;

    expect(() => applyThreadEdit(ended, edit, [ended, promiseThread])).toThrow(
        expect.objectContaining({ reason: "duplicateThreadTitle", constructor: MemoryEditRefusal }),
    );
});

it("applies a reminder-only edit beside an existing duplicate unresolved title", () => {
    const other: MemoryThread = { ...promiseThread, id: "other" };
    const edit = { kind: "thread", threadId: promiseThread.id, reminder: "never" } as const;

    expect(applyThreadEdit(promiseThread, edit, [promiseThread, other])).toStrictEqual({
        ...promiseThread,
        reminder: "never",
    });
});

it("allows an unresolved thread to take a title used by done and cancelled threads", () => {
    const title = "The sealed letter";
    const done: MemoryThread = { ...promiseThread, id: "done", title, state: "done" };
    const cancelled: MemoryThread = { ...promiseThread, id: "cancelled", title, state: "cancelled" };
    const edit = { kind: "thread", threadId: promiseThread.id, title } as const;

    expect(applyThreadEdit(promiseThread, edit, [promiseThread, done, cancelled])).toStrictEqual({
        ...promiseThread,
        title,
    });
});

it.each([
    ["a blank thread title", " \n"],
    ["an over-limit thread title", "t".repeat(STRUCTURED_MEMORY_LIMITS.threadTitleChars + 1)],
])("treats %s as malformed even with a valid state change", (_label, title) => {
    expect(parseMemoryEdit({ kind: "thread", threadId: promiseThread.id, state: "paused", title })).toBeNull();
});

it("returns no change when a title-only edit trims to the stored title", () => {
    const other: MemoryThread = { ...promiseThread, id: "other" };
    const edit = { kind: "thread", threadId: promiseThread.id, title: promiseThread.title } as const;

    expect(parseMemoryEdit({ ...edit, title: `  ${promiseThread.title}\n` })).toStrictEqual(edit);
    expect(applyThreadEdit(promiseThread, edit, [promiseThread, other])).toBeNull();
});

it('stores "never" over an existing reminder anchor', () => {
    const thread: MemoryThread = { ...promiseThread, reminder: { from: "earlier-message" } };
    const edit = { kind: "thread", threadId: thread.id, reminder: "never" } as const;
    expect(parseMemoryEdit(edit)).toStrictEqual(edit);
    expect(applyThreadEdit(thread, edit)).toStrictEqual({ ...promiseThread, reminder: "never" });
});

it('removes the stored reminder field when turned "on"', () => {
    const thread: MemoryThread = { ...promiseThread, reminder: "never" };
    const edit = { kind: "thread", threadId: thread.id, reminder: "on" } as const;
    expect(parseMemoryEdit(edit)).toStrictEqual(edit);
    expect(applyThreadEdit(thread, edit)).toStrictEqual(promiseThread);
});

it("sets a new reminder anchor while leaving the thread state alone", () => {
    const thread: MemoryThread = { ...promiseThread, reminder: { from: "earlier-message" } };
    const edit = { kind: "thread", threadId: thread.id, reminder: { from: "later-message" } } as const;
    expect(parseMemoryEdit(edit)).toStrictEqual(edit);
    expect(applyThreadEdit(thread, edit)).toStrictEqual({ ...promiseThread, reminder: { from: "later-message" } });
});

it('leaves a reminder disabled when an anchor is set over "never"', () => {
    const thread: MemoryThread = { ...promiseThread, reminder: "never" };
    const edit = { kind: "thread", threadId: thread.id, reminder: { from: "later-message" } } as const;
    expect(applyThreadEdit(thread, edit)).toBeNull();
});

it("applies a thread state change and a reminder anchor together", () => {
    const edit = { kind: "thread", threadId: promiseThread.id, state: "paused", reminder: { from: "turn-2" } } as const;
    expect(parseMemoryEdit(edit)).toStrictEqual(edit);
    expect(applyThreadEdit(promiseThread, edit)).toStrictEqual({
        ...promiseThread,
        state: "paused",
        reminder: { from: "turn-2" },
    });
});

it("refuses a thread edit with neither a state nor a reminder", () => {
    expect(parseMemoryEdit({ kind: "thread", threadId: promiseThread.id })).toBeNull();
});

it("refuses an invalid reminder anchor even with a valid state change", () => {
    expect(
        parseMemoryEdit({ kind: "thread", threadId: promiseThread.id, state: "paused", reminder: { from: ".." } }),
    ).toBeNull();
});

it("clears closing evidence when a thread is reopened with a reminder change", () => {
    const thread: MemoryThread = { ...promiseThread, state: "done", closedBy: "closing" };
    const edit = { kind: "thread", threadId: thread.id, state: "open", reminder: "never" } as const;
    expect(applyThreadEdit(thread, edit)).toStrictEqual({ ...promiseThread, state: "open", reminder: "never" });
});

it("keeps only the seen source state, marks rerecord without replacing evidence, and makes retraction final", () => {
    const original: Message[] = [
        { chatId: "u", role: "user", data: "Question" },
        { chatId: "a", role: "char", data: "Answer" },
    ];
    const event = {
        ...memoryRecords(["e"]).events[0],
        createdRevision: 1,
        sources: original.map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
    };
    const changed = [original[0], { ...original[1], data: "Edited" }];
    const state = memoryAnchorState(event.sources, changed, messageSourceHash);
    const keep = { kind: "event" as const, eventId: "e", repair: "keep" as const, state };
    expect(parseMemoryEdit({ ...keep, status: "retracted", sources: [] })).toEqual(keep);
    expect(parseMemoryEdit({ kind: "event", eventId: "e", repair: "keep" })).toBeNull();
    expect(() => applyEventRepair(event, keep, original, messageSourceHash)).toThrow(
        expect.objectContaining({ reason: "changed" }),
    );
    const kept = applyEventRepair(event, keep, changed, messageSourceHash)!;
    expect(kept).toEqual({ ...event, keptState: state });
    expect([...coveredMessages(reconcileEvents([kept], changed)).messages]).toEqual(["u", "a"]);
    expect(reconcileEvents([kept], [original[0], { ...original[1], data: "Edited again" }])[0]).toMatchObject({
        status: "stale",
        staleReason: "changed",
    });
    const rerecord = { kind: "event" as const, eventId: "e", repair: "rerecord" as const };
    const marked = applyEventRepair(event, rerecord, changed, messageSourceHash)!;
    expect(marked).toEqual({ ...event, rerecord: true });
    expect(() => applyEventRepair(event, rerecord, [changed[1], changed[0]], messageSourceHash)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );
    const retracted = applyEventRepair(
        { ...marked, pendingPatch: { targets: [{ pageId: "p", reason: "Gate changed" }] } },
        { kind: "event", eventId: "e", repair: "retract" },
        changed,
        messageSourceHash,
    )!;
    expect(retracted).toEqual({ ...event, status: "retracted" });
    expect(retracted).not.toHaveProperty("pendingPatch");
    for (const edit of [keep, rerecord])
        expect(() => applyEventRepair(retracted, edit, changed, messageSourceHash)).toThrow(
            expect.objectContaining({ reason: "invalid" }),
        );
    expect(event).not.toHaveProperty("rerecord");
});

it("parses a closed section keep and preserves text, evidence sources and marks while dropping only retracted provenance", () => {
    const edit = { kind: "sectionKeep" as const, pageId: "p", heading: "Facts", preserve: true };
    expect(parseMemoryEdit({ ...edit, body: "forged", unsupported: true, provenance: ["forged"] })).toEqual(edit);
    for (const invalid of [
        { ...edit, preserve: undefined },
        { ...edit, preserve: "true" },
        { ...edit, heading: null },
    ])
        expect(parseMemoryEdit(invalid)).toBeNull();
    const flagged: MemoryPage = {
        ...page,
        sections: [
            {
                ...page.sections[0],
                unsupported: true,
                disputed: true,
                locked: true,
                pinned: true,
                suppressed: true,
                provenance: ["dead", "active", "stale", "unknown", "dead"],
                sources: [{ messageId: "removed", index: 1, hash: "recorded" }],
            },
        ],
    };
    const events = [
        { id: "dead", status: "retracted" as const },
        { id: "active", status: "active" as const },
        { id: "stale", status: "stale" as const },
    ];
    const { unsupported, ...section } = flagged.sections[0];
    for (const preserve of [true, false]) {
        expect(applyPageEdit(flagged, { ...edit, preserve }, stamp, events)).toEqual({
            ...flagged,
            sections: [
                {
                    ...section,
                    provenance: ["active", "stale", "unknown"],
                    ...(preserve ? { userCorrected: true } : {}),
                },
            ],
        });
    }
    expect(flagged.sections[0].unsupported).toBe(true);
});

it("releases a corrected section by removing its mark alone, and changes nothing of an unmarked one", () => {
    const edit = { kind: "sectionRelease" as const, pageId: "p", heading: "Facts" };
    expect(parseMemoryEdit({ ...edit, userCorrected: true, body: "forged", locked: false })).toEqual(edit);
    expect(parseMemoryEdit({ ...edit, heading: null })).toBeNull();
    const marked: MemoryPage = {
        ...page,
        sections: [
            { ...page.sections[0], userCorrected: true, unsupported: true, locked: true, pinned: true },
            { ...page.sections[0], heading: "Other", userCorrected: true },
        ],
    };
    const { userCorrected, ...released } = marked.sections[0];
    expect(applyPageEdit(marked, edit, stamp)).toEqual({ ...marked, sections: [released, marked.sections[1]] });
    expect(marked.sections[0].userCorrected).toBe(true);
    expect(applyPageEdit(page, edit, stamp)).toBeNull();
    expect(() => applyPageEdit(marked, { ...edit, heading: "Gone" }, stamp)).toThrow(
        expect.objectContaining({ reason: "sectionGone" }),
    );
});

it("keeps only flagged sections, never clears a prior correction, refuses a missing heading, and leaves body edits flagged", () => {
    const keep = { kind: "sectionKeep" as const, pageId: "p", heading: "Facts", preserve: false };
    for (const preserve of [false, true]) expect(applyPageEdit(page, { ...keep, preserve }, stamp)).toBeNull();
    const flagged: MemoryPage = {
        ...page,
        sections: [{ ...page.sections[0], unsupported: true, userCorrected: true }],
    };
    const { unsupported, ...section } = flagged.sections[0];
    expect(applyPageEdit(flagged, keep, stamp)).toEqual({ ...flagged, sections: [section] });
    expect(() => applyPageEdit(flagged, { ...keep, heading: "Gone" }, stamp)).toThrow(
        expect.objectContaining({ reason: "sectionGone" }),
    );
    const edited = applyPageEdit(
        flagged,
        { kind: "section", pageId: "p", heading: "Facts", body: "Person's wording" },
        stamp,
    )!;
    expect(edited.sections[0]).toEqual({ ...flagged.sections[0], body: "Person's wording", updatedAt: 20 });
});

it("keeps the shown greeting without rewriting the event or its pending repairs", () => {
    const greeting = { fmIndex: -1, hash: "recorded" };
    const current = { fmIndex: 0, hash: "shown" };
    const event: MemoryEvent = {
        ...memoryRecords(["e"]).events[0],
        createdRevision: 1,
        greeting,
        greetingKept: { fmIndex: -1, hash: "previously accepted" },
        status: "stale",
        staleReason: "changed",
        rerecord: true,
        suppressed: true,
    };
    const before = structuredClone(event);
    const edit = { kind: "event" as const, eventId: "e", repair: "keepGreeting" as const, greeting: current };
    expect(parseMemoryEdit({ ...edit, status: "active", sources: [], rerecord: false })).toEqual(edit);
    expect(applyEventRepair(event, edit, [], messageSourceHash, true, current)).toEqual({
        ...before,
        greetingKept: current,
    });
    expect(event).toEqual(before);
});

it("refuses a moved greeting or an event with no keepable greeting", () => {
    const greeting = { fmIndex: -1, hash: "recorded" };
    const shown = { fmIndex: 0, hash: "shown" };
    const event = { ...memoryRecords(["e"]).events[0], createdRevision: 1, greeting };
    const edit = { kind: "event" as const, eventId: "e", repair: "keepGreeting" as const, greeting: shown };
    for (const current of [
        { ...shown, fmIndex: 1 },
        { ...shown, hash: "changed again" },
    ]) {
        expect(() => applyEventRepair(event, edit, [], messageSourceHash, true, current)).toThrow(
            expect.objectContaining({ reason: "changed" }),
        );
    }
    for (const invalid of [
        { ...memoryRecords(["e"]).events[0], createdRevision: 1 },
        { ...event, status: "retracted" as const },
    ]) {
        expect(() => applyEventRepair(invalid, edit, [], messageSourceHash, true, shown)).toThrow(
            expect.objectContaining({ reason: "invalid" }),
        );
    }
    expect(() => applyEventRepair(event, edit, [], messageSourceHash, false, null)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );
});

it("parses a thread to add with a trimmed title, distinct page ids and an optional reminder anchor", () => {
    expect(parseMemoryEdit({ kind: "threadAdd", title: "  The sealed letter \n" })).toEqual({
        kind: "threadAdd",
        title: "The sealed letter",
        who: [],
    });
    const full = { kind: "threadAdd", title: "t".repeat(STRUCTURED_MEMORY_LIMITS.threadTitleChars), who: ["a", "b"] };
    expect(parseMemoryEdit({ ...full, reminder: { from: "turn-2" }, state: "done", id: "forged" })).toEqual({
        ...full,
        reminder: { from: "turn-2" },
    });
    for (const broken of [
        { title: " \n" },
        { title: `${full.title}x` },
        { title: 1 },
        { who: "a" },
        { who: ["a", "a"] },
        { who: [".."] },
        { who: Array.from({ length: STRUCTURED_MEMORY_LIMITS.pageRefsPerItem + 1 }, (_, index) => `p${index}`) },
        { reminder: "never" },
        { reminder: { from: ".." } },
    ]) {
        expect(parseMemoryEdit({ ...full, ...broken }), JSON.stringify(broken).slice(0, 60)).toBeNull();
    }
});

it("adds an open thread with no opening event and refuses unknown pages, the scene and a standing title", () => {
    const pages = [
        { id: "mira", type: "character" },
        { id: "stage", type: "scene" },
    ] as const;
    const stamp = { now: 200, newId: () => "made" };
    const add = { kind: "threadAdd" as const, title: "The sealed letter", who: ["mira"] };
    expect(addedThread(add, pages, [], stamp)).toStrictEqual({
        id: "made",
        title: "The sealed letter",
        who: ["mira"],
        state: "open",
    });
    expect(addedThread({ ...add, who: [], reminder: { from: "turn-2" } }, pages, [], stamp)).toStrictEqual({
        id: "made",
        title: "The sealed letter",
        who: [],
        state: "open",
        reminder: { from: "turn-2" },
    });
    for (const who of [["gone"], ["stage"], ["mira", "gone"]]) {
        expect(() => addedThread({ ...add, who }, pages, [], stamp), who.join()).toThrow(
            expect.objectContaining({ reason: "invalid", constructor: MemoryEditRefusal }),
        );
    }
    for (const state of ["open", "progress", "partial", "paused"] as const) {
        expect(() => addedThread(add, pages, [{ title: " the SEALED letter", state }], stamp), state).toThrow(
            expect.objectContaining({ reason: "duplicateThreadTitle", constructor: MemoryEditRefusal }),
        );
    }
    for (const state of ["done", "cancelled"] as const) {
        expect(addedThread(add, pages, [{ title: "The sealed letter", state }], stamp).id, state).toBe("made");
    }
});

it("parses and applies relationshipAdd, Edit, Lock, Keep, Release, and Delete with lazy conversion and flagUnsupportedSections", () => {
    const legacyChar: MemoryPage = {
        id: "ada",
        type: "character",
        title: "Ada",
        aliases: [],
        contextMode: "auto",
        sections: [
            { heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 },
            {
                heading: "relationships",
                body: "- Ben: Rival",
                provenance: ["e0"],
                sources: [],
                locked: false,
                updatedAt: 2,
            },
        ],
        links: [],
        history: [],
    };
    const ben: MemoryPage = {
        id: "ben",
        type: "character",
        title: "Captain Ben",
        aliases: ["Ben"],
        contextMode: "auto",
        sections: [],
        links: [],
        history: [],
    };
    const scene: MemoryPage = { ...ben, id: "scene", type: "scene", title: "Scene", aliases: [] };
    const livePages = [legacyChar, ben, scene];

    // Validations on parseMemoryEdit
    expect(
        parseMemoryEdit({
            kind: "relationshipAdd",
            pageId: "ada",
            target: { kind: "name", name: "  Gatekeeper  " },
            standing: "x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars),
        }),
    ).toEqual({
        kind: "relationshipAdd",
        pageId: "ada",
        target: { kind: "name", name: "Gatekeeper" },
        standing: "x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars),
    });
    for (const bad of [
        { kind: "relationshipAdd", pageId: "ada", target: { kind: "page", pageId: "" }, standing: "Ally" },
        { kind: "relationshipAdd", pageId: "ada", target: { kind: "name", name: "  " }, standing: "Ally" },
        { kind: "relationshipAdd", pageId: "ada", target: { kind: "name", name: "NPC" }, standing: "   " },
        {
            kind: "relationshipAdd",
            pageId: "ada",
            target: { kind: "name", name: "NPC" },
            standing: "x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars + 1),
        },
        { kind: "relationshipEdit", pageId: "ada", relationshipId: "r1" },
        { kind: "relationshipLock", pageId: "ada", relationshipId: "r1", locked: "yes" },
        { kind: "relationshipKeep", pageId: "ada", relationshipId: "r1", preserve: "yes" },
    ]) {
        expect(parseMemoryEdit(bad), JSON.stringify(bad)).toBeNull();
    }

    let seq = 0;
    const relStamp = { now: 100, newId: () => `id-${++seq}` };

    // relationshipAdd lazily converts the legacy relationships section and allows up to 4,000 chars.
    const longStanding = "y".repeat(2500);
    const added = applyPageEdit(
        legacyChar,
        {
            kind: "relationshipAdd",
            pageId: "ada",
            target: { kind: "name", name: "Gatekeeper" },
            standing: longStanding,
        },
        relStamp,
        [],
        livePages,
    )!;
    expect(added.sections.map((s) => s.heading)).toEqual(["identity"]);
    expect(added.relationships).toHaveLength(2);
    expect(added.relationships![0]).toMatchObject({
        target: { kind: "page", pageId: "ben", fallbackName: "Captain Ben" },
        standing: "Rival",
    });
    expect(added.relationships![1]).toMatchObject({
        target: { kind: "name", name: "Gatekeeper" },
        standing: longStanding,
        userCorrected: true,
        locked: false,
    });
    expect(added.history.at(-1)).toMatchObject({
        heading: "relationships",
        before: null,
        relationshipId: added.relationships![1].id,
        relationshipBefore: null,
        kind: "edit",
    });

    // Duplicate target, self target, scene target, non-character page, and capacity cap are refused.
    expect(() =>
        applyPageEdit(
            added,
            { kind: "relationshipAdd", pageId: "ada", target: { kind: "page", pageId: "ben" }, standing: "Dup" },
            relStamp,
            [],
            livePages,
        ),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));
    for (const badTarget of [
        { kind: "page" as const, pageId: "ada" },
        { kind: "page" as const, pageId: "scene" },
        { kind: "page" as const, pageId: "missing" },
    ]) {
        expect(() =>
            applyPageEdit(
                added,
                { kind: "relationshipAdd", pageId: "ada", target: badTarget, standing: "Bad" },
                relStamp,
                [],
                livePages,
            ),
        ).toThrow(expect.objectContaining({ reason: "invalid" }));
    }
    expect(() =>
        applyPageEdit(
            page,
            { kind: "relationshipAdd", pageId: "p", target: { kind: "name", name: "NPC" }, standing: "Nope" },
            relStamp,
            [],
            livePages,
        ),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));
    const fullPage: MemoryPage = {
        ...added,
        relationships: Array.from({ length: STRUCTURED_MEMORY_LIMITS.relationshipsPerPage }, (_, i) => ({
            id: `r-${i}`,
            target: { kind: "name", name: `NPC ${i}` },
            standing: "S",
            locked: false,
            updatedAt: 1,
            provenance: [],
            sources: [],
        })),
    };
    expect(() =>
        applyPageEdit(
            fullPage,
            { kind: "relationshipAdd", pageId: "ada", target: { kind: "name", name: "Overflow" }, standing: "Nope" },
            relStamp,
            [],
            livePages,
        ),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));

    // relationshipEdit updates standing, links name -> page, clears disputed, and records history.
    const npcId = added.relationships![1].id;
    const disputedPage: MemoryPage = {
        ...added,
        relationships: added.relationships!.map((r) => (r.id === npcId ? { ...r, disputed: true } : r)),
    };
    const edited = applyPageEdit(
        disputedPage,
        { kind: "relationshipEdit", pageId: "ada", relationshipId: npcId, standing: "Trusted guard" },
        relStamp,
        [],
        livePages,
    )!;
    expect(edited.relationships![1].standing).toBe("Trusted guard");
    expect(edited.relationships![1].disputed).toBeUndefined();
    expect(edited.history.at(-1)?.relationshipBefore?.disputed).toBe(true);
    expect(
        applyPageEdit(
            edited,
            { kind: "relationshipEdit", pageId: "ada", relationshipId: npcId, standing: "Trusted guard" },
            relStamp,
            [],
            livePages,
        ),
    ).toBeNull();

    // Lock, flagUnsupportedSections, Keep, Release, Delete
    const locked = applyPageEdit(
        edited,
        { kind: "relationshipLock", pageId: "ada", relationshipId: npcId, locked: true },
        relStamp,
    )!;
    expect(locked.relationships![1].locked).toBe(true);
    expect(
        applyPageEdit(
            locked,
            { kind: "relationshipLock", pageId: "ada", relationshipId: npcId, locked: true },
            relStamp,
        ),
    ).toBeNull();

    const withProv: MemoryPage = {
        ...locked,
        relationships: locked.relationships!.map((r) => (r.id === npcId ? { ...r, provenance: ["e-dead"] } : r)),
    };
    const [flagged] = flagUnsupportedSections([withProv], [{ id: "e-dead", status: "retracted" }]);
    expect(flagged.relationships![1].unsupported).toBe(true);

    const released = applyPageEdit(
        flagged,
        { kind: "relationshipRelease", pageId: "ada", relationshipId: npcId },
        relStamp,
    )!;
    expect(released.relationships![1].userCorrected).toBeUndefined();
    const kept = applyPageEdit(
        released,
        { kind: "relationshipKeep", pageId: "ada", relationshipId: npcId, preserve: true },
        relStamp,
        [{ id: "e-dead", status: "retracted" }],
    )!;
    expect(kept.relationships![1].unsupported).toBeUndefined();
    expect(kept.relationships![1].provenance).toEqual([]);
    expect(kept.relationships![1].userCorrected).toBe(true);

    const deleted = applyPageEdit(
        kept,
        { kind: "relationshipDelete", pageId: "ada", relationshipId: npcId },
        relStamp,
    )!;
    expect(deleted.relationships).toHaveLength(1);
    expect(deleted.history.at(-1)?.relationshipBefore?.standing).toBe("Trusted guard");
});

it("adds missing character slots, deletes non-scene sections with history snapshots, and edits scene.placePageId and page.links", () => {
    const hero: MemoryPage = {
        id: "hero",
        type: "character",
        title: "Hero",
        aliases: [],
        contextMode: "auto",
        sections: [
            {
                heading: "identity",
                body: "Scout",
                provenance: ["e1"],
                sources: [{ messageId: "m1", hash: "h1", index: 1 }],
                locked: false,
                disputed: true,
                updatedAt: 5,
            },
        ],
        links: [],
        history: [],
    };
    const harbor: MemoryPage = { ...hero, id: "harbor", type: "location", title: "Harbor", sections: [] };
    const scene: MemoryPage = { ...hero, id: "scene", type: "scene", title: "Scene", sections: [], participants: [] };
    const live = [hero, harbor, scene];

    // Character prose slots allow adding missing identity or currentState, while entry slots remain rejected for sectionAdd.
    const addedState = applyPageEdit(
        hero,
        { kind: "sectionAdd", pageId: "hero", heading: "currentState", body: "At the lighthouse" },
        stamp,
    )!;
    expect(addedState.sections.map(({ heading }) => heading)).toEqual(["identity", "currentState"]);
    expect(() =>
        applyPageEdit(
            hero,
            { kind: "sectionAdd", pageId: "hero", heading: "goals", body: "Reach the lighthouse" },
            stamp,
        ),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));

    // Deleting a non-scene section removes it and preserves marks & evidence in edit history.
    const parsedDel = parseMemoryEdit({ kind: "sectionDelete", pageId: "hero", heading: "identity" });
    expect(parsedDel).toEqual({ kind: "sectionDelete", pageId: "hero", heading: "identity" });
    if (!parsedDel || parsedDel.kind !== "sectionDelete") throw new Error("Expected sectionDelete edit");
    const removed = applyPageEdit(addedState, parsedDel, stamp)!;
    expect(removed.sections.map(({ heading }) => heading)).toEqual(["currentState"]);
    expect(removed.history.at(-1)).toMatchObject({
        heading: "identity",
        kind: "edit",
        before: { body: "Scout", provenance: ["e1"], disputed: true },
    });
    expect(() => applyPageEdit(scene, { kind: "sectionDelete", pageId: "scene", heading: "place" }, stamp)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );
    expect(() => applyPageEdit(removed, parsedDel, stamp)).toThrow(expect.objectContaining({ reason: "sectionGone" }));

    // Scene placePageId & page.links validation.
    const linkedScene = applyPageEdit(
        scene,
        { kind: "page", pageId: "scene", placePageId: "harbor" },
        stamp,
        [],
        live,
    )!;
    expect(linkedScene.placePageId).toBe("harbor");
    expect(
        applyPageEdit(linkedScene, { kind: "page", pageId: "scene", placePageId: null }, stamp, [], live)!.placePageId,
    ).toBeUndefined();
    expect(() =>
        applyPageEdit(scene, { kind: "page", pageId: "scene", placePageId: "scene" }, stamp, [], live),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(() => applyPageEdit(hero, { kind: "page", pageId: "hero", placePageId: "harbor" }, stamp, [], live)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );

    const editedLinks = applyPageEdit(hero, { kind: "page", pageId: "hero", links: ["harbor"] }, stamp, [], live)!;
    expect(editedLinks.links).toEqual(["harbor"]);
    expect(() => applyPageEdit(hero, { kind: "page", pageId: "hero", links: ["hero"] }, stamp, [], live)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );
    expect(() => applyPageEdit(scene, { kind: "page", pageId: "scene", links: ["harbor"] }, stamp, [], live)).toThrow(
        expect.objectContaining({ reason: "invalid" }),
    );
});
