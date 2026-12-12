// @vitest-environment node
import { expect, it } from "vitest";
import {
    CHARACTER_SECTION_SLOTS,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    defaultRelationshipStandingHardCap,
    type MemoryPage,
    type MemoryPatch,
    type MemoryRelationship,
    type MemorySection,
} from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { revertChange, type PageChanges, type PageStamp } from "./pages.ts";
import { applyPatches, commitPages, parsePatches, showTargets, writablePage } from "./patches.ts";
import { collectRunLabels } from "./usage.ts";

const section = (heading: string, body = `Old ${heading}`): MemorySection => ({
    heading,
    body,
    provenance: ["old-event"],
    sources: [{ messageId: "old-message", hash: "old-hash", index: 0 }],
    locked: false,
    updatedAt: 1,
});

const relationship = (
    id: string,
    target: MemoryRelationship["target"],
    standing = "Trusted ally",
    extra: Partial<MemoryRelationship> = {},
): MemoryRelationship => ({
    id,
    target,
    standing,
    locked: false,
    updatedAt: 1,
    provenance: ["old-event"],
    sources: [{ messageId: "old-message", hash: "old-hash", index: 0 }],
    ...extra,
});

const characterPage = (id: string, title = id, extra: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], title).pages[0],
    type: "character",
    sections: [section("identity", `${title} is a sailor.`)],
    relationships: [],
    ...extra,
});

const stamp = (): PageStamp => {
    let id = 0;
    return {
        eventId: "event-2",
        sources: [{ messageId: "message-2", hash: "hash-2", index: 2 }],
        at: 200,
        newId: () => `hist-${++id}`,
    };
};

it("filters character relationships by event relevance in showTargets and keeps locked excerpts and takenBack", () => {
    const ada = characterPage("ada", "Ada", {
        relationships: [
            relationship("r-mira", { kind: "page", pageId: "mira", fallbackName: "Mira" }, "Close sister."),
            relationship("r-oren", { kind: "page", pageId: "oren", fallbackName: "Oren" }, "Deckhand."),
            relationship("r-dock", { kind: "name", name: "Harbor Master" }, "Strict but fair."),
            relationship("r-baker", { kind: "name", name: "Old Baker" }, "Sells bread.", { locked: true }),
            relationship("r-tailor", { kind: "name", name: "Town Tailor" }, "Mends coats."),
        ],
        history: [
            {
                id: "rev-1",
                heading: "relationships",
                before: null,
                relationshipId: "r-dock",
                relationshipBefore: {
                    target: { kind: "name", name: "Harbor Master" },
                    standing: "Takes bribes at midnight.",
                    provenance: ["old-event"],
                    sources: [],
                },
                kind: "revert",
                highlighted: false,
                at: 150,
            },
        ],
    });
    const mira = characterPage("mira", "Mira", { aliases: ["Captain Mira"] });
    const oren = characterPage("oren", "Oren");
    const baseEvent = memoryRecords(["event-1"]).events[0];
    const event = {
        ...baseEvent,
        participants: ["ada"],
        title: "Quay Argument",
        summary: "Ada argues with Harbor Master on the pier.",
        relationshipShifts: [],
        stateChanges: [],
        knowledge: [],
        keyLines: [{ speaker: "Ada", text: "Has anyone seen Captain Mira?" }],
    };

    const filtered = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "Shift" } }], {
        pages: [ada, mira, oren],
        events: [event],
    });

    expect(filtered.rows).toHaveLength(1);
    expect(filtered.rows[0].relationships).toEqual([
        { targetPageId: "mira", targetTitle: "Mira", standing: "Close sister." },
        { targetName: "Harbor Master", standing: "Strict but fair." },
    ]);
    expect(filtered.rows[0].takenBack).toEqual([
        { heading: "relationships", targetName: "Harbor Master", text: "Takes bribes at midnight." },
    ]);
    // Unmentioned targets ("oren", "Old Baker", "Town Tailor") stay filtered out and marked null in seenRelationships.
    expect(filtered.seenRelationships?.get("ada")).toEqual(
        new Map<string, string | null>([
            ["page:mira", "Close sister."],
            ["page:oren", null],
            ["name:harbor master", "Strict but fair."],
            ["name:old baker", null],
            ["name:town tailor", null],
        ]),
    );

    // Without events context, all targets are relevant and locked entries include excerpts.
    const unfiltered = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "All" } }], {
        pages: [ada, mira, oren],
    });
    expect(unfiltered.rows[0].relationships).toContainEqual({
        targetName: "Old Baker",
        locked: true,
        excerpt: "Sells bread.",
    });
    expect(unfiltered.rows[0].relationships).toContainEqual({
        targetPageId: "oren",
        targetTitle: "Oren",
        standing: "Deckhand.",
    });
});

