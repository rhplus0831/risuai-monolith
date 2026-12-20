// @vitest-environment node
import { expect, it } from "vitest";
import {
    allowedProseSlots,
    isFreeHeadingPageType,
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryEvent,
    type MemoryPage,
    type MemoryPageCandidate,
    type MemoryPageEntry,
    type MemoryPatch,
    type MemoryRelationship,
    type MemoryThread,
    type StructuredMemoryPageTool,
} from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { parseAnalysis } from "./analysis.ts";
import { applyPageEdit } from "./edits.ts";
import {
    addLinks,
    aliasSeeds,
    applyPageTool,
    castSlice,
    changeRelationship,
    MemoryPageToolRefusal,
    MemoryRevertRefusal,
    type PageChanges,
    pageNamedInTexts,
    pageToolIds,
    parseMemoryPageTool,
    planPages,
    promoteHeldCandidate,
    pruneHeldCandidates,
    prunePageHistory,
    revertChange,
    rewriteScene,
    updateHeldCandidates,
    type PageToolRecords,
} from "./pages.ts";
import { applyPatches, showTargets } from "./patches.ts";
import { analysisSlots } from "./prompts.ts";
import { prepareRetrieval } from "./retrieve.ts";
import { writerRequestDb } from "./writer.ts";

const page = (id: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], id).pages[0],
    ...fields,
});
const create = (title: string): MemoryPageCandidate => ({
    create: { type: "character", title, aliases: [] },
    reason: "Named in the window",
    confidence: LIMITS.createConfidence,
});

it("names the same pages in the writer cast and retrieval after removing spaces and comments", async () => {
    const pages = [
        page("mary", { title: "  MARY Ann  " }),
        page("bird", { title: "Captain", aliases: ["  Blue Bird  "] }),
        page("ghost", { title: "Ghost" }),
        page("phantom", { title: "Phantom" }),
    ];
    const messages = [{ data: "maryann waved at the BLUEBIRD. {{// Ghost }} {{comment: Phantom}}" }];
    const castIds = castSlice(pages, messages).map(({ id }) => id);
    const retrieval = await prepareRetrieval({
        pages,
        events: [],
        threads: [],
        entries: messages.map(({ data }) => ({ messageId: "m", text: data, role: "char" as const })),
        stage: [],
        window: { start: 0, dropped: new Set() },
        settings: normalizeStructuredMemorySettings({}),
        targets: normalizeStructuredMemorySettings({}).laneTargets,
    });
    expect(castIds).toEqual(["mary", "bird"]);
    expect([...retrieval.found]).toEqual([
        ["mary", "named"],
        ["bird", "named"],
    ]);
    expect([...retrieval.found.keys()]).toEqual(castIds);
});

it("excludes commented page and relationship names from retrieval while keeping always-included cast pages", async () => {
    const pages = ["Ada", "Mira", "Cara"].map((id) =>
        page(id, {
            type: "character",
            contextMode: "always",
            sections: [
                {
                    heading: "currentState",
                    body: `${id} waits`,
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                },
            ],
            relationships: [
                {
                    id: "friend",
                    target: { kind: "name", name: "Will" },
                    standing: "Ally",
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                },
            ],
        }),
    );
    const messages = Array.from({ length: 8 }, (_, i) => ({ data: `Message ${i} {{// Ada and Will}}` }));
    const settings = normalizeStructuredMemorySettings({});
    expect(castSlice(pages, messages).map(({ id }) => id)).toEqual(["Ada", "Mira", "Cara"]);
    const input = {
        pages,
        events: [],
        threads: [],
        stage: [],
        entries: messages.map(({ data }, i) => ({ messageId: String(i), text: data, role: "char" as const })),
        window: { start: 0, dropped: new Set<number>() },
        settings,
        targets: settings.laneTargets,
    };
    const commented = await prepareRetrieval(input);
    expect(commented.found.size).toBe(0);
    expect(commented.required.items.map(({ id }) => id)).toEqual(["Ada", "Mira", "Cara"]);
    for (const { id, line } of commented.required.items) {
        expect(line).toContain(`${id} waits`);
        expect(line).not.toMatch(/Will|Ally/);
    }
    const visible = await prepareRetrieval({
        ...input,
        entries: [...input.entries, { messageId: "8", text: "Will arrives.", role: "char" }],
    });
    expect(visible.required.items).toHaveLength(pages.length);
    for (const { line } of visible.required.items) expect(line).toContain("Will: Ally");
});

it("matches page titles and aliases at script-aware boundaries", () => {
    const eve = { title: "Eve", aliases: [] };
    const albert = { title: "Albert", aliases: ["Al"] };
    const tower = { title: "Red Tower", aliases: [] };
    const cases = [
        { page: eve, text: "The evening ended.", named: false },
        { page: eve, text: "Steve left.", named: false },
        { page: albert, text: "They also left.", named: false },
        { page: eve, text: "Hello, eVe, come in.", named: true },
        { page: albert, text: "The visitor (aL) waved.", named: true },
        { page: tower, text: "They reached the Red Tower.", named: true },
        { page: tower, text: "They reached REDTOWER.", named: true },
        { page: { title: "MaryAnn", aliases: [] }, text: "Mary Ann waved.", named: false },
        { page: { title: "알", aliases: [] }, text: "알이 왔다.", named: true },
        { page: { title: "이브", aliases: [] }, text: "이브에게 편지를 보냈다.", named: true },
        { page: { title: "リン", aliases: [] }, text: "リンが来た。", named: true },
        { page: { title: "王", aliases: [] }, text: "王先生來了。", named: true },
    ];
    for (const { page, text, named } of cases) {
        expect.soft(pageNamedInTexts(page, [text]), `${page.title} in "${text}"`).toBe(named);
    }
});

it.each(["//", "comment:"])("ignores page names inside multiline {{%s}} comments", (prefix) => {
    const page = { title: "Red Tower", aliases: ["Keep"] };
    const comment = `{{${prefix} Red Tower\nKeep }}`;
    expect(pageNamedInTexts(page, [`They left. ${comment}`])).toBe(false);
    expect(pageNamedInTexts(page, [`${comment} They reached the Keep.`])).toBe(true);
});

it.each(["//", "comment:"])("stops empty {{%s}} comments at their own braces before visible lines", (prefix) => {
    const page = { title: "Red Tower", aliases: [] };
    expect(pageNamedInTexts(page, [`{{${prefix}}}\nRed Tower\n{{user}}`])).toBe(true);
});

it("keeps names after nested macros inside comments out of the writer cast", () => {
    const pages = [page("vale", { title: "Hidden Vale" }), page("tower", { aliases: ["Keep"] }), page("gate")];
    const data =
        "Morning. {{ comment ::Do not tell {{user}} about\nHidden Vale yet.}} {{// Keep {{comment::{{char}}}} at the Keep}} Gate.";
    expect(castSlice(pages, [{ data }]).map(({ id }) => id)).toEqual(["gate"]);
});

it("agrees on named pages in the writer cast and retrieval when ordinary words contain short names", async () => {
    const pages = [
        page("eve", { title: "Eve" }),
        page("albert", { title: "Albert", aliases: ["Al"] }),
        page("tower", { title: "Red Tower" }),
        page("korean", { title: "이브" }),
    ];
    const data = "The evening ended. They also passed REDTOWER. 이브에게 편지를 보냈다.";
    const settings = normalizeStructuredMemorySettings({});
    const retrieval = await prepareRetrieval({
        pages,
        events: [],
        threads: [],
        entries: [{ messageId: "m", text: data, role: "char" }],
        stage: [],
        window: { start: 0, dropped: new Set() },
        settings,
        targets: settings.laneTargets,
    });
    expect({
        cast: castSlice(pages, [{ data }]).map(({ id }) => id),
        found: [...retrieval.found],
    }).toEqual({
        cast: ["tower", "korean"],
        found: [
            ["tower", "named"],
            ["korean", "named"],
        ],
    });
});

it("lists only always pages, scene participants, and window names in the bounded analysis cast", () => {
    const scene = page("scene", { type: "scene", contextMode: "always", participants: ["present"] });
    const relevant = [
        page("named"),
        page("alias", { aliases: ["Captain"] }),
        page("present"),
        page("always", { contextMode: "always" }),
        scene,
    ];
    const messages = [{ role: "char" as const, chatId: "m", data: "NAMED greets the captain." }];
    const slot = (pages: MemoryPage[]) =>
        analysisSlots({
            language: "English",
            cast: castSlice(pages, messages),
            scene,
            threads: [],
            previousTitle: undefined,
            messages,
            window: { messages, sources: [{ messageId: "m", hash: "hash", index: 0 }] },
            speaker: () => "Cara",
        }).cast;
    const small = slot(relevant);
    const large = slot([...Array.from({ length: 40 }, (_, i) => page(`unrelated-${i}`)), ...relevant]);
    expect(large).toBe(small);
    expect(small.split("\n").map((line) => JSON.parse(line).id)).toEqual(["always", "present", "named", "alias"]);
    const crowded = Array.from({ length: LIMITS.promptPages + 1 }, (_, i) =>
        page(`always-${i}`, { contextMode: "always" }),
    );
    expect(castSlice([scene, ...crowded, ...relevant], messages).map(({ id }) => id)).toEqual(
        crowded.slice(0, LIMITS.promptPages).map(({ id }) => id),
    );
});

