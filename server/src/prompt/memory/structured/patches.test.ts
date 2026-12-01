// @vitest-environment node
import { expect, it } from "vitest";
import {
    CHARACTER_SECTION_SLOTS,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryPage,
    type MemoryPatch,
    type MemorySection,
} from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { changeSection, revertChange, type PageChanges, type PageStamp } from "./pages.ts";
import { applyPatches, commitPages, mergePatchTargets, parsePatches, showTargets } from "./patches.ts";

const section = (heading: string, body = `Old ${heading}`): MemorySection => ({
    heading,
    body,
    provenance: ["old-event"],
    sources: [{ messageId: "old-message", hash: "old-hash", index: 0 }],
    locked: false,
    updatedAt: 1,
});
const page = (id = "bad"): MemoryPage => ({
    ...memoryRecords([id], id).pages[0],
    sections: [section("Gate"), section("Hearth")],
});
const patch = (heading: string, fields: Partial<MemoryPatch> = {}): MemoryPatch => ({
    pageId: "bad",
    heading,
    op: "upsert",
    body: "New text",
    ...fields,
});
const stamp = (): PageStamp => {
    let id = 0;
    return {
        eventId: "event",
        sources: [{ messageId: "message", hash: "hash", index: 100 }],
        at: 123,
        newId: () => `history-${++id}`,
    };
};
const shown = (pages: MemoryPage[]) =>
    new Map(
        pages.map((page) => [
            page.id,
            new Map(page.sections.map(({ heading, body }) => [heading, body as string | null])),
        ]),
    );

it.each([
    ["locked section", "lockedSection"],
    ["unshown section", "unseenSection"],
    ["deleted section", "unseenSection"],
    ["added section", "unseenSection"],
    ["duplicate heading", "duplicateHeading"],
    ["non-slot heading", "notASlot"],
    ["too many sections", "tooManySections"],
    ["blank body", "emptyBody"],
    ["empty page", "emptiesPage"],
] as const)("refuses every patch for %s while applying other pages", (fault, reason) => {
    const bad = page();
    const good = page("good");
    const seen = shown([bad, good]);
    let patches = [patch("Gate"), patch("Hearth")];
    if (fault === "locked section") bad.sections[1].locked = true;
    if (fault === "unshown section") seen.get("bad")!.set("Hearth", null);
    if (fault === "deleted section") bad.sections.pop();
    if (fault === "added section") seen.get("bad")!.delete("Hearth");
    if (fault === "duplicate heading") patches[1] = patch("Gate");
    if (fault === "non-slot heading") {
        bad.type = "character";
        patches[1] = patch("Invented slot");
    }
    if (fault === "too many sections") {
        bad.sections.push(...Array.from({ length: LIMITS.sectionsPerPage - 2 }, (_, i) => section(`Extra ${i}`)));
        patches[1] = patch("Overflow");
    }
    if (fault === "blank body") patches[1].body = " \n\t";
    if (fault === "empty page") patches = [patch("Gate", { op: "delete" }), patch("Hearth", { op: "delete" })];
    patches.push(patch("Gate", { pageId: "good", body: "Allowed" }));
    const before = structuredClone(bad);
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([
            [bad.id, bad],
            [good.id, good],
        ]),
        changes,
        patches,
        seen,
        stamp: stamp(),
    });
    expect(changes.has("bad")).toBe(false);
    expect(bad).toEqual(before);
    expect(changes.get("good")!.page.sections).toEqual([
        expect.objectContaining({ heading: "Gate", body: "Allowed" }),
        good.sections[1],
    ]);
    expect(warnings).toEqual([
        expect.objectContaining({
            kind: fault === "empty page" ? "emptiesPage" : "pageRefused",
            pageId: "bad",
            heading: patches[0].heading,
        }),
        expect.objectContaining({ kind: reason, pageId: "bad", heading: patches[1].heading }),
    ]);
});

it("reads raw line breaks in bodies, a comma before a closing bracket, and JSON inside thoughts", () => {
    // As a model writes a list body: the break between items is a raw one, not `\n`.
    const listBody = '"- Mira: her sister.\n- Oren:\tan old friend."';
    const keptBody = String.raw`"keeps \"quotes\", \\n, and ,] as written"`;
    const answer = [
        '<think>A draft: {"patches": [</think>',
        `{"patches": [{"pageId": "p", "heading": "relationships", "op": "upsert", "body": ${listBody}},`,
        `{"pageId": "p", "heading": "knowledge", "op": "upsert", "body": ${keptBody},},]}`,
    ].join("\n");
    expect(parsePatches(answer)).toEqual({
        ok: true,
        warnings: [],
        patches: [
            {
                pageId: "p",
                heading: "relationships",
                op: "upsert",
                body: "- Mira: her sister.\n- Oren:\tan old friend.",
            },
            { pageId: "p", heading: "knowledge", op: "upsert", body: 'keeps "quotes", \\n, and ,] as written' },
        ],
    });
});

