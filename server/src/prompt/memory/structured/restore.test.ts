// @vitest-environment node
import { expect, it } from "vitest";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { parseRestoredRecords } from "./restore.ts";

it("refuses unknown or duplicate headings on characters, refuses duplicates on typed pages, and accepts arbitrary headings on notes", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const duplicate = ["identity", "identity"].map((heading) => ({ ...pages[0].sections[0], heading }));
    const distinctLegacy = ["identity", "Biography"].map((heading) => ({ ...pages[0].sections[0], heading }));
    const note = { pages: [{ ...pages[0], type: "note" as const, sections: duplicate }], events, threads };
    const locationDistinct = { pages: [{ ...pages[0], sections: distinctLegacy }], events, threads };
    const locationDuplicate = { pages: [{ ...pages[0], sections: duplicate }], events, threads };
    const characterUnknown = {
        ...locationDistinct,
        pages: [{ ...locationDistinct.pages[0], type: "character" as const }],
    };
    const characterDuplicate = {
        ...locationDuplicate,
        pages: [{ ...locationDuplicate.pages[0], type: "character" as const }],
    };
    expect(parseRestoredRecords(note)).toStrictEqual({ ...note, facts: [] });
    expect(parseRestoredRecords(locationDistinct)).toStrictEqual({ ...locationDistinct, facts: [] });
    expect(parseRestoredRecords(locationDuplicate)).toBeNull();
    expect(parseRestoredRecords(characterUnknown)).toBeNull();
    expect(parseRestoredRecords(characterDuplicate)).toBeNull();

    const validChar = {
        ...characterUnknown,
        pages: [
            {
                ...characterUnknown.pages[0],
                sections: [distinctLegacy[0], { ...distinctLegacy[1], heading: "knowledge" }],
            },
        ],
    };
    expect(parseRestoredRecords(validChar)).toStrictEqual({ ...validChar, facts: [] });
});

it("restores events with or without pending page patches and refuses malformed targets", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const legacy = { pages, events, threads };
    expect(parseRestoredRecords(legacy)).toStrictEqual({ ...legacy, facts: [] });
    const valid = {
        ...legacy,
        events: [
            { ...events[0], pendingPatch: { targets: [{ pageId: "harbor", reason: "Arrival" }, { pageId: "scene" }] } },
        ],
    };
    expect(parseRestoredRecords(valid)).toStrictEqual({ ...valid, facts: [] });
    for (const pendingPatch of [
        null,
        {},
        { targets: [null] },
        { targets: [{ pageId: 1 }] },
        { targets: [{ pageId: "harbor", reason: false }] },
    ]) {
        expect(
            parseRestoredRecords({ ...legacy, events: [{ ...events[0], pendingPatch }] }),
            JSON.stringify(pendingPatch),
        ).toBeNull();
    }
});

it.each([
    { name: "a full story date", storyTime: { text: "At dawn", date: { year: 2025, month: 4, day: 3 } } },
    { name: "a yearless story date", storyTime: { text: "At dawn", date: { month: 2, day: 29 } } },
    { name: "no story date", storyTime: { text: "At dawn" } },
])("restores an event with $name", ({ storyTime }) => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const records = { pages, events: [{ ...events[0], storyTime }], threads };
    expect(parseRestoredRecords(records)).toStrictEqual({ ...records, facts: [] });
});

it.each([
    { name: "an impossible day", date: { year: 2025, month: 2, day: 29 } },
    { name: "a string instead of a stored date", date: "2025-04-03" },
])("refuses to restore an event with $name", ({ date }) => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    expect(
        parseRestoredRecords({ pages, events: [{ ...events[0], storyTime: { text: "At dawn", date } }], threads }),
    ).toBeNull();
});

it("restores threads with disabled reminders and valid reminder anchors", () => {
    const { pages, events, threads } = memoryRecords(["muted", "rescheduled"]);
    const records = {
        pages,
        events,
        threads: [
            { ...threads[0], reminder: "never" },
            { ...threads[1], reminder: { from: "absent/문" } },
        ],
    };
    expect(parseRestoredRecords(records)).toStrictEqual({ ...records, facts: [] });
});

