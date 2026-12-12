// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    normalizeStructuredMemorySettings,
    type MemoryPage,
    type MemoryPageEntry,
    type MemorySection,
} from "../../../../../shared/structuredMemory.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { pageLine } from "./card.ts";
import { applyPageEdit, parseMemoryEdit } from "./edits.ts";
import {
    applyPageTool,
    castSlice,
    MemoryPageToolRefusal,
    parseMemoryPageTool,
    revertChange,
    type PageChanges,
    type PageStamp,
} from "./pages.ts";
import { applyPatches, parsePatches, showTargets } from "./patches.ts";
import { defaultPrompts, patchSlots } from "./prompts.ts";
import { parseRestoredRecords } from "./restore.ts";
import { retrieveLanes } from "./retrieve.ts";

const sec = (heading: string, body = `${heading} body`, locked = false): MemorySection => ({
    heading,
    body,
    locked,
    updatedAt: 5,
    provenance: ["e1"],
    sources: [{ messageId: "m1", hash: "h1", index: 0 }],
});

const entry = (
    id: string,
    slot: MemoryPageEntry["slot"],
    label: string,
    text: string,
    extra: Partial<MemoryPageEntry> = {},
): MemoryPageEntry => ({
    id,
    slot,
    label,
    text,
    locked: false,
    updatedAt: 10,
    provenance: ["e1"],
    sources: [{ messageId: "m1", hash: "h1", index: 0 }],
    ...extra,
});

const typedPage = (id: string, type: MemoryPage["type"], title = id, extra: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], title).pages[0],
    type,
    sections: [],
    ...extra,
});

const stamp = (eventId = "e2", at = 200): PageStamp => {
    let n = 0;
    return {
        eventId,
        sources: [{ messageId: "m2", hash: "h2", index: 1 }],
        at,
        newId: () => `${eventId}-h-${++n}`,
    };
};

it("emits type-specific patch rules and excludes mismatched slot rules across typed and note pages", () => {
    const event = memoryRecords(["ev"]).events[0];
    const allRules = defaultPrompts().patch.rules;
    for (const [type, prefix] of [
        ["location", "- A location page uses overview prose"],
        ["faction", "- A faction page uses overview prose"],
        ["item", "- An item page uses overview prose"],
        ["concept", "- A concept page uses overview prose"],
        ["note", "- A note page uses free headings:"],
    ] as const) {
        expect(allRules).toContain(prefix);
        const rules = patchSlots({
            language: "English",
            rows: [{ id: "p", type, title: "Subject", sections: [], notShown: [] }],
            event,
        }).rules;
        expect(rules).toContain(prefix);
        expect(rules).not.toContain("- A character page uses");
    }
});

