// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import {
    MEMORY_PACKAGE_VERSION,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    normalizeStructuredMemorySettings,
    pageEntryKey,
    type MemoryEvent,
    type MemoryPage,
    type MemoryPageEntry,
    type MemoryPatch,
    type MemorySection,
    type MemorySource,
    type MemoryThread,
} from "../../../../../shared/structuredMemory.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../data/kinds.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { createResourceStore } from "../../../data/resourceStore.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { applyCompactions, compactionTargets } from "./compact.ts";
import { inheritedRecords } from "./inherit.ts";
import { parseMemoryPackage } from "./importPackage.ts";
import {
    applyPageTool,
    castSlice,
    changedSectionTexts,
    changeEntry,
    MemoryPageToolRefusal,
    revertChange,
    type PageChanges,
    type PageStamp,
} from "./pages.ts";
import { applyPatches, commitPages, parsePatches, showTargets, writablePage } from "./patches.ts";
import { rebuildChanges } from "./rebuild.ts";
import { flagUnsupportedSections } from "./edits.ts";
import { parseRestoredRecords } from "./restore.ts";
import { prepareRetrieval, recordVectorTexts, retrieveLanes } from "./retrieve.ts";

const stamp = (eventId = "e2", at = 200): PageStamp => {
    let n = 0;
    return {
        eventId,
        sources: [{ messageId: "m2", hash: "h2", index: 1 }],
        at,
        newId: () => `${eventId}-hist-${++n}`,
    };
};

const sec = (heading: string, body: string, locked = false): MemorySection => ({
    heading,
    body,
    locked,
    updatedAt: 1,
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

const charPage = (id: string, title = id, extra: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], title).pages[0],
    type: "character",
    sections: [sec("identity", `${title} bio`), sec("currentState", `${title} waits`)],
    ...extra,
});

it("warms only changed page rows retrieval can score and preserves visible target names", () => {
    const pages = (["always", "never", "auto"] as const).map((contextMode) =>
        charPage(contextMode, contextMode.toUpperCase(), {
            contextMode,
            sections: [sec("identity", "Courier"), { ...sec("currentState", "Hidden"), suppressed: true }],
            entries: [
                entry("a", "inventory", "Key", "Brass", { targetPageId: "always" }),
                entry("b", "inventory", "Map", "Hidden", { suppressed: true }),
            ],
            relationships: ["Mira", "Oren"].map((name, i) => ({
                id: name,
                target: { kind: "name" as const, name },
                standing: "Friend",
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
                ...(i ? { suppressed: true as const } : {}),
            })),
        }),
    );
    const changes: PageChanges = new Map();
    for (const page of pages) {
        changes.set(page.id, {
            page,
            created: false,
            sections: [
                ...page.sections.map(({ heading }) => ({ heading })),
                ...page.entries!.map(({ slot, id }) => ({ heading: slot, entryId: id })),
                ...page.relationships!.map(({ id }) => ({ heading: "relationships", relationshipId: id })),
            ],
        });
    }
    const texts = changedSectionTexts(changes);
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain("ALWAYS");
    expect(texts.toSorted()).toEqual(
        recordVectorTexts({ events: [], pages }, { events: false, pages: true }).pages.toSorted(),
    );
});

