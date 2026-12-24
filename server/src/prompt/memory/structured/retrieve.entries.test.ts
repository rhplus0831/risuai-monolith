// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MemoryFact, MemoryKnowledge, MemoryPage, MemorySection } from "../../../../../shared/structuredMemory.ts";
import { changeEntry, type PageChanges } from "./pages.ts";
import { prepareRetrieval, RETRIEVAL_LIMITS, retrieveLanes, shareRecordEmbeddingAllowance } from "./retrieve.ts";
import {
    entry,
    event,
    harness,
    input,
    items,
    page,
    pageSettings,
    section,
    settings,
    spentCard,
} from "./tests/retrieveHarness.ts";

const fact = (pageId: string, text: string, fields: Partial<MemoryKnowledge> = {}): MemoryKnowledge => ({
    pageId,
    fact: text,
    stance: "knows",
    quote: text,
    ...fields,
});
const memoryFact = (
    id: string,
    text: string,
    holders: MemoryFact["holders"],
    fields: Partial<MemoryFact> = {},
): MemoryFact => ({
    id,
    fact: text,
    visibility: "common",
    holders,
    quote: text,
    provenance: ["memory"],
    sources: [],
    locked: false,
    updatedAt: 1,
    ...fields,
});

describe("structured memory page, entry, and fact retrieval", () => {
    it("includes an auto character with only a matching inventory entry instead of excluding it as not-relevant", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        contextMode: "auto",
                        sections: [],
                        entries: [
                            {
                                id: "e-key",
                                slot: "inventory",
                                label: "Bronze key",
                                text: "A bronze key",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                ],
                entries: [entry("query", "Where is the bronze key?", "user")],
                window: { start: 0, dropped: new Set() },
            }),
        );
        expect(items(result, "pages")).toMatchObject([
            {
                id: "Ada",
                line: "[m:Ada] Ada | inventory: - Bronze key: A bronze key",
                slots: { included: ["inventory"] },
            },
        ]);
        expect(result.excluded).not.toContainEqual({ id: "Ada", kind: "page", lane: "pages", reason: "not-relevant" });
    });

    it("includes identity directly for on-stage characters, matches off-stage identity and entries by similarity, and reports text-free slot omissions", async () => {
        const h = harness((text) => {
            const score = text.includes(": inventory - Bronze key:")
                ? 0.5
                : text.includes(": goals - Unlock vault:")
                  ? 0.9
                  : text.includes(": identity\n")
                    ? 0.4
                    : text.includes(": ")
                      ? 0.4
                      : 1;
            return [score, Math.sqrt(1 - score * score)];
        });
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                stage: ["Ada"],
                entries: [entry("query", "Has Ben sent word?", "user")],
                window: { start: 0, dropped: new Set() },
                pages: [
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("identity", "A locksmith"),
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "- Rowan: distant\n- Rowan: wary"),
                        ],
                        entries: [
                            {
                                id: "e-inv",
                                slot: "inventory",
                                label: "Bronze key",
                                text: "A bronze key",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-goal",
                                slot: "goals",
                                label: "Unlock vault",
                                text: "Unlock the vault",
                                locked: false,
                                updatedAt: 2,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-hidden",
                                slot: "openContinuity",
                                label: "Errand",
                                text: "A hidden errand",
                                locked: false,
                                suppressed: true,
                                updatedAt: 3,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Ben", {
                        type: "character",
                        sections: [section("identity", "A courier"), section("currentState", "Riding north")],
                    }),
                    page("Rowan"),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!;
        expect(ada.line).toBe(
            "[m:Ada] Ada | identity: A locksmith | currentState: Waiting at the gate | goals: - Unlock vault: Unlock the vault | inventory: - Bronze key: A bronze key",
        );
        expect(ada.slots).toEqual({
            included: ["identity", "currentState", "goals", "inventory"],
            omitted: {
                condition: "empty",
                abilities: "empty",
                relationships: "filtered",
            },
        });
        const ben = items(result, "pages").find(({ id }) => id === "Ben")!;
        expect(ben.line).toBe("[m:Ben] Ben | currentState: Riding north");
        expect(ben.slots).toEqual({
            included: ["currentState"],
            omitted: {
                identity: "not-matched",
                condition: "empty",
                abilities: "empty",
                relationships: "empty",
                goals: "empty",
                inventory: "empty",
                openContinuity: "empty",
            },
        });
    });

    it("includes an on-stage auto character with only identity even when embeddings are off or orthogonal, while off-stage named/linked characters still require similarity", async () => {
        for (const mode of ["disabled", "orthogonal"] as const) {
            const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
            const result = await retrieveLanes(
                h.host,
                input({
                    events: [],
                    settings: pageSettings(),
                    stage: ["Ada"],
                    entries: [entry("query", "Ask Ben about the harbor.", "user")],
                    window: { start: 0, dropped: new Set() },
                    pages: [
                        page("Ada", {
                            type: "character",
                            sections: [section("identity", "Harbor archivist")],
                            links: ["Cara"],
                        }),
                        page("Ben", {
                            type: "character",
                            sections: [
                                section("identity", "Off-stage dockmaster"),
                                section("currentState", "Inspecting cargo"),
                            ],
                        }),
                        page("Cara", {
                            type: "character",
                            sections: [
                                section("identity", "Linked quartermaster"),
                                section("currentState", "Counting crates"),
                            ],
                        }),
                    ],
                }),
                { embeddings: mode !== "disabled" },
            );
            const ada = items(result, "pages").find(({ id }) => id === "Ada")!;
            expect(ada).toMatchObject({
                id: "Ada",
                reason: "onStage",
                line: "[m:Ada] Ada | identity: Harbor archivist",
                slots: {
                    included: ["identity"],
                    omitted: {
                        currentState: "empty",
                        condition: "empty",
                        abilities: "empty",
                        relationships: "empty",
                        goals: "empty",
                        inventory: "empty",
                        openContinuity: "empty",
                    },
                },
            });
            expect(result.excluded).not.toContainEqual({
                id: "Ada",
                kind: "page",
                lane: "pages",
                reason: "not-relevant",
            });
            const expectedOmission = mode === "disabled" ? "cold" : "not-matched";
            for (const [id, reason, state] of [
                ["Ben", "named", "Inspecting cargo"],
                ["Cara", "linked", "Counting crates"],
            ] as const) {
                const found = items(result, "pages").find((item) => item.id === id)!;
                expect(found.reason).toBe(reason);
                expect(found.line).toBe(`[m:${id}] ${id} | currentState: ${state}`);
                expect(found.slots?.included).toEqual(["currentState"]);
                expect(found.slots?.omitted?.identity).toBe(expectedOmission);
            }
        }
    });

    it("sends a slot's old section until the slot has an entry, then its lines as entries beside the new one", async () => {
        const requiredLine = async (ada: MemoryPage) =>
            (await prepareRetrieval(input({ events: [], pages: [ada] }))).required.items[0].line;
        const ada = page("Ada", {
            type: "character",
            contextMode: "always",
            sections: [
                section("currentState", "At the gate"),
                section("goals", "- Find the brass key\n- Oath: Guard the harbor"),
            ],
        });
        expect(await requiredLine(ada)).toContain("goals: - Find the brass key - Oath: Guard the harbor");

        const changes: PageChanges = new Map();
        let id = 0;
        changeEntry(
            changes,
            ada,
            { target: { slot: "goals", label: "Letter" }, text: "Deliver the sealed letter", kind: "create" },
            { eventId: "e2", sources: [], at: 2, newId: () => `id-${++id}` },
        );
        const written = changes.get("Ada")!.page;
        expect(written.entries?.map(({ slot, label, text }) => [slot, label, text])).toEqual([
            ["goals", "Find the brass key", "Find the brass key"],
            ["goals", "Oath", "Guard the harbor"],
            ["goals", "Letter", "Deliver the sealed letter"],
        ]);
        expect(written.sections.map(({ heading }) => heading)).toEqual(["currentState"]);
        const line = await requiredLine(written);
        expect(line).toContain("- Oath: Guard the harbor");
        expect(line).toContain("- Letter: Deliver the sealed letter");
    });

    it("leaves out a place's old current state once it is written anew, unless a person kept it", async () => {
        const line = async (...sections: MemorySection[]) => {
            const harbor = page("Harbor", { type: "location", contextMode: "always", sections });
            return (await prepareRetrieval(input({ events: [], pages: [harbor] }))).required.items[0].line;
        };
        const old = section("current state", "Closed by a storm");
        const written = section("currentState", "Open again");
        expect(await line(old)).toBe("[m:Harbor] Harbor | current state: Closed by a storm");
        expect(await line(old, written)).toBe("[m:Harbor] Harbor | currentState: Open again");
        expect(await line({ ...old, userCorrected: true }, written)).toBe(
            "[m:Harbor] Harbor | currentState: Open again | current state: Closed by a storm",
        );
    });

    it("shows a found character's old condition and the old list that matches best, each in its tier", async () => {
        const ada = page("Ada", {
            type: "character",
            sections: [
                section("currentState", "At the gate"),
                section("condition", "- HP: 40/100"),
                section("goals", "- Find the brass key"),
                section("inventory", "- A lantern"),
                section("knowledge", "- The vault opens at dawn"),
            ],
        });
        const shown = async (options: { embeddings: boolean; useDynamicSlot?: boolean }) => {
            const { useDynamicSlot, embeddings } = options;
            const h = harness((text) =>
                text.includes("lantern") ? [0, 1] : text.includes("vault") ? [0.8, 0.6] : [1, 0],
            );
            const pages = { events: [], settings: pageSettings(), stage: ["Ada"], pages: [ada], useDynamicSlot };
            return items(await retrieveLanes(h.host, input(pages), { embeddings }), "pages")[0];
        };
        const matched = await shown({ embeddings: true });
        expect(matched.line).toBe(
            "[m:Ada] Ada | currentState: At the gate | condition: - HP: 40/100 | goals: - Find the brass key",
        );
        expect(matched.slots).toMatchObject({
            included: ["currentState", "condition", "goals"],
            omitted: { inventory: "not-matched", openContinuity: "empty" },
        });
        expect((await shown({ embeddings: false })).slots).toMatchObject({
            included: ["currentState", "condition"],
            omitted: { goals: "cold", inventory: "cold" },
        });
        const split = await shown({ embeddings: true, useDynamicSlot: true });
        expect(split.fragments?.map(({ key, slots, parts }) => [key, slots, parts?.map(({ slot }) => slot)])).toEqual([
            ["midTerm", ["goals"], ["goals"]],
            ["dynamic", ["currentState", "condition"], ["currentState", "condition"]],
        ]);
    });

    it("sends an old character knowledge section like a note's custom knowledge heading", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("currentState", "At the gate"),
                            section("knowledge", "The vault opens at dawn"),
                        ],
                    }),
                    page("Harbor", { type: "note", sections: [section("knowledge", "The vault opens at dawn")] }),
                ],
            }),
        );
        expect(items(result, "pages").find(({ id }) => id === "Ada")).toMatchObject({
            id: "Ada",
            line: "[m:Ada] Ada | currentState: At the gate | knowledge: The vault opens at dawn",
            slots: { included: ["currentState"] },
        });
        expect(items(result, "pages").find(({ id }) => id === "Harbor")).toMatchObject({
            id: "Harbor",
            line: "[m:Harbor] Harbor | knowledge: The vault opens at dawn",
        });
    });

    it.each(["disabled", "failed", "unwarmed"] as const)(
        "marks an extra slot cold with %s embeddings without including it",
        async (mode) => {
            const h = harness();
            if (mode === "unwarmed") {
                shareRecordEmbeddingAllowance(h.host.embeddings, {});
                await retrieveLanes(
                    h.host,
                    input({ events: Array.from({ length: 100 }, (_, i) => event(`warm-${i}`)) }),
                );
            }
            if (mode === "failed") h.control.error = new Error("Embedding unavailable");
            const result = await retrieveLanes(
                h.host,
                input({
                    events: [],
                    settings: pageSettings(),
                    stage: ["Ada"],
                    pages: [
                        page("Ada", {
                            type: "character",
                            sections: [section("currentState", "Waiting at the gate")],
                            entries: [
                                {
                                    id: "e-inv",
                                    slot: "inventory",
                                    label: "Bronze key",
                                    text: "A bronze key",
                                    locked: false,
                                    updatedAt: 1,
                                    provenance: [],
                                    sources: [],
                                },
                            ],
                        }),
                    ],
                }),
                { embeddings: mode !== "disabled" },
            );
            expect(items(result, "pages")).toMatchObject([
                {
                    id: "Ada",
                    line: "[m:Ada] Ada | currentState: Waiting at the gate",
                    slots: { included: ["currentState"], omitted: { inventory: "cold" } },
                },
            ]);
        },
    );

    it("reports included, empty and filtered slots for always characters while leaving suppressed slots out", async () => {
        const { host } = harness();
        const result = await retrieveLanes(
            host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        contextMode: "always",
                        sections: [
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "- Rowan: distant\n- Rowan: wary"),
                            { ...section("knowledge", "A hidden code"), suppressed: true },
                        ],
                        entries: [
                            {
                                id: "e-inv",
                                slot: "inventory",
                                label: "Bronze key",
                                text: "A bronze key",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-cond",
                                slot: "condition",
                                label: "Status",
                                text: "   ",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Rowan"),
                ],
            }),
            { embeddings: false },
        );
        expect(items(result, "required")).toMatchObject([
            {
                id: "Ada",
                line: "[m:Ada] Ada | currentState: Waiting at the gate | inventory: - Bronze key: A bronze key",
            },
        ]);
        expect(items(result, "required")[0].slots).toEqual({
            included: ["currentState", "inventory"],
            omitted: {
                identity: "empty",
                condition: "empty",
                abilities: "empty",
                relationships: "filtered",
                goals: "empty",
                openContinuity: "empty",
            },
        });
    });

    it("keeps scene attendance and every required section stable while filtering character sections in related pages", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada", "Archive"],
                settings: pageSettings(),
                entries: [entry("query", "Where is Ben?", "user")],
                window: { start: 0, dropped: new Set() },
                pages: [
                    page("scene", { type: "scene", participants: ["Ada", "Archive"], sections: [] }),
                    page("Charter", {
                        type: "character",
                        contextMode: "always",
                        sections: [
                            section("identity", "The complete charter"),
                            section("currentState", "Still binding"),
                            { ...section("identity", "Suppressed charter"), suppressed: true },
                        ],
                    }),
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("identity", "On-stage biography"),
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "Trusts Ben"),
                            { ...section("currentState", "Suppressed state"), suppressed: true },
                        ],
                        entries: [
                            {
                                id: "e-hp",
                                slot: "condition",
                                label: "HP",
                                text: "65/100",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-goal",
                                slot: "goals",
                                label: "Hidden goal",
                                text: "Never offered goal",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Ben", {
                        type: "character",
                        sections: [
                            section("identity", "Off-stage unmatched biography"),
                            section("currentState", "Away at the docks"),
                        ],
                    }),
                    page("Archive", {
                        type: "note",
                        sections: [section("History", "Every old volume"), section("Access", "Open at dawn")],
                    }),
                ],
            }),
        );
        expect(items(result, "required").map(({ id }) => id)).toEqual(["scene", "Charter"]);
        expect(items(result, "required")[0].line).toBe("[m:scene] scene | present: Ada, Archive");
        const card = await spentCard(result, 10000);
        expect(card.stable).toContain("identity: The complete charter | currentState: Still binding");
        expect(card.stable).toContain("[m:scene]");
        expect(card.volatile).toContain(
            "[m:Ada] Ada | identity: On-stage biography | currentState: Waiting at the gate | relationships: Trusts Ben | condition: - HP: 65/100",
        );
        expect(card.volatile).toContain("[m:Ben] Ben | currentState: Away at the docks");
        expect(card.volatile).toContain("Access: Open at dawn | History: Every old volume");
        expect(card.volatile).not.toMatch(/\[m:scene\]|\[m:Charter\]/);
        expect(card.stable + card.volatile).not.toMatch(
            /Off-stage unmatched biography|Never offered goal|Suppressed state|Suppressed charter/,
        );
    });

    it("ranks participant, recent name or alias, one-hop and independent semantic page matches in that order", async () => {
        const h = harness((text) =>
            text === "Continue." || text.includes("semantic beacon")
                ? [1, 0]
                : text.includes("weak beacon")
                  ? [3, 4]
                  : [0, 1],
        );
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                settings: pageSettings(),
                entries: [
                    entry("old", "Expired"),
                    ...Array.from({ length: 8 }, (_, i) =>
                        entry(
                            `recent-${i}`,
                            i === 0
                                ? "BLUE BIRD visits the OldTower and Charter. {{// Ghost }} {{comment: Phantom}}"
                                : "Continue.",
                            "user",
                        ),
                    ),
                ],
                window: { start: 1, dropped: new Set([0]) },
                pages: [
                    page("Semantic", {
                        type: "note",
                        sections: [section("Clue", "semantic beacon", 999)],
                        links: ["SemanticChild"],
                    }),
                    page("OldTower", { type: "note", sections: [section("State", "weak beacon", 10)] }),
                    page("Bird", {
                        type: "note",
                        aliases: ["Blue Bird"],
                        sections: [section("State", "semantic beacon", 10)],
                    }),
                    page("Recent", {
                        type: "note",
                        aliases: ["blue bird"],
                        sections: [section("History", "old section", 1), section("State", "plain", 11)],
                    }),
                    page("Ada", { links: ["Bridge"] }),
                    page("Bridge", { links: ["SecondHop"] }),
                    page("SecondHop"),
                    page("SemanticChild"),
                    page("Expired"),
                    page("Ghost"),
                    page("Phantom"),
                    page("Charter", { contextMode: "always", links: ["Annex"] }),
                    page("Annex"),
                ],
            }),
        );
        expect(items(result, "pages").map(({ id, reason }) => [id, reason])).toEqual([
            ["Ada", "onStage"],
            ["Recent", "named"],
            ["Bird", "named"],
            ["OldTower", "named"],
            ["Annex", "linked"],
            ["Bridge", "linked"],
            ["Semantic", "similarity"],
        ]);
        expect(items(result, "required").map(({ id }) => id)).toEqual(["Charter"]);
        expect(h.calls.flat()).toContain("Semantic: Clue\nsemantic beacon");
        expect(result.excluded).toEqual(
            expect.arrayContaining(
                ["SecondHop", "SemanticChild", "Expired", "Ghost", "Phantom"].map((id) => ({
                    id,
                    kind: "page",
                    lane: "pages",
                    reason: "not-relevant",
                })),
            ),
        );
    });

    it("turns off the pages lane at target zero without embedding its sections or query", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                pages: [page("scene", { type: "scene", participants: ["Ada"] }), page("Ada")],
                settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } }),
            }),
        );
        expect(items(result, "pages")).toEqual([]);
        expect(h.calls).toEqual([]);
        expect(items(result, "required").map(({ id }) => id)).toEqual(["scene"]);
    });

    it("keeps participant, name and link page matches when the embedding provider fails", async () => {
        const h = harness();
        h.control.error = new Error("Embedding unavailable");
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                settings: pageSettings(),
                entries: [entry("query", "Visit Ben", "user")],
                window: { start: 0, dropped: new Set() },
                pages: [page("Ada", { links: ["Bridge"] }), page("Ben"), page("Bridge"), page("Unrelated")],
            }),
        );
        expect(result.similarity).toBe("failed");
        expect(items(result, "pages").map(({ id, reason }) => [id, reason])).toEqual([
            ["Ada", "onStage"],
            ["Ben", "named"],
            ["Bridge", "linked"],
        ]);
        const card = await spentCard(result, 10000);
        expect(card.volatile).toContain("[m:Bridge]");
        expect(card.volatile).not.toContain("[m:Unrelated]");
    });

    it("shows on-stage active unsuppressed facts with stance and private holders", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Offstage")],
                events: [event("stale", ["old"], { status: "stale", knowledge: [fact("Ada", "Stale claim")] })],
                facts: [
                    memoryFact("f-gate", "The gate opens", [{ pageId: "Ada", stance: "knows" }]),
                    memoryFact(
                        "f-key",
                        "The key is copper",
                        [
                            { pageId: "Ada", stance: "believes" },
                            { pageId: "Ben", stance: "knows" },
                        ],
                        { visibility: "secret" },
                    ),
                    memoryFact("f-rain", "Rain is coming", [{ pageId: "Ben", stance: "knows" }]),
                    memoryFact("f-offstage", "Unseen common fact", [{ pageId: "Offstage", stance: "knows" }]),
                    memoryFact("f-suppressed", "Suppressed claim", [{ pageId: "Ada", stance: "knows" }], {
                        suppressed: true,
                    }),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        expect(ada).toContain('knows: "The gate opens"');
        expect(ada.match(/The gate opens/g)).toHaveLength(1);
        expect(ada).toContain('believes: "The key is copper" (private to Ada, also known to Ben)');
        expect(ada).not.toContain("Rain is coming");
        const text = items(result, "pages")
            .map(({ line }) => line)
            .join("\n");
        expect(text).toContain('knows: "Rain is coming"');
        expect(text).not.toMatch(/Stale claim|Suppressed claim|Unseen common fact/);
    });

    it("denies unknown secret facts while omitting common or known facts from does not know", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Cara")],
                events: [],
                facts: [
                    memoryFact(
                        "f-door",
                        "Hidden door",
                        [
                            { pageId: "Ben", stance: "knows" },
                            { pageId: "Ada", stance: "knows" },
                        ],
                        { visibility: "secret" },
                    ),
                    memoryFact("f-route", "Shared route", [
                        { pageId: "Ben", stance: "knows" },
                        { pageId: "Cara", stance: "knows" },
                        { pageId: "Ada", stance: "knows" },
                    ]),
                    memoryFact("f-news", "Public news", [
                        { pageId: "Ben", stance: "knows" },
                        { pageId: "Cara", stance: "knows" },
                    ]),
                    memoryFact("f-secret", "Still secret", [{ pageId: "Ben", stance: "knows" }], {
                        visibility: "secret",
                    }),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        expect(ada).toContain('knows: "Hidden door" (private to Ada, also known to Ben)');
        expect(ada.split("does not know: ")[1]).toBe('"Still secret"');
        const ben = items(result, "pages").find(({ id }) => id === "Ben")!.line;
        expect(ben).toContain('"Hidden door" (private to Ben, also known to Ada)');
        expect(ben).not.toContain("does not know:");
    });

    it("denies no secret that another fact of the same text opens to the character", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const secret = (id: string, text: string, holders: string[]) =>
            memoryFact(
                id,
                text,
                holders.map((pageId) => ({ pageId, stance: "knows" })),
                { visibility: "secret" },
            );
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" })],
                events: [],
                facts: [
                    secret("f-crown", "The crown is fake", ["Ada"]),
                    secret("f-both", "the crown  is fake", ["Ada", "Ben"]),
                    secret("f-gate", "The gate is open", ["Ada"]),
                    memoryFact("f-common", "The gate is open", []),
                    secret("f-well", "The well is dry", ["Ada"]),
                ],
            }),
        );
        const ben = items(result, "pages").find(({ id }) => id === "Ben")!.line;
        expect(ben.split("does not know: ")[1]).toBe('"The well is dry"');
    });

    it("caps unknown secrets with on-stage holders ahead of newer off-stage holders", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Remote")],
                events: [],
                facts: [
                    memoryFact("f-stage", "Old stage secret", [{ pageId: "Ben", stance: "knows" }], {
                        visibility: "secret",
                        updatedAt: 1,
                    }),
                    ...Array.from({ length: RETRIEVAL_LIMITS.unawarePerCharacter + 2 }, (_, i) =>
                        memoryFact(`f-remote-${i}`, `Remote secret ${i}`, [{ pageId: "Remote", stance: "knows" }], {
                            visibility: "secret",
                            updatedAt: 10 + i,
                        }),
                    ),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        const denied = ada.split("does not know: ")[1].split("; ");
        expect(denied).toHaveLength(RETRIEVAL_LIMITS.unawarePerCharacter);
        expect(denied[0]).toBe('"Old stage secret"');
        expect(denied.slice(1)).toEqual(expect.arrayContaining(['"Remote secret 7"', '"Remote secret 6"']));
        expect(items(result, "pages").some(({ id }) => id === "Remote")).toBe(false);
    });

    it("hides never pages from items, attendance, private labels, sole-holder secrets and link traversal", async () => {
        const h = harness((text) => (text === "Veiled" ? [1, 0] : [0, 1]));
        for (const hideScene of [false, true]) {
            const result = await retrieveLanes(
                h.host,
                input({
                    stage: ["Ada", "Veiled"],
                    settings: pageSettings(),
                    entries: [entry("query", "Veiled", "user")],
                    window: { start: 0, dropped: new Set() },
                    pages: [
                        page("scene", {
                            type: "scene",
                            participants: ["Ada", "Veiled"],
                            contextMode: hideScene ? "never" : "auto",
                            sections: [],
                        }),
                        page("Ada", { type: "character", links: ["Veiled"] }),
                        page("Veiled", { contextMode: "never", links: ["BehindVeil"] }),
                        page("BehindVeil"),
                    ],
                    events: [],
                    facts: [
                        memoryFact(
                            "f-shared",
                            "Shared secret",
                            [
                                { pageId: "Ada", stance: "knows" },
                                { pageId: "Veiled", stance: "knows" },
                            ],
                            { visibility: "secret" },
                        ),
                        memoryFact("f-veiled", "Only hidden holder", [{ pageId: "Veiled", stance: "knows" }], {
                            visibility: "secret",
                        }),
                    ],
                }),
            );
            const card = await spentCard(result, 10000);
            const text = card.stable + card.volatile;
            expect(text).toContain('knows: "Shared secret" (private to Ada)');
            expect(text).not.toMatch(/Veiled|BehindVeil|Only hidden holder/);
            if (hideScene) expect(text).not.toContain("[m:scene]");
            else expect(text).toContain("present: Ada");
            expect(result.excluded).toContainEqual({ id: "Veiled", kind: "page", lane: "pages", reason: "never" });
            if (hideScene)
                expect(result.excluded).toContainEqual({
                    id: "scene",
                    kind: "page",
                    lane: "required",
                    reason: "never",
                });
            expect(h.calls.flat().join("\n")).not.toContain("Veiled: currentState");
        }
    });
});