it("shows empty prose slots and structured entries on non-character typed pages, enforces notASlot, and handles note free headings", () => {
    const guild = typedPage("guild", "faction", "Dawn Guild", {
        sections: [sec("overview", "Merchant alliance")],
        entries: [entry("m1", "members", "Ada", "Guild envoy", { targetPageId: "ada" })],
    });
    const ada = typedPage("ada", "character", "Ada", { sections: [sec("identity", "Scout")] });
    const harbor = typedPage("harbor", "location", "Harbor", {
        sections: [sec("LegacyNotes", "Old note"), sec("features", "Locked pier", true)],
    });
    const shown = showTargets(
        [guild, harbor].map((page) => ({ page, candidate: { targetId: page.id, confidence: 1, reason: "Update" } })),
        { pages: [guild, harbor, ada] },
    );
    const guildRow = shown.rows.find(({ id }) => id === "guild")!;
    expect(guildRow.sections).toEqual([
        { heading: "overview", body: "Merchant alliance" },
        { heading: "currentState", empty: true },
    ]);
    expect(guildRow.entries).toEqual([
        { slot: "members", label: "Ada", text: "Guild envoy", targetPageId: "ada", targetTitle: "Ada" },
    ]);
    const harborRow = shown.rows.find(({ id }) => id === "harbor")!;
    expect(harborRow.sections).toEqual([
        { heading: "features", locked: true, excerpt: "Locked pier" },
        { heading: "overview", empty: true },
        { heading: "currentState", empty: true },
    ]);

    const parsed = parsePatches(
        JSON.stringify({
            patches: [
                {
                    pageId: "guild",
                    heading: "members",
                    entryLabel: "Ada",
                    targetPageId: "ada",
                    op: "upsert",
                    body: "Acting guildmaster\n(was: envoy)",
                },
                {
                    pageId: "guild",
                    heading: "currentState",
                    op: "upsert",
                    body: "mobilized",
                    was: "quiet",
                },
                {
                    pageId: "guild",
                    heading: "invented",
                    op: "upsert",
                    body: "Disallowed free section",
                },
                {
                    pageId: "harbor",
                    heading: "features",
                    entryLabel: "Pier",
                    op: "upsert",
                    body: "Blocked by legacy lock",
                },
            ],
        }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);

    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([
            [guild.id, guild],
            [harbor.id, harbor],
            [ada.id, ada],
        ]),
        patches: parsed.patches,
        seen: shown.seen,
        seenEntries: shown.seenEntries,
        stamp: stamp(),
    });
    expect(warnings.map(({ pageId, kind }) => [pageId, kind])).toEqual([
        ["guild", "pageRefused"],
        ["guild", "pageRefused"],
        ["guild", "notASlot"],
        ["harbor", "lockedSection"],
    ]);

    // Isolated retry without the invented heading commits both guild entry and present-only currentState without (was: ...).
    const retryChanges: PageChanges = new Map();
    expect(
        applyPatches({
            changes: retryChanges,
            pages: new Map([
                [guild.id, guild],
                [ada.id, ada],
            ]),
            patches: parsed.patches.slice(0, 2),
            seen: shown.seen,
            seenEntries: shown.seenEntries,
            stamp: stamp(),
        }),
    ).toEqual([]);
    const savedGuild = retryChanges.get("guild")!.page;
    expect(savedGuild.entries![0]).toMatchObject({ label: "Ada", text: "Acting guildmaster", targetPageId: "ada" });
    expect(savedGuild.sections.find(({ heading }) => heading === "currentState")?.body).toBe("mobilized");

    // Full 32-section location converting an unlocked legacy entry-slot section frees room for adding an allowed prose slot.
    const fullLocation = typedPage("full-loc", "location", "Citadel", {
        sections: [
            sec("features", "Iron gate"),
            ...Array.from({ length: LIMITS.sectionsPerPage - 1 }, (_, i) => sec(`Legacy-${i}`, `L-${i}`)),
        ],
    });
    const fullShown = showTargets([
        { page: fullLocation, candidate: { targetId: fullLocation.id, confidence: 1, reason: "Rebuild" } },
    ]);
    const fullChanges: PageChanges = new Map();
    const fullWarnings = applyPatches({
        changes: fullChanges,
        pages: new Map([[fullLocation.id, fullLocation]]),
        patches: [
            { pageId: "full-loc", heading: "features", entryLabel: "Iron Gate", op: "upsert", body: "Reinforced gate" },
            { pageId: "full-loc", heading: "overview", op: "upsert", body: "Hilltop fortress" },
        ],
        seen: fullShown.seen,
        seenEntries: fullShown.seenEntries,
        stamp: stamp(),
    });
    expect(fullWarnings).toEqual([]);
    const updatedLoc = fullChanges.get("full-loc")!.page;
    expect(updatedLoc.sections).toHaveLength(LIMITS.sectionsPerPage);
    expect(updatedLoc.sections.some(({ heading }) => heading === "overview")).toBe(true);
    expect(updatedLoc.sections.some(({ heading }) => heading === "features")).toBe(false);
    expect(updatedLoc.entries).toHaveLength(1);

    // A note page with a heading sharing an entry slot name ("features") stays prose and strips long (was: ...) lines cleanly.
    const note = typedPage("n1", "note", "Field Note", { sections: [sec("features", "Old\n(was: Older)")] });
    const noteShown = showTargets([{ page: note, candidate: { targetId: note.id, confidence: 1, reason: "Note" } }]);
    const longWas = `(was: ${"x".repeat(LIMITS.sectionBodyChars + 20)})\nUpdated prose body`;
    const noteParsed = parsePatches(
        JSON.stringify({
            patches: [{ pageId: "n1", heading: "features", op: "upsert", body: longWas, was: "Old" }],
        }),
    );
    expect(noteParsed.ok && noteParsed.patches[0].body).toBe("Updated prose body");
    const noteChanges: PageChanges = new Map();
    expect(
        applyPatches({
            changes: noteChanges,
            pages: new Map([[note.id, note]]),
            patches: noteParsed.ok ? noteParsed.patches : [],
            seen: noteShown.seen,
            seenEntries: noteShown.seenEntries,
            stamp: stamp(),
        }),
    ).toEqual([]);
    expect(noteChanges.get("n1")!.page.sections[0].body).toBe("Updated prose body\n(was: Old)");
});