it("tells an answer that is not JSON from one with no patches list", () => {
    expect(parsePatches('{"patches": [{"body": "She said "no" twice"}]}')).toEqual({
        ok: false,
        error: expect.stringMatching(/^The model's answer is not valid JSON: \S/),
    });
    expect(parsePatches('{"edits": []}')).toEqual({
        ok: false,
        error: 'The model\'s answer has no valid "patches" list',
    });
});

it("shows whole sections within the patch budget and marks omitted headings", () => {
    const full = page("full");
    full.sections = Array.from({ length: LIMITS.promptPatchChars / LIMITS.sectionBodyChars }, (_, i) =>
        section(`Full ${i}`, "x".repeat(LIMITS.sectionBodyChars)),
    );
    full.sections.push(section("Omitted", "must not be truncated"));
    const excluded = page("excluded");
    const targets = [full, excluded].map((page) => ({
        page,
        candidate: { targetId: page.id, confidence: 1, reason: "Update" },
    }));
    const result = showTargets(targets);
    expect(result.rows).toEqual([
        {
            id: "full",
            title: "full",
            type: "location",
            sections: full.sections.slice(0, -1).map(({ heading, body }) => ({ heading, body, maxChars: 1200 })),
            notShown: ["Omitted"],
        },
    ]);
    expect(result.seen.get("full")!.get("Omitted")).toBeNull();
    expect(result.seen.has("excluded")).toBe(false);
    expect(result.refused).toEqual([{ candidate: targets[1].candidate, refusal: "overBudget" }]);
});

it("shows the full section budget starting at 85 percent", () => {
    for (const [type, heading, budget] of [
        ["character", "knowledge", 1000],
        ["character", "relationships", 1200],
        ["character", "goals", 1600],
        ["location", "knowledge", 1200],
        ["faction", "Members", 1200],
        ["concept", "Definition", 1200],
        ["item", "Properties", 800],
        ["note", "Summary", 1600],
    ] as const) {
        const threshold = Math.floor(budget * 0.85);
        const below = "x".repeat(threshold - 1);
        const at = "x".repeat(threshold);
        const { rows } = showTargets(
            [below, at].map((body, index) => {
                const target = { ...page(`page-${index}`), type, sections: [section(heading, body)] };
                return { page: target, candidate: { targetId: target.id, confidence: 1, reason: "Update" } };
            }),
        );

        expect(
            rows.map(({ sections }) => sections.find((entry) => entry.heading === heading)),
            `${type} ${heading}`,
        ).toStrictEqual([
            { heading, body: below },
            { heading, body: at, maxChars: budget },
        ]);
    }
});

it("shows no maxChars for scene, corrected, disputed, locked, empty, or omitted sections", () => {
    const scene: MemoryPage = { ...page("scene"), type: "scene", sections: [section("state", "s".repeat(1000))] };
    const character: MemoryPage = {
        ...page("ada"),
        type: "character",
        sections: [
            { ...section("knowledge", "k".repeat(LIMITS.sectionBodyChars)), userCorrected: true },
            { ...section("relationships", "r".repeat(LIMITS.sectionBodyChars)), disputed: true },
            { ...section("identity", "i".repeat(1600)), locked: true },
            section("goals", "g".repeat(LIMITS.sectionBodyChars)),
        ],
    };
    const { rows } = showTargets(
        [scene, character].map((page) => ({ page, candidate: { targetId: page.id, confidence: 1, reason: "Update" } })),
    );

    expect(rows[0].sections.map(({ heading }) => heading)).toEqual(["state"]);
    expect(rows[1].sections.map(({ heading }) => heading)).toEqual(
        expect.arrayContaining(["knowledge", "relationships", "identity", "condition"]),
    );
    expect(rows[1].notShown).toEqual(["goals"]);
    expect(
        rows.flatMap(({ sections }) => sections.filter((entry) => "maxChars" in entry).map(({ heading }) => heading)),
    ).toEqual([]);
});

it("shows each kept target's candidate reason, clamped and charged to the budget after its bodies", () => {
    const first = page("first");
    first.sections = [section("Gate", "x".repeat(LIMITS.promptPatchChars - LIMITS.factChars))];
    const second = page("second");
    second.sections = [section("Gate", "")];
    const result = showTargets([
        { page: first, candidate: { targetId: first.id, confidence: 1, reason: "r".repeat(LIMITS.factChars + 50) } },
        { page: second, candidate: { targetId: second.id, confidence: 1, reason: "Short" } },
    ]);
    expect(result.rows.map((row) => row.reason)).toEqual(["r".repeat(LIMITS.factChars), undefined]);
});

it("refuses a fully locked character without spending the next page's patch budget", () => {
    const locked = page("locked");
    locked.type = "character";
    locked.sections = CHARACTER_SECTION_SLOTS.map((heading) => ({
        ...section(heading, "x".repeat(LIMITS.sectionBodyChars)),
        locked: true,
    }));
    const editable = page("editable");
    editable.sections = [section("Gate", "The gate is open.")];
    const targets = [locked, editable].map((page) => ({
        page,
        candidate: { targetId: page.id, confidence: 1, reason: "Update" },
    }));

    const result = showTargets(targets);

    expect(result.refused).toEqual([{ candidate: targets[0].candidate, refusal: "allLocked" }]);
    expect(result.rows).toEqual([
        {
            id: "editable",
            title: "editable",
            type: "location",
            reason: "Update",
            sections: [{ heading: "Gate", body: "The gate is open." }],
            notShown: [],
        },
    ]);
    expect(result.seen).toEqual(new Map([["editable", new Map([["Gate", "The gate is open."]])]]));
});

it("shows editable bodies before compact locked context and still refuses locked patches", () => {
    const locked = page("locked");
    locked.type = "character";
    locked.sections = CHARACTER_SECTION_SLOTS.slice(0, -1).map((heading) => ({
        ...section(heading, "x".repeat(LIMITS.sectionBodyChars)),
        locked: true,
    }));
    const editable = page("editable");
    // Leave room for both reasons and only one locked excerpt, so excerpts charged first would hide an
    // editable body.
    editable.sections = [
        section("First", "a".repeat(LIMITS.sectionBodyChars)),
        section("Second", "b".repeat(LIMITS.sectionBodyChars)),
        section(
            "Third",
            "c".repeat(
                LIMITS.promptPatchChars -
                    2 * LIMITS.sectionBodyChars -
                    2 * "Update".length -
                    LIMITS.promptSectionSummaryChars,
            ),
        ),
    ];
    const targets = [locked, editable].map((page) => ({
        page,
        candidate: { targetId: page.id, confidence: 1, reason: "Update" },
    }));

    const result = showTargets(targets);

    expect(result.refused).toEqual([]);
    expect(result.rows).toEqual([
        {
            id: "locked",
            title: "locked",
            type: "character",
            reason: "Update",
            sections: [
                ...locked.sections.map(({ heading }) => expect.objectContaining({ heading, locked: true })),
                { heading: CHARACTER_SECTION_SLOTS.at(-1), empty: true },
            ],
            notShown: [],
        },
        {
            id: "editable",
            title: "editable",
            type: "location",
            reason: "Update",
            sections: editable.sections.map(({ heading, body }) => ({ heading, body, maxChars: 1200 })),
            notShown: [],
        },
    ]);
    for (const row of result.rows[0].sections.slice(0, -1)) {
        expect(row).not.toHaveProperty("body");
        const excerpt = "excerpt" in row ? row.excerpt : undefined;
        expect(excerpt?.length ?? 0).toBeLessThanOrEqual(LIMITS.promptSectionSummaryChars);
    }
    expect(result.seen).toEqual(
        new Map<string, Map<string, string | null>>([
            [locked.id, new Map(locked.sections.map(({ heading }) => [heading, null]))],
            [editable.id, new Map(editable.sections.map(({ heading, body }) => [heading, body]))],
        ]),
    );

    const before = structuredClone(locked);
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([locked, editable].map((page) => [page.id, page])),
        changes,
        patches: [
            patch(CHARACTER_SECTION_SLOTS[0], { pageId: locked.id, body: "Overwrite lock" }),
            patch("First", { pageId: editable.id, body: "Updated editable text" }),
        ],
        seen: result.seen,
        stamp: stamp(),
    });
    expect(warnings).toEqual([
        expect.objectContaining({ kind: "lockedSection", pageId: locked.id, heading: CHARACTER_SECTION_SLOTS[0] }),
    ]);
    expect(changes.has(locked.id)).toBe(false);
    expect(locked).toEqual(before);
    expect(changes.get(editable.id)!.page.sections).toEqual([
        expect.objectContaining({ heading: "First", body: "Updated editable text" }),
        ...editable.sections.slice(1),
    ]);
});

