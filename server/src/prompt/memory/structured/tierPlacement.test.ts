// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import type { MemoryTokenizer } from "../host.ts";
import { buildMemoryCard, preflightMemoryCard, stripCardItemTags } from "./card.ts";
import type { Lane, LaneCandidate, MemoryTier } from "./lanes.ts";
import type { PlacementSnapshot } from "./placementState.ts";
import { retrieveLanes } from "./retrieve.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { entry, event, harness, input, items, page, section, settings } from "./tests/retrieveHarness.ts";

const RULE_HEADER =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";
const TIMELINE_HEADING = "Recent events (oldest first; the last ones may already be in the messages below):";

const candidate = (
    lane: LaneCandidate["lane"],
    id: string,
    line: string,
    options: { order?: number; tier?: MemoryTier; reason?: string; score?: number; plain?: { line: string } } = {},
): LaneCandidate => ({
    lane,
    id,
    line,
    order: options.order ?? 0,
    kind:
        lane === "required" || lane === "pages"
            ? "page"
            : lane === "threads"
              ? "thread"
              : lane === "evidence"
                ? "evidence"
                : "event",
    reason: options.reason ?? "selected",
    score: options.score ?? 1,
    ...(options.tier !== undefined ? { tier: options.tier } : {}),
    ...(options.plain !== undefined ? { plain: options.plain } : {}),
});

async function spentCard(...args: Parameters<typeof buildMemoryCard>) {
    const card = await buildMemoryCard(...args);
    if (card.type !== "card") throw new Error("Expected a memory card, got requiredOverLimit");
    return card;
}