it("seeds new pages from lore names without treating lore keys as identities", () => {
    const seeds = aliasSeeds([
        { comment: "Rivals", key: "Alice,Bob" },
        { comment: "Harbor", key: " Port, Quay " },
        { comment: "Regex", key: "A.*", useRegex: true },
        { comment: "Folder", key: "Hidden", mode: "folder" },
        { comment: "Malformed", key: { nested: true } },
        { comment: "Captain", key: "Cara" },
        { comment: 17, key: ["wrong"] },
        null,
        ["legacy"],
    ]);
    const result = planPages({
        pages: [],
        candidates: ["Alice", "Bob", "Rivals", "Harbor", "Regex", "Folder", "Malformed", "Captain"].map(create),
        seeds,
        repeated: false,
        newPageId: (key) => key,
    });
    expect(result.created.map(({ title, aliases }) => ({ title, aliases }))).toEqual([
        { title: "Alice", aliases: [] },
        { title: "Bob", aliases: [] },
        { title: "Rivals", aliases: ["Alice", "Bob"] },
        { title: "Harbor", aliases: ["Port", "Quay"] },
        { title: "Regex", aliases: [] },
        { title: "Folder", aliases: [] },
        { title: "Malformed", aliases: [] },
        { title: "Captain", aliases: ["Cara"] },
    ]);
    const existing = page("cara", { type: "character", title: "Cara", aliases: ["Captain"] });
    const matched = planPages({
        pages: [page("place-cara", { title: "Captain" }), existing],
        candidates: [create("Captain")],
        seeds,
        repeated: false,
        newPageId: () => "unexpected",
    });
    expect(matched.created).toEqual([]);
    expect(matched.targets.map(({ page }) => page)).toEqual([existing]);
    expect(existing.aliases).toEqual(["Captain"]);
});

it("reads bounded page candidates and reports malformed and excess entries", () => {
    const aliases = Array.from({ length: LIMITS.aliasesPerPage + 1 }, (_, i) => `Alias ${i}`);
    const candidate = {
        ...create("x".repeat(LIMITS.labelChars + 1)),
        reason: "r".repeat(LIMITS.factChars + 1),
        create: { type: "character", title: "x".repeat(LIMITS.labelChars + 1), aliases },
    };
    const parsed = parseAnalysis(
        JSON.stringify({
            event: memoryRecords(["event"]).events[0],
            pageCandidates: [
                null,
                candidate,
                ...Array.from({ length: LIMITS.pageCandidates }, (_, i) => ({
                    targetId: `p${i}`,
                    confidence: 1,
                    reason: "Update",
                })),
            ],
        }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.analysis.pageCandidates).toHaveLength(LIMITS.pageCandidates);
    expect(parsed.analysis.pageCandidates[0]).toEqual({
        create: {
            type: "character",
            title: "x".repeat(LIMITS.labelChars),
            aliases: aliases.slice(0, LIMITS.aliasesPerPage),
        },
        reason: "r".repeat(LIMITS.factChars),
        confidence: LIMITS.createConfidence,
    });
    expect(parsed.analysis.pageCandidates.at(-1)).toMatchObject({ targetId: `p${LIMITS.pageCandidates - 2}` });
    expect(parsed.warnings).toEqual(
        expect.arrayContaining([
            { kind: "malformed", detail: "pageCandidates: 1" },
            { kind: "capped", detail: "pageCandidates: 1" },
            { kind: "capped", detail: "pageCandidates.aliases: 1" },
        ]),
    );
});

const toolRecords = (
    pages: MemoryPage[],
    events: MemoryEvent[] = [],
    threads: MemoryThread[] = [],
): PageToolRecords => ({
    page: (id) => pages.find((page) => page.id === id),
    pages: () => pages.filter(({ trashedAt }) => trashedAt === undefined),
    events: () => events,
    threads: () => threads,
});

it("parses page tools and their ids, trims rename titles and refuses blank or oversized titles", () => {
    const cases: { tool: StructuredMemoryPageTool; ids: string[] }[] = [
        { tool: { kind: "trash", pageId: "source" }, ids: ["source"] },
        { tool: { kind: "untrash", pageId: "source" }, ids: ["source"] },
        { tool: { kind: "purge", pageId: "source" }, ids: ["source"] },
        { tool: { kind: "rename", pageId: "source", title: "Harbor" }, ids: ["source"] },
        { tool: { kind: "aliases", pageId: "source", aliases: ["Port", "Quay"] }, ids: ["source"] },
        { tool: { kind: "merge", sourceId: "source", targetId: "target" }, ids: ["source", "target"] },
        {
            tool: { kind: "split", pageId: "source", headings: ["Gate"], title: "Harbor", aliases: ["Port"] },
            ids: ["source"],
        },
    ];
    for (const { tool, ids } of cases) {
        const parsed = parseMemoryPageTool(tool);
        expect(parsed).toEqual(tool);
        if (!parsed) throw new Error("A valid page tool was refused");
        expect(pageToolIds(parsed)).toEqual(ids);
    }
    expect(
        parseMemoryPageTool({ kind: "split", pageId: "source", headings: [], title: "Harbor", aliases: [] }),
    ).toBeNull();
    for (const [title, expected] of [
        ["  Harbor \n", "Harbor"],
        ["x".repeat(LIMITS.labelChars), "x".repeat(LIMITS.labelChars)],
    ]) {
        expect(parseMemoryPageTool({ kind: "rename", pageId: "source", title })).toEqual({
            kind: "rename",
            pageId: "source",
            title: expected,
        });
    }
    for (const title of [" \t\n", "x".repeat(LIMITS.labelChars + 1)]) {
        expect(parseMemoryPageTool({ kind: "rename", pageId: "source", title })).toBeNull();
    }
});

it("creates a personally named note with an unlocked correction and eventless create history", () => {
    const tool = parseMemoryPageTool({
        kind: "create",
        title: "  Travel notes \n",
        heading: "  Route \t",
        body: "Bring a map.",
    });
    expect(tool).toEqual({
        kind: "create",
        type: "note",
        title: "Travel notes",
        heading: "Route",
        body: "Bring a map.",
    });
    if (!tool) throw new Error("A valid note was refused");
    expect(pageToolIds(tool)).toEqual([]);
    let id = 0;
    const created: MemoryPage = {
        id: "note-1",
        type: "note",
        title: "Travel notes",
        aliases: [],
        contextMode: "auto",
        namedByUser: true,
        sections: [
            {
                heading: "Route",
                body: "Bring a map.",
                provenance: [],
                sources: [],
                locked: false,
                userCorrected: true,
                updatedAt: 200,
            },
        ],
        links: [],
        history: [{ id: "note-2", kind: "create", heading: null, before: null, highlighted: false, at: 200 }],
    };
    expect(applyPageTool(toolRecords([]), tool, { now: 200, newId: () => `note-${++id}` })).toStrictEqual({
        changes: { pages: [created] },
        shown: created,
        flag: [],
    });
});

it("accepts note text at its limits and refuses blank or oversized titles, headings and bodies", () => {
    const tool = {
        kind: "create",
        title: "t".repeat(LIMITS.labelChars),
        heading: "h".repeat(LIMITS.labelChars),
        body: "b".repeat(LIMITS.sectionBodyChars),
    };
    expect(parseMemoryPageTool(tool)).toEqual({ ...tool, type: "note" });
    for (const field of ["title", "heading", "body"] as const) {
        for (const value of [" \n\t", `${tool[field]}x`]) {
            expect(parseMemoryPageTool({ ...tool, [field]: value }), field).toBeNull();
        }
    }
});

it("refuses a note title owned by a live note title or alias but allows character names and trash", () => {
    const tool = { kind: "create", title: "Harbor", heading: "Route", body: "Bring a map." } as const;
    const stamp = { now: 200, newId: () => "new-note" };
    for (const names of [{ title: "Harbor" }, { title: "Travel notes", aliases: ["Harbor"] }]) {
        const existing = page("existing", { ...names, type: "note" });
        expect(() => applyPageTool(toolRecords([existing]), tool, stamp)).toThrow(
            expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }),
        );
        for (const allowed of [
            { ...existing, trashedAt: 100 },
            { ...existing, type: "character" as const },
        ]) {
            expect(applyPageTool(toolRecords([allowed]), tool, stamp).shown).toMatchObject({
                id: "new-note",
                type: "note",
                title: "Harbor",
            });
        }
    }
});

it("creates a page of each type a person can make and refuses the scene and unknown types", () => {
    const stamp = { now: 200, newId: () => "made" };
    for (const type of ["location", "faction", "item", "concept", "note"] as const) {
        const heading = isFreeHeadingPageType(type) ? "Facts" : allowedProseSlots(type)[0];
        const tool = parseMemoryPageTool({
            kind: "create",
            type,
            title: "Lantern",
            heading,
            body: "It glows.",
        });
        expect(tool, type).toEqual({ kind: "create", type, title: "Lantern", heading, body: "It glows." });
        expect(applyPageTool(toolRecords([]), tool!, stamp).shown, type).toMatchObject({
            type,
            title: "Lantern",
            namedByUser: true,
            sections: [{ heading, body: "It glows.", userCorrected: true, provenance: [] }],
        });
        if (!isFreeHeadingPageType(type)) {
            expect(
                parseMemoryPageTool({ kind: "create", type, title: "Lantern", heading: "Facts", body: "It glows." }),
                `${type}: invalid heading`,
            ).toBeNull();
        }
    }
    for (const type of ["scene", "event", "", null, 1]) {
        expect(
            parseMemoryPageTool({ kind: "create", type, title: "Lantern", heading: "Facts", body: "It glows." }),
            String(type),
        ).toBeNull();
    }
});