it("preserves conflict history, disputes weak contradictions, and refuses overflowing joins", () => {
    const cases = [
        {
            name: "change",
            fields: { was: "Old Gate" },
            body: "New Gate\n(was: Old Gate)",
            kind: "change",
            disputed: false,
        },
        {
            name: "existing was line",
            fields: { was: "Old Gate", body: "New Gate\n(was: Old Gate)" },
            body: "New Gate\n(was: Old Gate)",
            kind: "change",
            disputed: false,
        },
        {
            name: "nested was",
            fields: { was: "Old Gate\n(was: Older Gate\n(was: Oldest Gate))" },
            body: "New Gate\n(was: Old Gate)",
            kind: "change",
            disputed: false,
        },
        {
            name: "stacked was lines in the body",
            fields: { was: "Old Gate", body: "New Gate\n(was: Older Gate)\n  (was: Oldest Gate)" },
            body: "New Gate\n(was: Old Gate)",
            kind: "change",
            disputed: false,
        },
        {
            name: "was quoting a disputed join",
            fields: { was: "Old Gate\n[disputed] Newer Gate", conflict: "contradiction" as const, confidence: 1 },
            body: "New Gate\n(was: Old Gate)",
            kind: "contradiction",
            disputed: false,
        },
        {
            name: "was of only a was line",
            fields: { was: " (was: Old Gate)" },
            body: "New Gate",
            kind: "change",
            disputed: false,
        },
        {
            name: "strong contradiction",
            fields: { conflict: "contradiction", confidence: LIMITS.contradictionConfidence },
            body: "New Gate",
            kind: "contradiction",
            disputed: false,
        },
        {
            name: "weak contradiction",
            fields: { conflict: "contradiction", confidence: LIMITS.contradictionConfidence - 0.01 },
            body: "Old Gate\n[disputed] New Gate",
            kind: "contradiction",
            disputed: true,
        },
        {
            name: "unscored contradiction",
            fields: { conflict: "contradiction" },
            body: "Old Gate\n[disputed] New Gate",
            kind: "contradiction",
            disputed: true,
        },
    ] as const;
    for (const row of cases) {
        const before = page();
        const changes: PageChanges = new Map();
        const warnings = applyPatches({
            pages: new Map([[before.id, before]]),
            changes,
            patches: [patch("Gate", { body: "New Gate", ...row.fields })],
            seen: shown([before]),
            stamp: stamp(),
        });
        const after = changes.get("bad")!.page;
        expect(after.sections[0].body, row.name).toBe(row.body);
        expect(after.sections[0].disputed ?? false, row.name).toBe(row.disputed);
        expect(after.history, row.name).toEqual([
            expect.objectContaining({
                heading: "Gate",
                kind: row.kind,
                eventId: "event",
                before: { body: "Old Gate", provenance: ["old-event"], sources: before.sections[0].sources },
            }),
        ]);
        expect(warnings, row.name).toEqual(
            row.disputed ? [expect.objectContaining({ kind: "disputed", pageId: "bad", heading: "Gate" })] : [],
        );
    }
    for (const fields of [{ was: "old" }, { conflict: "contradiction" as const }]) {
        const before = page();
        const changes: PageChanges = new Map();
        const warnings = applyPatches({
            pages: new Map([[before.id, before]]),
            changes,
            patches: [patch("Gate", { body: "x".repeat(LIMITS.sectionBodyChars), ...fields })],
            seen: shown([before]),
            stamp: stamp(),
        });
        expect(changes.size).toBe(0);
        expect(warnings).toEqual([expect.objectContaining({ kind: "sectionTooLong" })]);
    }
});

it("keeps the standing value and the newest challenger when a disputed section is disputed again", () => {
    // Stacked, the three values would pass `sectionBodyChars`; the standing one and the challenger fit.
    const middle = "m".repeat(LIMITS.sectionBodyChars - 200);
    const challenger = "n".repeat(1000);
    const before = page();
    before.sections[0] = { ...section("Gate", `Old Gate\n[disputed] ${middle}`), disputed: true };
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([[before.id, before]]),
        changes,
        patches: [patch("Gate", { body: challenger, conflict: "contradiction", confidence: 0 })],
        seen: shown([before]),
        stamp: stamp(),
    });
    expect(changes.get("bad")!.page.sections[0]).toMatchObject({
        body: `Old Gate\n[disputed] ${challenger}`,
        disputed: true,
    });
    expect(changes.get("bad")!.page.history[0].before!.body).toBe(`Old Gate\n[disputed] ${middle}`);
    expect(warnings).toEqual([expect.objectContaining({ kind: "disputed" })]);
});

it("starts a replaced section's evidence afresh and adds to it where the old text stays", () => {
    const old = { provenance: ["old-event"], sources: section("Gate").sources };
    const added = { provenance: ["event"], sources: stamp().sources };
    const both = { provenance: [...old.provenance, "event"], sources: [...old.sources, ...added.sources] };
    const cases = [
        { name: "replacement", fields: { body: "New Gate" }, evidence: added },
        { name: "replacement with a was line", fields: { body: "New Gate", was: "Old Gate" }, evidence: added },
        {
            name: "confident contradiction",
            fields: { body: "New Gate", conflict: "contradiction", confidence: 0.9 },
            evidence: added,
        },
        { name: "identical upsert", fields: { body: "Old Gate" }, evidence: both },
        {
            name: "disputed join",
            fields: { body: "New Gate", conflict: "contradiction", confidence: 0 },
            evidence: both,
        },
    ] as const;
    for (const row of cases) {
        const before = page();
        const changes: PageChanges = new Map();
        applyPatches({
            pages: new Map([[before.id, before]]),
            changes,
            patches: [patch("Gate", row.fields)],
            seen: shown([before]),
            stamp: stamp(),
        });
        const { provenance, sources } = changes.get("bad")!.page.sections[0];
        expect({ provenance, sources }, row.name).toEqual(row.evidence);
    }
    const changes: PageChanges = new Map();
    changeSection(changes, page(), { heading: "Gate", body: "Gate", kind: "compact" }, stamp());
    const { provenance, sources } = changes.get("bad")!.page.sections[0];
    expect({ provenance, sources }, "compaction").toEqual(both);
});

it("bounds section evidence and replacement history while preserving untouched bytes", () => {
    const before = page();
    before.sections.push(section("Untouched", " \r\n  exact 한글 😀\t "));
    before.sections[0].provenance = Array.from({ length: LIMITS.sectionEvidence }, (_, i) => `event-${i}`);
    before.sections[0].sources = Array.from({ length: LIMITS.sectionEvidence }, (_, i) => ({
        messageId: `m-${i}`,
        hash: `hash-${i}`,
        index: i,
    }));
    before.history = Array.from({ length: LIMITS.pageHistoryEntries }, (_, i) => ({
        id: `old-${i}`,
        heading: "Gate",
        before: null,
        kind: "create",
        highlighted: false,
        eventId: `event-${i}`,
        at: i,
    }));
    const changes: PageChanges = new Map();
    expect(
        applyPatches({
            pages: new Map([[before.id, before]]),
            changes,
            patches: [patch("Gate", { body: "Old Gate" }), patch("Hearth", { op: "delete" })],
            seen: shown([before]),
            stamp: stamp(),
        }),
    ).toEqual([]);
    const after = changes.get("bad")!.page;
    expect(after.sections).toEqual([
        expect.objectContaining({
            heading: "Gate",
            body: "Old Gate",
            provenance: [...before.sections[0].provenance.slice(1), "event"],
            sources: [...before.sections[0].sources.slice(1), { messageId: "message", hash: "hash", index: 100 }],
        }),
        before.sections[2],
    ]);
    expect(after.history).toEqual([
        ...before.history.slice(2),
        ...["Gate", "Hearth"].map((heading, i) => ({
            id: `history-${i + 1}`,
            heading,
            before: {
                body: before.sections[i].body,
                provenance: before.sections[i].provenance,
                sources: before.sections[i].sources,
            },
            kind: i === 0 ? "change" : "delete",
            highlighted: false,
            eventId: "event",
            at: 123,
        })),
    ]);
});