it("parses entry patches, accepts text alias, prioritizes condition/relevant entries, and enforces isolated refusals", () => {
    const parsed = parsePatches(
        JSON.stringify({
            patches: [
                {
                    pageId: "ada",
                    heading: "inventory",
                    entryLabel: "  Brass Key ",
                    targetPageId: "key",
                    targetThreadId: "t1",
                    op: "upsert",
                    text: "Carries the brass key\n(was: lost)",
                },
                {
                    pageId: "ada",
                    heading: "condition",
                    entryLabel: "HP",
                    op: "delete",
                },
                // delta op must be rejected
                {
                    pageId: "ada",
                    heading: "goals",
                    op: "delta",
                    delta: { add: ["- Seek harbor"] },
                },
                // entryLabel rejected on prose heading
                {
                    pageId: "ada",
                    heading: "identity",
                    entryLabel: "Bio",
                    op: "upsert",
                    body: "Sailor",
                },
            ],
        }),
    );
    expect(parsed).toEqual({
        ok: true,
        warnings: [{ kind: "malformed", detail: "patches: 2" }],
        patches: [
            {
                pageId: "ada",
                heading: "inventory",
                entryLabel: "Brass Key",
                targetPageId: "key",
                targetThreadId: "t1",
                op: "upsert",
                body: "Carries the brass key\n(was: lost)",
            },
            {
                pageId: "ada",
                heading: "condition",
                entryLabel: "HP",
                op: "delete",
            },
        ],
    });

    const keyItem: MemoryPage = { ...memoryRecords(["key"], "Brass Key").pages[0], type: "item", sections: [] };
    const harbor: MemoryPage = { ...memoryRecords(["harbor"], "Harbor").pages[0], type: "location", sections: [] };
    const thread: MemoryThread = { id: "t1", title: "Find gate", who: ["ada"], state: "open" };
    const ada = charPage("ada", "Ada", {
        entries: [
            entry("e-hp", "condition", "HP", "80/100"),
            entry("e-inv", "inventory", "Brass Key", "Tucked in pocket", { targetPageId: "key", targetThreadId: "t1" }),
            entry("e-locked", "goals", "Vow", "Protect harbor", { locked: true }),
        ],
        history: [
            {
                id: "rev-entry",
                heading: "inventory",
                before: null,
                entryId: "e-inv",
                entryBefore: {
                    slot: "inventory",
                    label: "Brass Key",
                    text: "Returned to owner",
                    provenance: ["e1"],
                    sources: [],
                },
                kind: "revert",
                highlighted: false,
                at: 50,
            },
        ],
    });
    const shown = showTargets([{ page: ada, candidate: { targetId: "ada", confidence: 1, reason: "Check" } }], {
        pages: [ada, keyItem, harbor],
    });
    expect(shown.rows[0].takenBack).toEqual([
        { heading: "inventory", entryLabel: "Brass Key", text: "Returned to owner" },
    ]);
    expect(shown.rows[0].entries).toEqual([
        expect.objectContaining({ slot: "condition", label: "HP", text: "80/100" }),
        expect.objectContaining({
            slot: "inventory",
            label: "Brass Key",
            text: "Tucked in pocket",
            targetPageId: "key",
            targetThreadId: "t1",
        }),
        expect.objectContaining({ slot: "goals", label: "Vow", locked: true }),
    ]);

    // Isolated refusals: too-long entry does not poison a later valid patch for same key,
    // invalid target / missing thread / duplicate / self-link refuse only themselves without cancelling siblings,
    // and updating existing entry preserves omitted links and never appends (was: ...).
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([
            [ada.id, ada],
            [keyItem.id, keyItem],
            [harbor.id, harbor],
        ]),
        threads: [thread],
        patches: [
            {
                pageId: "ada",
                heading: "goals",
                entryLabel: "Voyage",
                op: "upsert",
                body: "x".repeat(LIMITS.entryTextHardChars + 1),
            },
            {
                pageId: "ada",
                heading: "goals",
                entryLabel: "Voyage",
                targetPageId: "harbor",
                op: "upsert",
                body: "Sail before storm",
            },
            {
                pageId: "ada",
                heading: "goals",
                entryLabel: "Voyage",
                op: "upsert",
                body: "Duplicate ignored",
            },
            {
                pageId: "ada",
                heading: "goals",
                entryLabel: "Bad Thread",
                targetThreadId: "missing-thread",
                op: "upsert",
                body: "No thread",
            },
            {
                pageId: "ada",
                heading: "inventory",
                entryLabel: "brass key",
                op: "upsert",
                body: "Polished and ready",
                was: "Tucked in pocket",
            },
        ],
        seen: shown.seen,
        seenEntries: shown.seenEntries,
        stamp: stamp(),
    });
    expect(warnings.map(({ kind }) => kind)).toEqual(["entryTooLong", "duplicateEntry", "invalidEntryTarget"]);
    const saved = changes.get("ada")!.page;
    expect(saved.entries).toEqual([
        expect.objectContaining({ id: "e-hp", text: "80/100" }),
        expect.objectContaining({
            id: "e-inv",
            label: "brass key",
            text: "Polished and ready",
            targetPageId: "key",
            targetThreadId: "t1",
        }),
        expect.objectContaining({ id: "e-locked", locked: true }),
        expect.objectContaining({ slot: "goals", label: "Voyage", text: "Sail before storm", targetPageId: "harbor" }),
    ]);

    // Invalid delete must not inflate capacity on full 32-section non-character note page.
    const fullNote: MemoryPage = {
        ...memoryRecords(["note-full"], "Note").pages[0],
        type: "note",
        sections: [
            sec("condition", "Existing free heading"),
            ...Array.from({ length: LIMITS.sectionsPerPage - 1 }, (_, i) => sec(`H${i}`, `Body ${i}`)),
        ],
    };
    const fullShown = showTargets([
        { page: fullNote, candidate: { targetId: "note-full", confidence: 1, reason: "x" } },
    ]);
    const noteChanges: PageChanges = new Map();
    const noteWarnings = applyPatches({
        changes: noteChanges,
        pages: new Map([[fullNote.id, fullNote]]),
        patches: [
            { pageId: "note-full", heading: "condition", entryLabel: "Bad", op: "delete" },
            { pageId: "note-full", heading: "ExtraSection", op: "upsert", body: "Should overflow" },
        ],
        seen: fullShown.seen,
        stamp: stamp(),
    });
    expect(noteChanges.has("note-full")).toBe(false);
    expect(noteWarnings.map(({ kind }) => kind)).toEqual(["invalidEntryTarget", "tooManySections"]);
});

