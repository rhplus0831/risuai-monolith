// @vitest-environment node
import { expect, it } from "vitest";
import {
    MEMORY_SECTION_BUDGETS,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryPage,
} from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import {
    compactionChunks,
    compactionTargets,
    readBatchCompaction,
    readCompaction,
    stagedCompactionTargets,
    type CompactionTarget,
} from "./compact.ts";
import { commitPages } from "./patches.ts";
import { changeRelationship, changeSection, type PageChanges, type PageStamp } from "./pages.ts";

function createdSections(page: MemoryPage) {
    const changes: PageChanges = new Map();
    let id = 0;
    const stamp = { eventId: "event", sources: [], at: 1, newId: () => String(++id) };
    for (const { heading, body } of page.sections) {
        const current = changes.get(page.id)?.page ?? { ...page, sections: [] };
        changeSection(changes, current, { heading, body, kind: "create" }, stamp);
    }
    return { changes, stamp };
}

it("chunks targets in order with 4,000 body characters fitting and 4,001 standing apart", () => {
    const targets: CompactionTarget[] = [
        "😀".repeat(1000),
        "b".repeat(2000),
        "c".repeat(2000),
        "d".repeat(2001),
        "e".repeat(4001),
        "f".repeat(1201),
        "g".repeat(1201),
    ].map((body, index) => ({
        page: { id: "harbor", title: "Harbor", type: "location" },
        heading: `Section ${index}`,
        body,
    }));
    expect(compactionChunks(targets)).toEqual([
        [targets[0], targets[1]],
        [targets[2]],
        [targets[3]],
        [targets[4]],
        [targets[5], targets[6]],
    ]);
});

it("reads one batch outcome per target in target order using only its first named item", () => {
    const harbor = { id: "harbor", title: "Harbor", type: "location" as const };
    const pier = { id: "pier", title: "Pier", type: "location" as const };
    const from = "x".repeat(1201);
    const targets = [
        { page: harbor, heading: "Gate", body: from },
        { page: harbor, heading: "Hearth", body: from },
        { page: pier, heading: "Gate", body: from },
        { page: pier, heading: "Hearth", body: from },
        { page: pier, heading: "Berth", body: from },
    ];
    const body = "  The gate is open.\n";
    const answer = JSON.stringify({
        compactions: [
            { pageId: "elsewhere", heading: "Berth", body: "Unknown page" },
            { pageId: "pier", heading: "Unknown", body: "Unknown heading" },
            { pageId: "pier", heading: "Hearth", body: from + "x" },
            { pageId: "pier", heading: "Gate", body: " \n\t" },
            { pageId: "harbor", heading: "Hearth", body: from },
            { pageId: "harbor", heading: "Gate", body },
            { pageId: "harbor", heading: "Gate", body: from },
            { pageId: "pier", heading: "Gate", body: "A later usable answer" },
        ],
    });
    expect(readBatchCompaction(targets, answer)).toEqual({
        ok: true,
        outcomes: [
            { ok: true, compaction: { pageId: "harbor", heading: "Gate", from, body } },
            {
                ok: false,
                warning: {
                    kind: "compactionNotSmaller",
                    pageId: "harbor",
                    heading: "Hearth",
                    detail: "Harbor: Hearth",
                },
            },
            {
                ok: false,
                warning: { kind: "compactionNotSmaller", pageId: "pier", heading: "Gate", detail: "Pier: Gate" },
            },
            {
                ok: false,
                warning: { kind: "compactionNotSmaller", pageId: "pier", heading: "Hearth", detail: "Pier: Hearth" },
            },
            {
                ok: false,
                warning: { kind: "compactionFailed", pageId: "pier", heading: "Berth", detail: "Pier: Berth" },
            },
        ],
    });
});

it("fails an unreadable batch as a whole without per-target outcomes", () => {
    const targets: CompactionTarget[] = ["Gate", "Hearth"].map((heading) => ({
        page: { id: "harbor", title: "Harbor", type: "location" },
        heading,
        body: "x".repeat(1201),
    }));
    for (const answer of ["not JSON", '{"body":"A single answer"}']) {
        expect(readBatchCompaction(targets, answer), answer).toEqual({ ok: false });
    }
});

it("targets a changed section only when it exceeds its own page type's budget", () => {
    for (const type of ["character", "location", "faction", "item", "concept", "note"] as const) {
        const page: MemoryPage = { ...memoryRecords([type], type).pages[0], type };
        const budget = MEMORY_SECTION_BUDGETS[type];
        page.sections = [budget - 1, budget, budget + 1].map((length, i) => ({
            ...page.sections[0],
            heading: `Section ${i}`,
            body: "x".repeat(length),
        }));
        expect(compactionTargets(createdSections(page).changes), type).toEqual({
            targets: [
                {
                    page: { id: type, title: type, type },
                    heading: "Section 2",
                    body: "x".repeat(budget + 1),
                },
            ],
            warnings: [],
        });
    }
});