it("highlights committed kinds under the selected mode and the higher event or page grade", () => {
    const cases = [
        {
            mode: "none",
            kinds: ["create", "contradiction", "delete", "change"],
            eventGrade: 6,
            pageGrade: 6,
            expected: [],
        },
        {
            mode: "all",
            kinds: [],
            eventGrade: 0,
            pageGrade: 0,
            expected: ["create", "contradiction", "delete", "change"],
        },
        {
            mode: "important",
            kinds: ["create", "contradiction", "delete", "change"],
            eventGrade: 3,
            pageGrade: 3,
            expected: ["create", "contradiction", "delete"],
        },
        { mode: "important", kinds: ["change"], eventGrade: 4, pageGrade: 0, expected: ["change"] },
        { mode: "important", kinds: ["change"], eventGrade: 0, pageGrade: 4, expected: ["change"] },
        { mode: "important", kinds: ["create"], eventGrade: 6, pageGrade: 6, expected: ["create"] },
    ] as const;
    for (const row of cases) {
        const before = page();
        before.grade = row.pageGrade;
        before.sections = [section("change"), section("contradiction"), section("delete"), section("identical")];
        const result = commitPages({
            pages: [before],
            plan: { targets: [], created: [], refused: [], names: new Map() },
            admission: { event: memoryRecords(["event"]).events[0], repeated: false, scene: null },
            patches: [
                patch("create"),
                patch("change"),
                patch("contradiction", { conflict: "contradiction", confidence: 1 }),
                patch("delete", { op: "delete" }),
                patch("identical", { body: "Old identical" }),
            ],
            seen: shown([before]),
            compactions: [],
            sceneId: "scene",
            stamp: {
                ...stamp(),
                grade: row.eventGrade,
                highlight: { mode: row.mode, kinds: row.kinds, changeGrade: 4 },
            },
        });
        const saved = result.pages.find(({ id }) => id === "bad")!;
        expect(
            saved.history
                .filter(({ highlighted }) => highlighted)
                .map(({ kind }) => kind)
                .sort(),
            JSON.stringify(row),
        ).toEqual([...row.expected].sort());
        expect(
            result.receipts
                .find(({ pageId }) => pageId === "bad")!
                .sections.filter(({ highlighted }) => highlighted)
                .map(({ highlighted }) => highlighted)
                .sort(),
        ).toEqual([...row.expected].sort());
        expect(saved.history.find(({ heading }) => heading === "identical")!.highlighted).toBe(false);
    }
});

it("replaces corrections with a forced highlight and a marked snapshot but keeps identical and disputed corrections", () => {
    for (const mode of ["none", "important", "all"] as const) {
        const before = page();
        before.sections = ["replace", "identical", "disputed", "locked"].map((heading) => ({
            ...section(heading),
            userCorrected: true,
            pinned: true,
            suppressed: true,
            unsupported: true,
            locked: heading === "locked",
        }));
        const commit = (patches: MemoryPatch[]) =>
            commitPages({
                pages: [before],
                plan: { targets: [], created: [], refused: [], names: new Map() },
                admission: { event: memoryRecords(["event"]).events[0], repeated: false, scene: null },
                patches,
                seen: shown([before]),
                compactions: [],
                sceneId: "scene",
                stamp: { ...stamp(), highlight: { mode, kinds: [], changeGrade: 6 } },
            });
        const result = commit([
            patch("replace"),
            patch("identical", { body: "Old identical" }),
            patch("disputed", { conflict: "contradiction", confidence: 0 }),
        ]);
        const saved = result.pages.find(({ id }) => id === "bad")!;
        expect(saved.sections.find(({ heading }) => heading === "replace")).toMatchObject({ body: "New text" });
        expect(saved.sections.find(({ heading }) => heading === "replace")!.userCorrected).toBeUndefined();
        expect(saved.sections.find(({ heading }) => heading === "identical")).toMatchObject({
            body: "Old identical",
            userCorrected: true,
        });
        expect(saved.sections.find(({ heading }) => heading === "disputed")).toMatchObject({
            body: "Old disputed\n[disputed] New text",
            userCorrected: true,
            disputed: true,
        });
        expect(saved.history.find(({ heading }) => heading === "replace")).toMatchObject({
            highlighted: true,
            before: {
                body: "Old replace",
                provenance: ["old-event"],
                sources: before.sections[0].sources,
                userCorrected: true,
                pinned: true,
                suppressed: true,
                unsupported: true,
            },
        });
        expect(saved.history.find(({ heading }) => heading === "identical")!.highlighted).toBe(false);
        expect(result.receipts.find(({ pageId }) => pageId === "bad")!.sections[0].highlighted).toBe("change");
        const locked = commit([patch("locked")]);
        expect(locked.warnings).toContainEqual(expect.objectContaining({ kind: "lockedSection" }));
        expect(locked.pages.some(({ id }) => id === "bad")).toBe(false);
    }
});

it("refuses an oversized patch alone while applying the page's other patch", () => {
    const before = page();
    const parsed = parsePatches(
        JSON.stringify({
            patches: [
                patch("Gate", { body: "x".repeat(LIMITS.sectionBodyChars + 1) }),
                patch("Hearth", { body: "Lit" }),
            ],
        }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([[before.id, before]]),
        changes,
        patches: parsed.patches,
        seen: shown([before]),
        stamp: stamp(),
    });
    expect(warnings).toEqual([expect.objectContaining({ kind: "sectionTooLong", heading: "Gate" })]);
    expect(changes.get(before.id)?.page.sections).toEqual([
        before.sections[0],
        expect.objectContaining({ heading: "Hearth", body: "Lit" }),
    ]);
});

it("refuses remaining edits that would empty the page after an oversized creation is dropped", () => {
    const before = page();
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([[before.id, before]]),
        changes,
        patches: [
            patch("New", { body: "x".repeat(LIMITS.sectionBodyChars + 1) }),
            patch("Gate", { op: "delete" }),
            patch("Hearth", { op: "delete" }),
        ],
        seen: shown([before]),
        stamp: stamp(),
    });
    expect(changes.size).toBe(0);
    expect(warnings.map(({ kind, heading }) => ({ kind, heading }))).toEqual([
        { kind: "sectionTooLong", heading: "New" },
        { kind: "emptiesPage", heading: "Gate" },
        { kind: "emptiesPage", heading: "Hearth" },
    ]);
});