it("enforces legacy character slot locks even after entries exist and snapshots unlocked legacy cleanup", () => {
    const legacyLocked = charPage("ada", "Ada", {
        sections: [
            sec("identity", "Scout"),
            sec("condition", "Injured leg", true),
            sec("inventory", "Old rope", false),
        ],
    });
    expect(
        writablePage(
            charPage("all-locked", "All", {
                sections: [
                    "identity",
                    "currentState",
                    "condition",
                    "abilities",
                    "relationships",
                    "goals",
                    "inventory",
                    "openContinuity",
                ].map((h) => sec(h, "Frozen", true)),
            }),
        ),
    ).toBe(false);

    // Initialize inventory entry while condition remains locked legacy section
    const invChanges: PageChanges = new Map();
    changeEntry(
        invChanges,
        legacyLocked,
        { target: { slot: "inventory", label: "Compass" }, text: "Silver compass", kind: "create" },
        stamp("e2"),
    );
    const initialized = invChanges.get("ada")!.page;
    expect(initialized.sections.map(({ heading }) => heading)).toEqual(["identity", "condition"]);
    expect(initialized.entries!.map(({ label }) => label)).toEqual(["Old rope", "Compass"]);
    expect(initialized.history).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                heading: "inventory",
                kind: "delete",
                before: expect.objectContaining({ body: "Old rope" }),
            }),
            expect.objectContaining({
                heading: "inventory",
                entryId: initialized.entries![1].id,
                kind: "create",
            }),
        ]),
    );

    // Now initialized has page.entries !== undefined; adding a condition entry must STILL be refused as lockedSection
    const shown = showTargets([{ page: initialized, candidate: { targetId: "ada", confidence: 1, reason: "Check" } }]);
    expect(shown.rows[0].sections).toContainEqual(expect.objectContaining({ heading: "condition", locked: true }));
    const condChanges: PageChanges = new Map();
    const condWarnings = applyPatches({
        changes: condChanges,
        pages: new Map([[initialized.id, initialized]]),
        patches: [{ pageId: "ada", heading: "condition", entryLabel: "Leg", op: "upsert", body: "Healed" }],
        seen: shown.seen,
        seenEntries: shown.seenEntries,
        stamp: stamp("e3"),
    });
    expect(condWarnings).toEqual([expect.objectContaining({ kind: "lockedSection", heading: "condition" })]);
    expect(condChanges.has("ada")).toBe(false);
});

const patchPage = (page: MemoryPage, patches: Omit<MemoryPatch, "pageId">[]) => {
    const shown = showTargets([{ page, candidate: { targetId: page.id, confidence: 1, reason: "Check" } }]);
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([[page.id, page]]),
        patches: patches.map((patch) => ({ pageId: page.id, ...patch })),
        seen: shown.seen,
        seenEntries: shown.seenEntries,
        stamp: stamp(),
    });
    return { row: shown.rows[0], warnings, written: changes.get(page.id)?.page };
};

it("shows both writer calls an old list section and keeps the lines a patch leaves alone", () => {
    const goals: MemorySection = {
        ...sec(
            "goals",
            [
                "- Find the brass key",
                "- Oath: Guard the harbor",
                "• Meet Ben at 10:30",
                "(was: - Find the map",
                "- Oath: Leave the harbor)",
            ].join("\n"),
        ),
        userCorrected: true,
    };
    const ada = charPage("ada", "Ada", {
        sections: [sec("identity", "Scout"), goals, sec("knowledge", "The vault opens at dawn")],
    });
    expect(castSlice([{ ...ada, contextMode: "always" }], [])[0].sections.map(({ heading }) => heading)).toEqual([
        "identity",
        "goals",
        "knowledge",
    ]);
    const { row, warnings, written } = patchPage(ada, [
        { heading: "goals", entryLabel: "Oath", op: "upsert", body: "Guard the lighthouse", conflict: "change" },
        { heading: "goals", entryLabel: "Find the brass key", op: "delete" },
        { heading: "goals", entryLabel: "Letter", op: "upsert", body: "Deliver the letter" },
        { heading: "knowledge", op: "upsert", body: "The vault opens at dusk" },
    ]);
    expect(row.sections).toContainEqual({ heading: "knowledge", body: "The vault opens at dawn" });
    expect(row.entries).toEqual([
        { slot: "goals", label: "Find the brass key", text: "Find the brass key", userCorrected: true },
        { slot: "goals", label: "Oath", text: "Guard the harbor", userCorrected: true },
        { slot: "goals", label: "Meet Ben at 10:30", text: "Meet Ben at 10:30", userCorrected: true },
    ]);
    expect(warnings).toEqual([]);
    expect(written!.entries!.map(({ label, text }) => [label, text])).toEqual([
        ["Oath", "Guard the lighthouse"],
        ["Meet Ben at 10:30", "Meet Ben at 10:30"],
        ["Letter", "Deliver the letter"],
    ]);
    const { heading, body, ...kept } = goals;
    expect(written!.entries![1]).toEqual({ ...kept, ...written!.entries![1] });
    expect(written!.sections.map(({ heading, body }) => [heading, body])).toEqual([
        ["identity", "Scout"],
        ["knowledge", "The vault opens at dusk"],
    ]);
    expect(written!.history.filter(({ heading, entryId }) => heading === "goals" && !entryId)).toEqual([
        expect.objectContaining({ kind: "delete", before: expect.objectContaining({ body: goals.body }) }),
    ]);
    expect(parseRestoredRecords({ pages: [written!], events: [], threads: [] })).not.toBeNull();
});

it("keeps every text an old list section holds for one item, a disputed one with its mark", () => {
    const body = "- HP: 80/100\n- Scar: left arm\n- scar: right leg\n- Fatigue:\n[disputed] - HP: 20/100";
    const ada = charPage("ada", "Ada", { sections: [{ ...sec("condition", body), disputed: true }] });
    const { written } = patchPage(ada, [{ heading: "condition", entryLabel: "Mood", op: "upsert", body: "Calm" }]);
    expect(written!.entries!.map(({ label, text, disputed }) => [label, text, !!disputed])).toEqual([
        ["HP", "80/100\n[disputed] 20/100", true],
        ["Scar", "left arm\nright leg", true],
        ["Fatigue:", "Fatigue:", true],
        ["Mood", "Calm", false],
    ]);
});