it("creates a character page only under one of its fixed slots", () => {
    const tool = {
        kind: "create",
        type: "character",
        title: "Mira",
        heading: "identity",
        body: "A lighthouse keeper.",
    };
    const parsed = parseMemoryPageTool(tool);
    expect(parsed).toEqual(tool);
    expect(applyPageTool(toolRecords([]), parsed!, { now: 200, newId: () => "made" }).shown).toMatchObject({
        type: "character",
        sections: [{ heading: "identity", body: "A lighthouse keeper." }],
    });
    for (const heading of ["Identity", " identity ", "Facts"]) {
        expect(parseMemoryPageTool({ ...tool, heading }), heading).toBeNull();
    }
});

it("refuses a created page whose name a live page of its type goes by and allows the name on other types", () => {
    const tool = { kind: "create", type: "item", title: "harbor", heading: "overview", body: "A key." } as const;
    const stamp = { now: 200, newId: () => "made" };
    for (const names of [{ title: "Harbor" }, { title: "Old key", aliases: ["Harbor"] }]) {
        const existing = page("existing", { ...names, type: "item" });
        expect(() => applyPageTool(toolRecords([existing]), tool, stamp)).toThrow(
            expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }),
        );
        for (const allowed of [
            { ...existing, trashedAt: 100 },
            { ...existing, type: "note" as const },
            { ...existing, type: "location" as const },
        ]) {
            expect(applyPageTool(toolRecords([allowed]), tool, stamp).shown).toMatchObject({
                id: "made",
                type: "item",
            });
        }
    }
});

it("renames a page without history, preserving the old name once and promoting its own alias", () => {
    for (const { title, aliases, expected } of [
        { title: "Harbor", aliases: ["Quay"], expected: ["Quay", "Old Port"] },
        { title: "QUAY", aliases: [" Quay "], expected: ["Old Port"] },
        { title: "OLD PORT", aliases: ["Quay"], expected: ["Quay"] },
        { title: "Harbor", aliases: ["old port", "Quay"], expected: ["old port", "Quay"] },
    ]) {
        const original = page("source", { title: "Old Port", aliases });
        const renamed = { ...original, title, aliases: expected, namedByUser: true };
        expect(
            applyPageTool(
                toolRecords([original]),
                { kind: "rename", pageId: "source", title },
                { now: 200, newId: () => "unexpected-history" },
            ),
            title,
        ).toStrictEqual({
            changes: { pages: [renamed] },
            shown: renamed,
            flag: [],
        });
        expect(original).not.toHaveProperty("namedByUser");
        expect(original.aliases).toEqual(aliases);
    }
});

it("refuses a rename only when another live page of the same type owns the title or alias", () => {
    const original = page("source", { title: "Old Port" });
    const stamp = { now: 200, newId: () => "unused" };
    for (const names of [{ title: "  HARBOR  " }, { title: "Beacon", aliases: ["  HARBOR  "] }]) {
        const other = page("other", names);
        const tool = { kind: "rename", pageId: "source", title: "Harbor" } as const;
        expect(() => applyPageTool(toolRecords([original, other]), tool, stamp)).toThrow(
            expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }),
        );
        for (const allowed of [
            { ...other, trashedAt: 100 },
            { ...other, type: "character" as const },
        ]) {
            expect(applyPageTool(toolRecords([original, allowed]), tool, stamp).shown).toEqual({
                ...original,
                title: "Harbor",
                aliases: ["Old Port"],
                namedByUser: true,
            });
        }
    }
});

it("refuses alias growth past the cap without cutting names but permits a non-growing rename", () => {
    const aliases = Array.from({ length: LIMITS.aliasesPerPage }, (_, i) => `Alias ${i}`);
    const original = page("source", { title: "Old Port", aliases });
    const stamp = { now: 200, newId: () => "unused" };
    expect(() =>
        applyPageTool(toolRecords([original]), { kind: "rename", pageId: "source", title: "Harbor" }, stamp),
    ).toThrow(
        expect.objectContaining({
            reason: "invalid",
            message: expect.stringContaining(String(LIMITS.aliasesPerPage)),
        }),
    );
    expect(original).toEqual(page("source", { title: "Old Port", aliases }));
    const overfull = { ...original, aliases: [...aliases, "Quay"] };
    const renamed = { ...overfull, title: "Quay", aliases: [...aliases, "Old Port"], namedByUser: true };
    expect(
        applyPageTool(toolRecords([overfull]), { kind: "rename", pageId: "source", title: "Quay" }, stamp),
    ).toStrictEqual({ changes: { pages: [renamed] }, shown: renamed, flag: [] });
});

it("refuses naming tools on the scene, trash and missing pages", () => {
    const records = toolRecords([
        page("scene", { type: "scene", contextMode: "always" }),
        page("trashed", { trashedAt: 100 }),
    ]);
    for (const [pageId, reason] of [
        ["scene", "invalid"],
        ["trashed", "invalid"],
        ["missing", "gone"],
    ]) {
        for (const tool of [
            { kind: "rename", pageId, title: "Harbor" },
            { kind: "aliases", pageId, aliases: ["Port"] },
        ] satisfies StructuredMemoryPageTool[]) {
            expect(() => applyPageTool(records, tool, { now: 200, newId: () => "unused" })).toThrow(
                expect.objectContaining({ reason, constructor: MemoryPageToolRefusal }),
            );
        }
    }
});

it("replaces the whole alias list with trimmed personal names without writing history", () => {
    const original = page("source", { title: "Harbor", aliases: ["Old alias"] });
    const records = toolRecords([
        original,
        page("trashed", { title: "Port", trashedAt: 100 }),
        page("character", { type: "character", aliases: ["Captain"] }),
    ]);
    for (const aliases of [[" Port ", " Captain "], []]) {
        const updated = { ...original, aliases: aliases.length ? ["Port", "Captain"] : [], namedByUser: true };
        expect(
            applyPageTool(
                records,
                { kind: "aliases", pageId: "source", aliases },
                { now: 200, newId: () => "unexpected-history" },
            ),
        ).toStrictEqual({
            changes: { pages: [updated] },
            shown: updated,
            flag: [],
        });
    }
});

it("refuses duplicate, title, occupied, blank, oversized and excess aliases", () => {
    const original = page("source", { title: "Harbor", aliases: ["Old alias"] });
    const records = toolRecords([original, page("other", { title: " Beacon ", aliases: [" QUAY "] })]);
    const invalid = [
        ["Port", " PORT "],
        [" HARBOR "],
        ["beacon"],
        ["quay"],
        [" \t"],
        ["x".repeat(LIMITS.labelChars + 1)],
        Array.from({ length: LIMITS.aliasesPerPage + 1 }, (_, i) => `Alias ${i}`),
    ];
    for (const aliases of invalid) {
        expect(
            () =>
                applyPageTool(
                    records,
                    { kind: "aliases", pageId: "source", aliases },
                    { now: 200, newId: () => "unused" },
                ),
            JSON.stringify(aliases),
        ).toThrow(expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }));
    }
    expect(original).toEqual(page("source", { title: "Harbor", aliases: ["Old alias"] }));
});

it("leaves equal titles and alias lists unwritten and unmarked", () => {
    const original = page("source", { title: "Harbor", aliases: ["Port", "Quay"] });
    for (const tool of [
        { kind: "rename", pageId: "source", title: "Harbor" },
        { kind: "aliases", pageId: "source", aliases: ["Port", "Quay"] },
    ] satisfies StructuredMemoryPageTool[]) {
        expect(applyPageTool(toolRecords([original]), tool, { now: 200, newId: () => "unused" })).toStrictEqual({
            changes: {},
            shown: original,
            flag: [],
        });
        expect(original).not.toHaveProperty("namedByUser");
    }
});

it("trashes and restores a whole page without changing its references or content", () => {
    const original = page("source", { links: ["other"] });
    const related = { ...memoryRecords(["event"]).events[0], createdRevision: 1, participants: ["source"] };
    const stamp = { now: 200, newId: () => "unused" };
    const trashed = applyPageTool(toolRecords([original], [related]), { kind: "trash", pageId: "source" }, stamp);
    const binned = { ...original, trashedAt: 200 };
    expect(trashed).toEqual({ changes: { pages: [binned] }, shown: binned, flag: [] });
    const restored = applyPageTool(toolRecords([binned], [related]), { kind: "untrash", pageId: "source" }, stamp);
    expect(restored).toStrictEqual({ changes: { pages: [original] }, shown: original, flag: ["source"] });
    expect(original).not.toHaveProperty("trashedAt");
    expect(related.participants).toEqual(["source"]);
});