it("refuses to restore a thread with an invalid reminder anchor", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    expect(parseRestoredRecords({ pages, events, threads: [{ ...threads[0], reminder: { from: ".." } }] })).toBeNull();
});

it("restores a thread without a reminder field", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    expect(parseRestoredRecords({ pages, events, threads })).toStrictEqual({ pages, events, facts: [], threads });
});

it("keeps genuine records beyond writer limits whole, removing only runs and source lifecycle fields", () => {
    const { pages, events, threads, runs } = memoryRecords(["saved"]);
    const section = pages[0].sections[0];
    pages[0].sections = Array.from({ length: 33 }, (_, index) => ({ ...section, heading: `Section ${index}` }));
    pages.push({ ...pages[0], id: "scene", type: "scene", sections: [{ ...section, body: "문".repeat(4000) }] });
    events[0].openThreads.close = Array.from({ length: 16 }, (_, index) => `closed-${index}`);
    events[0].sources = [{ messageId: "lost", hash: null, index: null }];
    events[0].keptState = "kept-state";
    const expected = structuredClone({ pages, events, facts: [], threads });
    const body = {
        pages,
        events: [{ ...events[0], createdRevision: 87, rerecord: true }],
        threads,
        runs,
    };
    expect(parseRestoredRecords(body)).toEqual(expected);
});

it("preserves a true personal naming mark and refuses false or string marks", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const records = {
        pages: [{ ...pages[0], title: "Harbor", aliases: ["Old Port"], namedByUser: true }],
        events,
        threads,
    };
    expect(parseRestoredRecords(records)).toEqual({ ...records, facts: [] });
    for (const namedByUser of [false, "true"]) {
        expect(
            parseRestoredRecords({ ...records, pages: [{ ...records.pages[0], namedByUser }] }),
            JSON.stringify(namedByUser),
        ).toBeNull();
    }
});

it("refuses malformed nested records instead of accepting or repairing them", () => {
    const valid = memoryRecords(["saved"]);
    const corruptions = [
        {
            ...valid,
            pages: [
                {
                    ...valid.pages[0],
                    sections: [
                        { ...valid.pages[0].sections[0], sources: [{ messageId: "m", hash: "h", index: null }] },
                    ],
                },
            ],
        },
        {
            ...valid,
            pages: [
                {
                    ...valid.pages[0],
                    history: [
                        {
                            id: "h",
                            heading: null,
                            kind: "edit",
                            highlighted: false,
                            at: 1,
                            before: { body: "old", provenance: [], sources: [null] },
                        },
                    ],
                },
            ],
        },
        {
            ...valid,
            pages: [
                {
                    ...valid.pages[0],
                    history: [{ id: "h", heading: null, kind: "retract", highlighted: false, at: 1, before: null }],
                },
            ],
        },
        { ...valid, pages: [{ ...valid.pages[0], placePageId: "other-place" }] },
        { ...valid, pages: [{ ...valid.pages[0], type: "scene", contextMode: "always", placePageId: "   " }] },
        {
            ...valid,
            events: [{ ...valid.events[0], knowledge: [{ pageId: "p", fact: "f", stance: "impossible", quote: "q" }] }],
        },
        {
            ...valid,
            events: [
                {
                    ...valid.events[0],
                    openThreads: { add: [], close: [], transitions: [{ threadId: "t", to: "impossible" }] },
                },
            ],
        },
        { ...valid, events: [{ ...valid.events[0], sources: [{ messageId: "m", hash: null, index: 0 }] }] },
        { ...valid, threads: [{ ...valid.threads[0], who: [null] }] },
        { ...valid, threads: [{ ...valid.threads[0], state: "impossible" }] },
    ];
    for (const body of [null, [], {}, { ...valid, events: null }, ...corruptions]) {
        expect(parseRestoredRecords(body), JSON.stringify(body)).toBeNull();
    }
});

it("keeps text or a deletion saved across a history gap and rejects a malformed value", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const row = { id: "h", heading: "Gate", kind: "merge", highlighted: false, at: 1, before: null };
    const records = (afterText: unknown) => ({
        pages: [{ ...pages[0], history: [{ ...row, afterText }] }],
        events,
        threads,
    });
    for (const text of ["Joined", null]) {
        expect(parseRestoredRecords(records(text))?.pages[0].history[0]).toMatchObject({ afterText: text });
    }
    expect(parseRestoredRecords(records(false))).toBeNull();
});