it("keeps an old list section whole when its lines and the new entry have no room", () => {
    const body = Array.from({ length: LIMITS.entriesPerPage }, (_, i) => `- Item ${i}: Kept`).join("\n");
    const ada = charPage("ada", "Ada", {
        sections: [sec("identity", "Scout"), sec("inventory", body)],
        entries: [entry("g1", "goals", "Harbor", "Reach the harbor")],
    });
    const add = { heading: "inventory", entryLabel: "Lantern", op: "upsert", body: "Brass" } as const;
    const goal = { heading: "goals", entryLabel: "Harbor", op: "upsert", body: "Leave the harbor" } as const;
    const full = patchPage(ada, [add, goal]);
    expect(full.warnings).toEqual([expect.objectContaining({ kind: "tooManyEntries", heading: "inventory" })]);
    expect(full.written!.sections.at(-1)).toEqual(ada.sections[1]);
    expect(full.written!.entries!.map(({ text }) => text)).toEqual(["Leave the harbor"]);

    const removals = [0, 1].map((i) => ({ heading: "inventory", entryLabel: `Item ${i}`, op: "delete" }) as const);
    const freed = patchPage(ada, [...removals, add]);
    expect(freed.warnings).toEqual([]);
    expect(freed.written!.entries).toHaveLength(LIMITS.entriesPerPage);
    expect(freed.written!.sections.map(({ heading }) => heading)).toEqual(["identity"]);
});

it("keeps a person's old list section through a rebuild whose writer filled the slot", () => {
    const goals = { ...sec("goals", "- Oath: Guard the harbor\n- Find the brass key"), userCorrected: true as const };
    const swap = (staged: MemoryPageEntry[]) =>
        rebuildChanges(
            "rebuild",
            { pages: [charPage("ada", "Ada", { sections: [goals] })], events: [], threads: [] },
            {
                pages: [charPage("ada", "Ada", { sections: [], entries: staged })],
                events: [{ ...memoryRecords(["s1"]).events[0], createdRevision: 1 }],
                threads: [],
            },
        )!.pages![0];
    const swapped = swap([
        entry("s-oath", "goals", "Oath", "Leave the harbor"),
        entry("s-new", "goals", "Letter", "Deliver the letter"),
    ]);
    expect(swapped.entries!.map(({ label, text, userCorrected }) => [label, text, !!userCorrected])).toEqual([
        ["Oath", "Guard the harbor", true],
        ["Letter", "Deliver the letter", false],
        ["Find the brass key", "Find the brass key", true],
    ]);
    expect(swapped.sections).toEqual([]);
    expect(swap([entry("s-key", "inventory", "Key", "Brass")]).sections).toEqual([goals]);
});

it("handles entry merge lock preservation, external snapshot remapping, splitPages, revert, and compaction skip", () => {
    const ada = charPage("ada", "Ada", {
        entries: [
            entry("a-sword", "inventory", "Sword", "Locked steel blade", { locked: true }),
            entry("a-badge", "inventory", "Badge", "Harbor watch"),
        ],
    });
    const clone = charPage("clone", "Ada Clone", {
        entries: [
            entry("c-sword", "inventory", "sword", "Rusty blade", { locked: false }),
            entry("c-goal", "goals", "Map", "Find harbor map", { targetPageId: "clone" }),
        ],
    });
    const ben = charPage("ben", "Ben", {
        entries: [entry("b-ally", "openContinuity", "Debt", "Owes Ada Clone")],
        history: [
            {
                id: "hist-prev",
                heading: "openContinuity",
                entryId: "b-ally",
                entryBefore: {
                    slot: "openContinuity",
                    label: "Debt",
                    text: "Early debt",
                    targetPageId: "clone",
                    provenance: ["e0"],
                    sources: [],
                },
                before: null,
                kind: "change",
                highlighted: false,
                at: 50,
            },
        ],
    });
    ben.entries![0].targetPageId = "clone";
    const allPages = [ada, clone, ben];
    const records = {
        pages: () => allPages,
        page: (id: string) => allPages.find((p) => p.id === id),
        events: () => [],
        threads: () => [],
        facts: () => [],
    };
    const editStamp = { now: 250, newId: () => `tool-${Math.random()}` };
    const merged = applyPageTool(records, { kind: "merge", sourceId: "clone", targetId: "ada" }, editStamp)!;
    const mergedAda = merged.changes.pages!.find(({ id }) => id === "ada")!;
    expect(mergedAda.entries).toEqual([
        expect.objectContaining({ id: "a-sword", text: "Locked steel blade", locked: true }),
        expect.objectContaining({ id: "a-badge" }),
        expect.objectContaining({ id: "c-goal" }),
    ]);
    expect(mergedAda.entries!.find(({ id }) => id === "c-goal")?.targetPageId).toBeUndefined();
    const updatedBen = merged.changes.pages!.find(({ id }) => id === "ben")!;
    expect(updatedBen.entries![0].targetPageId).toBe("ada");
    expect(updatedBen.history[0].entryBefore?.targetPageId).toBe("ada");

    // Compaction skips entry receipt rows
    const changes: PageChanges = new Map();
    changeEntry(
        changes,
        ada,
        { target: { slot: "goals", label: "Long Goal" }, text: "G".repeat(300), kind: "create" },
        stamp("e2"),
    );
    const createdPage = changes.get("ada")!.page;
    expect(changes.get("ada")!.sections).toMatchObject([
        { heading: "goals", entryId: createdPage.entries!.at(-1)!.id, entryLabel: "Long Goal" },
    ]);
    expect(compactionTargets(changes)).toEqual({ targets: [], warnings: [] });
    expect(
        applyCompactions({
            changes,
            pages: new Map([[createdPage.id, createdPage]]),
            compactions: [{ pageId: "ada", heading: "goals", from: "G".repeat(300), body: "Short" }],
            stamp: stamp("e2"),
        }),
    ).toEqual([expect.objectContaining({ kind: "compactionStale" })]);

    // Split by entry slot and revert entry creation
    const splitPagesList = [createdPage];
    const split = applyPageTool(
        {
            pages: () => splitPagesList,
            page: (id: string) => splitPagesList.find((p) => p.id === id),
            events: () => [],
            threads: () => [],
            facts: () => [],
        },
        { kind: "split", pageId: "ada", headings: ["goals"], title: "Ada Goals", aliases: [] },
        { now: 300, newId: () => "split-hist-1" },
    )!;
    expect(split.shown!.entries!.map(({ slot }) => slot)).toEqual(["goals"]);
    expect(split.changes.pages![0].entries!.every(({ slot }) => slot !== "goals")).toBe(true);

    const lastHistId = createdPage.history.at(-1)!.id;
    const reverted = revertChange(createdPage, lastHistId, { now: 500, newId: () => "rev-2" });
    expect(reverted?.page.entries?.some(({ label }) => label === "Long Goal")).toBe(false);
});