it.each(["required", "pages"] as const)(
    "filters relationship lines by the send's cast in the %s lane",
    async (lane) => {
        const h = harness();
        const ada = page("Ada", {
            type: "character",
            contextMode: lane === "required" ? "always" : "auto",
            sections: [
                section(
                    "relationships",
                    [
                        "* CAPTAIN  VALE: trusted",
                        "- Cara: friendly",
                        "- Dara: wary",
                        "- Eve: loyal",
                        "- Rowan: distant",
                        "- Rowan and Cara: rivals",
                        "- Ada: self",
                        "- A stranger: owes a favor",
                    ].join("\n"),
                ),
            ],
        });
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings:
                    lane === "required"
                        ? settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } })
                        : pageSettings(),
                entries: [entry("query", "Cara is here", "user")],
                stage: ["Ada", "Ben"],
                pages: [
                    ada,
                    page("Ben", { aliases: ["Captain\tVale"] }),
                    page("Cara", { links: ["Dara"] }),
                    page("Dara"),
                    page("Eve", { contextMode: "always" }),
                    page("Rowan"),
                ],
            }),
        );
        const line = items(result, lane).find(({ id }) => id === "Ada")!.line;
        expect(line).toContain("* CAPTAIN VALE: trusted");
        expect(line).toContain("- Cara: friendly");
        expect(line).toContain("- Dara: wary");
        expect(line).toContain("- Eve: loyal");
        expect(line).toContain("- Rowan and Cara: rivals");
        expect(line).toContain("- A stranger: owes a favor");
        expect(line).not.toContain("- Rowan: distant");
        expect(line).not.toContain("- Ada: self");
        expect(ada.sections[0].body).toContain("- Rowan: distant");
    },
);

