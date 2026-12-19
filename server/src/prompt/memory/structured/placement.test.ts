// @vitest-environment node
import { describe, expect, it, onTestFinished } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import { resolveModelInfo } from "../../../../../shared/llm/models.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import { ChatTokenCounter } from "../../../../../shared/prompt/chatTokens.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { createTokenizers } from "../../tokenizers/index.ts";
import type { MemoryTokenizer } from "../host.ts";
import { buildMemoryCard, stripCardItemTags } from "./card.ts";
import { itemKey, type Lane, type LaneCandidate, type LaneItem, type MemoryTier } from "./lanes.ts";
import { buildPlacedMemoryCard, stabilizeLaneOrders, type PlacedMemoryCard } from "./placement.ts";
import {
    createPlacementStore,
    DEFAULT_PLACEMENT_POLICY,
    lineHash,
    placementItemKey,
    resolvePlacementPolicy,
    type PlacementPolicy,
    type PlacementScopeKey,
    type PlacementSnapshot,
} from "./placementState.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { event, harness, page, section } from "./tests/retrieveHarness.ts";

const charTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

const candidate = (
    lane: LaneCandidate["lane"],
    id: string,
    line: string,
    options: {
        order?: number;
        tier?: MemoryTier;
        reason?: string;
        score?: number;
        plain?: { line: string };
        requires?: string;
    } = {},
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
    ...(options.requires !== undefined ? { requires: options.requires } : {}),
});

const laneItem = (
    lane: LaneItem["lane"],
    id: string,
    line: string,
    options: { order?: number; tier?: MemoryTier; reason?: string; score?: number; tokens?: number } = {},
): LaneItem => {
    const { plain: _plain, fragments: _fragments, ...rest } = candidate(lane, id, line, options);
    return {
        ...rest,
        tokens: options.tokens ?? line.length,
    };
};

async function placedCard(...args: Parameters<typeof buildPlacedMemoryCard>): Promise<PlacedMemoryCard> {
    const result = await buildPlacedMemoryCard(...args);
    if (result.type !== "card") {
        throw new Error(`Expected memory card, got requiredOverLimit (${result.tokens}/${result.limit})`);
    }
    return result;
}

function baseScope(overrides: Partial<PlacementScopeKey> = {}): PlacementScopeKey {
    return {
        chaId: "char-1",
        chatId: "chat-a",
        epoch: "epoch-1",
        settingsFingerprint: "fp-1",
        modelKey: "claude-sonnet-4-5",
        useDynamicSlot: true,
        ...overrides,
    };
}

function emptySnapshot(overrides: Partial<PlacementSnapshot> = {}): PlacementSnapshot {
    return {
        prefixItems: [],
        laneOrders: {},
        prefixTokens: 0,
        prefixFlowCount: 0,
        committedAt: 0,
        compactionCount: 0,
        rebuilt: false,
        ...overrides,
    };
}

function flowLaneOf(
    events: {
        id: string;
        order: number;
        tier: MemoryTier;
        fullLine: string;
        titleLine?: string;
        plainLine?: string;
    }[],
    options: { target?: number; titles?: number; timeline?: boolean } = {},
): Lane<LaneCandidate> {
    // Newest first, matching retrieveLanes.flowItems.
    const newestFirst = [...events].sort((a, b) => b.order - a.order);
    const timeline = options.timeline ?? true;
    return {
        lane: "flow",
        target: options.target ?? 2000,
        items: newestFirst.map((ev) =>
            candidate("flow", ev.id, ev.titleLine ?? `[m:flow:${ev.id}] Turn ${ev.order + 1}: Title ${ev.id}`, {
                order: ev.order,
                tier: ev.tier,
                reason: "recent",
                score: 0,
            }),
        ),
        flow: {
            timeline,
            titles: options.titles ?? 5,
            full: timeline
                ? newestFirst.map((ev) =>
                      candidate("flow", ev.id, ev.fullLine, {
                          order: ev.order,
                          tier: ev.tier,
                          reason: "timeline",
                          score: 0,
                          ...(ev.plainLine ? { plain: { line: ev.plainLine } } : {}),
                      }),
                  )
                : [],
        },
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

function buildSelectionInput(
    messages: Message[],
    options: {
        maxContextTokens?: number;
        memoryTokens?: number;
        structured?: Record<string, unknown>;
        tokenizer?: MemoryTokenizer;
        placement?: MemorySelectionInput["placement"];
        vectors?: Record<string, number[]>;
    } = {},
): MemorySelectionInput {
    const vectorFn = options.vectors ? (text: string) => options.vectors![text] ?? [0, 1, 0] : undefined;
    const { host } = harness(vectorFn);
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
            memoryBudgetTokens: options.memoryTokens ?? 4000,
            structured: {
                windowTurns: 1,
                laneSplit: "manual",
                flowEvents: 5,
                flowKeyLineEvents: 1,
                laneTargets: { flow: 1500, pages: 800, events: 800, evidence: 600, threads: 400 },
                useDynamicSlot: true,
                ...options.structured,
            },
        },
        "structured-placement-test",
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
        maxContextTokens: options.maxContextTokens ?? 50000,
        continueMessageId: undefined,
        tooMuchToken: "too much",
        ...(options.placement ? { placement: options.placement } : {}),
    };
}

describe("structured memory placement state store", () => {
    it("strictly isolates snapshots across every scope key dimension", () => {
        let now = 1000;
        const store = createPlacementStore({ now: () => ++now });
        const root = baseScope();
        const variants: [string, PlacementScopeKey][] = [
            ["root", root],
            ["chaId", baseScope({ chaId: "char-2" })],
            ["chatId", baseScope({ chatId: "chat-branch-b" })],
            ["epoch", baseScope({ epoch: "epoch-2" })],
            ["settingsFingerprint", baseScope({ settingsFingerprint: "fp-2" })],
            ["modelKey", baseScope({ modelKey: "gpt-4.1" })],
            ["useDynamicSlot", baseScope({ useDynamicSlot: false })],
        ];

        variants.forEach(([, scope], idx) => {
            store.commit(scope, emptySnapshot({ compactionCount: idx + 1 }));
        });

        expect(store.size()).toBe(variants.length);
        variants.forEach(([label, scope], idx) => {
            const snap = store.get(scope);
            expect(snap?.compactionCount, `variant ${label}`).toBe(idx + 1);
            expect(snap?.committedAt).toBeGreaterThan(1000);
        });
    });

    it("invalidates all scopes for one chat without touching other chats or branches", () => {
        const store = createPlacementStore({ now: () => 5000 });
        const s1 = baseScope({ modelKey: "claude-sonnet-4-5" });
        const s2 = baseScope({ modelKey: "gpt-4.1", settingsFingerprint: "fp-other", useDynamicSlot: false });
        const branch = baseScope({ chatId: "chat-branch-2" });
        const otherChar = baseScope({ chaId: "char-2" });

        store.commit(s1, emptySnapshot({ compactionCount: 1 }));
        store.commit(s2, emptySnapshot({ compactionCount: 2 }));
        store.commit(branch, emptySnapshot({ compactionCount: 3 }));
        store.commit(otherChar, emptySnapshot({ compactionCount: 4 }));
        expect(store.size()).toBe(4);

        store.invalidateChat("char-1", "chat-a");

        expect(store.size()).toBe(2);
        expect(store.get(s1)).toBeUndefined();
        expect(store.get(s2)).toBeUndefined();
        expect(store.get(branch)?.compactionCount).toBe(3);
        expect(store.get(otherChar)?.compactionCount).toBe(4);

        store.clear();
        expect(store.size()).toBe(0);
    });

    it("enforces maxEntries LRU eviction and refreshes recency on get and commit", () => {
        let tick = 100;
        const store = createPlacementStore({ maxEntries: 2, now: () => ++tick });
        const a = baseScope({ chatId: "a" });
        const b = baseScope({ chatId: "b" });
        const c = baseScope({ chatId: "c" });

        store.commit(a, emptySnapshot({ compactionCount: 1 }));
        store.commit(b, emptySnapshot({ compactionCount: 2 }));
        // Touch `a` via get so `b` becomes least recently used.
        expect(store.get(a)?.compactionCount).toBe(1);
        store.commit(c, emptySnapshot({ compactionCount: 3 }));

        expect(store.size()).toBe(2);
        expect(store.get(b)).toBeUndefined();
        expect(store.get(a)?.compactionCount).toBe(1);
        expect(store.get(c)?.compactionCount).toBe(3);

        // Touch `a` via re-commit with explicit positive committedAt, then insert `b` -> evicts `c`.
        store.commit(a, emptySnapshot({ compactionCount: 10, committedAt: 777 }));
        store.commit(b, emptySnapshot({ compactionCount: 20 }));
        expect(store.get(c)).toBeUndefined();
        expect(store.get(a)).toMatchObject({ compactionCount: 10, committedAt: 777 });
        expect(store.get(b)?.compactionCount).toBe(20);

        const zeroStore = createPlacementStore({ maxEntries: 0 });
        zeroStore.commit(a, emptySnapshot());
        expect(zeroStore.size()).toBe(0);
        expect(zeroStore.get(a)).toBeUndefined();
    });

    it("stores only SHA-256 hashes and metadata in PlacementSnapshot with zero raw prompt text", async () => {
        const secretPhrase = "TOP-SECRET-PASSPHRASE-99812";
        const charterLine = `[m:charter] Charter | overview: ${secretPhrase}`;
        const flowLine = `[m:flow:e1] Turn 1: Vault: Opened ${secretPhrase} vault.`;
        const pageLine = `[m:ada] Ada | currentState: Guarding ${secretPhrase}`;

        const card = await placedCard(charTokenizer, {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [
                {
                    lane: "required",
                    target: 500,
                    items: [
                        candidate("required", "charter", charterLine, { order: 0, tier: "longTerm", reason: "always" }),
                    ],
                },
                flowLaneOf([{ id: "e1", order: 0, tier: "longTerm", fullLine: flowLine }], { titles: 0 }),
                {
                    lane: "pages",
                    target: 500,
                    items: [candidate("pages", "ada", pageLine, { order: 0, tier: "dynamic" })],
                },
            ],
        });

        expect(card.placement).toBeDefined();
        const serialized = JSON.stringify(card.placement);
        expect(serialized).not.toContain(secretPhrase);
        expect(serialized).not.toContain("Charter");
        expect(serialized).not.toContain("Guarding");
        expect(card.placement!.prefixItems).toHaveLength(2);
        for (const item of card.placement!.prefixItems) {
            expect(item.rawHash).toMatch(/^[a-f0-9]{64}$/);
        }
        expect(card.placement!.prefixItems.find((i) => i.id === "charter")?.rawHash).toBe(lineHash(charterLine));
        expect(card.placement!.prefixItems.find((i) => i.id === "e1")?.rawHash).toBe(lineHash(flowLine));
    });

    it("clamps resolvePlacementPolicy overrides within safe bounds", () => {
        expect(resolvePlacementPolicy()).toBe(DEFAULT_PLACEMENT_POLICY);
        expect(
            resolvePlacementPolicy({
                lowWaterRatio: 0.01,
                prefixFlushItems: 0,
                prefixFlushTokens: -50,
                flowHighWaterCount: 5,
                flowLowWaterCount: 20,
                rawBufferMaxTokens: -10,
                rawBufferLowWaterTokens: 500,
                estimatedCacheTtlMs: -100,
            }),
        ).toEqual({
            enabled: true,
            lowWaterRatio: 0.1,
            prefixFlushItems: 1,
            prefixFlushTokens: 1,
            flowHighWaterCount: 5,
            flowLowWaterCount: 5,
            rawBufferMaxTokens: 0,
            rawBufferLowWaterTokens: 0,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 0,
        });
        expect(resolvePlacementPolicy({ rawBufferMaxTokens: 1000, rawBufferLowWaterTokens: 2000 })).toMatchObject({
            rawBufferMaxTokens: 1000,
            rawBufferLowWaterTokens: 1000,
        });
        expect(resolvePlacementPolicy({ lowWaterRatio: 2.5 }).lowWaterRatio).toBe(1);
    });
});