it("keeps conditions outside the eight-entry cap and follows only visible links on an auto page", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "structured-entries-read-"));
    const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
    onTestFinished(() => {
        cache.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const db = { hypaModel: "MiniLM" } as MemoryHost["db"];
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: async (texts) =>
                texts.map((text) => new Float32Array(/matched-inv|Trinket|identity/.test(text) ? [1, 0] : [0, 1])),
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        },
        fetchImpl: globalThis.fetch,
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "k" });
    const host: Pick<MemoryHost, "db" | "embeddings" | "fence"> = { db, embeddings, fence: () => {} };

    const harbor: MemoryPage = {
        ...memoryRecords(["harbor"], "Harbor").pages[0],
        type: "location",
        sections: [sec("overview", "Old port")],
    };
    const secretPlace: MemoryPage = {
        ...memoryRecords(["secret"], "Secret Vault").pages[0],
        type: "location",
        contextMode: "never",
        sections: [sec("overview", "Hidden")],
    };
    const ada = charPage("ada", "Ada", {
        entries: [
            entry("c1", "condition", "HP", "75/100"),
            entry("p1", "goals", "Pinned Goal", "Guard harbor", { pinned: true, targetPageId: "harbor" }),
            entry("n1", "goals", "Secret Link", "Check stash", { pinned: true, targetPageId: "secret" }),
            // All seven match equally. The two pinned goals leave room for the six newest.
            ...Array.from({ length: 7 }, (_, i) =>
                entry(`g-${i}`, "inventory", i === 6 ? "matched-inv" : `Trinket ${i}`, `Item ${i}`, { updatedAt: i }),
            ),
        ],
    });
    const result = await retrieveLanes(host, {
        pages: [ada, harbor, secretPlace],
        events: [],
        threads: [],
        facts: [],
        entries: [{ messageId: "m1", role: "user", text: "matched-inv query" }],
        window: { start: 0, dropped: new Set() },
        stage: ["ada"],
        settings: normalizeStructuredMemorySettings({
            flowEvents: 0,
            laneTargets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 },
        }),
        targets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 },
    });
    const pageItems = result.lanes.find(({ lane }) => lane === "pages")!.items;
    const adaItem = pageItems.find(({ id }) => id === "ada")!;
    expect(adaItem.line).toContain("HP: 75/100");
    expect(adaItem.line).toContain("- Pinned Goal (Harbor): Guard harbor");
    expect(adaItem.line).toContain("- Secret Link: Check stash");
    expect(adaItem.line).toContain("- matched-inv: Item 6");
    expect(adaItem.line.match(/Item \d+/g)).toEqual(["Item 1", "Item 2", "Item 3", "Item 4", "Item 5", "Item 6"]);
    expect(adaItem.line).not.toContain("Trinket 0");
    expect(adaItem.line).not.toContain("Secret Vault");
    expect(pageItems.some(({ id }) => id === "secret")).toBe(false);
    expect(pageItems.find(({ id }) => id === "harbor")?.reason).toBe("linked");
    expect(adaItem.slots).toEqual({
        included: ["identity", "currentState", "condition", "goals", "inventory"],
        omitted: { abilities: "empty", relationships: "empty", openContinuity: "empty" },
    });
});