describe("structured memory tier placement", () => {
    const charTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };
    const chatOverheadTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length + 10 };
    const storyDate = { year: 2025, month: 4, day: 3 };

    describe("card rendering and tier ordering", () => {
        it("renders longTerm then midTerm in stable and dynamic/unset tiers plus trailing anchor in volatile when split placement is enabled", async () => {
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: 500,
                    items: [
                        candidate("required", "scene", "[m:scene] Gate | present: Ada", {
                            order: 0,
                            tier: "dynamic",
                            reason: "scene",
                        }),
                        candidate("required", "charter", "[m:charter] Charter | overview: Rules", {
                            order: 1,
                            tier: "longTerm",
                            reason: "always",
                        }),
                    ],
                },
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e3", "[m:flow:e3] Turn 3: Spark", {
                            order: 2,
                            tier: "dynamic",
                            reason: "recent",
                        }),
                        candidate("flow", "e2", "[m:flow:e2] Turn 2: Pact", {
                            order: 1,
                            tier: "midTerm",
                            reason: "recent",
                        }),
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", {
                            order: 0,
                            tier: "longTerm",
                            reason: "recent",
                        }),
                    ],
                    flow: {
                        timeline: true,
                        titles: 2,
                        full: [
                            candidate("flow", "e3", "[m:flow:e3] Turn 3: Spark: Lit the lantern.", {
                                order: 2,
                                tier: "dynamic",
                                reason: "timeline",
                            }),
                            candidate("flow", "e2", "[m:flow:e2] Turn 2: Pact: Sealed the deal.", {
                                order: 1,
                                tier: "midTerm",
                                reason: "timeline",
                            }),
                            candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival: Reached the gate.", {
                                order: 0,
                                tier: "longTerm",
                                reason: "timeline",
                            }),
                        ],
                    },
                },
                {
                    lane: "pages",
                    target: 500,
                    items: [
                        candidate("pages", "midPage", "[m:midPage] Guild | overview: Merchants", {
                            order: 0,
                            tier: "midTerm",
                        }),
                        candidate("pages", "dynPage", "[m:dynPage] Ada | currentState: Watching", {
                            order: 1,
                            tier: "dynamic",
                        }),
                    ],
                },
                {
                    lane: "threads",
                    target: 500,
                    items: [
                        // Unset tier defaults to dynamic (volatile).
                        candidate("threads", "unsetThread", "[m:unsetThread] Find the key (open)", { order: 0 }),
                    ],
                },
            ];

            const card = await spentCard(charTokenizer, {
                maximum: 5000,
                lanes,
                storyDate,
                currentTurn: 4,
                useDynamicSlot: true,
            });

            expect(card.hasPrefixItems).toBe(true);
            expect(card.hasLongTermItems).toBe(true);
            expect(card.hasMidTermItems).toBe(true);
            expect(card.stable).toBe(
                [
                    RULE_HEADER,
                    "Current facts:\n[m:charter] Charter | overview: Rules",
                    `${TIMELINE_HEADING}\n[m:flow:e1] Turn 1: Arrival: Reached the gate.`,
                ].join("\n\n"),
            );
            expect(card.midTerm).toBe(
                [
                    "Recent events:\n[m:flow:e2] Turn 2: Pact: Sealed the deal.",
                    "Ongoing details:\n[m:midPage] Guild | overview: Merchants",
                ].join("\n\n"),
            );
            expect(card.volatile).toBe(
                [
                    "Current facts:\n[m:scene] Gate | present: Ada",
                    "Recent events:\n[m:flow:e3] Turn 3: Spark: Lit the lantern.",
                    "Related pages:\n[m:dynPage] Ada | currentState: Watching",
                    "Open threads:\n[m:unsetThread] Find the key (open)",
                    "Current point: Turn 4; story date 2025-04-03.",
                ].join("\n\n"),
            );
        });

        it("keeps hasPrefixItems false when only dynamic or unset-tier items are admitted", async () => {
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: 500,
                    items: [
                        candidate("required", "scene", "[m:scene] Gate | present: Ada", {
                            tier: "dynamic",
                            reason: "scene",
                        }),
                    ],
                },
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", { tier: "dynamic", reason: "recent" }),
                    ],
                    flow: {
                        timeline: true,
                        titles: 2,
                        full: [
                            candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival: Reached the gate.", {
                                tier: "dynamic",
                                reason: "timeline",
                            }),
                        ],
                    },
                },
                {
                    lane: "threads",
                    target: 500,
                    items: [candidate("threads", "t1", "[m:t1] Guard the gate (open)")],
                },
            ];

            const card = await spentCard(charTokenizer, {
                maximum: 5000,
                lanes,
                currentTurn: 2,
                useDynamicSlot: true,
            });

            expect(card.hasPrefixItems).toBe(false);
            expect(card.stable).toBe("");
            // When no stable or midTerm block exists, RULE_HEADER leads volatile once and dynamic flow keeps the timeline heading.
            expect(card.volatile).toBe(
                [
                    RULE_HEADER,
                    "Current facts:\n[m:scene] Gate | present: Ada",
                    `${TIMELINE_HEADING}\n[m:flow:e1] Turn 1: Arrival: Reached the gate.`,
                    "Open threads:\n[m:t1] Guard the gate (open)",
                    "Current point: Turn 2.",
                ].join("\n\n"),
            );
        });

        it("places the timeline heading on midTerm flow when longTerm has no flow items, and uses the short heading on title-only flow", async () => {
            const midAndDynamicLanes: Lane<LaneCandidate>[] = [
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e2", "[m:flow:e2] Turn 2: Pact", { order: 1, tier: "dynamic" }),
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", { order: 0, tier: "midTerm" }),
                    ],
                    flow: {
                        timeline: true,
                        titles: 0,
                        full: [
                            candidate("flow", "e2", "[m:flow:e2] Turn 2: Pact: Sealed.", {
                                order: 1,
                                tier: "dynamic",
                                reason: "timeline",
                            }),
                            candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival: Reached.", {
                                order: 0,
                                tier: "midTerm",
                                reason: "timeline",
                            }),
                        ],
                    },
                },
            ];

            const timelineCard = await spentCard(charTokenizer, {
                maximum: 5000,
                lanes: midAndDynamicLanes,
                useDynamicSlot: true,
            });
            expect(timelineCard.hasPrefixItems).toBe(false);
            expect(timelineCard.hasLongTermItems).toBe(false);
            expect(timelineCard.hasMidTermItems).toBe(true);
            expect(timelineCard.stable).toBe("");
            expect(timelineCard.midTerm).toBe(
                `${RULE_HEADER}\n\n${TIMELINE_HEADING}\n[m:flow:e1] Turn 1: Arrival: Reached.`,
            );
            expect(timelineCard.volatile).toBe("Recent events:\n[m:flow:e2] Turn 2: Pact: Sealed.");

            const titleOnlyLanes: Lane<LaneCandidate>[] = [
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e2", "[m:flow:e2] Turn 2: Pact", {
                            order: 1,
                            tier: "dynamic",
                            reason: "recent",
                        }),
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", {
                            order: 0,
                            tier: "longTerm",
                            reason: "recent",
                        }),
                    ],
                    flow: { timeline: false, titles: 2, full: [] },
                },
            ];
            const titleOnlyCard = await spentCard(charTokenizer, {
                maximum: 5000,
                lanes: titleOnlyLanes,
                useDynamicSlot: true,
            });
            expect(titleOnlyCard.hasPrefixItems).toBe(true);
            expect(titleOnlyCard.stable).toBe(`${RULE_HEADER}\n\nRecent events:\n[m:flow:e1] Turn 1: Arrival`);
            expect(titleOnlyCard.volatile).toBe("Recent events:\n[m:flow:e2] Turn 2: Pact");
        });

        it("accounts for both flow headings in frameTokens when flow spans longTerm and dynamic and updates hasPrefixItems if trimming evicts the prefix item", async () => {
            const dynLine = "[m:flow:e2] Turn 2: Spark: Lit the lantern.";
            const settledLine = "[m:flow:e1] Turn 1: Arrival: Reached the gate.";
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e2", "[m:flow:e2] Turn 2: Spark", {
                            order: 1,
                            tier: "dynamic",
                            reason: "recent",
                        }),
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", {
                            order: 0,
                            tier: "longTerm",
                            reason: "recent",
                        }),
                    ],
                    flow: {
                        timeline: true,
                        titles: 0,
                        full: [
                            candidate("flow", "e2", dynLine, { order: 1, tier: "dynamic", reason: "timeline" }),
                            candidate("flow", "e1", settledLine, { order: 0, tier: "longTerm", reason: "timeline" }),
                        ],
                    },
                },
            ];

            const expectedStable = `${RULE_HEADER}\n\n${TIMELINE_HEADING}\n${settledLine}`;
            const expectedVolatile = `Recent events:\n${dynLine}`;
            const exactBoth =
                (await charTokenizer.tokenizeChat({ role: "system", content: stripCardItemTags(expectedStable) })) +
                (await charTokenizer.tokenizeChat({ role: "system", content: stripCardItemTags(expectedVolatile) }));

            // Exact budget for both rendered parts (including both flow headings) admits both items.
            const fitsBoth = await spentCard(charTokenizer, {
                maximum: exactBoth,
                lanes,
                useDynamicSlot: true,
            });
            expect(fitsBoth.items.map(({ id }) => id)).toEqual(["e2", "e1"]);
            expect(fitsBoth.hasPrefixItems).toBe(true);
            expect(fitsBoth.tokens).toBe(exactBoth);

            // One token tighter: spendLanes admits both, then the final recount trim loop evicts e1 (longTerm)
            // without overflowing maximum, leaving only dynamic e2 and resetting hasPrefixItems to false.
            const oneShort = await spentCard(charTokenizer, {
                maximum: exactBoth - 1,
                lanes,
                useDynamicSlot: true,
            });
            expect(oneShort.tokens).toBeLessThanOrEqual(exactBoth - 1);
            expect(oneShort.items.map(({ id }) => id)).toEqual(["e2"]);
            expect(oneShort.hasPrefixItems).toBe(false);
            expect(oneShort.stable).toBe("");
            expect(oneShort.volatile).toBe(`${RULE_HEADER}\n\n${TIMELINE_HEADING}\n${dynLine}`);
        });

        it("preserves legacy lane-based card layout and hasPrefixItems=false when useDynamicSlot is false", async () => {
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: 500,
                    items: [
                        candidate("required", "scene", "[m:scene] Gate | present: Ada", {
                            order: 0,
                            tier: "dynamic",
                            reason: "scene",
                        }),
                        candidate("required", "charter", "[m:charter] Charter | overview: Rules", {
                            order: 1,
                            tier: "longTerm",
                            reason: "always",
                        }),
                    ],
                },
                {
                    lane: "flow",
                    target: 500,
                    items: [
                        candidate("flow", "e2", "[m:flow:e2] Turn 2: Spark", { order: 1, tier: "dynamic" }),
                        candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival", { order: 0, tier: "longTerm" }),
                    ],
                    flow: {
                        timeline: true,
                        titles: 0,
                        full: [
                            candidate("flow", "e2", "[m:flow:e2] Turn 2: Spark: Lit.", {
                                order: 1,
                                tier: "dynamic",
                                reason: "timeline",
                            }),
                            candidate("flow", "e1", "[m:flow:e1] Turn 1: Arrival: Reached.", {
                                order: 0,
                                tier: "longTerm",
                                reason: "timeline",
                            }),
                        ],
                    },
                },
                {
                    lane: "pages",
                    target: 500,
                    items: [
                        candidate("pages", "ada", "[m:ada] Ada | currentState: Ready", {
                            order: 0,
                            tier: "longTerm",
                        }),
                    ],
                },
            ];

            const card = await spentCard(charTokenizer, {
                maximum: 5000,
                lanes,
                storyDate,
                currentTurn: 3,
                useDynamicSlot: false,
            });

            expect(card.hasPrefixItems).toBe(false);
            expect(card.stable).toBe(
                [
                    RULE_HEADER,
                    "Current facts:\n[m:scene] Gate | present: Ada\n[m:charter] Charter | overview: Rules",
                    `${TIMELINE_HEADING}\n[m:flow:e1] Turn 1: Arrival: Reached.\n[m:flow:e2] Turn 2: Spark: Lit.`,
                ].join("\n\n"),
            );
            expect(card.volatile).toBe(
                [
                    "Related pages:\n[m:ada] Ada | currentState: Ready",
                    "Current point: Turn 3; story date 2025-04-03.",
                ].join("\n\n"),
            );
        });
    });

    describe("preflight agreement with tiered cards", () => {
        it("agrees with buildMemoryCard on required refusal and optional embedding gate when required has both scene and always pages", async () => {
            const sceneItem = candidate("required", "scene", "[m:scene] Gate | present: Ada", {
                order: 0,
                tier: "dynamic",
                reason: "scene",
            });
            const alwaysItem = candidate("required", "charter", "[m:charter] Charter | overview: Binding oath", {
                order: 1,
                tier: "longTerm",
                reason: "always",
            });
            const lanes: Lane<LaneCandidate>[] = [
                { lane: "required", target: 500, items: [sceneItem, alwaysItem] },
                { lane: "flow", target: 200, items: [], flow: { timeline: true, titles: 5, full: [] } },
                { lane: "pages", target: 200, items: [] },
                { lane: "events", target: 200, items: [] },
            ];
            const options = { lanes, storyDate, currentTurn: 5, useDynamicSlot: true };

            const requiredOnly = await spentCard(chatOverheadTokenizer, {
                ...options,
                lanes: [lanes[0]],
                maximum: 5000,
            });
            expect(requiredOnly.hasPrefixItems).toBe(true);

            // One token below the exact two-part required cost refuses in both preflight and buildMemoryCard.
            const refusal = await buildMemoryCard(chatOverheadTokenizer, {
                ...options,
                maximum: requiredOnly.tokens - 1,
            });
            expect(refusal.type).toBe("requiredOverLimit");
            expect(
                await preflightMemoryCard(chatOverheadTokenizer, { ...options, maximum: requiredOnly.tokens - 1 }),
            ).toEqual(refusal);

            // Cheapest optional lane is `pages` ("Related pages:" appended to the existing volatile part).
            const pagesFrame =
                (await chatOverheadTokenizer.tokenizeChat({
                    role: "system",
                    content: stripCardItemTags(requiredOnly.stable),
                })) +
                (await chatOverheadTokenizer.tokenizeChat({
                    role: "system",
                    content: stripCardItemTags(`${requiredOnly.volatile}\n\nRelated pages:`),
                }));
            expect(await preflightMemoryCard(chatOverheadTokenizer, { ...options, maximum: pagesFrame })).toEqual({
                type: "ready",
                embeddings: false,
            });
            expect(await preflightMemoryCard(chatOverheadTokenizer, { ...options, maximum: pagesFrame + 1 })).toEqual({
                type: "ready",
                embeddings: true,
            });
        });

        it("accounts for the volatile system message when required has only a longTerm always page and no anchor", async () => {
            const alwaysItem = candidate("required", "charter", "[m:charter] Charter | overview: Rules", {
                order: 0,
                tier: "longTerm",
                reason: "always",
            });
            const lanes: Lane<LaneCandidate>[] = [
                { lane: "required", target: 500, items: [alwaysItem] },
                { lane: "pages", target: 200, items: [] },
            ];
            const stableText = `${RULE_HEADER}\n\nCurrent facts:\n${alwaysItem.line}`;
            const requiredTokens = await chatOverheadTokenizer.tokenizeChat({
                role: "system",
                content: stripCardItemTags(stableText),
            });
            const pagesFrameTokens =
                requiredTokens +
                (await chatOverheadTokenizer.tokenizeChat({ role: "system", content: "Related pages:" }));

            // Budget fits required alone, but cannot even pay for the dynamic `pages` message + heading.
            expect(
                await preflightMemoryCard(chatOverheadTokenizer, {
                    lanes,
                    maximum: pagesFrameTokens,
                    useDynamicSlot: true,
                }),
            ).toEqual({ type: "ready", embeddings: false });

            // With room for a 1-token page item beyond the dynamic frame, embeddings are enabled.
            expect(
                await preflightMemoryCard(chatOverheadTokenizer, {
                    lanes,
                    maximum: pagesFrameTokens + 1,
                    useDynamicSlot: true,
                }),
            ).toEqual({ type: "ready", embeddings: true });
        });
    });

    describe("retrieval tier assignment", () => {
        it("assigns scene to dynamic, non-scene always pages to longTerm, settled flow to longTerm, and all other lanes to dynamic", async () => {
            const { host } = harness();
            const scene = page("scene", {
                type: "scene",
                title: "Courtyard",
                participants: ["ada"],
                sections: [section("location", "North gate")],
            });
            const charter = page("charter", {
                title: "Charter",
                contextMode: "always",
                sections: [section("overview", "Binding law")],
            });
            const hiddenAlways = page("hidden", {
                title: "Hidden",
                contextMode: "never",
                sections: [section("overview", "Secret")],
            });
            const suppressedAlways = page("suppressed", {
                title: "Suppressed",
                contextMode: "always",
                sections: [{ ...section("overview", "Removed"), suppressed: true }],
            });
            const ada = page("ada", {
                type: "character",
                title: "Ada",
                sections: [section("currentState", "Standing watch")],
            });

            const entries = [
                entry("m1", "Reached the harbor", "user"),
                entry("m2", "Met the ferryman", "char"),
                entry("m3", "Crossed the bridge", "user"),
                entry("m4", "Entered the keep", "char"),
                entry("m5", "Found the iron key", "user"),
                entry("m6", "Spoke with Ada", "char"),
                entry("m7", "Remember what happened at the harbor?", "user"),
                entry("m8", "Let us recall it.", "char"),
            ];
            const events = [
                event("e1", ["m1", "m2"], {
                    title: "Harbor",
                    summary: "Reached the harbor.",
                    keyLines: [{ text: "Board now.", speaker: "Ferryman" }],
                    createdRevision: 1,
                }),
                event("e2", ["m3", "m4"], {
                    title: "Bridge",
                    summary: "Crossed the bridge.",
                    keyLines: [{ text: "Do not look down.", speaker: "Ada" }],
                    createdRevision: 2,
                }),
                event("e3", ["m5", "m6"], {
                    title: "Iron Key",
                    summary: "Found the iron key.",
                    keyLines: [{ text: "Keep it safe.", speaker: "Ada" }],
                    createdRevision: 3,
                }),
                // Inside raw window -> not eligible for full timeline; title stays dynamic.
                event("e4", ["m7", "m8"], {
                    title: "Recall",
                    summary: "Spoke in the window.",
                    createdRevision: 4,
                }),
                // Suppressed, retracted, and stale events must never enter flow in any tier.
                event("eSuppressed", ["m1"], { title: "Suppressed", suppressed: true }),
                event("eRetracted", ["m1"], { title: "Retracted", status: "retracted" }),
                event("eStale", ["m1"], { title: "Stale", status: "stale", staleReason: "changed" }),
            ];

            const result = await retrieveLanes(
                host,
                input({
                    pages: [scene, charter, hiddenAlways, suppressedAlways, ada],
                    stage: ["ada"],
                    events,
                    threads: [{ id: "t1", title: "Unlock the vault", who: ["ada"], state: "open" }],
                    entries,
                    window: { start: 6, dropped: new Set([0, 1, 2, 3, 4, 5]) },
                    settings: settings({
                        flowEvents: 5,
                        flowKeyLineEvents: 2,
                        laneTargets: { flow: 1000, pages: 1000, events: 1000, evidence: 1000, threads: 1000 },
                    }),
                }),
            );

            // Required: scene -> dynamic, always -> longTerm, suppressed/never absent.
            expect(items(result, "required").map(({ id, reason, tier }) => ({ id, reason, tier }))).toEqual([
                { id: "scene", reason: "scene", tier: "dynamic" },
                { id: "charter", reason: "always", tier: "longTerm" },
            ]);

            // Flow (flowKeyLineEvents = 2):
            // - e4 is in-window -> dynamic title only
            // - e3 (eligible rank 0) & e2 (eligible rank 1) -> dynamic (title and full with keyLines)
            // - e1 (eligible rank 2 >= 2) -> longTerm (settled title and full without keyLines)
            const flowLane = result.lanes.find((lane) => lane.lane === "flow")!;
            expect(flowLane.items.map(({ id, tier, reason }) => ({ id, tier, reason }))).toEqual([
                { id: "e4", tier: "dynamic", reason: "recent" },
                { id: "e3", tier: "dynamic", reason: "recent" },
                { id: "e2", tier: "dynamic", reason: "recent" },
                { id: "e1", tier: "longTerm", reason: "recent" },
            ]);
            expect(flowLane.flow!.full.map(({ id, tier, plain }) => ({ id, tier, hasPlain: !!plain }))).toEqual([
                { id: "e3", tier: "dynamic", hasPlain: true },
                { id: "e2", tier: "dynamic", hasPlain: true },
                { id: "e1", tier: "longTerm", hasPlain: false },
            ]);
            expect(flowLane.flow!.full.find(({ id }) => id === "e1")!.line).not.toContain("Board now.");

            // Dynamic retrieval lanes.
            expect(items(result, "pages").every(({ tier }) => tier === "dynamic")).toBe(true);
            expect(items(result, "events").every(({ tier }) => tier === "dynamic")).toBe(true);
            expect(items(result, "evidence").every(({ tier }) => tier === "dynamic")).toBe(true);
            expect(items(result, "threads").every(({ tier }) => tier === "dynamic")).toBe(true);
            expect(items(result, "pages").length).toBeGreaterThan(0);
            expect(items(result, "events").length).toBeGreaterThan(0);
            expect(items(result, "evidence").length).toBeGreaterThan(0);
            expect(items(result, "threads").length).toBeGreaterThan(0);
        });

        it("places settled older flow titles in longTerm even when timeline is disabled (target 0)", async () => {
            const { host } = harness();
            const entries = [
                entry("m1", "One", "user"),
                entry("m2", "Two", "char"),
                entry("m3", "Three", "user"),
                entry("m4", "Four", "char"),
                entry("m5", "Five", "user"),
                entry("m6", "Six", "char"),
            ];
            const events = [
                event("e1", ["m1", "m2"], { title: "Oldest" }),
                event("e2", ["m3", "m4"], { title: "Middle" }),
                event("e3", ["m5", "m6"], { title: "Windowed" }),
            ];

            const result = await retrieveLanes(
                host,
                input({
                    events,
                    entries,
                    window: { start: 4, dropped: new Set([0, 1, 2, 3]) },
                    settings: settings({
                        flowEvents: 5,
                        flowKeyLineEvents: 1,
                        laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                    }),
                }),
            );

            const flowLane = result.lanes.find((lane) => lane.lane === "flow")!;
            expect(flowLane.flow).toMatchObject({ timeline: false, titles: 5, full: [] });
            expect(flowLane.items.map(({ id, tier, reason }) => ({ id, tier, reason }))).toEqual([
                { id: "e3", tier: "dynamic", reason: "recent" },
                { id: "e2", tier: "dynamic", reason: "recent" },
                { id: "e1", tier: "longTerm", reason: "recent" },
            ]);
        });
    });

    describe("selectMemory second pass and multi-turn prefix stability", () => {
        function buildSelectionInput(
            messages: Message[],
            options: {
                maxContextTokens: number;
                memoryTokens?: number;
                structured?: Record<string, unknown>;
                useDynamicSlot?: boolean;
                tokenizer?: MemoryTokenizer;
            },
        ): MemorySelectionInput {
            const { host } = harness();
            const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
                role: role === "char" ? "assistant" : "user",
                content: data,
                memo: chatId,
            }));
            const tokenizer = options.tokenizer ?? charTokenizer;
            const currentTokens = chats.reduce((sum, chat) => sum + chat.content.length, 0);
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: options.memoryTokens ?? 2000,
                    structured: {
                        windowTurns: 1,
                        laneSplit: "manual",
                        flowEvents: 5,
                        flowKeyLineEvents: 1,
                        laneTargets: { flow: 600, pages: 0, events: 0, evidence: 600, threads: 0 },
                        ...options.structured,
                    },
                },
                "structured-tier-test",
            );
            return {
                host: { ...host, db: { ...host.db, maxResponse: 0 } },
                settings: preset.settings,
                tokenizer,
                chats,
                historyStart: 0,
                entries: readEntries(chats, messages),
                messages,
                currentTokens,
                maxContextTokens: options.maxContextTokens,
                continueMessageId: undefined,
                tooMuchToken: "too much",
                useDynamicSlot: options.useDynamicSlot ?? true,
            };
        }

        function verifiedEvent(id: string, messages: Message[], ids: string[], fields: Record<string, unknown> = {}) {
            const byId = new Map(messages.map((m, index) => [m.chatId!, { m, index }]));
            return event(id, ids, {
                sources: ids.map((messageId) => {
                    const found = byId.get(messageId)!;
                    return { messageId, index: found.index, hash: messageSourceHash(found.m) };
                }),
                ...fields,
            });
        }

        it("recomputes prefixMemory accurately after the second-pass evidence rebuild", async () => {
            // Uncovered messages m3/m4 get trimmed by context pressure, triggering the second pass.
            // Evidence lane then finds a lexical match in trimmed m3 ("lantern") and rebuilds the card.
            const messages: Message[] = [
                { chatId: "m1", role: "user", data: "First covered turn" },
                { chatId: "m2", role: "char", data: "First covered reply" },
                { chatId: "m3", role: "user", data: `Brass lantern.\n\n${"x".repeat(700)}` },
                { chatId: "m4", role: "char", data: `Brass lantern glows.\n\n${"y".repeat(700)}` },
                { chatId: "m5", role: "user", data: "Brass lantern" },
                { chatId: "m6", role: "char", data: "Brass lantern" },
            ];
            const settled = verifiedEvent("e1", messages, ["m1", "m2"], {
                title: "Arrival",
                summary: "Arrived at the gate.",
                createdRevision: 1,
            });
            const charter = page("charter", {
                title: "Charter",
                contextMode: "always",
                sections: [section("overview", "Permanent rule")],
            });

            // Pass 2 succeeds and preserves prefixMemory=true with both the always page and settled flow.
            const withPrefix = await selectMemory(
                buildSelectionInput(messages, {
                    maxContextTokens: 1200,
                    memoryTokens: 600,
                    structured: {
                        flowKeyLineEvents: 0,
                        laneTargets: { flow: 200, pages: 0, events: 0, evidence: 200, threads: 0 },
                    },
                }),
                { events: [settled], pages: [charter], threads: [], stage: [] },
            );
            expect(withPrefix.type).toBe("selected");
            if (withPrefix.type !== "selected") throw new Error("Expected selected");
            expect(withPrefix.gapTokens).toBeGreaterThan(0);
            expect(withPrefix.items.some(({ lane }) => lane === "evidence")).toBe(true);
            expect(withPrefix.prefixMemory).toBe(true);
            expect(withPrefix.chats[0].content).toContain("Charter | overview: Permanent rule");
            expect(withPrefix.chats[0].content).toContain("Turn 1: (Morning) Arrival: Arrived at the gate.");
            expect(withPrefix.volatile!.content).toContain("Original messages:");

            // Pass 1 (no evidence yet): `flow` target is 1 so settled flow waits for flow extension and enters
            // `longTerm` (`prefixMemory: true`). On Pass 2, evidence finds the trimmed lantern message and claims
            // its core target before flow extension, crowding out settled flow so `prefixMemory` flips to `false`.
            const tightMessages: Message[] = [
                { chatId: "m1", role: "user", data: "First covered turn" },
                { chatId: "m2", role: "char", data: "First covered reply" },
                {
                    chatId: "m3",
                    role: "user",
                    data: `Brass lantern ${"z".repeat(90)}.\n\n${"x".repeat(700)}`,
                },
                { chatId: "m4", role: "char", data: `Unrelated filler.\n\n${"y".repeat(700)}` },
                { chatId: "m5", role: "user", data: "Brass lantern" },
                { chatId: "m6", role: "char", data: "Brass lantern" },
            ];
            const settledTight = verifiedEvent("e1", tightMessages, ["m1", "m2"], {
                title: "Settled harbor arrival",
                summary: "Arrived at the gate and waited until nightfall.",
                createdRevision: 1,
            });
            const firstPassOnly = await selectMemory(
                buildSelectionInput(tightMessages, {
                    maxContextTokens: 1200,
                    memoryTokens: 380,
                    structured: {
                        flowKeyLineEvents: 0,
                        flowEvents: 0,
                        laneTargets: { flow: 1, pages: 0, events: 0, evidence: 0, threads: 0 },
                    },
                }),
                { events: [settledTight], pages: [], threads: [], stage: [] },
            );
            expect(firstPassOnly.type).toBe("selected");
            if (firstPassOnly.type !== "selected") throw new Error("Expected selected");
            expect(firstPassOnly.items.some(({ lane }) => lane === "flow")).toBe(true);
            expect(firstPassOnly.prefixMemory).toBe(true);

            const noPrefixOnPass2 = await selectMemory(
                buildSelectionInput(tightMessages, {
                    maxContextTokens: 1200,
                    memoryTokens: 380,
                    structured: {
                        flowKeyLineEvents: 0,
                        flowEvents: 0,
                        laneTargets: { flow: 1, pages: 0, events: 0, evidence: 250, threads: 0 },
                    },
                }),
                { events: [settledTight], pages: [], threads: [], stage: [] },
            );
            expect(noPrefixOnPass2.type).toBe("selected");
            if (noPrefixOnPass2.type !== "selected") throw new Error("Expected selected");
            expect(noPrefixOnPass2.gapTokens).toBeGreaterThan(0);
            expect(noPrefixOnPass2.items.some(({ lane }) => lane === "evidence")).toBe(true);
            expect(noPrefixOnPass2.items.some(({ lane }) => lane === "flow")).toBe(false);
            expect(noPrefixOnPass2.prefixMemory).toBe(false);
            expect(noPrefixOnPass2.chats.some((c) => c.memo === "supaMemory")).toBe(false);
            expect(noPrefixOnPass2.volatile?.content).toContain(RULE_HEADER);
        });

        it("keeps the stable prefix entry byte-identical across turns while scene, threads, currentTurn, and key-line flow mutate", async () => {
            const baseMessages: Message[] = [
                { chatId: "m1", role: "user", data: "Arrived at harbor" },
                { chatId: "m2", role: "char", data: "Boarded ferry" },
                { chatId: "m3", role: "user", data: "Crossed bridge" },
                { chatId: "m4", role: "char", data: "Entered gate" },
                { chatId: "m5", role: "user", data: "Spoke to guard" },
                { chatId: "m6", role: "char", data: "Guard nodded" },
                { chatId: "m7", role: "user", data: "What now?" },
            ];
            const charter = page("charter", {
                title: "Charter",
                contextMode: "always",
                sections: [section("overview", "Never break the oath.")],
            });
            const sceneTurn1 = page("scene", {
                type: "scene",
                title: "Gate",
                participants: [],
                sections: [section("location", "West archway")],
            });
            // With windowTurns=1, m5/m6/m7 are in the raw window, so both e1 and e2 are eligible:
            // e2 (eligible rank 0 < flowKeyLineEvents=1) is dynamic with keyLines, and e1 (rank 1) is settled longTerm.
            const eventsTurn1 = [
                verifiedEvent("e1", baseMessages, ["m1", "m2"], {
                    title: "Harbor",
                    summary: "Boarded the ferry.",
                    storyTime: { date: { year: 2025, month: 4, day: 1 } },
                    createdRevision: 1,
                }),
                verifiedEvent("e2", baseMessages, ["m3", "m4"], {
                    title: "Bridge",
                    summary: "Entered the gate.",
                    keyLines: [{ text: "Open the portcullis!", speaker: "Guard" }],
                    storyTime: { date: { year: 2025, month: 4, day: 2 } },
                    createdRevision: 2,
                }),
            ];

            const turn1 = await selectMemory(
                buildSelectionInput(baseMessages, {
                    maxContextTokens: 4000,
                    structured: {
                        windowTurns: 1,
                        flowKeyLineEvents: 1,
                        laneTargets: { flow: 600, pages: 0, events: 0, evidence: 0, threads: 400 },
                    },
                }),
                {
                    events: eventsTurn1,
                    pages: [sceneTurn1, charter],
                    threads: [{ id: "t1", title: "Speak to the captain", who: [], state: "open" }],
                    stage: [],
                },
            );
            expect(turn1.type).toBe("selected");
            if (turn1.type !== "selected") throw new Error("Expected selected");
            expect(turn1.prefixMemory).toBe(true);

            // Turn 2: scene mutates, thread mutates, new reply/user message advances currentTurn,
            // while settled e1 and always Charter remain unchanged (and e2 stays in the dynamic key-line slot).
            const turn2Messages: Message[] = [
                ...baseMessages,
                { chatId: "m8", role: "char", data: "We head inside." },
                { chatId: "m9", role: "user", data: "Lead the way." },
            ];
            const sceneTurn2 = page("scene", {
                type: "scene",
                title: "Courtyard",
                participants: [],
                sections: [section("location", "Inner keep")],
            });
            const turn2 = await selectMemory(
                buildSelectionInput(turn2Messages, {
                    maxContextTokens: 4000,
                    structured: {
                        windowTurns: 1,
                        flowKeyLineEvents: 1,
                        laneTargets: { flow: 600, pages: 0, events: 0, evidence: 0, threads: 400 },
                    },
                }),
                {
                    events: eventsTurn1,
                    pages: [sceneTurn2, charter],
                    threads: [{ id: "t1", title: "Inspect the armory", who: [], state: "open" }],
                    stage: [],
                },
            );
            expect(turn2.type).toBe("selected");
            if (turn2.type !== "selected") throw new Error("Expected selected");
            expect(turn2.prefixMemory).toBe(true);

            // Prefix entry (`chats[0]`) is byte-identical across turns while volatile carries all per-turn changes.
            expect(turn2.chats[0].content).toBe(turn1.chats[0].content);
            expect(turn1.chats[0].content).toContain("Charter | overview: Never break the oath.");
            expect(turn1.chats[0].content).toContain("Turn 1: (2025-04-01) Harbor: Boarded the ferry.");
            expect(turn1.chats[0].content).not.toContain("West archway");
            expect(turn1.chats[0].content).not.toContain("Open the portcullis!");
            expect(turn1.volatile!.content).not.toBe(turn2.volatile!.content);
            expect(turn1.volatile!.content).toContain("Current point: Turn 4; story date 2025-04-02.");
            expect(turn2.volatile!.content).toContain("Current point: Turn 5; story date 2025-04-02.");
        });

        it("sets prefixMemory to false and joins the card when useDynamicSlot is false", async () => {
            const messages: Message[] = [
                { chatId: "m1", role: "user", data: "Hello" },
                { chatId: "m2", role: "char", data: "Hi there" },
                { chatId: "m3", role: "user", data: "Next" },
            ];
            const charter = page("charter", {
                title: "Charter",
                contextMode: "always",
                sections: [section("overview", "Permanent rule")],
            });
            const result = await selectMemory(
                buildSelectionInput(messages, {
                    maxContextTokens: 4000,
                    useDynamicSlot: false,
                }),
                { events: [], pages: [charter], threads: [], stage: [] },
            );
            expect(result.type).toBe("selected");
            if (result.type !== "selected") throw new Error("Expected selected");
            expect(result.prefixMemory).toBe(false);
            expect(result.volatile).toBeNull();
            expect(result.chats[0].content).toContain("Charter | overview: Permanent rule");
            expect(result.chats[0].content).toContain("Current point: Turn 2.");
        });

        it("reuses long-term required pages when preceding scene or mid-term-only always pages appear or vanish, while still rebuilding on long-term reordering", async () => {
            const messages: Message[] = [
                { chatId: "m1", role: "user", data: "Hello" },
                { chatId: "m2", role: "char", data: "Hi there" },
                { chatId: "m3", role: "user", data: "Next" },
            ];
            const ben = page("ben", {
                type: "character",
                title: "Ben",
                contextMode: "always",
                sections: [section("identity", "Dockmaster")],
            });
            const cora = page("cora", {
                type: "character",
                title: "Cora",
                contextMode: "always",
                sections: [section("identity", "Harbor pilot")],
            });
            const emptyScene = page("scene", {
                type: "scene",
                title: "Harbor",
                participants: [],
                sections: [],
            });
            const activeScene = page("scene", {
                type: "scene",
                title: "Harbor",
                participants: ["ben"],
                sections: [section("location", "North pier")],
            });
            const emptyAda = page("ada", {
                type: "character",
                title: "Ada",
                contextMode: "always",
                sections: [],
                entries: [],
            });
            const midOnlyAda = page("ada", {
                type: "character",
                title: "Ada",
                contextMode: "always",
                sections: [],
                entries: [
                    {
                        id: "ada-inv",
                        slot: "inventory",
                        label: "Key",
                        text: "Brass key",
                        pinned: true,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                        locked: false,
                    },
                ],
            });

            const run = async (pages: ReturnType<typeof page>[], previous?: PlacementSnapshot) => {
                const res = await selectMemory(
                    {
                        ...buildSelectionInput(messages, { maxContextTokens: 4000 }),
                        ...(previous ? { placement: { previous, now: 1_000 } } : { placement: { now: 1_000 } }),
                    },
                    { events: [], pages, threads: [], stage: [] },
                );
                if (res.type !== "selected") throw new Error("Expected selected");
                return res;
            };

            const t0 = await run([emptyScene, emptyAda, ben, cora]);
            expect(t0.placement?.longTermRebuilt).toBe(true);
            expect(t0.placement?.rebuildReason).toBe("initial");

            // Preceding scene (`dynamic`) and Ada (`midTerm` only) both enter `required` ahead of Ben and Cora.
            const t1 = await run([activeScene, midOnlyAda, ben, cora], t0.placement);
            expect(t1.placement?.longTermRebuilt).toBe(false);
            expect(t1.placement?.rebuildReason).toBe("none");
            expect(t1.chats[0].content).toBe(t0.chats[0].content);
            expect(t1.midTerm?.content).toContain("Brass key");
            expect(t1.volatile?.content).toContain("North pier");

            // Both preceding non-long-term required items vanish again without invalidating Ben and Cora.
            const t2 = await run([emptyScene, emptyAda, ben, cora], t1.placement);
            expect(t2.placement?.longTermRebuilt).toBe(false);
            expect(t2.placement?.rebuildReason).toBe("none");
            expect(t2.chats[0].content).toBe(t0.chats[0].content);

            // Swapping the stored order of Ben and Cora (`longTerm` required pages) still invalidates and rebuilds.
            const t3 = await run([activeScene, midOnlyAda, cora, ben], t2.placement);
            expect(t3.placement?.longTermRebuilt).toBe(true);
            expect(t3.placement?.rebuildReason).toBe("longTerm_changed");
            expect(t3.chats[0].content.indexOf("Cora |")).toBeLessThan(t3.chats[0].content.indexOf("Ben |"));
        });
    });
});