it("includes non-character entries in castSlice/lastState, remaps target history on merge, and guards legacy collisions on revert and edit", () => {
    const ada = typedPage("ada", "character", "Ada", { sections: [sec("identity", "Courier")] });
    const src = typedPage("src", "item", "Old alias", { sections: [sec("overview", "Former relic")] });
    const item = typedPage("key", "item", "Brass Key", {
        contextMode: "always",
        sections: [],
        entries: [entry("h1", "holders", "Ada", "Carries the key", { targetPageId: "ada" })],
    });
    const relic = typedPage("relic", "item", "Silver Relic", {
        sections: [sec("overview", "Ancient silver")],
        entries: [entry("r1", "holders", "Current", "Held by Ada", { targetPageId: "ada" })],
        history: [
            {
                id: "h-old-link",
                heading: "holders",
                before: null,
                entryId: "r1",
                entryBefore: {
                    slot: "holders",
                    label: "Current",
                    text: "Held by old alias",
                    targetPageId: "src",
                    provenance: ["e0"],
                    sources: [],
                },
                kind: "change",
                eventId: "e1",
                highlighted: false,
                at: 8,
            },
        ],
    });

    const cast = castSlice([item], []);
    expect(JSON.stringify(cast).split("Carries the key")).toHaveLength(2);
    expect(cast).toEqual([
        expect.objectContaining({
            id: "key",
            entries: [{ slot: "holders", label: "Ada", text: "Carries the key", lastState: true }],
        }),
    ]);

    // Merging src into relic clears entryBefore.targetPageId === "src" on target history so post-merge revert cannot restore trashed link.
    let seq = 0;
    const records = {
        facts: () => [],
        page: (id: string) => [ada, src, item, relic].find((p) => p.id === id),
        pages: () => [ada, src, item, relic],
        events: () => [],
        threads: () => [],
    };
    const merged = applyPageTool(
        records,
        { kind: "merge", sourceId: "src", targetId: "relic" },
        { now: 300, newId: () => `merge-${++seq}` },
    ).shown!;
    const oldHistory = merged.history.find(({ id }) => id === "h-old-link")!;
    expect(oldHistory.entryBefore?.targetPageId).toBeUndefined();
    const revertedPostMerge = revertChange(merged, "h-old-link", { now: 400, newId: () => `rev-${++seq}` })!;
    expect(revertedPostMerge.page.entries!.find(({ id }) => id === "r1")?.targetPageId).toBeUndefined();

    // Entry revert & edit guard locked legacy section collision, and clean up unlocked legacy section cleanly.
    const harbor = typedPage("harbor", "location", "Harbor", {
        sections: [sec("features", "Locked legacy", true)],
        entries: [entry("ent-2", "features", "Pier", "North berth")],
        history: [
            {
                id: "h-del",
                heading: "features",
                before: null,
                entryId: "ent-old",
                entryBefore: { slot: "features", label: "Bell", text: "Brass bell", provenance: ["e1"], sources: [] },
                kind: "delete",
                eventId: "e1",
                highlighted: false,
                at: 9,
            },
        ],
    });
    expect(() => revertChange(harbor, "h-del", { now: 500, newId: () => "rev-block" })).toThrow(
        "The legacy section for this entry slot is locked",
    );
    expect(() =>
        applyPageEdit(
            harbor,
            { kind: "entryEdit", pageId: "harbor", entryId: "ent-2", text: "Updated pier" },
            { now: 500, newId: () => "edit-block" },
        ),
    ).toThrow("The legacy section for this entry slot is locked");

    const unlockedHarbor: MemoryPage = { ...harbor, sections: [sec("features", "Unlocked legacy", false)] };
    const revertedUnlocked = revertChange(unlockedHarbor, "h-del", { now: 500, newId: () => `ru-${++seq}` })!;
    expect(revertedUnlocked.page.sections).toEqual([]);
    expect(revertedUnlocked.page.entries!.map(({ label }) => label)).toContain("Bell");
    expect(
        revertedUnlocked.page.history.some(
            ({ heading, kind, before }) =>
                heading === "features" && kind === "revert" && before?.body === "Unlocked legacy",
        ),
    ).toBe(true);
});