it("preserves uniqueness, capacity, and link consistency across reconcile, inherit, rebuild, restore, and package import", () => {
    const basePage = charPage("ada", "Ada", {
        entries: [
            entry("e-dup-b", "inventory", "Sword", "User sword", { userCorrected: true, targetPageId: "missing" }),
        ],
        history: [
            {
                id: "h-del",
                heading: "inventory",
                entryId: "e-dup-a",
                entryBefore: {
                    slot: "inventory",
                    label: "Sword",
                    text: "Original sword",
                    targetPageId: "missing",
                    targetThreadId: "missing-thread",
                    provenance: ["e-keep"],
                    sources: [{ messageId: "m1", hash: JSON.stringify(["char", "Turn 1"]), index: 0 }],
                },
                before: null,
                kind: "delete",
                highlighted: false,
                eventId: "e-drop",
                at: 200,
            },
        ],
    });
    const m1: Message = { chatId: "m1", role: "char", data: "Turn 1" };
    const m2: Message = { chatId: "m2", role: "char", data: "Turn 2" };
    const hashOf = ({ role, data }: Message) => JSON.stringify([role, data]);
    const eKeep: MemoryEvent = {
        ...memoryRecords(["e-keep"]).events[0],
        createdRevision: 1,
        sources: [{ messageId: "m1", index: 0, hash: hashOf(m1) }],
    };
    const eDrop: MemoryEvent = {
        ...memoryRecords(["e-drop"]).events[0],
        createdRevision: 2,
        sources: [{ messageId: "m2", index: 1, hash: hashOf(m2) }],
    };

    const inherited = inheritedRecords({
        pages: [basePage],
        threads: [],
        events: [eKeep, eDrop],
        sourceMessages: [m1, m2],
        messages: [m1],
        hashOf,
    });
    const inheritedAda = inherited.pages![0];
    // Rewind keeps unique pageEntryKey and strips uninherited targetPageId / targetThreadId!
    expect(inheritedAda.entries).toHaveLength(1);
    expect(inheritedAda.entries![0].targetPageId).toBeUndefined();
    expect(inheritedAda.history[0]?.entryBefore?.targetPageId).toBeUndefined();
    expect(inheritedAda.history[0]?.entryBefore?.targetThreadId).toBeUndefined();
    expect(parseRestoredRecords({ pages: inherited.pages, events: [], threads: [] })).toBeTruthy();

    // Dual-source page (both sections[condition] and entries[condition]) must be rejected by restore
    expect(
        parseRestoredRecords({
            pages: [
                charPage("dual", "Dual", {
                    sections: [sec("condition", "Legacy")],
                    entries: [entry("e1", "condition", "HP", "10/10")],
                }),
            ],
            events: [],
            threads: [],
        }),
    ).toBeNull();

    const protectedEntry = entry("e-prot", "goals", "Protected", "Keep me", { userCorrected: true });
    const fullStaged = Array.from({ length: LIMITS.entriesPerPage }, (_, i) =>
        entry(`s-${i}`, "inventory", `Item ${i}`, `Text ${i}`, { provenance: ["e-keep"] }),
    );
    const rebuilt = rebuildChanges(
        "rebuild",
        {
            pages: [charPage("ada", "Ada", { entries: [protectedEntry] })],
            events: [eKeep],
            threads: [],
        },
        {
            pages: [charPage("ada", "Ada", { entries: fullStaged })],
            events: [eKeep],
            threads: [],
        },
    );
    const swappedAda = rebuilt!.pages!.find(({ id }) => id === "ada")!;
    expect(swappedAda.entries!.length).toBeLessThanOrEqual(LIMITS.entriesPerPage);
    expect(swappedAda.entries!.some(({ id }) => id === "e-prot")).toBe(true);

    // Markdown package import accepts clean entries page without history
    const pkg = parseMemoryPackage([
        {
            path: "pages/character/Ada [ada].md",
            text:
                "---\n" +
                'id: "ada"\n' +
                'type: "character"\n' +
                'title: "Ada"\n' +
                "aliases: []\n" +
                'contextMode: "auto"\n' +
                `entries: ${JSON.stringify([entry("e1", "inventory", "Key", "Brass key", { provenance: [], sources: [] })])}\n` +
                "links: []\n" +
                "sections: []\n" +
                "---\n\n",
        },
        {
            path: "timeline.md",
            text: `---\npackageVersion: ${MEMORY_PACKAGE_VERSION}\nrevision: "1"\n---\n\n`,
        },
        {
            path: "threads.md",
            text: `---\npackageVersion: ${MEMORY_PACKAGE_VERSION}\nrevision: "1"\n---\n\n`,
        },
    ]);
    expect(pkg.refusals).toEqual([]);
    expect(pkg.pages[0].entries).toHaveLength(1);

    // Retracting e1 marks entry unsupported via flagUnsupportedSections
    const flagged = flagUnsupportedSections(
        [charPage("ada", "Ada", { entries: [entry("e1", "condition", "HP", "50/100")] })],
        [{ id: "e1", status: "retracted" }],
    );
    expect(flagged[0]?.entries?.[0].unsupported).toBe(true);
});

const mergeRecords = (pages: MemoryPage[]) => ({
    pages: () => pages,
    page: (id: string) => pages.find((p) => p.id === id),
    events: () => [],
    threads: () => [],
    facts: () => [],
});
const mergeStamp = () => {
    let seq = 0;
    return { now: 300, newId: () => `merge-${++seq}` };
};