describe("output order stabilization", () => {
    it("preserves prior relative order for retained pages, threads, and evidence while appending new items at the end", () => {
        const previousLaneOrders = {
            pages: ["pages:p2", "pages:p1"],
            threads: ["threads:t3", "threads:t1"],
            evidence: ["evidence:m9", "evidence:m2"],
        };
        const current: LaneItem[] = [
            // Retrieval flipped p1 ahead of p2 and added p3 (order 0) and p4 (order 3).
            laneItem("pages", "p3", "[m:p3] Three", { order: 0 }),
            laneItem("pages", "p1", "[m:p1] One", { order: 1 }),
            laneItem("pages", "p2", "[m:p2] Two", { order: 2 }),
            laneItem("pages", "p4", "[m:p4] Four", { order: 3 }),
            // Threads flipped t1 ahead of t3 and added t2.
            laneItem("threads", "t1", "[m:t1] Thread 1", { order: 0 }),
            laneItem("threads", "t2", "[m:t2] Thread 2", { order: 1 }),
            laneItem("threads", "t3", "[m:t3] Thread 3", { order: 2 }),
            // Evidence flipped m2 ahead of m9 and added m5.
            laneItem("evidence", "m2", "[m:evidence:m2] Two", { order: 2 }),
            laneItem("evidence", "m5", "[m:evidence:m5] Five", { order: 5 }),
            laneItem("evidence", "m9", "[m:evidence:m9] Nine", { order: 9 }),
            // Chronological and required lanes must NOT be reordered by previousLaneOrders.
            laneItem("flow", "e2", "[m:flow:e2] Turn 2", { order: 1 }),
            laneItem("flow", "e1", "[m:flow:e1] Turn 1", { order: 0 }),
            laneItem("events", "e8", "[m:events:e8] Turn 8", { order: 7 }),
            laneItem("events", "e4", "[m:events:e4] Turn 4", { order: 3 }),
            laneItem("required", "scene", "[m:scene] Scene", { order: 0, reason: "scene" }),
            laneItem("required", "charter", "[m:charter] Charter", { order: 1, reason: "always" }),
        ];

        const stabilized = stabilizeLaneOrders(current, previousLaneOrders);
        const byLane = (lane: LaneItem["lane"]) =>
            stabilized
                .filter((i) => i.lane === lane)
                .toSorted((a, b) => a.order - b.order)
                .map((i) => i.id);

        expect(byLane("pages")).toEqual(["p2", "p1", "p3", "p4"]);
        expect(byLane("threads")).toEqual(["t3", "t1", "t2"]);
        expect(byLane("evidence")).toEqual(["m9", "m2", "m5"]);
        expect(byLane("flow")).toEqual(["e1", "e2"]);
        expect(byLane("events")).toEqual(["e4", "e8"]);
        expect(byLane("required")).toEqual(["scene", "charter"]);
    });

    it("keeps rendered output order stable across turns in both split and non-split modes while keeping events chronological", async () => {
        for (const useDynamicSlot of [true, false]) {
            const turn1 = await placedCard(charTokenizer, {
                maximum: 5000,
                useDynamicSlot,
                lanes: [
                    {
                        lane: "required",
                        target: 500,
                        items: [
                            candidate("required", "scene", "[m:scene] Hall | present: Ada", {
                                order: 0,
                                tier: "dynamic",
                                reason: "scene",
                            }),
                            candidate("required", "law", "[m:law] Law | overview: Obey", {
                                order: 1,
                                tier: "longTerm",
                                reason: "always",
                            }),
                        ],
                    },
                    {
                        lane: "pages",
                        target: 500,
                        items: [
                            candidate("pages", "ada", "[m:ada] Ada | currentState: Watching", {
                                order: 0,
                                tier: "dynamic",
                                score: 1,
                            }),
                            candidate("pages", "bram", "[m:bram] Bram | currentState: Waiting", {
                                order: 1,
                                tier: "dynamic",
                                score: 0.8,
                            }),
                        ],
                    },
                    {
                        lane: "events",
                        target: 500,
                        items: [
                            candidate("events", "e5", "[m:events:e5] Turn 5: Later", {
                                order: 4,
                                tier: "dynamic",
                                score: 0.95,
                            }),
                            candidate("events", "e2", "[m:events:e2] Turn 2: Earlier", {
                                order: 1,
                                tier: "dynamic",
                                score: 0.7,
                            }),
                        ],
                    },
                    {
                        lane: "threads",
                        target: 500,
                        items: [
                            candidate("threads", "t1", "[m:t1] First thread (open)", { order: 0, tier: "dynamic" }),
                            candidate("threads", "t2", "[m:t2] Second thread (open)", { order: 1, tier: "dynamic" }),
                        ],
                    },
                ],
            });

            // Turn 2 flips retrieval ranks for pages, threads, and events, and adds a new page + thread.
            const turn2 = await placedCard(
                charTokenizer,
                {
                    maximum: 5000,
                    useDynamicSlot,
                    lanes: [
                        {
                            lane: "required",
                            target: 500,
                            items: [
                                candidate("required", "scene", "[m:scene] Hall | present: Ada", {
                                    order: 0,
                                    tier: "dynamic",
                                    reason: "scene",
                                }),
                                candidate("required", "law", "[m:law] Law | overview: Obey", {
                                    order: 1,
                                    tier: "longTerm",
                                    reason: "always",
                                }),
                            ],
                        },
                        {
                            lane: "pages",
                            target: 500,
                            items: [
                                candidate("pages", "bram", "[m:bram] Bram | currentState: Waiting", {
                                    order: 0,
                                    tier: "dynamic",
                                    score: 1,
                                }),
                                candidate("pages", "cora", "[m:cora] Cora | currentState: Arrived", {
                                    order: 1,
                                    tier: "dynamic",
                                    score: 0.9,
                                }),
                                candidate("pages", "ada", "[m:ada] Ada | currentState: Watching", {
                                    order: 2,
                                    tier: "dynamic",
                                    score: 0.8,
                                }),
                            ],
                        },
                        {
                            lane: "events",
                            target: 500,
                            items: [
                                candidate("events", "e2", "[m:events:e2] Turn 2: Earlier", {
                                    order: 1,
                                    tier: "dynamic",
                                    score: 0.99,
                                }),
                                candidate("events", "e5", "[m:events:e5] Turn 5: Later", {
                                    order: 4,
                                    tier: "dynamic",
                                    score: 0.6,
                                }),
                            ],
                        },
                        {
                            lane: "threads",
                            target: 500,
                            items: [
                                candidate("threads", "t2", "[m:t2] Second thread (open)", {
                                    order: 0,
                                    tier: "dynamic",
                                }),
                                candidate("threads", "t3", "[m:t3] Third thread (open)", { order: 1, tier: "dynamic" }),
                                candidate("threads", "t1", "[m:t1] First thread (open)", { order: 2, tier: "dynamic" }),
                            ],
                        },
                    ],
                },
                { previous: turn1.placement },
            );

            // Retained pages keep Ada before Bram, with Cora appended at the end.
            expect(turn2.volatile).toContain(
                "Related pages:\n[m:ada] Ada | currentState: Watching\n[m:bram] Bram | currentState: Waiting\n[m:cora] Cora | currentState: Arrived",
            );
            // Retained threads keep t1 before t2, with t3 appended at the end.
            expect(turn2.volatile).toContain(
                "Open threads:\n[m:t1] First thread (open)\n[m:t2] Second thread (open)\n[m:t3] Third thread (open)",
            );
            // Events remain chronological (e2 before e5).
            expect(turn2.volatile).toContain(
                "Earlier events:\n[m:events:e2] Turn 2: Earlier\n[m:events:e5] Turn 5: Later",
            );

            if (!useDynamicSlot) {
                expect(turn2.placement?.prefixItems).toEqual([]);
                expect(turn2.placement?.rebuilt).toBe(false);
                expect(turn2.stable).toContain(
                    "Current facts:\n[m:scene] Hall | present: Ada\n[m:law] Law | overview: Obey",
                );
            } else {
                expect(turn2.placement?.rebuilt).toBe(false);
                expect(turn2.stable).toBe(turn1.stable);
            }
        }
    });
});