it("validates typed entry/prose edits, manual create/sectionDelete, and restore schema checks", () => {
    expect(
        parseMemoryPageTool({
            kind: "create",
            type: "concept",
            title: "Binding",
            heading: "rules",
            body: "Cannot be broken",
        }),
    ).not.toBeNull();
    expect(
        parseMemoryPageTool({
            kind: "create",
            type: "concept",
            title: "Binding",
            heading: "currentState",
            body: "Nope",
        }),
    ).toBeNull();
    expect(
        parseMemoryPageTool({ kind: "create", type: "faction", title: "Guild", heading: " overview ", body: "Nope" }),
    ).toBeNull();

    const concept = typedPage("oath", "concept", "Blood Oath", {
        sections: [sec("Legacy", "Old heading"), sec("overview", "Ancient pact")],
        entries: [],
    });
    const ada = typedPage("ada", "character", "Ada");
    const editStamp = { now: 20, newId: () => "ed-1" };
    // Mismatched slot on entryAdd and non-prose slot on sectionAdd are refused; sectionDelete still removes legacy section.
    expect(() =>
        applyPageEdit(
            concept,
            { kind: "entryAdd", pageId: "oath", slot: "members", label: "Ada", text: "Member" },
            editStamp,
            [],
            [concept, ada],
        ),
    ).toThrow("Unknown entry slot for this page type");
    expect(() =>
        applyPageEdit(concept, { kind: "sectionAdd", pageId: "oath", heading: "examples", body: "Free" }, editStamp),
    ).toThrow("Typed pages only allow their standard prose slots");
    const deletedLegacy = applyPageEdit(
        concept,
        { kind: "sectionDelete", pageId: "oath", heading: "Legacy" },
        editStamp,
    )!;
    expect(deletedLegacy.sections.map(({ heading }) => heading)).toEqual(["overview"]);
    const addedExample = applyPageEdit(
        deletedLegacy,
        {
            kind: "entryAdd",
            pageId: "oath",
            slot: "examples",
            label: "Harbor Vow",
            text: "Ada swore at dawn",
            targetPageId: "ada",
        },
        editStamp,
        [],
        [concept, ada],
    )!;
    expect(addedExample.entries).toEqual([
        expect.objectContaining({ slot: "examples", label: "Harbor Vow", targetPageId: "ada" }),
    ]);

    const note = typedPage("n", "note", "Note");
    expect(() =>
        applyPageEdit(note, { kind: "entryAdd", pageId: "n", slot: "features", label: "X", text: "Y" }, editStamp),
    ).toThrow("Only typed pages with structured entry slots have entries");

    // restore.ts: accepts valid non-character entries & distinct legacy headings, rejects wrong-type slots, note entries, dual-source, and wrong entryBefore.
    const validRestore = parseRestoredRecords({ pages: [addedExample], events: [], threads: [] });
    expect(validRestore?.pages).toEqual([addedExample]);

    const invalidCases = [
        { ...addedExample, entries: [entry("bad-slot", "members", "Ada", "Wrong type slot")] },
        { ...note, entries: [entry("note-ent", "features", "X", "Notes reject entries")] },
        {
            ...concept,
            sections: [sec("examples", "Dual")],
            entries: [entry("ex-1", "examples", "Case", "Text")],
        },
        {
            ...concept,
            history: [
                {
                    id: "bad-h",
                    heading: "members",
                    before: null,
                    entryId: "e-x",
                    entryBefore: { slot: "members", label: "Ada", text: "Wrong", provenance: [], sources: [] },
                    kind: "change" as const,
                    highlighted: false,
                    at: 1,
                },
            ],
        },
    ];
    for (const bad of invalidCases) {
        expect(parseRestoredRecords({ pages: [bad], events: [], threads: [] }), bad.id).toBeNull();
    }
});