it("keeps the protected entry's page and thread links with its text on a merged item's card", async () => {
    const ada = charPage("ada", "Ada");
    const ben = charPage("ben", "Ben");
    const threads = memoryRecords(["search", "handover"]).threads;
    const oldLinks = { targetPageId: ada.id, targetThreadId: "search" };
    const owner = { targetPageId: ben.id, targetThreadId: "handover", locked: true };
    const item = (id: string, entries: MemoryPageEntry[]): MemoryPage => ({
        ...memoryRecords([id], id).pages[0],
        type: "item",
        contextMode: "always",
        sections: [],
        entries,
    });
    const target = item("key", [
        entry("a", "holders", "Owner", "Ada carries it", oldLinks),
        entry("b", "holders", "Courier", "None", { userCorrected: true }),
        entry("c", "holders", "Keeper", "On duty", oldLinks),
    ]);
    const source = item("brass-key", [
        entry("x", "holders", "Owner", "Ben guards it", owner),
        entry("y", "holders", "Courier", "Ada delivers it", oldLinks),
        entry("z", "holders", "Keeper", "On duty", owner),
    ]);
    const merged = applyPageTool(
        { ...mergeRecords([ada, ben, target, source]), threads: () => threads },
        { kind: "merge", sourceId: source.id, targetId: target.id },
        mergeStamp(),
    ).shown!;
    const settings = normalizeStructuredMemorySettings({});
    const { required } = await prepareRetrieval({
        pages: [ada, ben, merged],
        threads,
        events: [],
        entries: [],
        stage: [],
        window: { start: 0, dropped: new Set() },
        settings,
        targets: settings.laneTargets,
    });
    expect.soft(required.items[0].line).toContain("Owner (Ben): Ben guards it");
    expect.soft(merged.entries).toMatchObject([
        { id: "a", text: "Ben guards it", ...owner },
        { id: "b", text: "None", userCorrected: true },
        { id: "c", text: "On duty", ...owner },
    ]);
    expect.soft(merged.entries![1]).not.toHaveProperty("targetPageId");
    expect(merged.entries![1]).not.toHaveProperty("targetThreadId");
});

const pairedRows = (id: string, name: string, locked = false) => ({
    item: entry(id, "inventory", name, id, { locked }),
    rel: {
        id,
        target: { kind: "name" as const, name },
        standing: id,
        locked,
        updatedAt: 10,
        provenance: [],
        sources: [],
    },
});

function pairedPage(id: string, rows: ReturnType<typeof pairedRows>[]) {
    return charPage(id, id, {
        sections: [],
        entries: rows.map(({ item }) => item),
        relationships: rows.map(({ rel }) => rel),
    });
}