it.each(["currentState", "condition"])(
    "writes no (was: ...) line on a character's %s, which holds the present alone",
    (slot) => {
        const character: MemoryPage = {
            ...page("who"),
            type: "character",
            sections: [section("identity", "A visitor"), section(slot, "Waiting\n(was: Arriving)")],
        };
        const changes: PageChanges = new Map();
        const warnings = applyPatches({
            pages: new Map([[character.id, character]]),
            changes,
            patches: ["identity", slot].map((heading) => ({
                ...patch(heading, { body: `New ${heading}`, was: `Old ${heading}`, conflict: "change" }),
                pageId: character.id,
            })),
            seen: shown([character]),
            stamp: stamp(),
        });
        expect(warnings).toEqual([]);
        const after = changes.get(character.id)!.page;
        expect(after.sections.map(({ body }) => body)).toEqual(["New identity\n(was: Old identity)", `New ${slot}`]);
        // The replaced body is in the history, so dropping the line loses nothing.
        expect(after.history.map(({ heading, before }) => [heading, before?.body])).toEqual([
            ["identity", "A visitor"],
            [slot, "Waiting\n(was: Arriving)"],
        ]);
    },
);

it("adds condition to a character page written before the slot and refuses a heading that is no slot", () => {
    const older: MemoryPage = { ...page("older"), type: "character", sections: [section("identity", "A visitor")] };
    const other: MemoryPage = { ...page("other"), type: "character", sections: [section("identity", "A guard")] };
    const pages = [older, other];
    const targets = pages.map((entry) => ({
        page: entry,
        candidate: { targetId: entry.id, confidence: 1, reason: "New facts" },
    }));
    expect(showTargets(targets).rows[0].sections).toContainEqual({
        heading: "condition",
        empty: true,
    });
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map(pages.map((entry) => [entry.id, entry])),
        changes,
        patches: [
            { ...patch("condition", { body: "- HP: 65/100" }), pageId: older.id },
            { ...patch("stats", { body: "- HP: 65/100" }), pageId: other.id },
        ],
        seen: shown(pages),
        stamp: stamp(),
    });
    expect(warnings).toEqual([expect.objectContaining({ kind: "notASlot", pageId: other.id, heading: "stats" })]);
    expect(changes.get(older.id)!.page.sections.map(({ heading, body }) => [heading, body])).toEqual([
        ["identity", "A visitor"],
        ["condition", "- HP: 65/100"],
    ]);
    expect(changes.has(other.id)).toBe(false);
});

it("strips the whole multiline history record echoed by a chained upsert", () => {
    const first = page();
    first.sections[0] = section("Gate", "The gate is iron.\nIt has a lock.\nA guard holds the key.");
    const update = (before: MemoryPage, body: string, was: string) => {
        const changes: PageChanges = new Map();
        applyPatches({
            pages: new Map([[before.id, before]]),
            changes,
            patches: [patch("Gate", { body, was })],
            seen: shown([before]),
            stamp: stamp(),
        });
        return changes.get(before.id)!.page;
    };
    const middle = update(first, "The gate is wooden.", first.sections[0].body);
    const previous = middle.sections[0].body;
    expect(previous).toContain("(was: The gate is iron.\nIt has a lock.\nA guard holds the key.)");
    const echoedHistory = previous.slice(previous.indexOf("(was:"));
    const last = update(middle, `The gate is open.\n${echoedHistory}\nThe path is clear.`, previous);

    expect(last.sections[0].body).toBe("The gate is open.\nThe path is clear.\n(was: The gate is wooden.)");
});

it("keeps one (was: ...) line across replacements, refuses a body of was lines, and shows and keeps the disputed mark", () => {
    let chained = page();
    chained.sections[0] = section("Gate", "B\n(was: A)");
    for (const [next, previous] of [
        ["C", "B"],
        ["D", "C"],
    ] as const) {
        const changes: PageChanges = new Map();
        // A model that repeats the old body's "(was: ...)" line, as the rules' "repeat what stays true" invites.
        const copied = chained.sections[0].body
            .split("\n")
            .filter((line) => line.startsWith("(was:"))
            .join("\n");
        applyPatches({
            pages: new Map([[chained.id, chained]]),
            changes,
            patches: [patch("Gate", { body: `${next}\n${copied}`, was: previous })],
            seen: shown([chained]),
            stamp: stamp(),
        });
        chained = changes.get("bad")!.page;
    }
    expect(chained.sections[0].body).toBe("D\n(was: C)");

    // The was lines go before the parser's clamp, so a body that fits once they are gone is kept whole.
    const long = page();
    const facts = "Current fact.\n".repeat(275);
    const tail = "Final fact: the antidote is in the red box.";
    const parsed = parsePatches(
        JSON.stringify({
            patches: [
                { pageId: "bad", heading: "Gate", op: "upsert", body: `${facts}(was: ${"old ".repeat(60)})\n${tail}` },
            ],
        }),
    );
    expect(parsed.ok && parsed.patches[0].body).toBe(`${facts}${tail}`);
    const whole: PageChanges = new Map();
    const longWarnings = applyPatches({
        pages: new Map([[long.id, long]]),
        changes: whole,
        patches: parsed.ok ? parsed.patches : [],
        seen: shown([long]),
        stamp: stamp(),
    });
    expect(longWarnings).toEqual([]);
    expect(whole.get("bad")!.page.sections[0].body.endsWith(tail)).toBe(true);
    // A body over the limit whose cut ends in whitespace is still refused: the trim hides no cut.
    const over = parsePatches(
        JSON.stringify({
            patches: [
                {
                    pageId: "bad",
                    heading: "Gate",
                    op: "upsert",
                    body: `${"Current fact.\n".repeat(285)}A final.\n\n\n\n${tail}`,
                },
            ],
        }),
    );
    const cut: PageChanges = new Map();
    const overWarnings = applyPatches({
        pages: new Map([[page().id, page()]]),
        changes: cut,
        patches: over.ok ? over.patches : [],
        seen: shown([page()]),
        stamp: stamp(),
    });
    expect(overWarnings).toEqual([expect.objectContaining({ kind: "sectionTooLong", heading: "Gate" })]);
    expect(cut.has("bad")).toBe(false);

    const wasOnly = page();
    const refused: PageChanges = new Map();
    const warnings = applyPatches({
        pages: new Map([[wasOnly.id, wasOnly]]),
        changes: refused,
        patches: [patch("Gate", { body: "(was: Old Gate)\n  (was: Older Gate)", was: "Old Gate" })],
        seen: shown([wasOnly]),
        stamp: stamp(),
    });
    expect(warnings).toEqual([expect.objectContaining({ kind: "emptyBody", pageId: "bad", heading: "Gate" })]);
    expect(refused.has("bad")).toBe(false);

    const joined = "Old Gate\n[disputed] New Gate";
    const disputed = page();
    disputed.sections[0] = { ...section("Gate", joined), disputed: true };
    const row = showTargets([
        { page: disputed, candidate: { targetId: disputed.id, reason: "Changed", confidence: 1 } },
    ]);
    expect(row.rows[0].sections[0]).toEqual({ heading: "Gate", body: joined, disputed: true });
    expect(row.rows[0].sections[1]).toEqual({ heading: "Hearth", body: "Old Hearth" });
    for (const [name, body, kept] of [
        ["an identical upsert", joined, true],
        ["a body that keeps the join", "Old Gate, repainted\n[disputed] New Gate", true],
        ["a body with one value", "New Gate", false],
    ] as const) {
        const changes: PageChanges = new Map();
        applyPatches({
            pages: new Map([[disputed.id, disputed]]),
            changes,
            patches: [patch("Gate", { body })],
            seen: shown([disputed]),
            stamp: stamp(),
        });
        const after = changes.get("bad")!.page.sections[0];
        expect(after.body, name).toBe(body);
        expect(after.disputed ?? false, name).toBe(kept);
    }
});