it("ranks entries and filters relationships using bounded event and transcript mentions without mutating the event", () => {
    const summary = "A visit from REDTOWER {{//Hidden}}.".padEnd(LIMITS.eventSummaryChars, " ");
    const transcript = "They visit the old inn.";
    const unrelated = "Unrelated   Goal";
    const event = { ...memoryRecords(["event"]).events[0], summary: summary + "Beyond" };
    const pages = ["ada", "mira"].map((id) =>
        characterPage(id, id, {
            relationships: ["Red Tower", "Hidden", "Old Inn", "Reason", "Beyond"].map((name, i) =>
                relationship(`r-${id}-${i}`, { kind: "name", name }),
            ),
            entries: [unrelated, "Hidden", "Beyond", "Old Inn", "Red Tower"].map((label, i) => ({
                id: `e-${id}-${i}`,
                slot: "goals",
                label,
                text: "Visit",
                provenance: [],
                sources: [],
                locked: false,
                updatedAt: 5 - i,
            })),
        }),
    );
    const targets = pages.map((page) => ({
        page,
        candidate: { targetId: page.id, confidence: 1, reason: page.id === "ada" ? "A reason here" : "Check" },
    }));
    const { rows } = showTargets(targets, { pages, events: [event], texts: [transcript] });
    for (const row of rows) {
        expect(row.entries?.map(({ label }) => label)).toEqual(["Old Inn", "Red Tower", unrelated, "Hidden", "Beyond"]);
        expect(row.relationships?.map((rel) => ("targetName" in rel ? rel.targetName : undefined))).toEqual(
            row.id === "ada" ? ["Red Tower", "Old Inn", "Reason"] : ["Red Tower", "Old Inn"],
        );
    }
    expect(event.summary).toBe(summary + "Beyond");
});

it("charges relationship standings against promptPatchChars and emits relationshipsNotShown and overBudget", () => {
    const longStanding = "x".repeat(LIMITS.promptPatchChars - 10);
    const ada = characterPage("ada", "Ada", {
        sections: [],
        relationships: [
            relationship("r1", { kind: "name", name: "Mira" }, longStanding),
            relationship("r2", { kind: "name", name: "Oren" }, "Still fits nowhere"),
        ],
    });
    const shown = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "Trim" } }]);
    expect(shown.rows).toHaveLength(1);
    expect(shown.rows[0].relationships).toEqual([{ targetName: "Mira", standing: longStanding }]);
    expect(shown.rows[0].relationshipsNotShown).toEqual([{ targetName: "Oren" }]);
    expect(shown.seenRelationships?.get("ada")?.get("name:oren")).toBeNull();

    const tooBig = characterPage("big", "Big", {
        sections: [],
        relationships: [relationship("r-big", { kind: "name", name: "Oren" }, "y".repeat(LIMITS.promptPatchChars + 1))],
    });
    const refused = showTargets([{ page: tooBig, candidate: { targetId: "big", confidence: 1, reason: "Big" } }]);
    expect(refused.rows).toEqual([]);
    expect(refused.refused).toEqual([
        { candidate: { targetId: "big", confidence: 1, reason: "Big" }, refusal: "overBudget" },
    ]);
});