describe("per-item prefix re-verification and zero stale leaks", () => {
    it("immediately invalidates and never resurrects suppressed, retracted, deleted, stale, or never records", async () => {
        const messages: Message[] = [
            { chatId: "m1", role: "user", data: "Met the ferryman at dusk." },
            { chatId: "m2", role: "char", data: "We boarded the iron skiff." },
            { chatId: "m3", role: "user", data: "Crossed the black river." },
            { chatId: "m4", role: "char", data: "Arrived at the watchtower." },
            { chatId: "m5", role: "user", data: "What lies ahead?" },
            { chatId: "m6", role: "char", data: "The north gate stands open." },
        ];
        const e1 = verifiedEvent("e1", messages, ["m1", "m2"], {
            title: "Ferry",
            summary: "Boarded the iron skiff.",
            createdRevision: 1,
        });
        const e2 = verifiedEvent("e2", messages, ["m3", "m4"], {
            title: "River",
            summary: "Crossed the black river.",
            createdRevision: 2,
        });
        const charter = page("charter", {
            title: "Charter",
            contextMode: "always",
            sections: [section("overview", "Never break the iron oath.")],
        });

        const turn1 = await selectMemory(buildSelectionInput(messages, { structured: { flowKeyLineEvents: 1 } }), {
            events: [e1, e2],
            pages: [charter],
            threads: [],
            stage: [],
        });
        expect(turn1.type).toBe("selected");
        if (turn1.type !== "selected") throw new Error("Expected selected");
        expect(turn1.placement?.prefixItems.map((i) => i.id)).toEqual(["charter", "e1"]);
        expect(turn1.chats[0].content).toContain("Boarded the iron skiff.");
        expect(turn1.chats[0].content).toContain("Never break the iron oath.");

        const mutations: {
            label: string;
            messages: Message[];
            events: (typeof e1)[];
            pages: (typeof charter)[];
            mustNotContain: string;
        }[] = [
            {
                label: "suppressed event",
                messages,
                events: [{ ...e1, suppressed: true }, e2],
                pages: [charter],
                mustNotContain: "Boarded the iron skiff.",
            },
            {
                label: "retracted event",
                messages,
                events: [{ ...e1, status: "retracted" }, e2],
                pages: [charter],
                mustNotContain: "Boarded the iron skiff.",
            },
            {
                label: "deleted event",
                messages,
                events: [e2],
                pages: [charter],
                mustNotContain: "Boarded the iron skiff.",
            },
            {
                label: "stale event after edited source message",
                messages: messages.map((m) => (m.chatId === "m1" ? { ...m, data: "Edited dusk message." } : m)),
                events: [e1, e2],
                pages: [charter],
                mustNotContain: "Boarded the iron skiff.",
            },
            {
                label: "required page switched to never",
                messages,
                events: [e1, e2],
                pages: [{ ...charter, contextMode: "never" }],
                mustNotContain: "Never break the iron oath.",
            },
            {
                label: "required page section suppressed",
                messages,
                events: [e1, e2],
                pages: [{ ...charter, sections: [{ ...charter.sections[0], suppressed: true }] }],
                mustNotContain: "Never break the iron oath.",
            },
        ];

        for (const scenario of mutations) {
            const next = await selectMemory(
                buildSelectionInput(scenario.messages, {
                    structured: { flowKeyLineEvents: 1 },
                    placement: { previous: turn1.placement },
                }),
                { events: scenario.events, pages: scenario.pages, threads: [], stage: [] },
            );
            expect(next.type, scenario.label).toBe("selected");
            if (next.type !== "selected") throw new Error("Expected selected");
            expect(next.placement?.rebuilt, scenario.label).toBe(true);
            expect(next.placement?.compactionCount, scenario.label).toBe(1);
            const allText = `${next.chats.map((c) => c.content).join("\n")}\n${next.volatile?.content ?? ""}`;
            expect(allText, scenario.label).not.toContain(scenario.mustNotContain);
        }
    });

    it("invalidates immediately on mutated content (rawHash mismatch) with no duplicate stale + new values", async () => {
        const turn1 = await placedCard(charTokenizer, {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [
                {
                    lane: "required",
                    target: 500,
                    items: [
                        candidate("required", "charter", "[m:charter] Charter | overview: Old oath v1", {
                            order: 0,
                            tier: "longTerm",
                            reason: "always",
                        }),
                    ],
                },
                flowLaneOf([
                    {
                        id: "e1",
                        order: 0,
                        tier: "longTerm",
                        fullLine: "[m:flow:e1] Turn 1: Arrival: Original summary.",
                    },
                ]),
            ],
        });

        // Mutate the always page body.
        const editedPage = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    {
                        lane: "required",
                        target: 500,
                        items: [
                            candidate("required", "charter", "[m:charter] Charter | overview: Updated oath v2", {
                                order: 0,
                                tier: "longTerm",
                                reason: "always",
                            }),
                        ],
                    },
                    flowLaneOf([
                        {
                            id: "e1",
                            order: 0,
                            tier: "longTerm",
                            fullLine: "[m:flow:e1] Turn 1: Arrival: Original summary.",
                        },
                    ]),
                ],
            },
            { previous: turn1.placement },
        );
        expect(editedPage.placement?.rebuilt).toBe(true);
        expect(editedPage.stable).toContain("Updated oath v2");
        expect(editedPage.stable).not.toContain("Old oath v1");
        expect(editedPage.volatile).not.toContain("Old oath v1");

        // Mutate the recorded event summary.
        const editedEvent = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    {
                        lane: "required",
                        target: 500,
                        items: [
                            candidate("required", "charter", "[m:charter] Charter | overview: Updated oath v2", {
                                order: 0,
                                tier: "longTerm",
                                reason: "always",
                            }),
                        ],
                    },
                    flowLaneOf([
                        {
                            id: "e1",
                            order: 0,
                            tier: "longTerm",
                            fullLine: "[m:flow:e1] Turn 1: Arrival: Re-recorded summary.",
                        },
                    ]),
                ],
            },
            { previous: editedPage.placement },
        );
        expect(editedEvent.placement?.rebuilt).toBe(true);
        expect(editedEvent.stable).toContain("Re-recorded summary.");
        expect(editedEvent.stable).not.toContain("Original summary.");
        expect(editedEvent.volatile).not.toContain("Original summary.");
    });

    it("invalidates immediately when a new always page is added or required always pages are reordered", async () => {
        const p1 = candidate("required", "p1", "[m:p1] Charter | overview: Law one", {
            order: 0,
            tier: "longTerm",
            reason: "always",
        });
        const p2 = candidate("required", "p2", "[m:p2] Codex | overview: Law two", {
            order: 1,
            tier: "longTerm",
            reason: "always",
        });

        const turn1 = await placedCard(charTokenizer, {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [{ lane: "required", target: 500, items: [p1] }],
        });
        expect(turn1.stable).toContain("Law one");

        // Adding a new required `always` page must immediately invalidate and appear in `stable`.
        const turn2 = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [{ lane: "required", target: 500, items: [p1, p2] }],
            },
            { previous: turn1.placement },
        );
        expect(turn2.placement?.rebuilt).toBe(true);
        expect(turn2.stable).toContain(
            "Current facts:\n[m:p1] Charter | overview: Law one\n[m:p2] Codex | overview: Law two",
        );

        // Reordering stored `always` pages must invalidate and match the new stored order.
        const turn3 = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    {
                        lane: "required",
                        target: 500,
                        items: [
                            { ...p2, order: 0 },
                            { ...p1, order: 1 },
                        ],
                    },
                ],
            },
            { previous: turn2.placement },
        );
        expect(turn3.placement?.rebuilt).toBe(true);
        expect(turn3.stable).toContain(
            "Current facts:\n[m:p2] Codex | overview: Law two\n[m:p1] Charter | overview: Law one",
        );
    });

    it("re-verifies an unchanged plain flow form cleanly without spurious invalidation", async () => {
        const plainLine = "[m:flow:e1] Turn 1: Pact: Sealed the pact.";
        const fullWithKeyLine = `${plainLine} "Swear it now." (Ada) ${"x".repeat(120)}`;
        // Target only fits the plain form; low-water extension also blocks restoring the long key line.
        const lanes: Lane<LaneCandidate>[] = [
            flowLaneOf([{ id: "e1", order: 0, tier: "longTerm", fullLine: fullWithKeyLine, plainLine }], {
                target: plainLine.length + 5,
                titles: 0,
            }),
        ];

        // Budget leaves room for plain form, not the 120-char key line.
        const turn1 = await placedCard(
            charTokenizer,
            { maximum: 300, useDynamicSlot: true, lanes },
            { policy: { lowWaterRatio: 0.85 } },
        );
        expect(turn1.stable).toContain(plainLine);
        expect(turn1.stable).not.toContain("Swear it now.");
        expect(turn1.placement?.prefixItems[0]?.rawHash).toBe(lineHash(plainLine));

        // Turn 2 with a new dynamic item keeps the pinned plain form byte-identical with rebuilt=false.
        const turn2 = await placedCard(
            charTokenizer,
            {
                maximum: 500,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: fullWithKeyLine, plainLine },
                            {
                                id: "e2",
                                order: 1,
                                tier: "dynamic",
                                fullLine: "[m:flow:e2] Turn 2: Dawn: Sun rose.",
                            },
                        ],
                        { target: plainLine.length + 5, titles: 0 },
                    ),
                ],
            },
            { previous: turn1.placement, policy: { lowWaterRatio: 0.85 } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.stable).toBe(turn1.stable);
        expect(turn2.volatile).toContain("Turn 2: Dawn: Sun rose.");
    });

    it("bypasses prefix placement cleanly when placementPolicy.enabled is false", async () => {
        const cardInput = {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [
                flowLaneOf([
                    { id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: Arrival: At the gate." },
                ]),
            ],
        };
        const direct = await buildMemoryCard(charTokenizer, cardInput);
        const disabled = await buildPlacedMemoryCard(charTokenizer, cardInput, { policy: { enabled: false } });
        expect(disabled).toEqual(direct);
        expect("placement" in disabled).toBe(false);
    });

    it("never sacrifices required or fails tiny-context sends, and compacts when pinned prefix would starve dynamic core lanes", async () => {
        const charter = candidate("required", "charter", "[m:charter] Charter | overview: Permanent law", {
            order: 0,
            tier: "longTerm",
            reason: "always",
        });
        const baselineRequired = await buildMemoryCard(charTokenizer, {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [{ lane: "required", target: 500, items: [charter] }],
        });
        if (baselineRequired.type !== "card") throw new Error("Expected card");

        // Exact zero-headroom budget (only fits required alone): must succeed and match buildMemoryCard.
        const zeroHeadroomInput = {
            maximum: baselineRequired.tokens,
            useDynamicSlot: true,
            lanes: [
                { lane: "required" as const, target: 500, items: [charter] },
                flowLaneOf([
                    { id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: Long event summary." },
                ]),
                {
                    lane: "pages" as const,
                    target: 300,
                    items: [
                        candidate("pages", "ada", "[m:ada] Ada | currentState: Ready", { order: 0, tier: "dynamic" }),
                    ],
                },
            ],
        };
        const zeroCard = await placedCard(charTokenizer, zeroHeadroomInput);
        expect(zeroCard.items.map((i) => i.id)).toEqual(["charter"]);
        expect(zeroCard.stable).toBe(baselineRequired.stable);

        // One token below required alone must refuse identically to buildMemoryCard.
        const refusal = await buildPlacedMemoryCard(charTokenizer, {
            ...zeroHeadroomInput,
            maximum: baselineRequired.tokens - 1,
        });
        expect(refusal).toEqual(
            await buildMemoryCard(charTokenizer, {
                ...zeroHeadroomInput,
                maximum: baselineRequired.tokens - 1,
            }),
        );
        expect(refusal.type).toBe("requiredOverLimit");

        // Dynamic core starvation check: Turn 1 pins two large flow items when pages/events are empty.
        const bigFlow1 = `[m:flow:e1] Turn 1: First: ${"a".repeat(120)}`;
        const bigFlow2 = `[m:flow:e2] Turn 2: Second: ${"b".repeat(120)}`;
        const turn1 = await placedCard(charTokenizer, {
            maximum: 700,
            useDynamicSlot: true,
            lanes: [
                { lane: "required", target: 500, items: [charter] },
                flowLaneOf(
                    [
                        { id: "e1", order: 0, tier: "longTerm", fullLine: bigFlow1 },
                        { id: "e2", order: 1, tier: "longTerm", fullLine: bigFlow2 },
                    ],
                    { target: 400, titles: 0 },
                ),
                { lane: "pages", target: 200, items: [] },
                { lane: "events", target: 200, items: [] },
            ],
        });
        expect(turn1.placement?.prefixFlowCount).toBe(2);

        // Turn 2: both pages and events now have core candidates needing ~275 tokens; pinned prefix (~530 tokens)
        // cannot leave enough headroom under maximum=700 -> must fall back to compaction instead of starving pages/events.
        const turn2 = await placedCard(
            charTokenizer,
            {
                maximum: 700,
                useDynamicSlot: true,
                lanes: [
                    { lane: "required", target: 500, items: [charter] },
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: bigFlow1 },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: bigFlow2 },
                        ],
                        { target: 180, titles: 0 },
                    ),
                    {
                        lane: "pages",
                        target: 200,
                        items: [
                            candidate("pages", "ada", `[m:ada] Ada | currentState: ${"c".repeat(110)}`, {
                                order: 0,
                                tier: "dynamic",
                            }),
                        ],
                    },
                    {
                        lane: "events",
                        target: 200,
                        items: [
                            candidate("events", "e9", `[m:events:e9] Turn 9: Climax: ${"d".repeat(100)}`, {
                                order: 8,
                                tier: "dynamic",
                            }),
                        ],
                    },
                ],
            },
            { previous: turn1.placement },
        );
        expect(turn2.placement?.rebuilt).toBe(true);
        expect(turn2.items.some((i) => i.id === "charter")).toBe(true);
        expect(turn2.items.some((i) => i.lane === "pages" && i.id === "ada")).toBe(true);
        expect(turn2.items.some((i) => i.lane === "events" && i.id === "e9")).toBe(true);

        // When pages/events targets are 0, their candidates do not demand core headroom and fast reuse holds.
        const turn2ZeroTargets = await placedCard(
            charTokenizer,
            {
                maximum: 700,
                useDynamicSlot: true,
                lanes: [
                    { lane: "required", target: 500, items: [charter] },
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: bigFlow1 },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: bigFlow2 },
                        ],
                        { target: 400, titles: 0 },
                    ),
                    {
                        lane: "pages",
                        target: 0,
                        items: [
                            candidate("pages", "ada", `[m:ada] Ada | currentState: ${"c".repeat(200)}`, {
                                order: 0,
                                tier: "dynamic",
                            }),
                        ],
                    },
                    {
                        lane: "events",
                        target: 0,
                        items: [
                            candidate("events", "e9", `[m:events:e9] Turn 9: Climax: ${"d".repeat(200)}`, {
                                order: 8,
                                tier: "dynamic",
                            }),
                        ],
                    },
                ],
            },
            { previous: turn1.placement },
        );
        expect(turn2ZeroTargets.placement?.rebuilt).toBe(false);
        expect(turn2ZeroTargets.stable).toBe(turn1.stable);
    });
});