const listBody = "- Mira: sister\n- Oren: friend\n- Debt: unpaid";
const characterList = (body = listBody, heading = "relationships"): MemoryPage => ({
    ...page(),
    type: "character",
    sections: [section(heading, body), section("identity", "A sailor")].filter(
        (entry, index) => index === 0 || entry.heading !== heading,
    ),
});
const deltaPatch = (delta: NonNullable<MemoryPatch["delta"]>, fields: Partial<MemoryPatch> = {}): MemoryPatch => ({
    pageId: "bad",
    heading: "relationships",
    op: "delta",
    delta,
    ...fields,
});
const readPatches = (patches: unknown[]) => {
    const parsed = parsePatches(JSON.stringify({ patches }));
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed;
};

it("reads bounded delta texts without a body and strips was lines only from text to write", () => {
    const parsed = readPatches([
        deltaPatch(
            {
                add: ["\n(was: stale)\n", "  - New:   fact\n(was: invented)\n", "a".repeat(301)],
                replace: [{ match: ` \t${"m".repeat(301)}\n `, line: `(was: obsolete)\n${"r".repeat(301)}` }],
                remove: [`  - Oren:\t friend  `, ` \n${"d".repeat(301)} `],
            },
            {
                body: "Must not become a whole-body replacement",
                was: "Old standing",
                conflict: "change",
                confidence: 1,
            },
        ),
    ]);
    expect(parsed).toEqual({
        ok: true,
        warnings: [],
        patches: [
            {
                pageId: "bad",
                heading: "relationships",
                op: "delta",
                delta: {
                    add: ["- New:   fact", "a".repeat(300)],
                    replace: [{ match: "m".repeat(300), line: "r".repeat(300) }],
                    remove: ["- Oren: friend", "d".repeat(300)],
                },
                was: "Old standing",
                conflict: "change",
                confidence: 1,
            },
        ],
    });
});

it.each(["add", "replace", "remove"] as const)("reads the %s list all or nothing at the 16-entry boundary", (key) => {
    const entry = key === "replace" ? { match: "- Oren:", line: "- Oren: ally" } : "- Oren: friend";
    const valid = deltaPatch({ [key]: Array.from({ length: 16 }, () => entry) });
    expect(readPatches([valid])).toEqual({ ok: true, patches: [valid], warnings: [] });
    for (const [name, list] of [
        ["non-array", {}],
        ["17 entries", Array.from({ length: 17 }, () => entry)],
        ["wrong element type", [entry, 42]],
    ] as const) {
        const invalid = {
            ...deltaPatch({ add: ["Keep no part of this delta"] }),
            delta: { add: ["Valid sibling"], remove: ["- Existing: line"], [key]: list },
        };
        const ordinary = patch("identity", { body: "A navigator" });
        expect.soft(readPatches([invalid, ordinary]), name).toEqual({
            ok: true,
            patches: [ordinary],
            warnings: [{ kind: "malformed", detail: "patches: 1" }],
        });
    }
});

it("rejects blank delta selectors, blank replacements and deltas with no kept entries", () => {
    const invalid = [
        { add: ["Valid"], replace: [{ match: " \t\n", line: "Replacement" }] },
        { add: ["Valid"], replace: [{ match: "Old", line: " \t\n" }] },
        { add: ["Valid"], replace: [{ match: "Old", line: "(was: old)" }] },
        { add: ["Valid"], replace: [{ match: 42, line: "Replacement" }] },
        { add: ["Valid"], replace: [{ match: "Old", line: false }] },
        { add: ["Valid"], remove: [" \t\n"] },
        {},
        { add: [], replace: [], remove: [] },
        { add: [" \n", "(was: old)"] },
    ];
    const ordinary = patch("identity");
    for (const delta of invalid) {
        expect.soft(readPatches([{ ...deltaPatch({}), delta }, ordinary]), JSON.stringify(delta)).toEqual({
            ok: true,
            patches: [ordinary],
            warnings: [{ kind: "malformed", detail: "patches: 1" }],
        });
    }
});

it("admits 4000 kept delta characters and rejects 4001 across all three lists", () => {
    const valid = deltaPatch({
        add: Array.from({ length: 13 }, () => "a".repeat(350)),
        replace: [{ match: `  ${"m".repeat(50)}\n`, line: "r".repeat(25) }],
        remove: ["d".repeat(25)],
    });
    expect(readPatches([valid])).toEqual({
        ok: true,
        warnings: [],
        patches: [
            deltaPatch({
                add: Array.from({ length: 13 }, () => "a".repeat(300)),
                replace: [{ match: "m".repeat(50), line: "r".repeat(25) }],
                remove: ["d".repeat(25)],
            }),
        ],
    });
    expect(readPatches([{ ...valid, delta: { ...valid.delta, remove: ["d".repeat(26)] } }])).toEqual({
        ok: true,
        patches: [],
        warnings: [{ kind: "malformed", detail: "patches: 1" }],
    });
});

it.each([
    { name: "adds at the end", delta: { add: ["- Ada: captain"] }, expected: `${listBody}\n- Ada: captain` },
    {
        name: "replaces a whitespace-equivalent whole line before trying its key",
        body: "- Mira:  sister\n- Mira: rival\n  - Oren:\tfriend",
        delta: { replace: [{ match: "  - Mira:\tsister ", line: "- Mira: ally" }] },
        expected: "- Mira: ally\n- Mira: rival\n  - Oren:\tfriend",
    },
    {
        name: "replaces a unique key",
        delta: { replace: [{ match: "- Mira:", line: "- Mira: ally" }] },
        expected: "- Mira: ally\n- Oren: friend\n- Debt: unpaid",
    },
    { name: "removes a whole line", delta: { remove: ["- Oren: friend"] }, expected: "- Mira: sister\n- Debt: unpaid" },
    {
        name: "removes, replaces original lines, then adds",
        delta: {
            remove: ["- Debt:"],
            replace: [
                { match: "- Mira:", line: "- Oren: friend" },
                { match: "- Oren: friend", line: "- Mira: ally" },
            ],
            add: ["- Ada: captain"],
        },
        expected: "- Oren: friend\n- Mira: ally\n- Ada: captain",
    },
    {
        name: "skips additions already present after replacement",
        delta: {
            replace: [{ match: "- Mira:", line: "- Mira: ally" }],
            add: ["- Oren:\tfriend", "- Mira: ally", "- Ada: captain", "- Ada: captain"],
        },
        expected: "- Mira: ally\n- Oren: friend\n- Debt: unpaid\n- Ada: captain",
    },
    {
        name: "matches the text of a stored line longer than 300 characters",
        body: `${"L".repeat(360)}\n- Oren: friend`,
        delta: { replace: [{ match: "L".repeat(360), line: "Shortened fact" }] },
        expected: "Shortened fact\n- Oren: friend",
    },
] satisfies { name: string; body?: string; delta: NonNullable<MemoryPatch["delta"]>; expected: string }[])(
    "a delta $name",
    ({ body, delta, expected }) => {
        const before = characterList(body);
        const changes: PageChanges = new Map();
        const parsed = readPatches([deltaPatch(delta)]);
        expect(parsed.warnings).toEqual([]);
        expect(
            applyPatches({
                changes,
                pages: new Map([[before.id, before]]),
                patches: parsed.patches,
                seen: shown([before]),
                stamp: stamp(),
            }),
        ).toEqual([]);
        expect(changes.get("bad")!.page.sections.map(({ heading, body }) => ({ heading, body }))).toEqual([
            { heading: "relationships", body: expected },
            { heading: "identity", body: "A sailor" },
        ]);
    },
);