it("keeps only a strictly shorter usable answer without trimming or cutting its body", () => {
    const target: CompactionTarget = {
        page: { id: "harbor", title: "Harbor", type: "location" },
        heading: "Gate",
        body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 100),
    };
    for (const text of ["not JSON", "{}", '{"body":42}', '{"body":" \\n\\t"}']) {
        expect(readCompaction(target, text), text).toEqual({
            ok: false,
            warning: { kind: "compactionFailed", pageId: "harbor", heading: "Gate", detail: "Harbor: Gate" },
        });
    }
    for (const body of [target.body, "y".repeat(target.body.length + 1), "z".repeat(LIMITS.sectionBodyChars + 1)]) {
        expect(readCompaction(target, JSON.stringify({ body })), `length ${body.length}`).toEqual({
            ok: false,
            warning: { kind: "compactionNotSmaller", pageId: "harbor", heading: "Gate", detail: "Harbor: Gate" },
        });
    }
    const body = ` \r\n${"한".repeat(MEMORY_SECTION_BUDGETS.location)}😀\t `;
    expect(readCompaction(target, JSON.stringify({ body }))).toEqual({
        ok: true,
        compaction: { pageId: "harbor", heading: "Gate", from: target.body, body },
    });
});

it("drops a compaction when the fresh attempt no longer changes or permits its section", () => {
    const original = memoryRecords(["harbor"], "Harbor").pages[0];
    const from = "x".repeat(MEMORY_SECTION_BUDGETS.location + 1);
    for (const reason of ["changed body", "identical upsert", "locked", "refused sibling"] as const) {
        const fresh = structuredClone(original);
        fresh.sections.push({ ...fresh.sections[0], heading: "Hearth", body: "Warm" });
        const seen = new Map([[fresh.id, new Map(fresh.sections.map(({ heading, body }) => [heading, body]))]]);
        if (reason === "changed body") fresh.sections[0].body = "A person's replacement";
        if (reason === "identical upsert") {
            fresh.sections[0].body = from;
            seen.get(fresh.id)!.set("Gate", from);
        }
        if (reason === "locked") fresh.sections[0].locked = true;
        if (reason === "refused sibling") fresh.sections[1].locked = true;
        let id = 0;
        const stamp: PageStamp = { eventId: "event", sources: [], at: 123, newId: () => `history-${++id}` };
        const input: Parameters<typeof commitPages>[0] = {
            pages: [fresh],
            plan: { targets: [], created: [], refused: [], names: new Map() },
            admission: { event: memoryRecords(["event"]).events[0], repeated: false, scene: null },
            patches: [
                { pageId: fresh.id, heading: "Gate", op: "upsert", body: from },
                { pageId: fresh.id, heading: "Hearth", op: "upsert", body: "Lit" },
            ],
            seen,
            compactions: [],
            sceneId: "scene",
            stamp,
        };
        const withoutCompaction = commitPages(input);
        id = 0;
        const result = commitPages({
            ...input,
            compactions: [{ pageId: fresh.id, heading: "Gate", from, body: "Short" }],
        });
        expect(result.warnings, reason).toEqual([
            ...withoutCompaction.warnings,
            { kind: "compactionStale", pageId: "harbor", heading: "Gate", detail: "Harbor: Gate" },
        ]);
        expect(result.pages, reason).toEqual(withoutCompaction.pages);
        expect(result.receipts, reason).toEqual(withoutCompaction.receipts);
        expect(result.vectorTexts, reason).toEqual(withoutCompaction.vectorTexts);
    }
});

it("targets character sections only above the character page budget and ignores relationship receipts", () => {
    const page = memoryRecords(["Ada"], "Ada").pages[0];
    page.type = "character";
    page.sections = [
        { heading: "goals", length: 1601 },
        { heading: "condition", length: 1600 },
    ].map(({ heading, length }) => ({
        ...page.sections[0],
        heading,
        body: "x".repeat(length),
    }));
    const { changes, stamp } = createdSections(page);
    changeRelationship(
        changes,
        changes.get(page.id)!.page,
        { target: { kind: "name", name: "Mira" }, standing: "x".repeat(LIMITS.sectionBodyChars), kind: "create" },
        stamp,
        [page],
        new Map(),
    );
    const result = compactionTargets(changes);
    expect(changes.get(page.id)!.changedHeadings).toEqual(new Set(["goals", "condition"]));
    expect(result.targets.map(({ heading }) => heading)).toEqual(["goals"]);
    expect(result.warnings).toEqual([]);
});

it("compacts character identity past 600 characters while leaving longer currentState within budget", () => {
    const over = memoryRecords(["Ada"], "Ada").pages[0];
    over.type = "character";
    over.sections = [
        { ...over.sections[0], heading: "identity", body: "i".repeat(601) },
        { ...over.sections[0], heading: "currentState", body: "c".repeat(700) },
    ];
    expect(compactionTargets(createdSections(over).changes).targets.map(({ heading }) => heading)).toEqual([
        "identity",
    ]);
    expect(stagedCompactionTargets([over]).targets.map(({ heading }) => heading)).toEqual(["identity"]);

    const atLimit: MemoryPage = {
        ...over,
        sections: [
            { ...over.sections[0], heading: "identity", body: "i".repeat(600) },
            { ...over.sections[1], heading: "currentState", body: "c".repeat(700) },
        ],
    };
    expect(compactionTargets(createdSections(atLimit).changes).targets).toEqual([]);
    expect(stagedCompactionTargets([atLimit]).targets).toEqual([]);
});