describe("staging, batch flush, flow count watermarks, and low-water headroom", () => {
    it("holds stable byte-identical while staging newly settled flow items and avoids flow/events duplicates", async () => {
        const makeLanes = (settledCount: number): Lane<LaneCandidate>[] => {
            const evs = Array.from({ length: settledCount + 1 }, (_, i) => ({
                id: `e${i + 1}`,
                order: i,
                tier: (i < settledCount ? "longTerm" : "dynamic") as MemoryTier,
                fullLine: `[m:flow:e${i + 1}] Turn ${i + 1}: Event ${i + 1}: Summary ${i + 1}.`,
            }));
            return [
                flowLaneOf(evs, { target: 2000, titles: 0 }),
                {
                    lane: "events",
                    target: 1000,
                    items: [
                        // Duplicate of pinned e1 AND duplicate of staged e2 must BOTH be deduplicated out of events.
                        candidate("events", "e1", "[m:events:e1] Turn 1: Event 1: Summary 1.", {
                            order: 0,
                            tier: "dynamic",
                            score: 0.95,
                        }),
                        candidate("events", "e2", "[m:events:e2] Turn 2: Event 2: Summary 2.", {
                            order: 1,
                            tier: "dynamic",
                            score: 0.9,
                        }),
                        candidate("events", "e0", "[m:events:e0] Turn 0: Ancient: Old event.", {
                            order: -1,
                            tier: "dynamic",
                            score: 0.85,
                        }),
                    ],
                },
            ];
        };

        const policy: Partial<PlacementPolicy> = { prefixFlushItems: 3, prefixFlushTokens: 5000 };

        // Turn 1: e1 is longTerm (committed to stable), e2 is dynamic.
        const t1 = await placedCard(
            charTokenizer,
            { maximum: 5000, useDynamicSlot: true, lanes: makeLanes(1) },
            { policy },
        );
        expect(t1.placement?.rebuilt).toBe(true);
        expect(t1.placement?.compactionCount).toBe(0);
        expect(t1.stable).toContain("[m:flow:e1]");

        // Turn 2: e2 settles (stagedCount=1 < 3) -> fast reuse! stable byte-identical, e2 staged in volatile.
        const t2 = await placedCard(
            charTokenizer,
            { maximum: 5000, useDynamicSlot: true, lanes: makeLanes(2) },
            { previous: t1.placement, policy },
        );
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.placement?.compactionCount).toBe(0);
        expect(t2.stable).toBe(t1.stable);
        expect(t2.volatile).toContain("[m:flow:e2]");
        expect(t2.volatile).toContain("[m:flow:e3]");
        // Neither pinned e1 nor staged e2 may appear again in events lane; e0 still appears.
        expect(t2.items.filter((i) => i.lane === "events").map((i) => i.id)).toEqual(["e0"]);

        // Turn 3: e3 settles (stagedCount=2 < 3) -> still fast reuse, stable byte-identical.
        const t3 = await placedCard(
            charTokenizer,
            { maximum: 5000, useDynamicSlot: true, lanes: makeLanes(3) },
            { previous: t2.placement, policy },
        );
        expect(t3.placement?.rebuilt).toBe(false);
        expect(t3.placement?.compactionCount).toBe(0);
        expect(t3.stable).toBe(t1.stable);
        expect(t3.volatile).toContain("[m:flow:e2]");
        expect(t3.volatile).toContain("[m:flow:e3]");

        // Turn 4: e4 settles (stagedCount=3 === prefixFlushItems) -> single batch flush absorbs e2, e3, e4 into stable.
        const t4 = await placedCard(
            charTokenizer,
            { maximum: 5000, useDynamicSlot: true, lanes: makeLanes(4) },
            { previous: t3.placement, policy },
        );
        expect(t4.placement?.rebuilt).toBe(true);
        expect(t4.placement?.compactionCount).toBe(1);
        expect(t4.stable).toContain("[m:flow:e1]");
        expect(t4.stable).toContain("[m:flow:e2]");
        expect(t4.stable).toContain("[m:flow:e3]");
        expect(t4.stable).toContain("[m:flow:e4]");
        expect(t4.volatile).not.toContain("[m:flow:e4]");
        expect(t4.volatile).toContain("[m:flow:e5]");
    });

    it("triggers a single batch flush when staged tokens reach prefixFlushTokens", async () => {
        const policy: Partial<PlacementPolicy> = { prefixFlushItems: 20, prefixFlushTokens: 300 };
        const t1 = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf([{ id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: Start." }], {
                        titles: 0,
                    }),
                ],
            },
            { policy },
        );

        // One medium staged item (180 chars < 300): stays on fast reuse.
        const medium = `[m:flow:e2] Turn 2: ${"m".repeat(160)}`;
        const t2 = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: Start." },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: medium },
                        ],
                        { titles: 0 },
                    ),
                ],
            },
            { previous: t1.placement, policy },
        );
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.placement?.compactionCount).toBe(0);
        expect(t2.stable).toBe(t1.stable);

        // Second medium staged item pushes stagedTokens >= 300 -> triggers batch flush.
        const medium2 = `[m:flow:e3] Turn 3: ${"n".repeat(160)}`;
        const t3 = await placedCard(
            charTokenizer,
            {
                maximum: 5000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: Start." },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: medium },
                            { id: "e3", order: 2, tier: "longTerm", fullLine: medium2 },
                        ],
                        { titles: 0 },
                    ),
                ],
            },
            { previous: t2.placement, policy },
        );
        expect(t3.placement?.rebuilt).toBe(true);
        expect(t3.placement?.compactionCount).toBe(1);
        expect(t3.stable).toContain("[m:flow:e2]");
        expect(t3.stable).toContain("[m:flow:e3]");
    });

    it("batch-evicts oldest optional flow items from high-water to low-water in one sweep instead of 1-by-1 sliding", async () => {
        const makeFlow = (count: number) =>
            flowLaneOf(
                Array.from({ length: count }, (_, i) => ({
                    id: `e${i + 1}`,
                    order: i,
                    tier: "longTerm" as MemoryTier,
                    fullLine: `[m:flow:e${i + 1}] Turn ${i + 1}: Step ${i + 1}.`,
                })),
                { target: 20000, titles: 0 },
            );

        // Small policy override: high=10, low=6, flushItems=10 (so only count watermark triggers compaction).
        const policy: Partial<PlacementPolicy> = {
            flowHighWaterCount: 10,
            flowLowWaterCount: 6,
            prefixFlushItems: 10,
            prefixFlushTokens: 50000,
        };

        // Start with 9 items -> commits all 9 into stable.
        let snap: PlacementSnapshot | undefined;
        const t9 = await placedCard(
            charTokenizer,
            { maximum: 50000, useDynamicSlot: true, lanes: [makeFlow(9)] },
            { policy },
        );
        expect(t9.placement?.prefixFlowCount).toBe(9);
        snap = t9.placement;

        // Turn 10 (totalFlowCount = 10 <= 10): still fast reuse, stable byte-identical.
        const t10 = await placedCard(
            charTokenizer,
            { maximum: 50000, useDynamicSlot: true, lanes: [makeFlow(10)] },
            { previous: snap, policy },
        );
        expect(t10.placement?.rebuilt).toBe(false);
        expect(t10.stable).toBe(t9.stable);
        snap = t10.placement;

        // Turn 11 (totalFlowCount = 11 > 10): ONE batch sweep drops e1..e5 and commits e6..e11 (6 items).
        const t11 = await placedCard(
            charTokenizer,
            { maximum: 50000, useDynamicSlot: true, lanes: [makeFlow(11)] },
            { previous: snap, policy },
        );
        expect(t11.placement?.rebuilt).toBe(true);
        expect(t11.placement?.compactionCount).toBe(1);
        expect(t11.placement?.prefixFlowCount).toBe(6);
        expect(t11.placement?.prefixItems.map((i) => i.id)).toEqual(["e11", "e10", "e9", "e8", "e7", "e6"]);
        snap = t11.placement;

        // Turns 12..15 (totalFlowCount 7..10 <= 10): ZERO rebuilds, stable stays byte-identical!
        for (const n of [12, 13, 14, 15]) {
            const tn = await placedCard(
                charTokenizer,
                { maximum: 50000, useDynamicSlot: true, lanes: [makeFlow(n)] },
                { previous: snap, policy },
            );
            expect(tn.placement?.rebuilt, `turn ${n}`).toBe(false);
            expect(tn.placement?.compactionCount, `turn ${n}`).toBe(1);
            expect(tn.stable, `turn ${n}`).toBe(t11.stable);
            snap = tn.placement;
        }

        // Default 200 -> 160 sweep check: 200 candidates on initial compact immediately sweep down to 160.
        const big = await placedCard(charTokenizer, {
            maximum: 500000,
            useDynamicSlot: true,
            lanes: [makeFlow(200)],
        });
        expect(big.placement?.prefixFlowCount).toBe(160);
        expect(big.placement?.prefixItems.some((i) => i.id === "e41")).toBe(true);
        expect(big.placement?.prefixItems.some((i) => i.id === "e40")).toBe(false);
    });

    it("enforces low-water headroom during compaction and protects evidence-dependent flow items from overflow trimming", async () => {
        // 1. Extension and lending cap at lowWaterRatio (0.7) so compaction leaves headroom below maximum.
        const evs = Array.from({ length: 10 }, (_, i) => ({
            id: `e${i + 1}`,
            order: i,
            tier: "longTerm" as MemoryTier,
            fullLine: `[m:flow:e${i + 1}] Turn ${i + 1}: ${"z".repeat(70)}`,
        }));
        const maximum = 1000;
        const compacted = await placedCard(
            charTokenizer,
            {
                maximum,
                useDynamicSlot: true,
                lanes: [
                    // Small flow target so extension would normally fill 100% of maximum without lowWaterRatio.
                    flowLaneOf(evs, { target: 200, titles: 0 }),
                    {
                        lane: "pages",
                        target: 100,
                        items: [
                            candidate("pages", "p1", `[m:p1] One | info: ${"p".repeat(60)}`, {
                                order: 0,
                                tier: "dynamic",
                                score: 0.9,
                            }),
                            candidate("pages", "p2", `[m:p2] Two | info: ${"q".repeat(120)}`, {
                                order: 1,
                                tier: "dynamic",
                                score: 0.8,
                            }),
                        ],
                    },
                ],
            },
            { policy: { lowWaterRatio: 0.7 } },
        );
        // Must leave significant headroom below maximum (well under 1000).
        expect(compacted.tokens).toBeLessThan(820);

        // 2. trimOverflowPrefixFlow: when core rounds push total past lowWaterMax, oldest prefix flow items
        // are trimmed, EXCEPT one required by an admitted evidence item (no dangling evidence dependency),
        // and spend/excluded stay consistent.
        const depFlow = `[m:flow:e1] Turn 1: Crucial: ${"a".repeat(80)}`;
        const freeFlow = `[m:flow:e2] Turn 2: Dispensable: ${"b".repeat(80)}`;
        const newestFlow = `[m:flow:e3] Turn 3: Latest: ${"c".repeat(80)}`;
        const evidenceItem = candidate("evidence", "m1", `[m:evidence:m1] user: "Crucial quote"`, {
            order: 0,
            tier: "dynamic",
            score: 0.85,
            requires: itemKey({ lane: "events", id: "e1" }),
        });

        const trimmed = await placedCard(
            charTokenizer,
            {
                maximum: 650,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: depFlow },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: freeFlow },
                            { id: "e3", order: 2, tier: "longTerm", fullLine: newestFlow },
                        ],
                        { target: 400, titles: 0 },
                    ),
                    { lane: "evidence", target: 200, items: [evidenceItem] },
                ],
            },
            { policy: { lowWaterRatio: 0.65 } },
        );

        // Evidence m1 was admitted because e1 satisfied its `requires` -> e1 MUST NOT be trimmed while m1 remains.
        expect(trimmed.items.some((i) => i.lane === "evidence" && i.id === "m1")).toBe(true);
        expect(trimmed.items.some((i) => i.lane === "flow" && i.id === "e1")).toBe(true);
        // Free older prefix flow item e2 is trimmed to hit low-water and recorded in excluded with updated spend.
        expect(trimmed.items.some((i) => i.lane === "flow" && i.id === "e2")).toBe(false);
        expect(trimmed.excluded.some((e) => e.lane === "flow" && e.id === "e2" && e.reason === "budget")).toBe(true);
        const flowSpend = trimmed.spend.find((row) => row.lane === "flow")!.spent;
        const expectedFlowSpent = trimmed.items.filter((i) => i.lane === "flow").reduce((sum, i) => sum + i.tokens, 0);
        expect(flowSpend).toBe(expectedFlowSpent);
    });

    it("keeps events compacted out of flow retrievable via the events search lane when queried", async () => {
        const messages: Message[] = [];
        const events = [];
        for (let i = 1; i <= 12; i++) {
            const uId = `u${i}`;
            const aId = `a${i}`;
            messages.push(
                { chatId: uId, role: "user", data: i === 1 ? "Found the emerald compass." : `Turn ${i} user step.` },
                { chatId: aId, role: "char", data: i === 1 ? "We hid the emerald compass." : `Turn ${i} char reply.` },
            );
            events.push(
                verifiedEvent(`e${i}`, messages, [uId, aId], {
                    title: i === 1 ? "Emerald Compass" : `Step ${i}`,
                    summary: i === 1 ? "Hid the emerald compass beneath the oak." : `Completed step ${i}.`,
                    createdRevision: i,
                }),
            );
        }
        // Final turn inside raw window asks about the earliest compacted event ("remember").
        messages.push(
            { chatId: "u13", role: "user", data: "Remember what happened to the emerald compass?" },
            { chatId: "a13", role: "char", data: "Let me recall." },
        );

        const vectors: Record<string, number[]> = {
            "Remember what happened to the emerald compass?": [1, 0, 0],
            "Let me recall.": [0.9, 0.1, 0],
            "Hid the emerald compass beneath the oak.": [0.98, 0.02, 0],
        };
        for (let i = 2; i <= 12; i++) {
            vectors[`Completed step ${i}.`] = [0, 1, 0];
        }

        const selected = await selectMemory(
            buildSelectionInput(messages, {
                vectors,
                structured: {
                    windowTurns: 1,
                    flowKeyLineEvents: 1,
                    flowEvents: 0,
                    laneTargets: { flow: 2500, pages: 0, events: 800, evidence: 0, threads: 0 },
                },
                placement: {
                    policy: { flowHighWaterCount: 8, flowLowWaterCount: 4 },
                },
            }),
            { events, pages: [], threads: [], stage: [] },
        );

        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") throw new Error("Expected selected");
        // e1 was compacted out of flow (only newest 4 kept in flow: e12..e9).
        expect(selected.items.some((i) => i.lane === "flow" && i.id === "e1")).toBe(false);
        expect(selected.items.filter((i) => i.lane === "flow" && i.reason === "timeline").map((i) => i.id)).toEqual([
            "e12",
            "e11",
            "e10",
            "e9",
        ]);
        // Yet e1 is STILL retrieved via the `events` search lane!
        expect(selected.items.some((i) => i.lane === "events" && i.id === "e1")).toBe(true);
        expect(selected.volatile?.content).toContain("Hid the emerald compass beneath the oak.");
    });

    it("preserves placement integrity across second-pass evidence rebuild without duplicating items", async () => {
        const messages: Message[] = [
            { chatId: "m1", role: "user", data: "First covered turn." },
            { chatId: "m2", role: "char", data: "First covered reply." },
            { chatId: "m3", role: "user", data: `Amber compass clue.\n\n${"x".repeat(700)}` },
            { chatId: "m4", role: "char", data: `Amber compass shines.\n\n${"y".repeat(700)}` },
            { chatId: "m5", role: "user", data: "Amber compass" },
            { chatId: "m6", role: "char", data: "Amber compass" },
        ];
        const e1 = verifiedEvent("e1", messages, ["m1", "m2"], {
            title: "Arrival",
            summary: "Arrived at the stone pier.",
            createdRevision: 1,
        });
        const charter = page("charter", {
            title: "Charter",
            contextMode: "always",
            sections: [section("overview", "Keep the lighthouse lit.")],
        });

        // First selection (no previous): trims m3/m4, runs second pass to add evidence for m3, builds placement cleanly.
        const first = await selectMemory(
            buildSelectionInput(messages, {
                maxContextTokens: 1400,
                memoryTokens: 800,
                structured: {
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 300, pages: 0, events: 0, evidence: 300, threads: 0 },
                },
            }),
            { events: [e1], pages: [charter], threads: [], stage: [] },
        );
        expect(first.type).toBe("selected");
        if (first.type !== "selected") throw new Error("Expected selected");
        expect(first.gapTokens).toBeGreaterThan(0);
        expect(first.items.some((i) => i.lane === "evidence")).toBe(true);
        expect(first.placement?.prefixItems.map((i) => i.id)).toEqual(["charter", "e1"]);
        expect(first.placement?.laneOrders.evidence?.length).toBeGreaterThan(0);

        // Second selection with `previous: first.placement` also triggers Pass 2 and must reuse stable without duplicates.
        const second = await selectMemory(
            buildSelectionInput(messages, {
                maxContextTokens: 1400,
                memoryTokens: 800,
                structured: {
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 300, pages: 0, events: 0, evidence: 300, threads: 0 },
                },
                placement: { previous: first.placement },
            }),
            { events: [e1], pages: [charter], threads: [], stage: [] },
        );
        expect(second.type).toBe("selected");
        if (second.type !== "selected") throw new Error("Expected selected");
        expect(second.placement?.rebuilt).toBe(false);
        expect(second.chats[0].content).toBe(first.chats[0].content);
        expect(second.items.some((i) => i.lane === "evidence")).toBe(true);
        const itemKeys = second.items.map((i) => placementItemKey(i.lane, i.id, i.reason));
        expect(new Set(itemKeys).size).toBe(itemKeys.length);
    });
});