it.each([
    { name: "no matching line", delta: { remove: ["- Absent:"] } },
    { name: "two equal lines", body: "- Mira: sister\n- Mira: sister", delta: { remove: ["- Mira: sister"] } },
    {
        name: "two matching keys",
        body: "- Mira: sister\n- Mira: rival",
        delta: { replace: [{ match: "- Mira:", line: "- Mira: ally" }] },
    },
    {
        name: "remove and replace selecting one original line",
        delta: { remove: ["- Mira: sister"], replace: [{ match: "- Mira:", line: "- Mira: ally" }] },
    },
    {
        name: "two replacements selecting one original line",
        delta: {
            replace: [
                { match: "- Mira:", line: "- Mira: ally" },
                { match: "- Mira: sister", line: "- Mira: rival" },
            ],
        },
    },
    { name: "no remaining line", delta: { remove: ["- Mira:", "- Oren:", "- Debt:"] }, reason: "deltaEmpty" },
    { name: "identity", heading: "identity" },
    { name: "currentState", heading: "currentState" },
    { name: "a location page", location: true },
    { name: "an empty slot", empty: true },
    { name: "a disputed section", disputed: true },
    { name: "a section changed since it was shown", changed: true, reason: "unseenSection" },
    {
        name: "a line inside a multi-line was record",
        body: `${listBody}\n(was: - Former: guest\n- Retired: enemy)`,
        delta: { remove: ["- Retired:"] },
    },
] satisfies {
    name: string;
    body?: string;
    delta?: NonNullable<MemoryPatch["delta"]>;
    reason?: string;
    heading?: string;
    location?: boolean;
    empty?: boolean;
    disputed?: boolean;
    changed?: boolean;
}[])("refuses a delta for $name and the page's other patches while another page applies", (row) => {
    const heading = row.heading ?? "relationships";
    const bad = characterList(row.body, heading);
    bad.sections.push(section("goals", "- Find a crew"));
    if (row.location) bad.type = "location";
    if (row.empty) bad.sections = bad.sections.filter((entry) => entry.heading !== heading);
    if (row.disputed) bad.sections[0].disputed = true;
    const good = page("good");
    const { seen } = showTargets(
        [bad, good].map((page) => ({ page, candidate: { targetId: page.id, confidence: 1, reason: "Changed" } })),
    );
    if (row.changed) bad.sections[0].body = "- Mira: owner correction";
    const before = structuredClone(bad);
    const changes: PageChanges = new Map();
    const warnings = applyPatches({
        changes,
        pages: new Map([bad, good].map((page) => [page.id, page])),
        patches: readPatches([
            deltaPatch(row.delta ?? { add: ["- Ada: captain"] }, { heading }),
            patch("goals", { body: "- Sail home" }),
            patch("Gate", { pageId: "good", body: "Open" }),
        ]).patches,
        seen,
        stamp: stamp(),
    });
    expect(warnings).toEqual([
        expect.objectContaining({ kind: row.reason ?? "deltaMismatch", pageId: "bad", heading }),
        expect.objectContaining({ kind: "pageRefused", pageId: "bad", heading: "goals" }),
    ]);
    expect(changes.has("bad")).toBe(false);
    expect(bad).toEqual(before);
    expect(changes.get("good")!.page.sections[0].body).toBe("Open");
});

it.each([
    ["single-line", "(was: - Mira: stranger)"],
    ["multi-line", "(was: - Mira: stranger (at the harbor)\n- Oren: enemy\n- Debt: paid)"],
])("rebuilds a delta's was record from the patch after removing the stored %s record", (_, record) => {
    const before = characterList(`- Mira: sister\n${record}\n- Oren: friend`);
    const changes: PageChanges = new Map();
    expect(
        applyPatches({
            changes,
            pages: new Map([[before.id, before]]),
            patches: readPatches([
                deltaPatch({ replace: [{ match: "- Oren:", line: "- Oren: ally" }] }, { was: "- Oren: friend" }),
            ]).patches,
            seen: shown([before]),
            stamp: stamp(),
        }),
    ).toEqual([]);
    expect(changes.get("bad")?.page.sections[0].body).toBe("- Mira: sister\n- Oren: ally\n(was: - Oren: friend)");
});

it.each(["result", "was record", "disputed join"] as const)(
    "refuses only the delta when its %s exceeds sectionBodyChars",
    (overflow) => {
        const body = overflow === "disputed join" ? "x".repeat(2100) : "x".repeat(3998);
        const before = characterList(body);
        const fields: Partial<MemoryPatch> =
            overflow === "was record"
                ? { was: "old" }
                : overflow === "disputed join"
                  ? { conflict: "contradiction", confidence: 0 }
                  : {};
        const changes: PageChanges = new Map();
        const warnings = applyPatches({
            changes,
            pages: new Map([[before.id, before]]),
            patches: readPatches([
                deltaPatch({ add: [overflow === "result" ? "ab" : "a"] }, fields),
                patch("identity", { body: "A navigator" }),
            ]).patches,
            seen: shown([before]),
            stamp: stamp(),
        });
        expect(warnings).toEqual([
            expect.objectContaining({ kind: "sectionTooLong", pageId: "bad", heading: "relationships" }),
        ]);
        expect(changes.get("bad")!.page.sections).toEqual([
            before.sections[0],
            expect.objectContaining({ heading: "identity", body: "A navigator" }),
        ]);
        expect(changes.get("bad")!.page.history.map(({ heading }) => heading)).toEqual(["identity"]);
    },
);