it("lazy-parses unlocked legacy relationships in showTargets and respects legacy locked sections as allLocked", () => {
    const mira = characterPage("mira", "Mira");
    const legacyUnlocked = characterPage("ada", "Ada", {
        relationships: undefined,
        sections: [
            section("identity", "Captain"),
            section("relationships", "- Mira: first mate\n- Dock Guard: owes favor"),
        ],
    });
    const shown = showTargets(
        [{ page: legacyUnlocked, candidate: { targetId: "ada", confidence: 1, reason: "Sync" } }],
        {
            pages: [legacyUnlocked, mira],
        },
    );
    expect(shown.rows[0].sections.map(({ heading }) => heading)).not.toContain("relationships");
    expect(shown.rows[0].relationships).toEqual([
        { targetPageId: "mira", targetTitle: "Mira", standing: "first mate" },
        { targetName: "Dock Guard", standing: "owes favor" },
    ]);

    const allLegacyLocked = characterPage("locked", "Locked", {
        relationships: undefined,
        sections: CHARACTER_SECTION_SLOTS.map((heading) => ({ ...section(heading, "Frozen"), locked: true })),
    });
    expect(writablePage(allLegacyLocked)).toBe(false);
    const lockedResult = showTargets([
        { page: allLegacyLocked, candidate: { targetId: "locked", confidence: 1, reason: "x" } },
    ]);
    expect(lockedResult.refused).toHaveLength(1);
    expect(lockedResult.refused[0].refusal).toBe("allLocked");

    // Partial legacy lock: keeps locked relationships section on row.sections and treats page as writable for remaining slots.
    const partialLocked = characterPage("partial", "Partial", {
        relationships: undefined,
        sections: [{ ...section("relationships", "- Mira: secret"), locked: true }],
    });
    const partialResult = showTargets([
        { page: partialLocked, candidate: { targetId: "partial", confidence: 1, reason: "x" } },
    ]);
    expect(partialResult.rows[0].sections).toContainEqual({
        heading: "relationships",
        locked: true,
        excerpt: "- Mira: secret",
    });
    expect(partialResult.rows[0].relationships).toBeUndefined();
});

it("parses relationship patches with targetPageId, targetName, or standing and discards malformed target shapes", () => {
    const answer = JSON.stringify({
        patches: [
            {
                pageId: "ada",
                heading: "relationships",
                targetPageId: "mira",
                op: "upsert",
                standing: "Sworn allies",
            },
            { pageId: "ada", heading: "relationships", targetName: "Harbor Master", op: "delete" },
            {
                pageId: "ada",
                heading: "goals",
                targetPageId: "mira",
                entryLabel: "ally",
                op: "upsert",
                body: "Help Mira",
            },
            { pageId: "ada", heading: "relationships", targetPageId: "a", targetName: "b", op: "upsert", body: "both" },
            { pageId: "ada", heading: "relationships", targetName: "   ", op: "upsert", body: "blank" },
            { pageId: "ada", heading: "identity", targetPageId: "mira", op: "upsert", body: "wrong heading" },
            {
                pageId: "ada",
                heading: "relationships",
                targetPageId: "mira",
                op: "delta",
                delta: { add: ["- Mira: x"] },
            },
        ],
    });
    expect(parsePatches(answer)).toEqual({
        ok: true,
        warnings: [{ kind: "malformed", detail: "patches: 4" }],
        patches: [
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Sworn allies" },
            { pageId: "ada", heading: "relationships", targetName: "Harbor Master", op: "delete" },
            {
                pageId: "ada",
                heading: "goals",
                targetPageId: "mira",
                entryLabel: "ally",
                op: "upsert",
                body: "Help Mira",
            },
        ],
    });
});