it("admits old and unlinked place history and refuses invalid location links", () => {
    const { pages, events, threads } = memoryRecords(["scene"]);
    const entry = { id: "h", heading: "place", kind: "change", before: null, at: 1, highlighted: false };
    const read = (history: object[], type = "scene") =>
        parseRestoredRecords({ pages: [{ ...pages[0], type, history }], events, threads });
    expect(read([entry, { ...entry, id: "unlinked", placePageIdBefore: null }])).not.toBeNull();
    expect(read([{ ...entry, placePageIdBefore: " " }])).toBeNull();
    expect(read([{ ...entry, placePageIdBefore: "harbor", heading: "time" }])).toBeNull();
    expect(read([{ ...entry, placePageIdBefore: "harbor" }], "location")).toBeNull();
});

it("validates every optional history snapshot mark as a boolean while preserving valid marks", () => {
    const records = memoryRecords(["saved"]);
    const marks = ["userCorrected", "disputed", "unsupported", "pinned", "suppressed"] as const;
    const before = {
        body: "Personal correction",
        provenance: [],
        sources: [],
        userCorrected: true,
        disputed: false,
        unsupported: true,
        pinned: false,
        suppressed: true,
    };
    records.pages[0].history = [
        { id: "change", heading: "Gate", before, eventId: "saved", kind: "change", highlighted: true, at: 1 },
    ];
    expect(parseRestoredRecords(records)?.pages[0].history[0].before).toEqual(before);
    for (const mark of marks) {
        for (const value of ["true", 1, null]) {
            const malformed = structuredClone(records);
            Object.assign(malformed.pages[0].history[0].before!, { [mark]: value });
            expect(parseRestoredRecords(malformed), `${mark}: ${JSON.stringify(value)}`).toBeNull();
        }
    }
});

it("restores greeting citations and kept citations only in their stored shape", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const legacy = { pages, events, threads };
    expect(parseRestoredRecords(legacy)).toEqual({ ...legacy, facts: [] });
    const greeting = { fmIndex: -1, hash: "v3:original" };
    const greetingKept = { fmIndex: 0, hash: "v3:kept" };
    const valid = { ...legacy, events: [{ ...events[0], greeting, greetingKept }] };
    expect(parseRestoredRecords(valid)).toEqual({ ...valid, facts: [] });
    for (const field of ["greeting", "greetingKept"]) {
        for (const value of [null, { fmIndex: "0", hash: "v3:x" }, { fmIndex: 0, hash: false }, { fmIndex: 0 }]) {
            expect(
                parseRestoredRecords({ ...valid, events: [{ ...valid.events[0], [field]: value }] }),
                `${field}: ${JSON.stringify(value)}`,
            ).toBeNull();
        }
    }
});