it.each([
    { name: "changed correction", fields: {}, body: "- Mira: ally", corrected: false, disputed: false, kind: "change" },
    {
        name: "identical correction",
        fields: {},
        body: "- Mira: sister",
        corrected: true,
        disputed: false,
        kind: "change",
    },
    {
        name: "weak contradiction",
        fields: { conflict: "contradiction", confidence: 0 },
        body: "- Mira: sister\n[disputed] - Mira: ally",
        corrected: true,
        disputed: true,
        kind: "contradiction",
    },
    {
        name: "confident contradiction",
        fields: { conflict: "contradiction", confidence: 1 },
        body: "- Mira: ally",
        corrected: false,
        disputed: false,
        kind: "contradiction",
    },
    {
        name: "present condition",
        fields: { heading: "condition", was: "- Mira: sister" },
        body: "- Mira: ally",
        corrected: false,
        disputed: false,
        kind: "change",
    },
] satisfies {
    name: string;
    fields: Partial<MemoryPatch>;
    body: string;
    corrected: boolean;
    disputed: boolean;
    kind: string;
}[])(
    "commits a delta with $name like an upsert and reverts its history to the original body",
    ({ name, fields, body, corrected, disputed, kind }) => {
        const heading = fields.heading ?? "relationships";
        const before = characterList("- Mira: sister", heading);
        before.sections[0].userCorrected = true;
        const result = commitPages({
            pages: [before],
            plan: { targets: [], created: [], refused: [], names: new Map() },
            admission: { event: memoryRecords(["event"]).events[0], repeated: false, scene: null },
            patches: readPatches([
                deltaPatch(
                    {
                        replace: [
                            {
                                match: "- Mira:",
                                line: name === "identical correction" ? "- Mira: sister" : "- Mira: ally",
                            },
                        ],
                    },
                    fields,
                ),
            ]).patches,
            seen: shown([before]),
            compactions: [],
            sceneId: "scene",
            stamp: stamp(),
        });
        expect(result.warnings).toEqual(
            disputed ? [expect.objectContaining({ kind: "disputed", pageId: "bad", heading })] : [],
        );
        const saved = result.pages.find(({ id }) => id === "bad")!;
        expect(saved?.sections[0].body).toBe(body);
        expect(saved.sections[0].userCorrected ?? false).toBe(corrected);
        expect(saved.sections[0].disputed ?? false).toBe(disputed);
        expect(saved.history).toEqual([
            expect.objectContaining({
                kind,
                heading,
                eventId: "event",
                before: {
                    body: "- Mira: sister",
                    provenance: ["old-event"],
                    sources: before.sections[0].sources,
                    userCorrected: true,
                },
            }),
        ]);
        const reverted = revertChange(saved, saved.history[0].id, { now: 456, newId: () => "revert" });
        expect(reverted?.eventId).toBe("event");
        expect(reverted?.page.sections[0].body).toBe("- Mira: sister");
    },
);

it("merges live targets once in first-named order, joins bounded reasons and keeps a newly created target", () => {
    const shared = page("shared");
    const earlierOnly = page("earlier-only");
    const created = { ...page("created"), sections: [] };
    const trashed = { ...page("trashed"), trashedAt: 1 };
    const scene = { ...page("scene"), type: "scene" as const };
    const candidates = [shared, created].map((page) => ({
        page,
        candidate: { targetId: page.id, reason: "Current facts", confidence: 0.9 },
    }));
    const merged = mergePatchTargets(
        [
            {
                targets: [
                    { pageId: shared.id, reason: "Arrival" },
                    { pageId: earlierOnly.id, reason: "a".repeat(250) },
                    { pageId: trashed.id },
                    { pageId: "gone" },
                    { pageId: scene.id },
                ],
            },
            {
                targets: [
                    { pageId: earlierOnly.id, reason: "b".repeat(100) },
                    { pageId: shared.id, reason: "Found key" },
                ],
            },
        ],
        [shared, earlierOnly, trashed, scene],
        candidates,
    );
    const shown = showTargets(merged);
    expect(shown.rows.map(({ id, reason }) => ({ id, reason }))).toEqual([
        { id: "shared", reason: "Arrival\nFound key\nCurrent facts" },
        { id: "earlier-only", reason: "a".repeat(250) + "\n" + "b".repeat(49) },
        { id: "created", reason: "Current facts" },
    ]);
    expect(shown.refused).toEqual([]);
    expect(merged[0].candidate).toEqual({
        targetId: shared.id,
        reason: "Arrival\nFound key\nCurrent facts",
        confidence: 0.9,
    });
    expect(mergePatchTargets([], [shared], candidates)).toEqual(candidates);
});

it("stamps patched and compacted sections with only their page's newest 32 events while creation and scene use the window", () => {
    const shared = page("shared");
    const earlierOnly = page("earlier-only");
    const created = { ...page("created"), sections: [] };
    const scene = { ...page("scene"), type: "scene" as const, sections: [section("place", "Old place")] };
    const evidence = Array.from({ length: 34 }, (_, i) => ({
        eventId: `e${i}`,
        source: { messageId: `m${i}`, hash: `h${i}`, index: i },
    }));
    const byPage: NonNullable<PageStamp["byPage"]> = new Map([
        [
            shared.id,
            {
                eventId: "e33",
                provenance: evidence.map(({ eventId }) => eventId),
                sources: evidence.map(({ source }) => source),
                grade: 9,
            },
        ],
        [earlierOnly.id, { eventId: "e0", provenance: ["e0"], sources: [evidence[0].source], grade: 9 }],
        // Even when another event mentions the scene, the scene belongs to this window.
        [scene.id, { eventId: "e0", provenance: ["e0"], sources: [evidence[0].source], grade: 9 }],
    ]);
    const long = "Gate detail. ".repeat(110).trim();
    const result = commitPages({
        pages: [shared, earlierOnly, scene],
        plan: { targets: [], created: [created], refused: [], names: new Map() },
        admission: {
            event: memoryRecords(["event"]).events[0],
            repeated: false,
            scene: { place: "Archive", time: "", state: "", participants: [] },
        },
        patches: [
            patch("Gate", { pageId: shared.id, body: long }),
            patch("Gate", { pageId: earlierOnly.id }),
            patch("Gate", { pageId: created.id }),
        ],
        seen: shown([shared, earlierOnly, created]),
        compactions: [{ pageId: shared.id, heading: "Gate", from: long, body: "Short gate detail." }],
        sceneId: scene.id,
        stamp: { ...stamp(), grade: 0, byPage, highlight: { mode: "important", kinds: ["change"], changeGrade: 4 } },
    });
    const saved = (id: string) => result.pages.find((page) => page.id === id)!;
    expect(saved(shared.id).sections[0]).toMatchObject({
        body: "Short gate detail.",
        provenance: evidence.slice(2).map(({ eventId }) => eventId),
        sources: evidence.slice(2).map(({ source }) => source),
    });
    expect(saved(shared.id).history.map(({ kind, eventId, highlighted }) => ({ kind, eventId, highlighted }))).toEqual([
        { kind: "change", eventId: "e33", highlighted: true },
        { kind: "compact", eventId: "e33", highlighted: false },
    ]);
    expect(saved(earlierOnly.id).sections[0]).toMatchObject({ provenance: ["e0"], sources: [evidence[0].source] });
    expect(saved(earlierOnly.id).history[0]).toMatchObject({ eventId: "e0", highlighted: true });
    expect(saved(created.id).history[0]).toMatchObject({ kind: "create", eventId: "event", highlighted: false });
    expect(saved(created.id).sections[0]).toMatchObject({ provenance: ["event"], sources: stamp().sources });
    expect(saved(scene.id).sections[0]).toMatchObject({
        body: "Archive",
        provenance: ["event"],
        sources: stamp().sources,
    });
    expect(saved(scene.id).history[0]).toMatchObject({ eventId: "event", highlighted: false });
});