it("commits structured relationship creates, updates, deletes, disputed joins, userCorrected replacements, and vectors", () => {
    const ada = characterPage("ada", "Ada", {
        relationships: [
            relationship("r-guard", { kind: "name", name: "Dock Guard" }, "Suspicious", { userCorrected: true }),
            relationship("r-old", { kind: "name", name: "Former Rival" }, "Feuding"),
        ],
    });
    const mira = characterPage("mira", "Mira");
    const born = { ...characterPage("lin", "Lin"), sections: [] };
    const event = memoryRecords(["event-2"]).events[0];
    const shown = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "Meeting" } }], {
        pages: [ada, mira, born],
    });

    const result = commitPages({
        pages: [ada, mira],
        plan: { targets: [], created: [born], refused: [], names: new Map() },
        admission: { event, repeated: false, scene: null },
        patches: [
            // Create kind: "page" against existing live page
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Trusted companion." },
            // Create kind: "page" against page created in the same commit
            { pageId: "ada", heading: "relationships", targetPageId: "lin", op: "upsert", body: "New apprentice." },
            // Weak contradiction over existing name entry -> disputed join, keeps original casing & userCorrected
            {
                pageId: "ada",
                heading: "relationships",
                targetName: "dock guard",
                op: "upsert",
                body: "Secretly loyal",
                conflict: "contradiction",
                confidence: 0.3,
            },
            // Delete existing unlinked entry
            { pageId: "ada", heading: "relationships", targetName: "Former Rival", op: "delete" },
        ],
        seen: shown.seen,
        seenRelationships: shown.seenRelationships,
        compactions: [],
        sceneId: "scene",
        stamp: { ...stamp(), highlight: { mode: "all", kinds: ["create", "change"], changeGrade: 0 } },
    });

    expect(result.warnings).toEqual([
        { kind: "disputed", pageId: "ada", heading: "relationships", detail: "Ada: relationships (Dock Guard)" },
    ]);
    const savedAda = result.pages.find(({ id }) => id === "ada")!;
    expect(savedAda.relationships).toEqual([
        expect.objectContaining({
            id: "r-guard",
            target: { kind: "name", name: "Dock Guard" },
            standing: "Suspicious\n[disputed] Secretly loyal",
            disputed: true,
            userCorrected: true,
        }),
        expect.objectContaining({
            target: { kind: "page", pageId: "mira", fallbackName: "Mira" },
            standing: "Trusted companion.",
        }),
        expect.objectContaining({
            target: { kind: "page", pageId: "lin", fallbackName: "Lin" },
            standing: "New apprentice.",
        }),
    ]);
    expect(result.receipts).toContainEqual(
        expect.objectContaining({
            pageId: "ada",
            sections: expect.arrayContaining([
                expect.objectContaining({
                    heading: "relationships",
                    relationshipTarget: "Mira",
                    highlighted: "create",
                }),
                expect.objectContaining({ heading: "relationships", relationshipTarget: "Lin", highlighted: "create" }),
                expect.objectContaining({
                    heading: "relationships",
                    relationshipId: "r-guard",
                    relationshipTarget: "Dock Guard",
                    highlighted: "contradiction",
                }),
                expect.objectContaining({
                    heading: "relationships",
                    relationshipId: "r-old",
                    relationshipTarget: "Former Rival",
                    highlighted: "delete",
                }),
            ]),
        }),
    );
    // Deleted relationship emits no vector text; created and updated ones emit relationshipVectorText.
    expect(result.vectorTexts.sort()).toEqual([
        "Ada: relationships - Dock Guard: Suspicious\n[disputed] Secretly loyal",
        "Ada: relationships - Lin: New apprentice.",
        "Ada: relationships - Mira: Trusted companion.",
    ]);

    // Replacing a userCorrected disputed entry with a settled standing clears both flags cleanly and reverts back.
    const settledShown = showTargets(
        [{ page: savedAda, candidate: { targetId: "ada", confidence: 1, reason: "Settled" } }],
        {
            pages: [savedAda, mira, born],
        },
    );
    const settled = commitPages({
        pages: [savedAda, mira, born],
        plan: { targets: [], created: [], refused: [], names: new Map() },
        admission: { event, repeated: false, scene: null },
        patches: [
            {
                pageId: "ada",
                heading: "relationships",
                targetName: "Dock Guard",
                op: "upsert",
                body: "Verified ally.",
            },
        ],
        seen: settledShown.seen,
        seenRelationships: settledShown.seenRelationships,
        compactions: [],
        sceneId: "scene",
        stamp: stamp(),
    });
    const afterSettle = settled.pages.find(({ id }) => id === "ada")!;
    const guard = afterSettle.relationships!.find(({ id }) => id === "r-guard")!;
    expect(guard.standing).toBe("Verified ally.");
    expect(guard.disputed).toBeUndefined();
    expect(guard.userCorrected).toBeUndefined();
    const reverted = revertChange(afterSettle, afterSettle.history.at(-1)!.id, { now: 300, newId: () => "rev" });
    expect(reverted?.page.relationships!.find(({ id }) => id === "r-guard")).toMatchObject({
        standing: "Suspicious\n[disputed] Secretly loyal",
        disputed: true,
        userCorrected: true,
    });
});