it("keeps unknown relationship names, matches names at word edges only, and never matches a never page", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada", "Veiled"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [
                        section(
                            "relationships",
                            [
                                "- A stranger: helpful",
                                "- Hidden name: trusted",
                                "- Rowan: distant",
                                "- Someone: even-tempered",
                                "- 카라는 적",
                            ].join("\n"),
                        ),
                    ],
                }),
                page("Veiled", { aliases: ["Hidden name"], contextMode: "never", links: ["Rowan"] }),
                page("Rowan"),
                page("Eve"),
                page("카라"),
            ],
        }),
    );
    const line = items(result, "pages").find(({ id }) => id === "Ada")!.line;
    expect(line).toContain("- A stranger: helpful");
    expect(line).toContain("- Hidden name: trusted");
    expect(line).toContain("- Someone: even-tempered");
    expect(line).not.toContain("- Rowan: distant");
    expect(line).not.toContain("- 카라는 적");
});

it("keeps a relationship line containing an ordinary word and filters actual off-cast names", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            entries: [entry("query", "The evening ended.", "user")],
            stage: ["Ada"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [
                        section(
                            "relationships",
                            [
                                "- Keeps to an evening routine",
                                "- (eVe) is a distant acquaintance",
                                "- リンには礼儀正しい",
                            ].join("\n"),
                        ),
                    ],
                }),
                page("Eve"),
                page("リン"),
            ],
        }),
    );
    const line = items(result, "pages").find(({ id }) => id === "Ada")?.line;
    expect(line).toContain("- Keeps to an evening routine");
    expect(line).not.toContain("- (eVe) is a distant acquaintance");
    expect(line).not.toContain("- リンには礼儀正しい");
});

it("sends a single relationship line whole even when it names an off-cast page", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada"],
            pages: [
                page("Ada", { type: "character", sections: [section("relationships", "- Rowan: distant")] }),
                page("Rowan"),
            ],
        }),
    );
    expect(items(result, "pages").find(({ id }) => id === "Ada")!.line).toContain("relationships: - Rowan: distant");
});

it("omits a character page when filtering leaves no relationship lines or other content", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [section("relationships", "- Rowan: distant\n* Rowan: wary")],
                }),
                page("Rowan"),
            ],
        }),
    );
    expect(items(result, "pages").some(({ id }) => id === "Ada")).toBe(false);
    expect(result.excluded).toContainEqual({ id: "Ada", kind: "page", lane: "pages", reason: "not-relevant" });
});