it("retrieves auto/always non-character prose+entries, traverses typed 1-hop links with never-privacy, and orders card slots", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-page-schemas-"));
    const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
    onTestFinished(() => {
        cache.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const db = { hypaModel: "MiniLM" } as MemoryHost["db"];
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: async (input) =>
                input.map(
                    (text) =>
                        new Float32Array(
                            text.toLowerCase().includes("beacon") || text.toLowerCase().includes("query")
                                ? [1, 0]
                                : [0, 1],
                        ),
                ),
            runSummarizer: async () => "",
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        },
        fetchImpl: globalThis.fetch,
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "k" });
    const host: Pick<MemoryHost, "db" | "embeddings" | "fence"> = { db, embeddings, fence: () => {} };

    const ada = typedPage("ada", "character", "Ada", { sections: [sec("currentState", "On watch")] });
    const hiddenMember = typedPage("hidden", "character", "Hidden Agent", { contextMode: "never" });
    const relayItem = typedPage("lantern", "item", "Red Lantern", {
        sections: [sec("overview", "Brass beacon lantern")],
    });
    const vaultConcept = typedPage("pact", "concept", "Sea Pact", {
        contextMode: "always",
        sections: [sec("overview", "Binding sea rule"), sec("LegacyFree", "Should be ignored on always too")],
        entries: [
            entry("c-ex", "examples", "Ada Pledge", "Sworn at the pier", { targetPageId: "ada" }),
            entry("c-sec", "examples", "Vault Clause", "Kept silent", { targetPageId: "hidden" }),
        ],
    });
    const guild = typedPage("guild", "faction", "Harbor Guild", {
        sections: [sec("overview", "Controls docks"), sec("LegacyNote", "Ignored legacy heading")],
        entries: [
            entry("f-mem1", "members", "Ada Liaison", "Coordinates watch", { targetPageId: "ada", updatedAt: 20 }),
            entry("f-mem2", "members", "Beacon Warden", "Tends beacon", {
                targetPageId: "lantern",
                pinned: true,
                updatedAt: 30,
            }),
            entry("f-goal", "goals", "Unmatched Goal", "Distant scheme", { updatedAt: 1 }),
        ],
    });

    const result = await retrieveLanes(host, {
        pages: [ada, hiddenMember, relayItem, vaultConcept, guild],
        events: [],
        threads: [],
        facts: [],
        entries: [{ messageId: "m1", role: "user", text: "beacon Harbor Guild query" }],
        window: { start: 0, dropped: new Set() },
        stage: [],
        settings: normalizeStructuredMemorySettings({
            flowEvents: 0,
            laneTargets: { flow: 0, pages: 2000, events: 0, evidence: 0, threads: 0 },
        }),
        targets: { flow: 0, pages: 2000, events: 0, evidence: 0, threads: 0 },
    });

    const requiredItems = result.lanes.find(({ lane }) => lane === "required")!.items;
    const pactItem = requiredItems.find(({ id }) => id === "pact")!;
    expect(pactItem.line).toContain("overview: Binding sea rule");
    expect(pactItem.line).not.toContain("LegacyFree");
    expect(pactItem.line).toContain("Vault Clause: Kept silent");
    expect(pactItem.line).not.toContain("Hidden Agent");

    const pageItems = result.lanes.find(({ lane }) => lane === "pages")!.items;
    const guildItem = pageItems.find(({ id }) => id === "guild")!;
    expect(guildItem.reason).toBe("named");
    expect(guildItem.line).toContain("overview: Controls docks");
    expect(guildItem.line).not.toContain("LegacyNote");
    expect(guildItem.line).toContain("- Beacon Warden (Red Lantern): Tenders".replace("Tenders", "Tends beacon"));
    expect(guildItem.line).not.toContain("Distant scheme");

    // 1-hop traversal follows guild.entries -> Red Lantern and vaultConcept.entries -> Ada, while excluding contextMode="never".
    expect(pageItems.find(({ id }) => id === "lantern")?.reason).toBe("linked");
    expect(pageItems.find(({ id }) => id === "ada")?.reason).toBe("linked");
    expect(pageItems.some(({ id }) => id === "hidden")).toBe(false);

    // Card renders non-character entry slots in PAGE_SLOT_SCHEMAS order even when passed unsorted entries.
    const rendered = pageLine(
        { id: "g", type: "faction", title: "Guild" },
        {
            present: [],
            sections: [],
            entries: [
                { slot: "goals", label: "Expand", text: "New piers" },
                { slot: "members", label: "Ada", text: "Lead" },
            ],
            knowledge: [],
            unaware: [],
        },
    );
    expect(rendered.indexOf("members:")).toBeLessThan(rendered.indexOf("goals:"));
});