it("refuses only the affected page when a shown relationship changes before commit", () => {
    const ally = relationship("r-mira", { kind: "page", pageId: "mira" }, "Ally");
    const ada = characterPage("ada", "Ada", { relationships: [ally] });
    const mira = characterPage("mira", "Mira");
    const shown = showTargets(
        [ada, mira].map((page) => ({ page, candidate: { targetId: page.id, confidence: 1, reason: "Reunion" } })),
        { pages: [ada, mira] },
    );
    expect(shown.rows.find(({ id }) => id === "ada")?.relationships).toMatchObject([
        { targetPageId: "mira", standing: "Ally" },
    ]);

    const freshAda = { ...ada, relationships: [{ ...ally, standing: "Sibling", updatedAt: 2 }] };
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([freshAda, mira].map((page) => [page.id, page])),
        patches: [
            { pageId: "ada", heading: "identity", op: "upsert", body: "Captain" },
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Rival" },
            { pageId: "mira", heading: "identity", op: "upsert", body: "Navigator" },
        ],
        seen: shown.seen,
        seenRelationships: shown.seenRelationships,
        stamp: stamp(),
    });

    const kept = changes.get("ada")?.page ?? freshAda;
    expect(kept.relationships).toMatchObject([{ standing: "Sibling" }]);
    expect(changes.has("ada")).toBe(false);
    expect(changes.get("mira")?.page.sections).toMatchObject([{ heading: "identity", body: "Navigator" }]);
    expect(warnings).toMatchObject([
        { pageId: "ada", heading: "identity", kind: "pageRefused" },
        { pageId: "ada", heading: "relationships", kind: "unseenSection" },
    ]);
});