describe("fast-reuse edge cases and regression guards", () => {
    it("falls through to batch compaction instead of silently dropping a newly settled staged flow item during fast-path recount trimming", async () => {
        const e1Line = "[m:flow:e1] Turn 1: Oldest settled event summary.";
        const e2Line = "[m:flow:e2] Turn 2: Newest settled event summary.";

        const turn1 = await placedCard(charTokenizer, {
            maximum: 5000,
            useDynamicSlot: true,
            lanes: [flowLaneOf([{ id: "e1", order: 0, tier: "longTerm", fullLine: e1Line }], { titles: 0 })],
        });
        expect(turn1.placement?.prefixItems.map((i) => i.id)).toEqual(["e1"]);

        // Fast-path frame cost is `stable.length + "Recent events:".length` (no newline when heading is empty).
        // Rendering `"Recent events:\n" + e2Line` adds 1 character (`\n`), so `maximum = fastFrameCost + e2Line.length`
        // passes spendLanes but exceeds `maximum` by 1 token in the recount trim loop.
        // Fast reuse must NOT pop newly settled `e2` and return `rebuilt: false`; it must fall through to compaction
        // so the newer settled event `e2` is never silently lost behind older pinned `e1`.
        const exactTightMax =
            stripCardItemTags(turn1.stable).length + "Recent events:".length + stripCardItemTags(e2Line).length;
        const turn2 = await placedCard(
            charTokenizer,
            {
                maximum: exactTightMax,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: e1Line },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: e2Line },
                        ],
                        { target: 500, titles: 0 },
                    ),
                ],
            },
            { previous: turn1.placement },
        );

        expect(turn2.items.some((i) => i.lane === "flow" && i.id === "e2")).toBe(true);
        expect(turn2.placement?.rebuilt).toBe(true);
    });

    it("does not trigger spurious compaction loops when only a flow title is pinned in previous.prefixItems", async () => {
        const e1Full = `[m:flow:e1] Turn 1: Old: ${"x".repeat(260)}`;
        const e1Title = "[m:flow:e1] Turn 1: Old";
        const e2Full = "[m:flow:e2] Turn 2: Recent: Short.";
        const lanes: Lane<LaneCandidate>[] = [
            flowLaneOf(
                [
                    { id: "e1", order: 0, tier: "longTerm", fullLine: e1Full, titleLine: e1Title },
                    { id: "e2", order: 1, tier: "dynamic", fullLine: e2Full },
                ],
                { target: 60, titles: 5 },
            ),
        ];

        // Turn 1: e2 fits full (dynamic), e1 full is too large so e1 enters as a pinned longTerm title (`reason: "recent"`).
        const turn1 = await placedCard(charTokenizer, {
            maximum: 360,
            useDynamicSlot: true,
            lanes,
        });
        expect(turn1.placement?.prefixItems).toHaveLength(1);
        expect(turn1.placement?.prefixItems[0]).toMatchObject({ id: "e1", lane: "flow", reason: "recent" });
        expect(turn1.placement?.compactionCount).toBe(0);

        // Turn 2 with identical inputs must reuse the committed prefix without spurious compaction.
        const turn2 = await placedCard(
            charTokenizer,
            { maximum: 360, useDynamicSlot: true, lanes },
            { previous: turn1.placement },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.placement?.compactionCount).toBe(0);
        expect(turn2.stable).toBe(turn1.stable);
    });

    it("does not trigger spurious compaction loops when an always page is pinned and an older flow item never fit budget", async () => {
        const charter = candidate("required", "charter", "[m:charter] Charter | overview: Rules", {
            order: 0,
            tier: "longTerm",
            reason: "always",
        });
        const hugeFlow = `[m:flow:e1] Turn 1: Huge: ${"y".repeat(400)}`;
        const lanes: Lane<LaneCandidate>[] = [
            { lane: "required", target: 500, items: [charter] },
            flowLaneOf([{ id: "e1", order: 0, tier: "longTerm", fullLine: hugeFlow }], { target: 50, titles: 0 }),
        ];

        const turn1 = await placedCard(charTokenizer, {
            maximum: 300,
            useDynamicSlot: true,
            lanes,
        });
        expect(turn1.placement?.prefixItems.map((i) => i.id)).toEqual(["charter"]);
        expect(turn1.placement?.compactionCount).toBe(0);

        // Turn 2 with identical inputs must keep fast reuse instead of incrementing compactionCount every turn.
        const turn2 = await placedCard(
            charTokenizer,
            { maximum: 300, useDynamicSlot: true, lanes },
            { previous: turn1.placement },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.placement?.compactionCount).toBe(0);
        expect(turn2.stable).toBe(turn1.stable);
    });

    it("preserves retrieved events when prefix flow compaction trims them across initial, repeated, and forced rebuild sends", async () => {
        const messages: Message[] = [
            ...Array.from({ length: 10 }, (_, idx) => ({
                role: "char" as const,
                data: `Character message ${idx + 1}`,
                chatId: `a${idx + 1}`,
            })),
            ...Array.from({ length: 3 }, (_, idx) => ({
                role: "char" as const,
                data: "emerald question",
                chatId: `a${idx + 11}`,
            })),
            { role: "user" as const, data: "Remember the emerald?", chatId: "u1" },
        ];
        const makeRecords = (summaryLength: number) => ({
            pages: [],
            events: Array.from({ length: 10 }, (_, idx) => {
                const id = `e${idx + 1}`;
                const summary = (idx === 0 ? "emerald under oak" : "travel").padEnd(summaryLength, "x");
                return verifiedEvent(id, messages, [`a${idx + 1}`], { title: id, summary });
            }),
            facts: [],
            threads: [],
            stage: [],
        });
        const plus3Tokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length + 3 };
        const makeInput = (placement?: MemorySelectionInput["placement"]): MemorySelectionInput => {
            const { host } = harness((text) => (text.includes("emerald") ? [1, 0] : [0, 1]));
            const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
                role: role === "char" ? "assistant" : "user",
                content: data,
                memo: chatId,
            }));
            const currentTokens = chats.reduce((sum, chat) => sum + chat.content.length + 3, 0);
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: 2600,
                    structured: {
                        windowTurns: 3,
                        laneSplit: "manual",
                        flowEvents: 0,
                        flowKeyLineEvents: 3,
                        laneTargets: { flow: 2150, pages: 0, events: 400, evidence: 0, threads: 0 },
                        useDynamicSlot: true,
                    },
                },
                "structured-placement-retrieved-event-test",
            );
            return {
                host: {
                    ...host,
                    db: { ...host.db, maxResponse: 0 },
                },
                settings: preset.settings,
                tokenizer: plus3Tokenizer,
                chats,
                historyStart: 0,
                entries: readEntries(chats, messages),
                messages,
                currentTokens,
                maxContextTokens: 50000,
                continueMessageId: undefined,
                tooMuchToken: "too much",
                ...(placement ? { placement } : {}),
            };
        };

        const countFullE1 = (result: Awaited<ReturnType<typeof selectMemory>>) => {
            if (result.type !== "selected") throw new Error(`Expected selected, got ${result.type}`);
            // Count only full-text items (timeline or events), never title-only `flow` `recent` items.
            const fullItems = result.items.filter(
                (item) =>
                    item.id === "e1" &&
                    (item.lane === "events" || (item.lane === "flow" && item.reason === "timeline")),
            );
            const inTimeline = result.items.some(
                (item) => item.id === "e1" && item.lane === "flow" && item.reason === "timeline",
            );
            const inEvents = result.items.filter((item) => item.id === "e1" && item.lane === "events");
            const textMatches =
                [result.chats[0]?.content ?? "", result.volatile?.content ?? ""].join("\n").split("emerald under oak")
                    .length - 1;
            const rawA1Matches = result.chats.filter((chat) => chat.memo === "a1").length;
            return { fullItems, inTimeline, inEvents, textMatches, rawA1Matches };
        };

        // Case 1 (170 chars): normal non-trimmed inclusion where all 10 events fit within low-water headroom.
        const fittingRecords = makeRecords(170);
        const fitFirst = await selectMemory(makeInput({ policy: { rawBufferMaxTokens: 0 } }), fittingRecords);
        expect(fitFirst.type).toBe("selected");
        if (fitFirst.type !== "selected") return;
        expect(countFullE1(fitFirst)).toMatchObject({ rawA1Matches: 0, inTimeline: true, textMatches: 1 });
        expect(countFullE1(fitFirst).fullItems).toHaveLength(1);

        // Case 2 (185 chars): low-water compaction trims e1 from flow/timeline, so post-trim reselection
        // must admit e1 into `events` on first send, repeated send, and forced rebuild.
        const trimmedRecords = makeRecords(185);
        const first = await selectMemory(makeInput({ policy: { rawBufferMaxTokens: 0 } }), trimmedRecords);
        expect(first.type).toBe("selected");
        if (first.type !== "selected") return;
        expect(countFullE1(first)).toMatchObject({ rawA1Matches: 0, inTimeline: false, textMatches: 1 });
        expect(countFullE1(first).inEvents).toHaveLength(1);
        expect(countFullE1(first).fullItems).toHaveLength(1);
        expect(first.excluded.some((ex) => ex.id === "e1" && ex.lane === "events")).toBe(false);

        const second = await selectMemory(
            makeInput({ previous: first.placement, policy: { rawBufferMaxTokens: 0 } }),
            trimmedRecords,
        );
        expect(second.type).toBe("selected");
        if (second.type !== "selected") return;
        expect(second.placement?.rebuilt).toBe(false);
        expect(countFullE1(second)).toMatchObject({ rawA1Matches: 0, inTimeline: false, textMatches: 1 });
        expect(countFullE1(second).inEvents).toHaveLength(1);
        expect(countFullE1(second).fullItems).toHaveLength(1);

        const forced = await selectMemory(
            makeInput({ previous: second.placement, forceRebuild: true, policy: { rawBufferMaxTokens: 0 } }),
            trimmedRecords,
        );
        expect(forced.type).toBe("selected");
        if (forced.type !== "selected") return;
        expect(countFullE1(forced)).toMatchObject({ rawA1Matches: 0, inTimeline: false, textMatches: 1 });
        expect(countFullE1(forced).inEvents).toHaveLength(1);
        expect(countFullE1(forced).fullItems).toHaveLength(1);
    });

    it("respects total cap, events target 0, evidence dependencies, excluded, and spend when prefix flow compacts", async () => {
        const makeLine = (lane: string, id: string, body: string) => `[m:${lane}:${id}] ${body}`;
        const flowEvents = Array.from({ length: 6 }, (_, idx) => ({
            id: `e${idx + 1}`,
            order: idx,
            tier: "longTerm" as const,
            fullLine: makeLine("flow", `e${idx + 1}`, `Turn ${idx + 1}: Event ${idx + 1} ${"x".repeat(90)}`),
        }));
        const ev1Line = makeLine("events", "e1", `Turn 1: Event 1 ${"x".repeat(90)}`);
        const excerptLine = makeLine("evidence", "ev1", "Quote for e1");

        // 1. With events target > 0 and evidence depending on e1, trimming e1 from flow must re-admit e1 in events (or keep in flow) and preserve evidence.
        const withEvents = await placedCard(charTokenizer, {
            maximum: 900,
            useDynamicSlot: true,
            lanes: [
                flowLaneOf(flowEvents, { target: 750, titles: 0 }),
                {
                    lane: "events",
                    target: 180,
                    items: [
                        candidate("events", "e1", ev1Line, {
                            order: 0,
                            tier: "dynamic",
                            reason: "selected",
                            score: 0.95,
                        }),
                    ],
                },
                {
                    lane: "evidence",
                    target: 80,
                    items: [
                        candidate("evidence", "ev1", excerptLine, {
                            order: 0,
                            tier: "dynamic",
                            reason: "excerpt",
                            score: 0.9,
                            requires: itemKey({ lane: "events", id: "e1" }),
                        }),
                    ],
                },
            ],
        });
        expect(withEvents.tokens).toBeLessThanOrEqual(900);
        const e1Full = withEvents.items.filter(
            (item) =>
                item.id === "e1" && (item.lane === "events" || (item.lane === "flow" && item.reason === "timeline")),
        );
        expect(e1Full).toHaveLength(1);
        expect(withEvents.items.some((item) => item.lane === "evidence" && item.id === "ev1")).toBe(true);
        const eventsSpend = withEvents.spend.find((row) => row.lane === "events")!;
        const flowSpend = withEvents.spend.find((row) => row.lane === "flow")!;
        expect(eventsSpend.spent).toBe(e1Full[0].lane === "events" ? ev1Line.length : 0);
        expect(flowSpend.spent).toBeGreaterThanOrEqual(0);
        if (e1Full[0].lane === "events") {
            expect(withEvents.excluded.some((ex) => ex.id === "e1" && ex.lane === "events")).toBe(false);
        }

        // 2. With events target = 0, trimming e1 from flow must NOT admit e1 into events.
        const closedEvents = await placedCard(charTokenizer, {
            maximum: 900,
            useDynamicSlot: true,
            lanes: [
                flowLaneOf(flowEvents, { target: 750, titles: 0 }),
                {
                    lane: "events",
                    target: 0,
                    items: [
                        candidate("events", "e1", ev1Line, {
                            order: 0,
                            tier: "dynamic",
                            reason: "selected",
                            score: 0.95,
                        }),
                    ],
                },
            ],
        });
        expect(closedEvents.tokens).toBeLessThanOrEqual(900);
        expect(closedEvents.items.some((item) => item.lane === "events")).toBe(false);
        expect(closedEvents.spend.find((row) => row.lane === "events")?.spent).toBe(0);
    });

    it("keeps newly settled event e198 when an earlier compacted event e1 is suppressed or retracted", async () => {
        const makeMessages = (charCount: number): Message[] => [
            ...Array.from({ length: charCount }, (_, idx) => ({
                role: "char" as const,
                data: `Reply ${idx + 1}`,
                chatId: `a${idx + 1}`,
            })),
            { role: "user" as const, data: "Keep going.", chatId: "u-last" },
        ];
        const makeEvents = (
            messages: Message[],
            eventCount: number,
            mutateE1?: (ev: ReturnType<typeof verifiedEvent>) => ReturnType<typeof verifiedEvent>,
        ) =>
            Array.from({ length: eventCount }, (_, idx) => {
                const id = `e${idx + 1}`;
                const ev = verifiedEvent(id, messages, [`a${idx + 1}`], {
                    title: id,
                    summary: `Event ${id} happened.`,
                });
                return idx === 0 && mutateE1 ? mutateE1(ev) : ev;
            });

        const makeSelection = (
            messages: Message[],
            placement?: MemorySelectionInput["placement"],
        ): MemorySelectionInput => {
            const { host } = harness(() => [0, 1]);
            const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
                role: role === "char" ? "assistant" : "user",
                content: data,
                memo: chatId,
            }));
            const currentTokens = chats.reduce((sum, chat) => sum + chat.content.length, 0);
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: 50000,
                    structured: {
                        windowTurns: 3,
                        laneSplit: "auto",
                        flowEvents: 8,
                        flowKeyLineEvents: 3,
                        useDynamicSlot: true,
                    },
                },
                "structured-placement-suppress-repro",
            );
            return {
                host: { ...host, db: { ...host.db, maxResponse: 0 } },
                settings: preset.settings,
                tokenizer: charTokenizer,
                chats,
                historyStart: 0,
                entries: readEntries(chats, messages),
                messages,
                currentTokens,
                maxContextTokens: 131072,
                continueMessageId: undefined,
                tooMuchToken: "too much",
                ...(placement ? { placement } : {}),
            };
        };

        const msgs1 = makeMessages(203);
        const turn1 = await selectMemory(makeSelection(msgs1, { policy: { rawBufferMaxTokens: 0 } }), {
            pages: [],
            events: makeEvents(msgs1, 202),
            facts: [],
            threads: [],
            stage: [],
        });
        expect(turn1.type).toBe("selected");
        if (turn1.type !== "selected") return;
        const turn1FullFlow = turn1.items.filter((i) => i.lane === "flow" && i.reason === "timeline");
        expect(turn1FullFlow).toHaveLength(160);
        expect(turn1FullFlow.some((i) => i.id === "e198")).toBe(true);

        const msgs2 = makeMessages(204);
        const variants: [
            string,
            ((ev: ReturnType<typeof verifiedEvent>) => ReturnType<typeof verifiedEvent>) | undefined,
        ][] = [
            ["normal", undefined],
            ["suppressed", (ev) => ({ ...ev, suppressed: true })],
            ["retracted", (ev) => ({ ...ev, status: "retracted" as const })],
        ];
        for (const [label, mutateE1] of variants) {
            const events2 = makeEvents(msgs2, 203, mutateE1);
            const fresh = await selectMemory(makeSelection(msgs2, { policy: { rawBufferMaxTokens: 0 } }), {
                pages: [],
                events: events2,
                facts: [],
                threads: [],
                stage: [],
            });
            const reused = await selectMemory(
                makeSelection(msgs2, { previous: turn1.placement, policy: { rawBufferMaxTokens: 0 } }),
                {
                    pages: [],
                    events: events2,
                    facts: [],
                    threads: [],
                    stage: [],
                },
            );
            expect(fresh.type, `${label} fresh`).toBe("selected");
            expect(reused.type, `${label} reused`).toBe("selected");
            if (fresh.type !== "selected" || reused.type !== "selected") continue;

            const freshE198 = fresh.items.filter(
                (i) => i.id === "e198" && i.lane === "flow" && i.reason === "timeline",
            );
            const reusedE198 = reused.items.filter(
                (i) => i.id === "e198" && i.lane === "flow" && i.reason === "timeline",
            );
            expect(freshE198, `${label} fresh e198`).toHaveLength(1);
            expect(reusedE198, `${label} reused e198`).toHaveLength(1);
            if (mutateE1) {
                expect(
                    reused.items.some((i) => i.id === "e1"),
                    `${label} must not restore e1`,
                ).toBe(false);
            }
        }
    });

    it("handles earlier event insertion, source edit/delete, and same-turn multiple events safely across placement reuse", async () => {
        const makeLine = (id: string, body: string) => `[m:flow:${id}] ${body}`;
        const t1 = await placedCard(charTokenizer, {
            maximum: 2000,
            useDynamicSlot: true,
            lanes: [
                flowLaneOf(
                    [
                        { id: "e1", order: 0, tier: "longTerm", fullLine: makeLine("e1", "Turn 1: First") },
                        { id: "e2", order: 1, tier: "longTerm", fullLine: makeLine("e2", "Turn 2: Second") },
                        { id: "e3", order: 2, tier: "dynamic", fullLine: makeLine("e3", "Turn 3: Third") },
                    ],
                    { target: 1500, titles: 0 },
                ),
            ],
        });

        // Case A: An earlier event e0 is inserted before e1 -> must rebuild and include e0 without dropping e1/e2/e3.
        const withInserted = await placedCard(
            charTokenizer,
            {
                maximum: 2000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e0", order: 0, tier: "longTerm", fullLine: makeLine("e0", "Turn 1: Inserted") },
                            { id: "e1", order: 1, tier: "longTerm", fullLine: makeLine("e1", "Turn 1: First") },
                            { id: "e2", order: 2, tier: "longTerm", fullLine: makeLine("e2", "Turn 2: Second") },
                            { id: "e3", order: 3, tier: "longTerm", fullLine: makeLine("e3", "Turn 3: Third") },
                        ],
                        { target: 1500, titles: 0 },
                    ),
                ],
            },
            { previous: t1.placement },
        );
        expect(withInserted.placement?.rebuilt).toBe(true);
        expect(withInserted.items.map((i) => i.id).toSorted()).toEqual(["e0", "e1", "e2", "e3"]);
        expect(withInserted.stable.indexOf("Turn 1: Inserted")).toBeLessThan(
            withInserted.stable.indexOf("Turn 1: First"),
        );

        // Case B: Same-turn additional event e2b after e2 -> staged cleanly without losing e2b.
        const withSameTurn = await placedCard(
            charTokenizer,
            {
                maximum: 2000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: makeLine("e1", "Turn 1: First") },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: makeLine("e2", "Turn 2: Second") },
                            { id: "e2b", order: 2, tier: "longTerm", fullLine: makeLine("e2b", "Turn 2: Second-B") },
                            { id: "e3", order: 3, tier: "dynamic", fullLine: makeLine("e3", "Turn 3: Third") },
                        ],
                        { target: 1500, titles: 0 },
                    ),
                ],
            },
            { previous: t1.placement },
        );
        expect(withSameTurn.items.some((i) => i.id === "e2b")).toBe(true);
        expect(withSameTurn.items.some((i) => i.id === "e3")).toBe(true);

        // Case C: Committed event e1's source edited (content changes) -> must invalidate and rebuild cleanly.
        const withEdited = await placedCard(
            charTokenizer,
            {
                maximum: 2000,
                useDynamicSlot: true,
                lanes: [
                    flowLaneOf(
                        [
                            { id: "e1", order: 0, tier: "longTerm", fullLine: makeLine("e1", "Turn 1: Edited") },
                            { id: "e2", order: 1, tier: "longTerm", fullLine: makeLine("e2", "Turn 2: Second") },
                            { id: "e3", order: 2, tier: "longTerm", fullLine: makeLine("e3", "Turn 3: Third") },
                        ],
                        { target: 1500, titles: 0 },
                    ),
                ],
            },
            { previous: t1.placement },
        );
        expect(withEdited.placement?.rebuilt).toBe(true);
        expect(withEdited.stable).toContain("Turn 1: Edited");
        expect(withEdited.items.map((i) => i.id).toSorted()).toEqual(["e1", "e2", "e3"]);
    });

    it("distinguishes unchanged budget-excluded timeline events from inserted, restored, removed, and reordered candidates", async () => {
        const tokenizers = createTokenizers({ rootDir: process.cwd() });
        onTestFinished(() => tokenizers.dispose());
        const countCache = new Map<string, Promise<number>>();
        const claudeCounter = new ChatTokenCounter(3, "noName", {
            count: (text) => {
                let pending = countCache.get(text);
                if (!pending) {
                    pending = tokenizers.count("claude", text);
                    countCache.set(text, pending);
                }
                return pending;
            },
            supportsInlayImage: () => true,
            mainModel: () => resolveModelInfo("claude-sonnet-4-5"),
            gptVisionQuality: () => "high",
        });

        const makePages = (stateSize: number) =>
            Array.from({ length: 10 }, (_, i) =>
                page(`p${i}`, {
                    type: "character",
                    title: `Person${i}`,
                    contextMode: "auto",
                    sections: [section("currentState", "at the gate" + " stone".repeat(stateSize))],
                }),
            );
        const pages = makePages(2600);
        const stage = pages.map((p) => p.id);
        const fixedNow = 1_700_000_000_000;
        const e40Summary = "travelling at noon";

        const buildScenario = (
            settledCount: number,
            options: {
                extraEvents?: (messages: Message[]) => ReturnType<typeof verifiedEvent>[];
                mutateEvents?: (events: ReturnType<typeof verifiedEvent>[]) => ReturnType<typeof verifiedEvent>[];
                stateSize?: number;
                editSource?: boolean;
            } = {},
        ) => {
            const messages: Message[] = [
                ...Array.from({ length: settledCount }, (_, idx) => ({
                    role: "char" as const,
                    data: idx + 1 === 40 && options.editSource ? "edited char reply 40" : `char reply ${idx + 1}`,
                    chatId: `a${idx + 1}`,
                })),
                ...Array.from({ length: 3 }, (_, idx) => ({
                    role: "char" as const,
                    data: "emerald question" + " air".repeat(3340),
                    chatId: `recent-${settledCount}-${idx + 1}`,
                })),
                { role: "user" as const, data: "Remember the emerald?", chatId: `u-${settledCount}` },
            ];
            let events = Array.from({ length: settledCount }, (_, idx) => {
                const n = idx + 1;
                const id = `e${n}`;
                return verifiedEvent(id, messages, [`a${n}`], {
                    title: id,
                    createdRevision: n,
                    summary: (n === 40 ? e40Summary : n <= 32 ? "emerald under oak" : "travel") + " room".repeat(382),
                });
            });
            if (options.extraEvents) {
                events = [...events, ...options.extraEvents(messages)];
            }
            if (options.mutateEvents) {
                events = options.mutateEvents(events);
            }
            const records = {
                pages: options.stateSize === undefined ? pages : makePages(options.stateSize),
                events,
                facts: [],
                threads: [],
                stage,
            };
            const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
                role: role === "char" ? "assistant" : "user",
                content: data,
                memo: chatId,
            }));
            return { messages, chats, records };
        };

        const runSelect = async (scenario: ReturnType<typeof buildScenario>, previous?: PlacementSnapshot) => {
            const { host } = harness((text) => (text.includes("emerald") ? [1, 0] : [0, 1]));
            let currentTokens = 0;
            for (const chat of scenario.chats) {
                currentTokens += await claudeCounter.tokenizeChat(chat);
            }
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: 50_000,
                    structured: {
                        windowTurns: 3,
                        laneSplit: "auto",
                        flowEvents: 8,
                        flowKeyLineEvents: 3,
                        useDynamicSlot: true,
                    },
                },
                "structured-placement-budget-skip-repro",
            );
            const result = await selectMemory(
                {
                    host: { ...host, db: { ...host.db, maxResponse: 0 } },
                    settings: preset.settings,
                    tokenizer: claudeCounter,
                    chats: scenario.chats,
                    historyStart: 0,
                    entries: readEntries(scenario.chats, scenario.messages),
                    messages: scenario.messages,
                    currentTokens,
                    maxContextTokens: 131_072,
                    continueMessageId: undefined,
                    tooMuchToken: "too much",
                    placement: {
                        ...(previous ? { previous } : {}),
                        now: fixedNow,
                    },
                },
                scenario.records,
            );
            if (result.type !== "selected") throw new Error(`Expected selected, got ${result.type}`);
            return result;
        };

        // 1. Identical input repeated 4 times: initial build creates a budget-skipped gap inside timeline
        //    (protecting evidence-dependent earlier events while trimming middle events). Subsequent identical
        //    sends must NOT mistake those skipped events for insertions.
        const base = buildScenario(55);
        const turn1 = await runSelect(base);
        const turn1FullIds = new Set(
            turn1.items.filter((i) => i.lane === "flow" && i.reason === "timeline").map((i) => i.id),
        );
        expect(turn1FullIds.has("e32")).toBe(true);
        expect(turn1FullIds.has("e55")).toBe(true);
        // Confirm an interior budget-skipped gap actually exists between protected earlier events and newer events.
        const skippedMiddleIds = Array.from({ length: 55 }, (_, i) => `e${i + 1}`).filter(
            (id, idx) => idx + 1 > 32 && idx + 1 < 55 && !turn1FullIds.has(id),
        );
        expect(skippedMiddleIds.length).toBeGreaterThan(0);
        expect(turn1.placement?.compactionCount).toBe(0);

        let prev = turn1.placement;
        for (let rep = 2; rep <= 4; rep++) {
            const repeated = await runSelect(base, prev);
            expect(repeated.placement?.rebuilt, `repeat ${rep} rebuilt`).toBe(false);
            expect(repeated.placement?.rebuildReason, `repeat ${rep} reason`).toBe("none");
            expect(repeated.placement?.compactionCount, `repeat ${rep} compactionCount`).toBe(0);
            expect(repeated.chats[0]?.content).toBe(turn1.chats[0]?.content);
            prev = repeated.placement;
        }

        // 2. Adding 1 newly settled event (covering the message leaving the 3-turn protected window) + 1 reply
        //    per send across 3 turns must reuse longTerm without prefix_rebuilt and retain the buffered covered message.
        const buildProgressiveScenario = (addedTurns: number) => {
            const messages: Message[] = [
                ...Array.from({ length: 55 }, (_, idx) => ({
                    role: "char" as const,
                    data: `char reply ${idx + 1}`,
                    chatId: `a${idx + 1}`,
                })),
                ...Array.from({ length: 3 + addedTurns }, (_, idx) => ({
                    role: "char" as const,
                    data: "emerald question" + " air".repeat(3340),
                    chatId: `r${idx + 1}`,
                })),
                { role: "user" as const, data: "Remember the emerald?", chatId: `u-step-${addedTurns}` },
            ];
            const events = [
                ...Array.from({ length: 55 }, (_, idx) => {
                    const n = idx + 1;
                    const id = `e${n}`;
                    return verifiedEvent(id, messages, [`a${n}`], {
                        title: id,
                        createdRevision: n,
                        summary: (n <= 32 ? "emerald under oak" : "travel") + " room".repeat(382),
                    });
                }),
                ...Array.from({ length: addedTurns }, (_, idx) => {
                    const n = 56 + idx;
                    const id = `e${n}`;
                    return verifiedEvent(id, messages, [`r${idx + 1}`], {
                        title: id,
                        createdRevision: n,
                        summary: "travel" + " room".repeat(382),
                    });
                }),
            ];
            const records = { pages, events, facts: [], threads: [], stage };
            const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
                role: role === "char" ? "assistant" : "user",
                content: data,
                memo: chatId,
            }));
            return { messages, chats, records };
        };

        const progTurn0 = await runSelect(buildProgressiveScenario(0));
        expect(progTurn0.placement?.rawBufferAnchorId).toBe("r1");
        let stepPrev = progTurn0.placement;
        const retainedBufferTokens: number[] = [];
        for (let step = 1; step <= 3; step++) {
            const stepped = await runSelect(buildProgressiveScenario(step), stepPrev);
            expect(stepped.placement?.rebuilt, `step ${step} rebuilt`).toBe(false);
            expect(stepped.placement?.coalescedMaintenance?.reason, `step ${step} coalesce`).not.toBe("prefix_rebuilt");
            retainedBufferTokens.push(stepped.placement?.rawBufferTokens ?? 0);
            stepPrev = stepped.placement;
        }
        // Step 1 retains r1 (~3.3k tokens <= 4000); step 2 hits natural 4000-token cap; step 3 retains r3 (~3.3k tokens).
        expect(retainedBufferTokens[0]).toBeGreaterThan(3000);
        expect(retainedBufferTokens[2]).toBeGreaterThan(3000);

        // 3. Genuine mutations inside or at the boundary of the span MUST still trigger an immediate rebuild.
        const middleSkippedId = skippedMiddleIds[0]!;
        const middleSkippedNum = Number(middleSkippedId.slice(1));

        // 3a. Brand-new event inserted inside the skipped gap.
        const withInserted = await runSelect(
            buildScenario(55, {
                extraEvents: (messages) => [
                    verifiedEvent("e-inserted", messages, [`a${middleSkippedNum}`], {
                        title: "e-inserted",
                        createdRevision: 999,
                        summary: "newly inserted event in gap",
                    }),
                ],
            }),
            turn1.placement,
        );
        expect(withInserted.placement?.rebuilt).toBe(true);
        expect(withInserted.placement?.rebuildReason).toBe("longTerm_changed");

        // 3b. Previously suppressed event inside the span becomes unsuppressed.
        const withSuppressedBase = buildScenario(55, {
            mutateEvents: (events) =>
                events.map((ev) => (ev.id === middleSkippedId ? { ...ev, suppressed: true } : ev)),
        });
        const suppressedTurn1 = await runSelect(withSuppressedBase);
        const unsuppressedTurn2 = await runSelect(base, suppressedTurn1.placement);
        expect(unsuppressedTurn2.placement?.rebuilt).toBe(true);
        expect(unsuppressedTurn2.placement?.rebuildReason).toBe("longTerm_changed");

        // 3c. Committed event retracted.
        const withRetracted = await runSelect(
            buildScenario(55, {
                mutateEvents: (events) =>
                    events.map((ev) => (ev.id === "e50" ? { ...ev, status: "retracted" as const } : ev)),
            }),
            turn1.placement,
        );
        expect(withRetracted.placement?.rebuilt).toBe(true);
        expect(withRetracted.placement?.rebuildReason).toBe("longTerm_changed");

        // 3d. Boundary event deleted/suppressed.
        const boundaryId = turn1.placement?.maxSeenPrefixFlowId;
        expect(boundaryId).toBeDefined();
        const withBoundaryRemoved = await runSelect(
            buildScenario(55, {
                mutateEvents: (events) => events.filter((ev) => ev.id !== boundaryId),
            }),
            turn1.placement,
        );
        expect(withBoundaryRemoved.placement?.rebuilt).toBe(true);
        expect(withBoundaryRemoved.placement?.rebuildReason).toBe("longTerm_changed");

        // 3e. Relative order inversion among committed events (swap citations of e50 and e51).
        const withOrderInversion = await runSelect(
            buildScenario(55, {
                mutateEvents: (events) =>
                    events.map((ev) => {
                        if (ev.id === "e50") {
                            const e51 = events.find((e) => e.id === "e51")!;
                            return { ...ev, sources: e51.sources };
                        }
                        if (ev.id === "e51") {
                            const e50 = events.find((e) => e.id === "e50")!;
                            return { ...ev, sources: e50.sources };
                        }
                        return ev;
                    }),
            }),
            turn1.placement,
        );
        expect(withOrderInversion.placement?.rebuilt).toBe(true);
        expect(withOrderInversion.placement?.rebuildReason).toBe("longTerm_changed");

        const roomy = buildScenario(55, { stateSize: 2200 });
        const absentScenarios = {
            hidden: buildScenario(55, {
                mutateEvents: (events) => events.map((ev) => (ev.id === "e40" ? { ...ev, suppressed: true } : ev)),
            }),
            stale: buildScenario(55, { editSource: true }),
        };
        // Keep the original citations when editing the source; restoring its text makes them match again.
        absentScenarios.stale.records.events = base.records.events;
        expect(turn1.items.some((item) => item.id === "e40")).toBe(false);
        expect(turn1.chats.some((chat) => chat.memo === "a40")).toBe(false);
        for (const [label, scenario] of Object.entries(absentScenarios)) {
            const absent = await runSelect(scenario, turn1.placement);
            expect(absent.placement?.rebuildScope, label).toBe("none");
            expect(
                absent.items.some((item) => item.id === "e40"),
                label,
            ).toBe(false);
            expect(
                absent.chats.some((chat) => chat.memo === "a40"),
                label,
            ).toBe(true);

            const restored = await runSelect(roomy, absent.placement);
            const repeated = await runSelect(roomy, restored.placement);
            expect.soft(restored.placement?.rebuildReason, label).toBe("longTerm_changed");
            expect.soft(repeated.placement?.rebuildScope, label).toBe("none");
            expect.soft(repeated.placement?.compactionCount, label).toBe(restored.placement?.compactionCount);
            for (const result of [restored, repeated]) {
                expect
                    .soft(
                        result.items.filter((item) => item.id === "e40"),
                        label,
                    )
                    .toEqual([expect.objectContaining({ lane: "flow", reason: "timeline" })]);
                const text = [...result.chats, result.volatile].map((chat) => chat?.content).join("\n");
                expect.soft(text.split(e40Summary), label).toHaveLength(2);
                expect
                    .soft(
                        result.chats.some((chat) => chat.memo === "a40"),
                        label,
                    )
                    .toBe(false);
            }
        }
    });
});