it("refuses merging typed pages in either direction when a locked legacy section collides with a structured entry slot, while permitting disjoint slots and empty entries", () => {
    const mergeRecords = (pages: MemoryPage[]) => ({
        facts: () => [],
        page: (id: string) => pages.find((p) => p.id === id),
        pages: () => pages,
        events: () => [],
        threads: () => [],
    });
    const mergeStamp = () => {
        let seq = 0;
        return { now: 300, newId: () => `merge-${++seq}` };
    };

    const cases: {
        type: MemoryPage["type"];
        slot: MemoryPageEntry["slot"];
        disjoint: MemoryPageEntry["slot"] | null;
    }[] = [
        { type: "character", slot: "goals", disjoint: "inventory" },
        { type: "location", slot: "features", disjoint: "occupants" },
        { type: "faction", slot: "members", disjoint: "goals" },
        { type: "item", slot: "properties", disjoint: "holders" },
        { type: "concept", slot: "examples", disjoint: null },
    ];

    for (const { type, slot, disjoint } of cases) {
        const legacyLocked = typedPage(`${type}-legacy`, type, `${type} Legacy`, {
            sections: [sec(slot, "Locked legacy", true)],
        });
        const withEntry = typedPage(`${type}-entry`, type, `${type} Entry`, {
            entries: [entry(`${type}-e1`, slot, "Item", "Structured text")],
        });
        const withEmptyEntries = typedPage(`${type}-empty`, type, `${type} Empty`, { entries: [] });

        // Both merge directions refuse cleanly.
        expect(() =>
            applyPageTool(
                mergeRecords([legacyLocked, withEntry]),
                { kind: "merge", sourceId: legacyLocked.id, targetId: withEntry.id },
                mergeStamp(),
            ),
        ).toThrow(expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }));
        expect(() =>
            applyPageTool(
                mergeRecords([legacyLocked, withEntry]),
                { kind: "merge", sourceId: withEntry.id, targetId: legacyLocked.id },
                mergeStamp(),
            ),
        ).toThrow(expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }));

        // Empty entries do not occupy any slot, so merging succeeds in both directions.
        expect(
            applyPageTool(
                mergeRecords([legacyLocked, withEmptyEntries]),
                { kind: "merge", sourceId: legacyLocked.id, targetId: withEmptyEntries.id },
                mergeStamp(),
            ).shown!.sections.find(({ heading }) => heading === slot)?.locked,
        ).toBe(true);
        expect(
            applyPageTool(
                mergeRecords([legacyLocked, withEmptyEntries]),
                { kind: "merge", sourceId: withEmptyEntries.id, targetId: legacyLocked.id },
                mergeStamp(),
            ).shown!.sections.find(({ heading }) => heading === slot)?.locked,
        ).toBe(true);

        if (disjoint) {
            const withDisjoint = typedPage(`${type}-disjoint`, type, `${type} Disjoint`, {
                entries: [entry(`${type}-d1`, disjoint, "Other", "Disjoint entry")],
            });
            const mergedForward = applyPageTool(
                mergeRecords([legacyLocked, withDisjoint]),
                { kind: "merge", sourceId: legacyLocked.id, targetId: withDisjoint.id },
                mergeStamp(),
            ).shown!;
            expect(mergedForward.sections.find(({ heading }) => heading === slot)?.locked).toBe(true);
            expect(mergedForward.entries?.map(({ slot: s }) => s)).toEqual([disjoint]);

            const mergedReverse = applyPageTool(
                mergeRecords([legacyLocked, withDisjoint]),
                { kind: "merge", sourceId: withDisjoint.id, targetId: legacyLocked.id },
                mergeStamp(),
            ).shown!;
            expect(mergedReverse.sections.find(({ heading }) => heading === slot)?.locked).toBe(true);
            expect(mergedReverse.entries?.map(({ slot: s }) => s)).toEqual([disjoint]);
        }
    }
});