it("refuses invalid targets, filtered/locked/duplicate/over-cap relationships, and keeps siblings on relationshipTooLong", () => {
    const mira = characterPage("mira", "Mira");
    const trashed = { ...characterPage("trashed", "Trashed"), trashedAt: 10 };
    const scene = { ...characterPage("scene", "Scene"), type: "scene" as const };
    const ada = characterPage("ada", "Ada", {
        relationships: [
            relationship("r-locked", { kind: "page", pageId: "mira", fallbackName: "Mira" }, "Locked", {
                locked: true,
            }),
            relationship("r-unseen", { kind: "name", name: "Oren" }, "Hidden"),
        ],
    });
    const shown = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "Check" } }], {
        pages: [ada, mira, trashed, scene],
        events: [memoryRecords(["ev"]).events[0]],
    });

    const refuseCases: { name: string; patch: MemoryPatch; expectedKind: string }[] = [
        {
            name: "new kind: name creation",
            patch: { pageId: "ada", heading: "relationships", targetName: "Stranger", op: "upsert", body: "Met once" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "self-link",
            patch: { pageId: "ada", heading: "relationships", targetPageId: "ada", op: "upsert", body: "Self" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "trashed page target",
            patch: { pageId: "ada", heading: "relationships", targetPageId: "trashed", op: "upsert", body: "Gone" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "scene page target",
            patch: { pageId: "ada", heading: "relationships", targetPageId: "scene", op: "upsert", body: "Place" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "nonexistent page target",
            patch: { pageId: "ada", heading: "relationships", targetPageId: "missing", op: "upsert", body: "None" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "whole-section character relationships patch without target",
            patch: { pageId: "ada", heading: "relationships", op: "upsert", body: "- Mira: x" },
            expectedKind: "invalidRelationshipTarget",
        },
        {
            name: "locked relationship",
            patch: { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Changed" },
            expectedKind: "lockedSection",
        },
        {
            name: "filtered/unseen relationship",
            patch: { pageId: "ada", heading: "relationships", targetName: "Oren", op: "upsert", body: "Changed" },
            expectedKind: "unseenSection",
        },
        {
            name: "delta on relationships",
            patch: { pageId: "ada", heading: "relationships", op: "delta", delta: { add: ["- Mira: x"] } },
            expectedKind: "malformed",
        },
    ];

    for (const testCase of refuseCases) {
        const changes: PageChanges = new Map();
        const warnings = applyPatches({
            changes,
            pages: new Map([ada, mira, trashed, scene].map((p) => [p.id, p])),
            patches: [testCase.patch, { pageId: "ada", heading: "identity", op: "upsert", body: "Should roll back" }],
            seen: shown.seen,
            seenRelationships: shown.seenRelationships,
            stamp: stamp(),
        });
        expect(changes.has("ada"), testCase.name).toBe(false);
        expect(
            warnings.map(({ kind }) => kind),
            testCase.name,
        ).toEqual([testCase.expectedKind, "pageRefused"]);
    }

    // Duplicate target in same group
    const cleanAda = characterPage("ada", "Ada", { relationships: [] });
    const cleanShown = showTargets([{ page: cleanAda, candidate: { targetId: "ada", confidence: 1, reason: "Dup" } }], {
        pages: [cleanAda, mira],
    });
    const dupChanges: PageChanges = new Map();
    const dupWarnings = applyPatches({
        changes: dupChanges,
        pages: new Map([
            [cleanAda.id, cleanAda],
            [mira.id, mira],
        ]),
        patches: [
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "One" },
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Two" },
        ],
        seen: cleanShown.seen,
        seenRelationships: cleanShown.seenRelationships,
        stamp: stamp(),
    });
    expect(dupChanges.has("ada")).toBe(false);
    expect(dupWarnings.map(({ kind }) => kind)).toEqual(["pageRefused", "duplicateRelationship"]);

    // Too many relationships (> 64)
    const fullAda = characterPage("full", "Full", {
        relationships: Array.from({ length: LIMITS.relationshipsPerPage }, (_, i) =>
            relationship(`r-${i}`, { kind: "name", name: `NPC ${i}` }, "Known"),
        ),
    });
    const fullShown = showTargets([{ page: fullAda, candidate: { targetId: "full", confidence: 1, reason: "Full" } }], {
        pages: [fullAda, mira],
    });
    const capChanges: PageChanges = new Map();
    const capWarnings = applyPatches({
        changes: capChanges,
        pages: new Map([
            [fullAda.id, fullAda],
            [mira.id, mira],
        ]),
        patches: [{ pageId: "full", heading: "relationships", targetPageId: "mira", op: "upsert", body: "65th" }],
        seen: fullShown.seen,
        seenRelationships: fullShown.seenRelationships,
        stamp: stamp(),
    });
    expect(capChanges.has("full")).toBe(false);
    expect(capWarnings.map(({ kind }) => kind)).toEqual(["tooManyRelationships"]);

    // Hard cap: auto-buffer (210 for soft 150) refuses ONLY that relationship patch, leaving sibling updates intact!
    const hardCap = defaultRelationshipStandingHardCap(LIMITS.relationshipStandingSoftChars);
    expect(hardCap).toBe(210);
    const hardChanges: PageChanges = new Map();
    const hardWarnings = applyPatches({
        changes: hardChanges,
        pages: new Map([
            [cleanAda.id, cleanAda],
            [mira.id, mira],
        ]),
        patches: [
            {
                pageId: "ada",
                heading: "relationships",
                targetPageId: "mira",
                op: "upsert",
                body: "z".repeat(hardCap + 1),
            },
            {
                pageId: "ada",
                heading: "goals",
                entryLabel: "Harbor",
                op: "upsert",
                body: "Reach the harbor",
            },
        ],
        seen: cleanShown.seen,
        seenRelationships: cleanShown.seenRelationships,
        stamp: stamp(),
    });
    expect(hardWarnings).toEqual([
        { kind: "relationshipTooLong", pageId: "ada", heading: "relationships", detail: "Ada: relationships (Mira)" },
    ]);
    const savedHardAda = hardChanges.get("ada")!.page;
    expect(savedHardAda.relationships).toEqual([]);
    expect(savedHardAda.entries).toEqual([
        expect.objectContaining({ slot: "goals", label: "Harbor", text: "Reach the harbor" }),
    ]);

    // Explicit custom hard cap allows longer standing up to configured ceiling.
    const customHardChanges: PageChanges = new Map();
    const customHardWarnings = applyPatches({
        changes: customHardChanges,
        pages: new Map([
            [cleanAda.id, cleanAda],
            [mira.id, mira],
        ]),
        patches: [
            { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "z".repeat(260) },
        ],
        seen: cleanShown.seen,
        seenRelationships: cleanShown.seenRelationships,
        relationshipStandingHardChars: 300,
        stamp: stamp(),
    });
    expect(customHardWarnings).toEqual([]);
    expect(customHardChanges.get("ada")!.page.relationships![0].standing).toBe("z".repeat(260));
});

it("lazily converts unlocked legacy relationships on patch without losing untouched entries and checks emptiesPage", () => {
    const mira = characterPage("mira", "Mira");
    const legacy = characterPage("ada", "Ada", {
        relationships: undefined,
        sections: [section("relationships", "- Mira: sister\n- Dock Guard: owes coin")],
    });
    const shown = showTargets([{ page: legacy, candidate: { targetId: "ada", confidence: 1, reason: "Update" } }], {
        pages: [legacy, mira],
    });
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([
            [legacy.id, legacy],
            [mira.id, mira],
        ]),
        patches: [{ pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "First mate" }],
        seen: shown.seen,
        seenRelationships: shown.seenRelationships,
        stamp: stamp(),
    });
    expect(warnings).toEqual([]);
    const saved = changes.get("ada")!.page;
    expect(saved.sections.some(({ heading }) => heading === "relationships")).toBe(false);
    expect(saved.relationships).toEqual([
        expect.objectContaining({
            target: { kind: "page", pageId: "mira", fallbackName: "Mira" },
            standing: "First mate",
        }),
        expect.objectContaining({ target: { kind: "name", name: "Dock Guard" }, standing: "owes coin" }),
    ]);

    // Refuses emptying page when deleting the last relationship with no remaining sections.
    const oneRelOnly = characterPage("solo", "Solo", {
        sections: [],
        relationships: [relationship("r1", { kind: "name", name: "Mira" }, "Friend")],
    });
    const oneShown = showTargets([
        { page: oneRelOnly, candidate: { targetId: "solo", confidence: 1, reason: "Drop" } },
    ]);
    const emptyChanges: PageChanges = new Map();
    const emptyWarnings = applyPatches({
        changes: emptyChanges,
        pages: new Map([[oneRelOnly.id, oneRelOnly]]),
        patches: [{ pageId: "solo", heading: "relationships", targetName: "Mira", op: "delete" }],
        seen: oneShown.seen,
        seenRelationships: oneShown.seenRelationships,
        stamp: stamp(),
    });
    expect(emptyChanges.has("solo")).toBe(false);
    expect(emptyWarnings.map(({ kind }) => kind)).toEqual(["emptiesPage"]);
});

it("includes relationship patch targetPageId titles in collectRunLabels", () => {
    const ada = characterPage("ada", "Ada");
    const mira = characterPage("mira", "Mira");
    expect(
        collectRunLabels(
            {
                patches: [
                    { pageId: "ada", heading: "relationships", targetPageId: "mira", op: "upsert", body: "Allies" },
                ],
            },
            {
                pages: [ada, mira],
                trash: [],
                threads: [],
            },
        ),
    ).toEqual({ ada: "Ada", mira: "Mira" });
});