it("joins duplicate merge keys onto the first matching row and rewrites colliding entry ids", () => {
    const target = Array.from({ length: 12 }, (_, i) => pairedRows(`target-${i}`, `Name ${i}`));
    const source = [pairedRows("first", "  NAME  8 "), pairedRows("moved", "Guest"), pairedRows("second", "guest")];
    // Relationship targets can repeat in a restored page. Entry ids can repeat across pages.
    target[10].rel.target.name = "Name 8";
    source[2].item = entry("target-5", "inventory", "Badge", "Gold");
    const merged = applyPageTool(
        mergeRecords([pairedPage("source", source), pairedPage("target", target)]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        mergeStamp(),
    ).shown!;
    expect(merged.entries).toHaveLength(target.length + 2);
    expect(merged.relationships).toHaveLength(target.length + 1);
    expect(merged.entries![8].text).toBe("target-8\n[disputed] first");
    expect(merged.relationships![8].standing).toBe("target-8\n[disputed] first");
    expect(merged.relationships![10]).toEqual(target[10].rel);
    expect(merged.entries!.at(-1)!).toMatchObject({ label: "Badge", id: expect.not.stringMatching(/^target-5$/) });
    expect(merged.relationships!.at(-1)!.standing).toBe("moved\n[disputed] second");
});

it.each(["entries", "relationships"] as const)(
    "refuses a merge when the next distinct row exceeds the %s cap",
    (field) => {
        const cap = field === "entries" ? LIMITS.entriesPerPage : LIMITS.relationshipsPerPage;
        const target = pairedPage(
            "target",
            Array.from({ length: cap }, (_, i) => pairedRows(`t${i}`, `Name ${i}`)),
        );
        const source = pairedPage("source", [
            pairedRows("same", "NAME 0"),
            pairedRows("over", "Extra"),
            pairedRows("skip", "Another"),
        ]);
        const other = field === "entries" ? "relationships" : "entries";
        delete target[other];
        delete source[other];
        let id = 0;
        expect(() =>
            applyPageTool(
                mergeRecords([source, target]),
                { kind: "merge", sourceId: "source", targetId: "target" },
                { now: 300, newId: () => `history-${++id}` },
            ),
        ).toThrow(`more than ${cap} ${field}`);
    },
);

it("restores the earliest marked row matching either id or key during rebuild swap", () => {
    const live = Array.from({ length: 12 }, (_, i) => pairedRows(`row-${i}`, `Name ${i}`, true));
    const staged = [
        pairedRows("row-9", "  NAME  3 "),
        pairedRows("row-4", "Name 8"),
        pairedRows("row-3", "Renamed"),
        pairedRows("new", "New"),
        ...live.slice(5, 9),
    ];
    const swapped = rebuildChanges(
        "rebuild",
        { pages: [pairedPage("ada", live)], events: [], threads: [] },
        {
            pages: [pairedPage("ada", staged)],
            events: [{ ...memoryRecords(["s1"]).events[0], createdRevision: 1 }],
            threads: [],
        },
    )!.pages![0];
    const expected = [
        "row-3",
        "row-4",
        "new",
        "row-5",
        "row-6",
        "row-7",
        "row-8",
        "row-0",
        "row-1",
        "row-2",
        "row-9",
        "row-10",
        "row-11",
    ];
    expect(swapped.entries?.map(({ id }) => id)).toEqual(expected);
    expect(swapped.relationships?.map(({ id }) => id)).toEqual(expected);
});

it.each([
    {
        name: "refuses locked legacy goals into structured goals",
        pages: () => [
            charPage("a", "Ada Legacy", { sections: [sec("identity", "Courier"), sec("goals", "- Guard", true)] }),
            charPage("b", "Ada Entries", { entries: [entry("g1", "goals", "Harbor", "Reach the harbor")] }),
        ],
        refused: true,
    },
    {
        name: "refuses structured goals into locked legacy goals",
        pages: () => [
            charPage("a", "Ada Entries", { entries: [entry("g1", "goals", "Harbor", "Reach the harbor")] }),
            charPage("b", "Ada Legacy", { sections: [sec("identity", "Courier"), sec("goals", "- Guard", true)] }),
        ],
        refused: true,
    },
    {
        name: "allows disjoint locked legacy goals and structured inventory",
        pages: () => [
            charPage("a", "Ada Legacy", { sections: [sec("identity", "Courier"), sec("goals", "- Guard", true)] }),
            charPage("b", "Ada Inventory", { entries: [entry("i1", "inventory", "Lantern", "Brass lantern")] }),
        ],
        check: (merged: MemoryPage) => {
            expect(merged.sections.find(({ heading }) => heading === "goals")).toMatchObject({ locked: true });
            expect(merged.entries?.map(({ slot, label }) => [slot, label])).toEqual([["inventory", "Lantern"]]);
        },
    },
    {
        name: "allows empty entries with locked legacy goals",
        pages: () => [
            charPage("a", "Ada Legacy", { sections: [sec("identity", "Courier"), sec("goals", "- Guard", true)] }),
            charPage("b", "Ada Empty", { entries: [] }),
        ],
        check: (merged: MemoryPage) => expect(merged.sections.map(({ heading }) => heading)).toContain("goals"),
    },
    {
        name: "allows two legacy pages even when one goals section is locked",
        pages: () => [
            charPage("a", "Ada Other", { sections: [sec("identity", "Scout"), sec("goals", "- Watch", false)] }),
            charPage("b", "Ada Legacy", { sections: [sec("identity", "Courier"), sec("goals", "- Guard", true)] }),
        ],
        check: (merged: MemoryPage) =>
            expect(merged.sections.find(({ heading }) => heading === "goals")?.body).toContain("Guard"),
    },
    {
        name: "turns an unlocked legacy goals section into entries beside the structured ones",
        pages: () => [
            charPage("a", "Ada Unlocked", { sections: [sec("identity", "Scout"), sec("goals", "- Legacy", false)] }),
            charPage("b", "Ada Entries", { entries: [entry("g1", "goals", "Harbor", "Reach the harbor")] }),
        ],
        check: (merged: MemoryPage) => {
            expect(merged.sections.some(({ heading }) => heading === "goals")).toBe(false);
            expect(merged.entries?.map(({ label }) => label)).toEqual(["Harbor", "Legacy"]);
        },
    },
    {
        name: "turns the target's own legacy goals section into entries for the source's",
        pages: () => [
            charPage("a", "Ada Entries", { entries: [entry("g1", "goals", "Harbor", "Reach the harbor")] }),
            charPage("b", "Ada Unlocked", { sections: [sec("identity", "Scout"), sec("goals", "- Legacy", false)] }),
        ],
        check: (merged: MemoryPage) => {
            expect(merged.sections.some(({ heading }) => heading === "goals")).toBe(false);
            expect(merged.entries?.map(({ label }) => label)).toEqual(["Legacy", "Harbor"]);
            expect(merged.history.some(({ before }) => before?.body === "- Legacy")).toBe(true);
        },
    },
    {
        name: "allows merging note pages with a locked goals heading",
        pages: () => [
            { ...memoryRecords(["a"], "Note A").pages[0], type: "note" as const, sections: [sec("goals", "A", true)] },
            { ...memoryRecords(["b"], "Note B").pages[0], type: "note" as const, sections: [sec("goals", "B", false)] },
        ],
        check: (merged: MemoryPage) =>
            expect(merged.sections.find(({ heading }) => heading === "goals")?.locked).toBe(true),
    },
])("merge locked legacy slot rules: $name", ({ pages, refused, check }) => {
    const run = () =>
        applyPageTool(mergeRecords(pages()), { kind: "merge", sourceId: "a", targetId: "b" }, mergeStamp());
    if (refused) {
        expect(run).toThrow(expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }));
        return;
    }
    check!(run()!.changes.pages!.find(({ id }) => id === "b")!);
});