it("restores structured page relationships and relationship history while enforcing single-source and shape rules", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const baseChar = {
        ...pages[0],
        type: "character" as const,
        sections: [{ ...pages[0].sections[0], heading: "identity" }],
    };
    const validRelPage = {
        ...baseChar,
        relationships: [
            {
                id: "rel-1",
                target: { kind: "page" as const, pageId: "ada", fallbackName: "Ada" },
                standing: "Trusted ally",
                locked: false,
                updatedAt: 10,
                provenance: ["saved"],
                sources: [{ messageId: "m0", hash: "h0", index: 0 }],
                userCorrected: true,
            },
            {
                id: "rel-2",
                target: { kind: "name" as const, name: "Gatekeeper" },
                standing: "Wary",
                locked: true,
                updatedAt: 12,
                provenance: [],
                sources: [],
                unsupported: true,
            },
        ],
        history: [
            {
                id: "hist-rel",
                heading: "relationships",
                before: null,
                relationshipId: "rel-1",
                relationshipBefore: {
                    target: { kind: "page" as const, pageId: "ada", fallbackName: "Ada" },
                    standing: "Acquaintance",
                    provenance: [],
                    sources: [],
                    disputed: true,
                },
                kind: "change" as const,
                highlighted: false,
                at: 11,
            },
        ],
    };
    expect(parseRestoredRecords({ pages: [validRelPage], events, threads })).toStrictEqual({
        pages: [validRelPage],
        events,
        facts: [],
        threads,
    });

    // Legacy character page with plain-text relationships section and no relationships array passes.
    const legacyChar = {
        ...baseChar,
        sections: [{ ...baseChar.sections[0], heading: "relationships" }],
    };
    expect(parseRestoredRecords({ pages: [legacyChar], events, threads })).toStrictEqual({
        pages: [legacyChar],
        events,
        facts: [],
        threads,
    });

    // Rejects: non-character with relationships, both section+array, duplicate rel IDs, bad targets.
    const rejections = [
        { ...pages[0], type: "location" as const, relationships: [] },
        {
            ...validRelPage,
            sections: [...validRelPage.sections, { ...baseChar.sections[0], heading: "relationships" }],
        },
        {
            ...validRelPage,
            relationships: [validRelPage.relationships[0], { ...validRelPage.relationships[0] }],
        },
        {
            ...validRelPage,
            relationships: [{ ...validRelPage.relationships[0], id: "  " }],
        },
        {
            ...validRelPage,
            relationships: [
                {
                    ...validRelPage.relationships[0],
                    target: { kind: "page", pageId: "ada", name: "forged" },
                },
            ],
        },
        {
            ...validRelPage,
            relationships: [
                {
                    ...validRelPage.relationships[1],
                    target: { kind: "name", name: "   " },
                },
            ],
        },
        {
            ...validRelPage,
            relationships: [
                {
                    ...validRelPage.relationships[1],
                    target: { kind: "name", name: "Gatekeeper", pageId: "ada" },
                },
            ],
        },
    ];
    for (const badPage of rejections) {
        expect(parseRestoredRecords({ pages: [badPage], events, threads }), JSON.stringify(badPage)).toBeNull();
    }
});

it("still restores records carrying legacy extra metadata fields", () => {
    const records = memoryRecords(["saved"]);
    const withExtra = {
        ...records,
        pages: [{ ...records.pages[0], retrieval: { keywords: ["gate"] } }],
    };
    expect(parseRestoredRecords(withExtra)?.pages[0]).toMatchObject({ id: "saved", title: "Saved 한글 😀" });
});

it("restores valid facts and rejects blank or duplicate holder pageIds", () => {
    const { pages, events, threads } = memoryRecords(["saved"]);
    const validFact = {
        id: "f1",
        fact: "Harbor gate closes at curfew",
        visibility: "secret" as const,
        subjectPageId: "saved",
        holders: [{ pageId: "ada", stance: "knows" as const, sinceEventId: "saved" }],
        quote: "Curfew closes the harbor gate.",
        provenance: ["saved"],
        sources: [],
        locked: false,
        updatedAt: 5,
    };
    expect(parseRestoredRecords({ pages, events, threads, facts: [validFact] })).toStrictEqual({
        pages,
        events,
        threads,
        facts: [validFact],
    });
    for (const holders of [
        [{ pageId: "   ", stance: "knows" as const }],
        [
            { pageId: "ada", stance: "knows" as const },
            { pageId: "ada", stance: "believes" as const },
        ],
    ]) {
        expect(
            parseRestoredRecords({ pages, events, threads, facts: [{ ...validFact, holders }] }),
            JSON.stringify(holders),
        ).toBeNull();
    }
});

it("restores the facts only old events hold and leaves a chat with facts of its own as saved", () => {
    const { pages, events, threads } = memoryRecords(["ada"]);
    const knowledge = [
        { pageId: "ada", fact: "The crown is fake", stance: "knows", quote: "Paste!", knowers: ["ada"] },
    ];
    const saved = { pages, events: [{ ...events[0], knowledge }], threads };
    const restored = parseRestoredRecords(saved)!;
    expect(restored.facts).toMatchObject([
        { fact: "The crown is fake", visibility: "secret", holders: [{ pageId: "ada", stance: "knows" }] },
    ]);
    expect(restored.events).toEqual([
        { ...events[0], knowledge: [{ ...knowledge[0], visibility: "secret", factId: restored.facts[0].id }] },
    ]);
    const facts = [{ ...restored.facts[0], id: "own", fact: "The gate has a key" }];
    expect(parseRestoredRecords({ ...saved, facts })).toStrictEqual({ ...saved, facts });
});