describe("preceding-cache and intervening-prefix coalescing", () => {
    const base: Partial<PlacementPolicy> = { prefixFlushItems: 8, prefixFlushTokens: 5000, flowLowWaterCount: 2 };
    const run = (maximum: number, lanes: Lane<LaneCandidate>[], opts?: Parameters<typeof placedCard>[2]) =>
        placedCard(charTokenizer, { maximum, useDynamicSlot: true, lanes }, { policy: base, now: 1e12, ...opts });
    const req = (n: number) =>
        candidate("required", "c", `[m:c] C | overview: ${"c".repeat(n)}`, { tier: "longTerm", reason: "always" });
    const pg = (id: string, n: number, score = 1) =>
        candidate("pages", id, `[m:${id}] ${id}: ${"x".repeat(n)}`, { tier: "longTerm", reason: "stage", score });
    const ev = (i: number, n: number, plainLine?: string, fullLine = `[m:flow:e${i}] T${i}: ${"d".repeat(n)}`) =>
        ({ id: `e${i}`, order: i - 1, tier: "longTerm", fullLine, ...(plainLine ? { plainLine } : {}) }) as const;
    const mkL = (r: LaneCandidate, p: LaneCandidate[], f?: Lane<LaneCandidate>, t = 300, pt = t) => [
        { lane: "required" as const, target: t, items: [r] },
        ...(f ? [f] : []),
        { lane: "pages" as const, target: pt, items: p },
    ];
    const ids = (c: PlacedMemoryCard) => c.placement?.prefixItems.map((i) => i.id);

    it("preserves affordable timeline details on lore_changed while enforcing hard cap and own compaction", async () => {
        const lowWater = Math.floor(1000 * DEFAULT_PLACEMENT_POLICY.lowWaterRatio);
        const [ch, ext] = [req(180), pg("ext", 160)];
        const core = flowLaneOf([ev(1, 88), ev(2, 88), ev(3, 88), ev(4, 88)], { target: 600, titles: 4 });
        const lore = (previous?: PlacementSnapshot, o?: Parameters<typeof placedCard>[2]) =>
            ({ previous, coalescePendingLongTerm: "lore_changed", ...o }) as const;
        const c1 = await run(1000, mkL(ch, [], core));
        const c2 = await run(1000, mkL(ch, [ext], core), lore(c1.placement));
        expect(c2.precedingCacheCoalesced && !c2.placementRebuildDetail?.timelineCompacted).toBe(true);
        expect(c2.placement).toMatchObject({ rebuilt: true, rebuildReason: "longTerm_flush", prefixFlowCount: 4 });
        expect(ids(c2)?.includes("ext") && c2.tokens > lowWater && c2.tokens <= 1000).toBe(true);

        // Extension round & key-line restoration rely on extensionMaximum when total tokens sit in (82%, 100%].
        const p3 = `[m:flow:e3] T3: ${"e".repeat(85)}`;
        const eFlow = flowLaneOf([ev(1, 95), ev(2, 95), ev(3, 85, p3, `${p3} | Key: ${"k".repeat(70)}`)], {
            target: 130,
            titles: 4,
        });
        const e1 = await run(1000, mkL(ch, [], eFlow));
        const e2 = await run(1000, mkL(ch, [ext], eFlow), lore(e1.placement));
        expect(e2).toMatchObject({ precedingCacheCoalesced: true, placement: { prefixFlowCount: 3 } });
        expect(e2.stable.includes("| Key:") && e2.tokens > lowWater && e2.tokens <= 1000).toBe(true);

        // Memory-owned rebuilds (prefixFlushItems and forceRebuild) still apply lowWaterRatio compaction.
        const keep4 = { ...base, flowLowWaterCount: 4 };
        for (const [o, reason] of [
            [{ policy: { ...keep4, prefixFlushItems: 1 } }, "longTerm_flush"],
            [{ policy: keep4, forceRebuild: true }, "forced"],
        ] as const) {
            const card = await run(1000, mkL(ch, [ext], core), lore(c1.placement, o));
            expect(card.precedingCacheCoalesced === undefined && card.placement?.rebuildReason === reason).toBe(true);
            expect(card.placementRebuildDetail?.timelineCompacted).toBe(true);
            expect(card.placement?.prefixFlowCount).toBeLessThan(4);
        }

        // Hard maximum budget cap still holds when coalesced candidates exceed maximum.
        const capF = flowLaneOf([ev(1, 390), ev(2, 390)], { target: 900, titles: 2 });
        const cap1 = await run(1600, mkL(req(400), [], capF, 500));
        const capP = [pg("ben", 120, 0.9), pg("giant", 165, 0.8)];
        const cap2 = await run(1600, mkL(req(400), capP, capF, 500), lore(cap1.placement));
        expect(cap2.precedingCacheCoalesced && cap2.tokens <= 1600 && ids(cap2)?.includes("ben")).toBe(true);
        expect(cap2.excluded).toContainEqual(expect.objectContaining({ id: "giant", lane: "pages", reason: "budget" }));
    });

    it("promotes budget-fitting staged items on intervening_prefix_changed while staying reused otherwise", async () => {
        const ch = req(20);
        const mkLt = (line: string, ab?: string) => ({
            key: "longTerm" as const,
            tier: "longTerm" as const,
            line,
            slots: ab ? (["identity", "abilities"] as ("identity" | "abilities")[]) : (["identity"] as "identity"[]),
            tag: "[m:jack#longTerm]",
            longTermMeta: { identity: true, abilityIds: ab ? [ab] : [] },
        });
        const f0 = mkLt("[m:jack#longTerm] Jack | identity: Watchman");
        const toItem = (f: ReturnType<typeof mkLt>): LaneCandidate => ({
            ...candidate("pages", "jack", f.line, { tier: "longTerm", reason: "stage" }),
            slots: { included: f.slots },
            fragments: [f],
        });
        const jack = toItem(f0);
        const entry = { id: "jack", reason: "stage", fragment: f0, slots: { included: ["identity" as const] } };
        const pL = (p: LaneCandidate[]) => mkL(ch, p, undefined, 250, 400);
        const iv = (previous?: PlacementSnapshot, retainedCharacterLongTerm = new Map([["jack", entry]])) =>
            ({ previous, retainedCharacterLongTerm, coalescePendingLongTerm: "intervening_prefix_changed" }) as const;
        const t1 = await run(800, pL([jack]));
        // Empty stage, off-stage retained only, and oversized (> maximum) candidate all stay reused.
        for (const pages of [[jack], [], [pg("giant", 1200)]]) {
            const next = await run(800, pL(pages), iv(t1.placement));
            expect(next.stable === t1.stable && next.precedingCacheCoalesced === undefined).toBe(true);
            expect(next.placement).toMatchObject({ rebuilt: false, rebuildReason: "none", compactionCount: 0 });
            expect(ids(next)).toEqual(["c", "jack"]);
        }
        // Admissible staged item squeezed out by remaining budget falls back from rebuild to fast reuse.
        const tightF = flowLaneOf([ev(1, 260)], { target: 350, titles: 1 });
        const tight1 = await run(620, mkL(ch, [], tightF, 250, 100));
        const tight2 = await run(620, mkL(ch, [pg("sq", 150)], tightF, 250, 100), iv(tight1.placement, new Map()));
        expect(tight2.stable === tight1.stable && !tight2.placement?.rebuilt).toBe(true);
        // Valid staged item promotes (skipping oversized companion), and retained stagedDelta promotes.
        const promoted = await run(800, pL([jack, pg("ben", 20), pg("giant", 1200)]), iv(t1.placement));
        expect(promoted).toMatchObject({ precedingCacheCoalesced: true, placement: { rebuilt: true } });
        expect(ids(promoted)?.includes("ben") && !ids(promoted)?.includes("giant")).toBe(true);
        const stagedDelta = {
            key: "longTermStaged" as const,
            tier: "dynamic" as const,
            line: "[m:jack#longTermStaged] Jack | ab: Horn",
            slots: ["abilities" as const],
            tag: "[m:jack#longTermStaged]",
        };
        const rMap = new Map([["jack", { ...entry, stagedDelta }]]);
        const d = await run(800, pL([toItem(mkLt("[m:jack#longTerm] Jack | ab: Horn", "ab"))]), iv(t1.placement, rMap));
        expect(d.precedingCacheCoalesced && d.placement?.rebuilt && d.stable.includes("ab: Horn")).toBe(true);
        expect(d.volatile).not.toContain("#longTermStaged");
    });
});