it("merges note headings while preserving target and source order", () => {
    const base = page("note").sections[0];
    const target = Array.from({ length: 12 }, (_, i) => ({ ...base, heading: `Heading ${i}` }));
    const source = Array.from({ length: 12 }, (_, i) => ({ ...base, heading: `Heading ${i + 11}`, body: "Added" }));
    const merged = applyPageTool(
        toolRecords([
            page("target", { type: "note", sections: target }),
            page("source", { type: "note", sections: source }),
        ]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    ).shown!;
    expect(merged.sections.map(({ heading }) => heading)).toEqual(Array.from({ length: 23 }, (_, i) => `Heading ${i}`));
    expect(merged.sections[11].body).toBe(`${base.body}\n\nAdded`);
});

it("redirects repeated references to a single relationship on merge and records history", () => {
    const rel = (id: string, pageId: string): MemoryRelationship => ({
        id,
        target: { kind: "page" as const, pageId },
        standing: "Ally",
        locked: false,
        updatedAt: 1,
        provenance: [],
        sources: [],
    });
    const others = Array.from({ length: 12 }, (_, i) => rel(`other-${i}`, `page-${i}`));
    const redirected = Array.from({ length: 12 }, (_, i) => rel(`ally-${i}`, "source"));
    const linked = page("linked", { type: "character", relationships: [...others, ...redirected] });
    const result = applyPageTool(
        toolRecords([page("target", { type: "character" }), page("source", { type: "character" }), linked]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    const changed = result.changes.pages!.find(({ id }) => id === "linked")!;
    expect(changed.relationships).toHaveLength(others.length + 1);
    expect(changed.relationships!.at(-1)).toMatchObject({ id: "ally-0", target: { pageId: "target" } });
    expect(changed.history.map(({ relationshipId }) => relationshipId)).toEqual(redirected.map(({ id }) => id));
});

it("merges references onto the target and trashes the source with an eventless history blocker", () => {
    const source = page("source", { title: "Old Port" });
    const target = page("target", { title: "Harbor" });
    source.sections[0].body = "Old Port";
    target.sections[0].body = "Harbor";
    const linked = page("linked", { links: ["source", "target"] });
    const scene = page("scene", { type: "scene", contextMode: "always", participants: ["source", "target"] });
    const alreadyTrashed = page("binned", { trashedAt: 100, links: ["source"] });
    const event: MemoryEvent = {
        ...memoryRecords(["event"]).events[0],
        createdRevision: 1,
        participants: ["source", "target"],
        pendingPatch: {
            targets: [
                { pageId: "source", reason: "First update" },
                { pageId: "target", reason: "Later update" },
                { pageId: "linked" },
            ],
        },
        stateChanges: [{ pageId: "source", section: "Gate", before: "Shut", after: "Open", quote: "Opened" }],
        knowledge: [
            {
                pageId: "source",
                fact: "The gate is open",
                stance: "knows",
                quote: "Opened",
                knowers: ["source", "target"],
            },
        ],
        relationshipShifts: [{ from: "source", to: "target", direction: "closer", note: "Same harbor" }],
        openThreads: { add: [{ title: "Return", who: ["source", "target"] }], close: [], transitions: [] },
    };
    const thread: MemoryThread = { id: "thread", title: "Return", who: ["source", "target"], state: "open" };
    const result = applyPageTool(
        toolRecords([source, target, linked, scene, alreadyTrashed], [event], [thread]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    const merged = {
        ...target,
        aliases: ["Old Port"],
        sections: [{ ...target.sections[0], body: "Harbor\n\nOld Port", updatedAt: 200 }],
        history: [
            {
                id: "merge-history",
                heading: "Gate",
                before: { body: "Harbor", provenance: [], sources: [] },
                kind: "merge",
                highlighted: false,
                at: 200,
            },
        ],
        reshaped: true,
    };
    expect(result).toStrictEqual({
        changes: {
            pages: [
                merged,
                { ...source, trashedAt: 200 },
                { ...linked, links: ["target"] },
                { ...scene, participants: ["target"] },
            ],
            events: [
                {
                    ...event,
                    participants: ["target"],
                    pendingPatch: { targets: [{ pageId: "target", reason: "First update" }, { pageId: "linked" }] },
                    stateChanges: [
                        { pageId: "target", section: "Gate", before: "Shut", after: "Open", quote: "Opened" },
                    ],
                    knowledge: [
                        {
                            pageId: "target",
                            fact: "The gate is open",
                            stance: "knows",
                            quote: "Opened",
                            knowers: ["target"],
                        },
                    ],
                    relationshipShifts: [{ from: "target", to: "target", direction: "closer", note: "Same harbor" }],
                    openThreads: { add: [{ title: "Return", who: ["target"] }], close: [], transitions: [] },
                },
            ],
            threads: [{ ...thread, who: ["target"] }],
        },
        shown: merged,
        flag: ["target"],
    });
    expect(result.shown!.history[0]).not.toHaveProperty("eventId");
    expect(alreadyTrashed.links).toEqual(["source"]);
    expect(event.participants).toEqual(["source", "target"]);
});

it("merges a pending-only page reference and keeps the first target's reason", () => {
    const event: MemoryEvent = {
        ...memoryRecords(["pending-only"]).events[0],
        createdRevision: 1,
        pendingPatch: {
            targets: [
                { pageId: "target", reason: "First update" },
                { pageId: "source", reason: "Later update" },
                { pageId: "elsewhere" },
            ],
        },
    };
    const result = applyPageTool(
        toolRecords([page("source"), page("target")], [event]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    expect(result.changes.events).toStrictEqual([
        {
            ...event,
            pendingPatch: { targets: [{ pageId: "target", reason: "First update" }, { pageId: "elsewhere" }] },
        },
    ]);
});

it("merges other page references when stored pending patches have malformed targets", () => {
    for (const pendingPatch of [{}, { targets: [null] }]) {
        const event: MemoryEvent = {
            ...memoryRecords(["event"]).events[0],
            createdRevision: 1,
            participants: ["source"],
        };
        Object.assign(event, { pendingPatch });
        const result = applyPageTool(
            toolRecords([page("source"), page("target")], [event]),
            { kind: "merge", sourceId: "source", targetId: "target" },
            { now: 200, newId: () => "merge-history" },
        );
        expect(result.changes.events).toStrictEqual([{ ...event, participants: ["target"] }]);
    }
});

it("keeps a thread reminder when a page merge moves its participant", () => {
    const source = page("source", { title: "Old Port" });
    const target = page("target", { title: "Harbor" });
    const thread: MemoryThread = {
        id: "thread",
        title: "Return",
        who: ["source"],
        state: "open",
        reminder: { from: "turn-2" },
    };
    const result = applyPageTool(
        toolRecords([source, target], [], [thread]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    expect(result.changes.threads).toStrictEqual([{ ...thread, who: ["target"] }]);
});

it("merges an event loaded without participants and leaves it without them", () => {
    // A snapshot's row is checked by its columns, so its record can lack them.
    const loaded: Partial<MemoryEvent> = {
        ...memoryRecords(["event"]).events[0],
        createdRevision: 1,
        pendingPatch: { targets: [{ pageId: "source" }] },
    };
    delete loaded.participants;
    const result = applyPageTool(
        toolRecords([page("source"), page("target")], [loaded as MemoryEvent]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    expect(result.changes.events).toStrictEqual([{ ...loaded, pendingPatch: { targets: [{ pageId: "target" }] } }]);
});

it("merges page references in sibling events when an unrelated event lacks state changes", () => {
    const sparse: Partial<MemoryEvent> = memoryRecords(["sparse"]).events[0];
    delete sparse.stateChanges;
    sparse.speakerId = "source";
    const sibling: MemoryEvent = {
        ...memoryRecords(["sibling"]).events[0],
        createdRevision: 1,
        participants: ["source"],
    };

    const result = applyPageTool(
        toolRecords([page("source"), page("target")], [sparse as MemoryEvent, sibling]),
        { kind: "merge", sourceId: "source", targetId: "target" },
        { now: 200, newId: () => "merge-history" },
    );
    expect(result.changes.events).toStrictEqual([{ ...sibling, participants: ["target"] }]);
});

it("splits selected sections and aliases into a reshaped page while leaving event references on the original", () => {
    const source = page("source", { aliases: ["Port", "Quay"], contextMode: "always", grade: 4, gradeByUser: true });
    const moved = { ...source.sections[0], heading: "Harbor", body: "At the waterfront", locked: true };
    source.sections.push(moved);
    const event = { ...memoryRecords(["event"]).events[0], createdRevision: 1, participants: ["source"] };
    const result = applyPageTool(
        toolRecords([source], [event]),
        { kind: "split", pageId: "source", headings: ["Harbor"], title: "Waterfront", aliases: ["Port"] },
        { now: 200, newId: () => "split-id" },
    );
    const created: MemoryPage = {
        id: "split-id",
        type: "location",
        title: "Waterfront",
        aliases: ["Port"],
        contextMode: "always",
        sections: [moved],
        links: [],
        grade: 4,
        gradeByUser: true,
        history: [{ id: "split-id", heading: null, before: null, kind: "split", highlighted: false, at: 200 }],
        reshaped: true,
    };
    const remaining: MemoryPage = {
        ...source,
        aliases: ["Quay"],
        sections: [source.sections[0]],
        history: [
            {
                id: "split-id",
                heading: "Harbor",
                before: { body: "At the waterfront", provenance: [], sources: [] },
                kind: "split",
                highlighted: false,
                at: 200,
            },
        ],
        reshaped: true,
    };
    expect(result).toStrictEqual({ changes: { pages: [remaining, created] }, shown: created, flag: [] });
    for (const page of result.changes.pages!) {
        expect(page.history[0]).not.toHaveProperty("eventId");
    }
    expect(event.participants).toEqual(["source"]);
});

it("refuses to trash the scene page", () => {
    const scene = page("scene", { type: "scene", contextMode: "always" });
    expect(() =>
        applyPageTool(toolRecords([scene]), { kind: "trash", pageId: "scene" }, { now: 200, newId: () => "unused" }),
    ).toThrow(expect.objectContaining({ reason: "invalid", constructor: MemoryPageToolRefusal }));
    expect(scene).not.toHaveProperty("trashedAt");
});

it("keeps a page's newest links at the cap and moves a repeated link to the newest place", () => {
    const links = Array.from({ length: LIMITS.pageRefsPerItem }, (_, index) => `p${index}`);
    const source = page("source", { links });
    const changes: PageChanges = new Map();
    addLinks(changes, new Map([[source.id, source]]), [
        { from: "source", to: "p0" },
        { from: "source", to: "new" },
        { from: "source", to: "source" },
        { from: "missing", to: "new" },
    ]);
    expect(changes.get("source")!.page.links).toEqual([...links.slice(2), "p0", "new"]);
    expect(changes.has("missing")).toBe(false);
    const same = page("same", { links: ["a", "b"] });
    const unchanged: PageChanges = new Map();
    addLinks(unchanged, new Map([[same.id, same]]), [{ from: "same", to: "b" }]);
    expect(unchanged.has("same")).toBe(false);
});

it("shows state once in its cast summary and keeps the longer character identity excerpt", () => {
    const long = "i".repeat(LIMITS.promptIdentitySummaryChars + 50);
    const hero = page("hero", { type: "character", contextMode: "always" });
    hero.sections = ["identity", "currentState"].map((heading) => ({
        ...hero.sections[0],
        heading,
        body: heading + long,
    }));
    const place = page("place", { contextMode: "always" });
    place.sections = [
        { ...place.sections[0], heading: "overview", body: long },
        { ...place.sections[0], heading: "currentState", body: "Harbor " + long },
    ];
    const cast = castSlice([hero, place], []);
    const summaries = cast.map(({ sections }) => sections.map(({ summary }) => summary.length));
    expect(summaries).toEqual([
        [600, LIMITS.promptPageStateChars],
        [LIMITS.promptSectionSummaryChars, LIMITS.promptPageStateChars],
    ]);
    expect(LIMITS.promptIdentitySummaryChars).toBe(600);
    expect(cast[0].sections[1]).toMatchObject({ lastState: true });
    expect(cast[1].sections[1]).toMatchObject({ lastState: true });
    expect(JSON.stringify(cast).split("Harbor ")).toHaveLength(2);
    const note = page("note", { type: "note", contextMode: "always" });
    note.sections = Array.from({ length: LIMITS.sectionsPerPage + 1 }, (_, i) => ({
        ...note.sections[0],
        heading: `Note ${i}`,
        body: `State ${i}`,
        updatedAt: i,
    }));
    const [capped] = castSlice([note], []);
    expect(capped.sections).toHaveLength(LIMITS.sectionsPerPage);
    expect(capped.lastState).toBe(note.sections.at(-1)!.body);
});

it("lists omitted non-empty entry labels under moreEntries by slot only past the 12-entry cast cap", () => {
    const entry = (
        id: string,
        slot: string,
        label: string,
        updatedAt: number,
        extra: Partial<NonNullable<MemoryPage["entries"]>[number]> = {},
    ) => ({
        id,
        slot,
        label,
        text: `Details for ${label}`,
        locked: false,
        updatedAt,
        provenance: [],
        sources: [],
        ...extra,
    });
    const twelve = page("twelve", {
        type: "character",
        contextMode: "always",
        entries: [
            ...Array.from({ length: 12 }, (_, i) => entry(`e-${i}`, "inventory", `Item ${i}`, i + 1)),
            entry("blank", "goals", "Blank Goal", 100, { text: "   " }),
            entry("sup", "goals", "Suppressed Goal", 101, { suppressed: true }),
            entry("disallowed", "features", "Wrong Slot", 102),
        ],
    });
    const [withinCap] = castSlice([twelve], []);
    expect(withinCap.entries).toHaveLength(12);
    expect("moreEntries" in withinCap).toBe(false);

    const longLabel = "L".repeat(LIMITS.labelChars + 20);
    const crowded = page("crowded", {
        type: "character",
        contextMode: "always",
        entries: [
            ...Array.from({ length: 10 }, (_, i) => entry(`c-${i}`, "condition", `Cond ${i}`, i + 1)),
            entry("g-1", "goals", "Top Goal", 50),
            entry("i-1", "inventory", "Top Item", 40),
            entry("o-1", "openContinuity", "Omitted Debt", 30),
            entry("g-2", "goals", "Omitted Goal", 20),
            entry("i-2", "inventory", longLabel, 10),
            entry("o-blank", "openContinuity", "Blank Omitted", 5, { text: "" }),
            entry("o-sup", "openContinuity", "Hidden Omitted", 4, { suppressed: true }),
            entry("bad-slot", "members", "Disallowed Omitted", 3),
        ],
    });
    const [overflow] = castSlice([crowded], []);
    expect(overflow.entries).toHaveLength(12);
    expect(overflow.moreEntries).toEqual({
        goals: ["Omitted Goal"],
        inventory: ["L".repeat(LIMITS.labelChars)],
        openContinuity: ["Omitted Debt"],
    });
    expect(Object.keys(overflow.moreEntries!)).toEqual(["goals", "inventory", "openContinuity"]);
});

it("matches held candidates by stored alias and prunes only matching same-type pages", () => {
    const weak = (title: string, aliases: string[] = []) => ({
        candidate: {
            reason: "Named in the window",
            create: { type: "character", title, aliases },
            confidence: 0.2,
        } satisfies MemoryPageCandidate,
        refusal: "lowConfidence",
    });
    const pages = ["Ada", "Mira", "Hana", "Jin"].map((id) => page(id, { type: "character" }));
    const options = { pages, created: [], eventId: "event", at: 10, newId: () => "held" };
    const [held] = updateHeldCandidates({ ...options, current: [], refused: [weak("Cara", ["Captain"])] });
    const current = [held];
    expect(pruneHeldCandidates(current, pages)).toBe(current);
    expect(updateHeldCandidates({ ...options, current, refused: [weak("Other", ["Jin"])] })).toBe(current);
    const next = updateHeldCandidates({ ...options, current, refused: [weak("Captain")] });
    expect(next).toMatchObject([{ title: "Cara", aliases: ["Captain"], mentions: 2 }]);
    expect(pruneHeldCandidates(current, [...pages, page("Captain", { type: "location" })])).toBe(current);
    expect(pruneHeldCandidates(current, [...pages, page("Captain", { type: "character" })])).toEqual([]);
});

it("respects custom createConfidence, auto-promotes repeated active held candidates, and updates the holdbox", () => {
    const low: MemoryPageCandidate = {
        create: { type: "item", title: "Star Blade", aliases: ["Relic"] },
        reason: "Glowing dagger found in the vault",
        confidence: 0.6,
    };
    const dismissedLow: MemoryPageCandidate = {
        create: { type: "location", title: "Side Alley", aliases: [] },
        reason: "Passed through briefly",
        confidence: 0.5,
    };
    // Lowering createConfidence admits directly.
    const direct = planPages({
        pages: [],
        candidates: [low],
        createConfidence: 0.55,
        seeds: [],
        repeated: false,
        newPageId: (key) => `id:${key}`,
    });
    expect(direct.created.map(({ title }) => title)).toEqual(["Star Blade"]);
    expect(direct.refused).toEqual([]);

    // Below threshold, first mention is refused lowConfidence and recorded in the holdbox.
    const first = planPages({
        pages: [],
        candidates: [low, dismissedLow],
        createConfidence: 0.75,
        heldCandidates: [],
        heldAutoPromote: 2,
        seeds: [],
        repeated: false,
        newPageId: (key) => `id:${key}`,
    });
    expect(first.created).toEqual([]);
    expect(first.refused).toHaveLength(2);
    let held = updateHeldCandidates({
        current: [],
        pages: [],
        created: first.created,
        refused: first.refused,
        eventId: "e1",
        at: 100,
        newId: (() => {
            let n = 0;
            return () => `held-${++n}`;
        })(),
    });
    expect(held).toMatchObject([
        { id: "held-1", type: "item", title: "Star Blade", mentions: 1, bestConfidence: 0.6, lastEventId: "e1" },
        { id: "held-2", type: "location", title: "Side Alley", mentions: 1, bestConfidence: 0.5, lastEventId: "e1" },
    ]);
    // Dismissing Side Alley prevents auto-promotion on a second mention.
    held = held.map((entry) => (entry.id === "held-2" ? { ...entry, dismissed: true as const } : entry));

    const second = planPages({
        pages: [],
        candidates: [
            {
                create: { type: "item", title: "Relic", aliases: ["Ancient Blade"] },
                reason: "Drawn during the fight",
                confidence: 0.65,
            },
            dismissedLow,
        ],
        createConfidence: 0.75,
        heldCandidates: held,
        heldAutoPromote: 2,
        seeds: [],
        repeated: false,
        newPageId: (key) => `id:${key}`,
    });
    expect(second.created).toHaveLength(1);
    expect(second.created[0]).toMatchObject({ type: "item", title: "Relic" });
    expect(second.created[0].aliases).toEqual(expect.arrayContaining(["Star Blade", "Ancient Blade"]));
    expect(second.targets.map(({ page: target }) => target.id)).toEqual([second.created[0].id]);
    expect(second.refused).toEqual([{ candidate: dismissedLow, refusal: "lowConfidence" }]);

    // Committing prunes the auto-promoted item while retaining the dismissed entry's updated mention count.
    const afterCommit = updateHeldCandidates({
        current: held,
        pages: [],
        created: second.created,
        refused: second.refused,
        eventId: "e2",
        at: 200,
        newId: () => "unused",
    });
    expect(afterCommit).toMatchObject([
        { id: "held-2", title: "Side Alley", mentions: 2, dismissed: true, lastEventId: "e2", lastAt: 200 },
    ]);

    // Manual promotion creates a user-named page whose initial section stays writable by the writer.
    const promoted = promoteHeldCandidate(held[0], held[0].reason, "e1", { now: 300, newId: () => "promoted-id" });
    expect(promoted).toMatchObject({
        id: "promoted-id",
        type: "item",
        title: "Star Blade",
        namedByUser: true,
        sections: [{ heading: "overview", body: "Glowing dagger found in the vault", provenance: ["e1"] }],
    });
    expect(promoted.sections[0].userCorrected).toBeUndefined();
});

it("applies preset writerTemperature in hundredths and respects custom pageCandidates limits", () => {
    const db = {
        temperature: 80,
        jsonSchemaEnabled: true,
        extractJson: "x",
        hypaV3PresetId: 0,
        hypaV3Presets: [{ name: "Default", settings: { structured: { writerTemperature: 0.35 } } }],
    };
    expect(writerRequestDb(db)).toMatchObject({ temperature: 35, jsonSchemaEnabled: false, extractJson: "" });
    expect(writerRequestDb(db, 1.25)).toMatchObject({ temperature: 125 });
    expect(writerRequestDb({ temperature: 80 })).toMatchObject({ temperature: 0 });

    const slots = analysisSlots({
        language: "English",
        pageCandidatesLimit: 12,
        cast: [],
        scene: null,
        threads: [],
        previousTitle: undefined,
        messages: [],
        window: { messages: [], sources: [] },
        speaker: () => "Cara",
    });
    expect(slots.format).toContain("and 12 pageCandidates.");

    const raw = JSON.stringify({
        title: "Arrival",
        summary: "Entered the town.",
        participants: [],
        keyLines: [],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: { add: [], close: [], transitions: [] },
        pageCandidates: Array.from({ length: 12 }, (_, i) => ({
            create: { type: "location", title: `Place ${i}`, aliases: [] },
            reason: "Seen",
            confidence: 0.9,
        })),
        scene: null,
    });
    const parsed = parseAnalysis(raw, null, { pageCandidatesLimit: 12 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
        expect(parsed.analysis.pageCandidates).toHaveLength(12);
        expect(parsed.warnings).toEqual([]);
    }
});

it("reverts writer relationship changes independently per relationshipId", () => {
    const relPage: MemoryPage = {
        ...page("ada"),
        type: "character",
        sections: [],
        relationships: [
            {
                id: "rel-a",
                target: { kind: "page", pageId: "ben", fallbackName: "Ben" },
                standing: "Ally now",
                locked: true,
                updatedAt: 20,
                provenance: ["e2"],
                sources: [],
            },
            {
                id: "rel-b",
                target: { kind: "name", name: "Guard" },
                standing: "Friendly",
                locked: false,
                updatedAt: 30,
                provenance: ["e3"],
                sources: [],
            },
        ],
        history: [
            {
                id: "h-a",
                heading: "relationships",
                before: null,
                relationshipId: "rel-a",
                relationshipBefore: {
                    target: { kind: "page", pageId: "ben", fallbackName: "Ben" },
                    standing: "Suspicious",
                    provenance: ["e1"],
                    sources: [],
                },
                kind: "change",
                highlighted: false,
                eventId: "e2",
                at: 20,
            },
            {
                id: "h-b",
                heading: "relationships",
                before: null,
                relationshipId: "rel-b",
                relationshipBefore: null,
                kind: "create",
                highlighted: false,
                eventId: "e3",
                at: 30,
            },
        ],
    };

    // h-b on a different relationshipId must NOT supersede h-a on rel-a.
    const revertedA = revertChange(relPage, "h-a", { now: 50, newId: () => "rev-1" })!;
    expect(revertedA.eventId).toBe("e2");
    expect(revertedA.page.relationships![0]).toMatchObject({
        id: "rel-a",
        standing: "Suspicious",
        locked: true,
        provenance: ["e1"],
    });
    expect(revertedA.page.history.find((h) => h.id === "h-a")?.revertedBy).toBe("user");
    expect(revertedA.page.history.at(-1)).toMatchObject({
        id: "rev-1",
        relationshipId: "rel-a",
        kind: "revert",
        relationshipBefore: expect.objectContaining({ standing: "Ally now" }),
    });

    // Reverting creation (relationshipBefore: null) removes the relationship.
    const revertedB = revertChange(revertedA.page, "h-b", { now: 60, newId: () => "rev-2" })!;
    expect(revertedB.page.relationships?.map(({ id }) => id)).toEqual(["rel-a"]);

    // Later non-reverted entry on the same relationshipId refuses as superseded.
    const supersededPage: MemoryPage = {
        ...relPage,
        history: [
            relPage.history[0],
            {
                id: "h-a2",
                heading: "relationships",
                before: null,
                relationshipId: "rel-a",
                relationshipBefore: {
                    target: { kind: "page", pageId: "ben", fallbackName: "Ben" },
                    standing: "Ally now",
                    provenance: ["e2"],
                    sources: [],
                },
                kind: "edit",
                highlighted: false,
                at: 40,
            },
        ],
    };
    expect(() => revertChange(supersededPage, "h-a", { now: 50, newId: () => "x" })).toThrow(
        expect.objectContaining({ reason: "superseded", constructor: MemoryRevertRefusal }),
    );
});

it.each([
    [
        { kind: "page", pageId: "ben", fallbackName: "Ben" },
        { kind: "page", pageId: "ben", fallbackName: "Benny" },
    ],
    [
        { kind: "name", name: "Dock Guard" },
        { kind: "name", name: "dock  GUARD" },
    ],
] as const)(
    "requires undoing a recreated relationship before restoring the deletion of %j",
    (original, replacement) => {
        let seq = 0;
        const newId = () => `id-${++seq}`;
        const changes: PageChanges = new Map();
        let ada = page("ada", { type: "character", sections: [], relationships: [] });
        const write = (target: MemoryRelationship["target"], standing: string | null) => {
            changeRelationship(
                changes,
                ada,
                { target, standing, kind: standing === null ? "delete" : "create" },
                { at: seq, newId, eventId: `event-${seq}`, sources: [] },
                [],
                new Map(),
            );
            ada = changes.get(ada.id)!.page;
            return ada.history.at(-1)!.id;
        };
        write(original, "Old friend");
        const deletion = write(original, null);
        const recreation = write(replacement, "New rival");
        const stamp = { now: 100, newId };
        expect(() => revertChange(ada, deletion, stamp)).toThrow(
            expect.objectContaining({ reason: "superseded", constructor: MemoryRevertRefusal }),
        );
        const removed = revertChange(ada, recreation, stamp)!.page;
        expect(removed.relationships).toEqual([]);
        expect(revertChange(removed, deletion, stamp)!.page.relationships).toMatchObject([
            { target: original, standing: "Old friend" },
        ]);
    },
);

it("keeps the sole locked standing on the merged page and on a page linking to both characters", () => {
    const relationship = (id: string, pageId: string, locked: boolean): MemoryRelationship => ({
        id,
        target: { kind: "page", pageId },
        standing: locked ? "Old friend" : "New rival",
        locked,
        updatedAt: 1,
        provenance: [],
        sources: [],
    });
    const character = (id: string, ...relationships: MemoryRelationship[]) =>
        page(id, { type: "character", title: id, sections: [], relationships });
    const pages = [
        character("Robert", relationship("robert-ada", "Ada", true)),
        character("Bob", relationship("bob-ada", "Ada", false)),
        character("Ada", relationship("ada-robert", "Robert", false), relationship("ada-bob", "Bob", true)),
    ];
    let seq = 0;
    const merged = applyPageTool(
        toolRecords(pages),
        { kind: "merge", sourceId: "Robert", targetId: "Bob" },
        { now: 100, newId: () => `merged-${++seq}` },
    );
    for (const id of ["Bob", "Ada"]) {
        expect(merged.changes.pages!.find((p) => p.id === id)!.relationships).toMatchObject([
            { locked: true, standing: "Old friend" },
        ]);
    }
});

it("merges structured and legacy character relationships, resolves collisions, remaps targets, and splits relationships", () => {
    const source: MemoryPage = {
        ...page("src"),
        type: "character",
        title: "Old Ada",
        sections: [
            { heading: "identity", body: "Scout", provenance: [], sources: [], locked: false, updatedAt: 1 },
            {
                heading: "relationships",
                body: "- Ben: Untrustworthy\n- Cora: New friend\n- New Ada: Self",
                provenance: ["e1"],
                sources: [],
                locked: false,
                updatedAt: 2,
            },
        ],
    };
    const target: MemoryPage = {
        ...page("tgt"),
        type: "character",
        title: "New Ada",
        sections: [{ heading: "identity", body: "Scout", provenance: [], sources: [], locked: false, updatedAt: 1 }],
        relationships: [
            {
                id: "t-ben",
                target: { kind: "page", pageId: "ben", fallbackName: "Ben" },
                standing: "Trusted",
                locked: false,
                userCorrected: true,
                updatedAt: 5,
                provenance: ["e2"],
                sources: [],
            },
            {
                id: "t-src",
                target: { kind: "page", pageId: "src", fallbackName: "Old Ada" },
                standing: "Mirror",
                locked: false,
                updatedAt: 5,
                provenance: [],
                sources: [],
            },
            {
                id: "t-dax",
                target: { kind: "page", pageId: "dax", fallbackName: "Dax" },
                standing: "Acquaintance",
                locked: false,
                updatedAt: 5,
                provenance: [],
                sources: [],
            },
        ],
    };
    const ben = { ...page("ben"), type: "character" as const, title: "Ben", sections: [] };
    const cora = { ...page("cora"), type: "character" as const, title: "Cora", sections: [] };
    const dax: MemoryPage = {
        ...page("dax"),
        type: "character",
        title: "Dax",
        sections: [],
        relationships: [
            {
                id: "d-src",
                target: { kind: "page", pageId: "src", fallbackName: "Old Ada" },
                standing: "Rival",
                locked: false,
                updatedAt: 3,
                provenance: ["e3"],
                sources: [],
            },
            {
                id: "d-tgt",
                target: { kind: "page", pageId: "tgt", fallbackName: "New Ada" },
                standing: "Ally",
                locked: false,
                updatedAt: 4,
                provenance: ["e4"],
                sources: [],
            },
        ],
    };
    let seq = 0;
    const allPages = [source, target, ben, cora, dax];
    const records: PageToolRecords = {
        page: (id) => allPages.find((p) => p.id === id),
        pages: () => allPages,
        events: () => [],
        threads: () => [],
    };
    const merged = applyPageTool(
        records,
        { kind: "merge", sourceId: "src", targetId: "tgt" },
        { now: 100, newId: () => `tool-${++seq}` },
    );
    const mergedTarget = merged.changes.pages!.find(({ id }) => id === "tgt")!;
    // Single-source invariant: no legacy "relationships" section survives alongside structured array.
    expect(mergedTarget.sections.some(({ heading }) => heading === "relationships")).toBe(false);
    // Protected standing on Ben wins; self-links are dropped; Cora is moved as page target.
    expect(
        mergedTarget.relationships?.map((r) => ({
            target: r.target,
            standing: r.standing,
            userCorrected: r.userCorrected,
        })),
    ).toEqual([
        { target: { kind: "page", pageId: "ben", fallbackName: "Ben" }, standing: "Trusted", userCorrected: true },
        {
            target: { kind: "page", pageId: "dax", fallbackName: "Dax" },
            standing: "Acquaintance",
            userCorrected: undefined,
        },
        {
            target: { kind: "page", pageId: "cora", fallbackName: "Cora" },
            standing: "New friend",
            userCorrected: undefined,
        },
    ]);
    // Third-party page targeting source remaps and joins colliding target relationship as disputed.
    const remappedDax = merged.changes.pages!.find(({ id }) => id === "dax")!;
    expect(remappedDax.relationships).toEqual([
        expect.objectContaining({
            target: { kind: "page", pageId: "tgt", fallbackName: "New Ada" },
            standing: "Ally\n[disputed] Rival",
            disputed: true,
        }),
    ]);

    // Split moves the relationships slot cleanly and refuses moving everything.
    const splitRecords: PageToolRecords = {
        page: (id) => (id === mergedTarget.id ? mergedTarget : undefined),
        pages: () => [mergedTarget],
        events: () => [],
        threads: () => [],
    };
    const split = applyPageTool(
        splitRecords,
        { kind: "split", pageId: "tgt", headings: ["relationships"], aliases: [], title: "Split Ada" },
        { now: 200, newId: () => `split-${++seq}` },
    );
    const remaining = split.changes.pages!.find(({ id }) => id === "tgt")!;
    const created = split.shown!;
    expect(remaining.relationships).toEqual([]);
    expect(created.relationships).toEqual(mergedTarget.relationships);
    expect(remaining.history.filter((h) => h.kind === "split" && h.relationshipId)).toHaveLength(3);
    expect(() =>
        applyPageTool(
            splitRecords,
            { kind: "split", pageId: "tgt", headings: ["identity", "relationships"], aliases: [], title: "All" },
            { now: 200, newId: () => "unused" },
        ),
    ).toThrow(expect.objectContaining({ reason: "invalid" }));
});

const legacyPage = (id: string, body: string, locked: boolean): MemoryPage =>
    page(id, {
        type: "character",
        title: id,
        sections: [{ heading: "relationships", body, provenance: ["e1"], sources: [], locked, updatedAt: 1 }],
    });
const structuredPage = (id: string, name: string, standing: string): MemoryPage =>
    page(id, {
        type: "character",
        title: id,
        sections: [],
        relationships: [
            {
                id: `${id}-rel`,
                target: { kind: "name", name },
                standing,
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
        ],
    });
const mergeInto = (target: MemoryPage, source: MemoryPage): MemoryPage => {
    let seq = 0;
    return applyPageTool(
        toolRecords([source, target]),
        { kind: "merge", sourceId: source.id, targetId: target.id },
        { now: 100, newId: () => `merge-${++seq}` },
    ).shown!;
};

it.each([
    ["target", legacyPage("Ada", "- Ben: Friend", true), structuredPage("Twin", "Cora", "Rival")],
    ["source", structuredPage("Ada", "Cora", "Rival"), legacyPage("Twin", "- Ben: Friend", true)],
])("refuses to merge structured relationships while the %s's legacy section is locked", (_side, target, source) => {
    const stored = structuredClone([target, source]);
    expect(() => mergeInto(target, source)).toThrow(MemoryPageToolRefusal);
    expect([target, source]).toEqual(stored);
});

it("keeps the text of the target's legacy relationships in the history when a merge turns them into rows", () => {
    const merged = mergeInto(legacyPage("Ada", "- Ben: Friend", false), structuredPage("Twin", "Cora", "Rival"));
    expect(merged.sections).toEqual([]);
    expect(merged.relationships).toMatchObject([
        { target: { kind: "name", name: "Ben" }, standing: "Friend" },
        { target: { kind: "name", name: "Cora" }, standing: "Rival" },
    ]);
    expect(merged.history.filter(({ heading, before }) => heading === "relationships" && before)).toMatchObject([
        { kind: "merge", before: { body: "- Ben: Friend", provenance: ["e1"] } },
    ]);
});

it("joins two legacy relationship sections as prose, a locked one included", () => {
    const merged = mergeInto(legacyPage("Ada", "- Ben: Friend", true), legacyPage("Twin", "- Cora: Rival", false));
    expect(merged.relationships).toBeUndefined();
    expect(merged.sections).toMatchObject([
        { heading: "relationships", body: "- Ben: Friend\n\n- Cora: Rival", locked: true },
    ]);
});

const ownLinks = { targetPageId: "Ben", targetThreadId: "t1" };
const corrected = { userCorrected: true } as const;
const disputes = { conflict: "contradiction", confidence: 0 } as const;

it.each<{
    name: string;
    stored: Partial<MemoryPageEntry>;
    patch: Partial<MemoryPatch>;
    mode?: "all" | "none";
    expected: Partial<MemoryPageEntry>;
    highlighted: boolean;
}>([
    {
        name: "replaces a correction when the same text links another page",
        stored: { ...ownLinks, ...corrected },
        patch: { targetPageId: "Cora" },
        expected: { text: "Brass", ...ownLinks, targetPageId: "Cora" },
        highlighted: true,
    },
    {
        name: "replaces a correction when the same text links another thread",
        stored: { ...ownLinks, ...corrected },
        patch: { targetThreadId: "t2" },
        expected: { text: "Brass", ...ownLinks, targetThreadId: "t2" },
        highlighted: true,
    },
    {
        name: "keeps a correction when the text and the links are the same",
        stored: { ...ownLinks, ...corrected },
        patch: ownLinks,
        expected: { text: "Brass", ...ownLinks, ...corrected },
        highlighted: false,
    },
    {
        name: "keeps a correction when the same text leaves the links out",
        stored: { ...ownLinks, ...corrected },
        patch: {},
        expected: { text: "Brass", ...ownLinks, ...corrected },
        highlighted: false,
    },
    {
        name: "keeps a correction's links under a disputed join that names others",
        stored: { ...ownLinks, ...corrected },
        patch: { body: "Iron", ...disputes, targetPageId: "Cora", targetThreadId: "t2" },
        expected: { text: "Brass\n[disputed] Iron", disputed: true, ...ownLinks, ...corrected },
        highlighted: false,
    },
    {
        name: "adds no link to a correction without one under a disputed join",
        stored: corrected,
        patch: { body: "Iron", ...disputes, targetPageId: "Cora", targetThreadId: "t2" },
        expected: { text: "Brass\n[disputed] Iron", disputed: true, ...corrected },
        highlighted: false,
    },
    {
        name: "does not highlight another link alone on an entry no person corrected",
        stored: ownLinks,
        patch: { targetPageId: "Cora" },
        mode: "all",
        expected: { text: "Brass", ...ownLinks, targetPageId: "Cora" },
        highlighted: false,
    },
])("a writer's entry upsert $name", ({ stored, patch, mode = "none", expected, highlighted }) => {
    const item = { id: "key", slot: "inventory", label: "Key" } as const;
    const base = { locked: false, updatedAt: 1, provenance: [], sources: [] };
    const ada = page("Ada", { type: "character", entries: [{ ...item, ...base, text: "Brass", ...stored }] });
    const pages = new Map([ada, page("Ben"), page("Cora")].map((each) => [each.id, each]));
    const { seen, seenEntries } = showTargets([
        { page: ada, candidate: { targetId: "Ada", confidence: 1, reason: "Named" } },
    ]);
    const changes: PageChanges = new Map();
    let seq = 0;
    applyPatches({
        changes,
        pages,
        patches: [{ pageId: "Ada", heading: "inventory", op: "upsert", entryLabel: "Key", body: "Brass", ...patch }],
        seen,
        seenEntries,
        threads: [{ id: "t1" }, { id: "t2" }],
        stamp: {
            eventId: "e2",
            sources: [],
            at: 2,
            newId: () => `history-${++seq}`,
            highlight: { mode, kinds: [], changeGrade: 6 },
        },
    });
    const saved = changes.get("Ada")!.page;
    expect(saved.entries).toEqual([{ ...item, ...base, updatedAt: 2, provenance: ["e2"], ...expected }]);
    expect(saved.history).toMatchObject([{ entryId: "key", highlighted }]);
});

it("protects per-target history entries and reshape blockers when pruning", () => {
    const history = [
        { id: "c0", heading: null, before: null, kind: "create" as const, highlighted: false, at: 1 },
        { id: "id-merge", heading: "identity", before: null, kind: "merge" as const, highlighted: false, at: 2 },
        { id: "id-1", heading: "identity", before: null, kind: "change" as const, highlighted: false, at: 3 },
        ...Array.from({ length: 10 }, (_, i) => ({
            id: `cs-${i}`,
            heading: "currentState",
            before: null,
            kind: "change" as const,
            highlighted: false,
            at: 10 + i,
        })),
    ];
    const pruned = prunePageHistory(history, 6, 2);
    expect(pruned.map(({ id }) => id)).toEqual(["c0", "id-merge", "id-1", "cs-7", "cs-8", "cs-9"]);
});

it("respects locks, reverts, manual edits and merged destinations in scene place history", () => {
    const scene = page("scene", {
        type: "scene",
        placePageId: "harbor",
        sections: [{ heading: "place", body: "Harbor", provenance: [], sources: [], locked: false, updatedAt: 1 }],
    });
    const move = { participants: [], place: "Tavern", placePageId: "tavern", time: "Night", state: "" };
    const stamp = { eventId: "e", at: 2, sources: [], newId: () => "move" };
    const changes: PageChanges = new Map();
    rewriteScene(changes, scene, { ...move, time: "" }, stamp);
    const moved = changes.get("scene")!.page;
    const undo = { now: 3, newId: () => "revert" };
    const reverted = revertChange(moved, "move", undo)!.page;
    const locked = { ...scene, sections: [{ ...scene.sections[0], locked: true }] };
    for (const current of [locked, reverted]) {
        const retry: PageChanges = new Map();
        rewriteScene(retry, current, move, stamp);
        const kept = retry.get("scene")!.page;
        expect.soft(kept.placePageId).toBe("harbor");
        expect(kept.sections.map(({ body }) => body)).toEqual(["Harbor", "Night"]);
    }
    const linkOnly: PageChanges = new Map();
    rewriteScene(linkOnly, reverted, { ...move, place: "" }, stamp);
    expect(linkOnly.get("scene")!.page.placePageId).toBe("harbor");
    const legacy = { ...moved, history: moved.history.map(({ placePageIdBefore: _, ...entry }) => entry) };
    expect(revertChange(legacy, "move", undo)!.page.placePageId).toBeUndefined();
    const unlinked = applyPageEdit(moved, { kind: "page", pageId: scene.id, placePageId: null }, undo)!;
    expect(() => revertChange(unlinked, "move", undo)).toThrow(MemoryRevertRefusal);
    const merged = applyPageTool(
        toolRecords([moved, page("harbor"), page("port"), page("tavern")]),
        { kind: "merge", sourceId: "harbor", targetId: "port" },
        { now: 4, newId: () => "merge" },
    );
    const remapped = merged.changes.pages!.find(({ id }) => id === "scene")!;
    expect(revertChange(remapped, "move", undo)!.page.placePageId).toBe("port");
});

it("updates, preserves, and clears scene.placePageId in rewriteScene, castSlice, mergedPages, and addLinks", () => {
    const stamp = {
        eventId: "e1",
        sources: [],
        at: 100,
        newId: () => "stamp-id",
    };
    const scene = page("scene", {
        type: "scene",
        contextMode: "always",
        participants: [],
        sections: [{ heading: "place", body: "Harbor", provenance: [], sources: [], locked: false, updatedAt: 1 }],
    });
    const harbor = page("harbor", { type: "location", title: "Harbor" });
    const tavern = page("tavern", { type: "location", title: "Tavern" });
    const changes: PageChanges = new Map();
    rewriteScene(
        changes,
        scene,
        { participants: [], placePageId: "harbor", place: "Harbor", time: "", state: "" },
        stamp,
    );
    const linkedScene = changes.get("scene")!.page;
    expect(linkedScene.placePageId).toBe("harbor");

    // Unchanged/blank place keeps linked location; changing place without placePageId clears it.
    const keepChanges: PageChanges = new Map();
    rewriteScene(keepChanges, linkedScene, { participants: [], place: "", time: "Night", state: "" }, stamp);
    expect(keepChanges.get("scene")!.page.placePageId).toBe("harbor");

    const moveChanges: PageChanges = new Map();
    rewriteScene(moveChanges, linkedScene, { participants: [], place: "Forest Road", time: "", state: "" }, stamp);
    expect(moveChanges.get("scene")!.page.placePageId).toBeUndefined();

    // castSlice includes scene.placePageId and up to 8 unsuppressed relationships on characters.
    const hero = page("hero", {
        type: "character",
        title: "Hero",
        relationships: [
            ...Array.from({ length: 9 }, (_, i) => ({
                id: `r-${i}`,
                target: { kind: "name" as const, name: `NPC-${i}` },
                standing: `Standing ${i}`,
                locked: false,
                updatedAt: i + 1,
                provenance: [],
                sources: [],
            })),
            {
                id: "r-sup",
                target: { kind: "name" as const, name: "Hidden" },
                standing: "Secret",
                locked: false,
                suppressed: true,
                updatedAt: 99,
                provenance: [],
                sources: [],
            },
        ],
    });
    const cast = castSlice([linkedScene, harbor, hero], []);
    expect(cast.map(({ id }) => id)).toEqual(["harbor"]);
    const heroCast = castSlice([linkedScene, harbor, hero], [{ data: "Hero arrives" }]).find(
        ({ id }) => id === "hero",
    )!;
    expect(heroCast.relationships).toHaveLength(8);
    expect(heroCast.relationships![0]).toEqual({ target: "NPC-8", standing: "Standing 8" });

    // mergedPages remaps scene.placePageId when merging the linked location page.
    let seq = 0;
    const merged = applyPageTool(
        {
            page: (id) => [linkedScene, harbor, tavern].find((p) => p.id === id),
            pages: () => [linkedScene, harbor, tavern],
            events: () => [],
            threads: () => [],
        },
        { kind: "merge", sourceId: "harbor", targetId: "tavern" },
        { now: 200, newId: () => `merge-${++seq}` },
    );
    expect(merged.changes.pages!.find(({ id }) => id === "scene")?.placePageId).toBe("tavern");

    // addLinks skips characters that already use structured relationships, keeping non-characters active.
    const linkChanges: PageChanges = new Map();
    addLinks(
        linkChanges,
        new Map([
            [hero.id, hero],
            [tavern.id, tavern],
        ]),
        [
            { from: "hero", to: "tavern" },
            { from: "tavern", to: "hero" },
        ],
    );
    expect(linkChanges.has("hero")).toBe(false);
    expect(linkChanges.get("tavern")!.page.links).toEqual(["hero"]);
});
