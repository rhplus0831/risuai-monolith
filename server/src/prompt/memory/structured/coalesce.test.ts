// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import type { MemoryEvent, MemoryPage } from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import type { MemoryTokenizer } from "../host.ts";
import { stripCardItemTags } from "./card.ts";
import { coveredMessages, rawWindow, type Lane, type LaneCandidate, type MemoryTier, type ReadEntry } from "./lanes.ts";
import { buildPlacedMemoryCard, type PlacedMemoryCard } from "./placement.ts";
import {
    DEFAULT_PLACEMENT_POLICY,
    estimateCacheExpiry,
    resolvePlacementPolicy,
    type PlacementPolicy,
    type PlacementSnapshot,
} from "./placementState.ts";
import { selectRawBuffer } from "./rawBuffer.ts";
import { readEntries, selectMemory, selectMemoryWithCoalesce, type MemorySelectionInput } from "./step.ts";
import { event, harness, page, section } from "./tests/retrieveHarness.ts";

const charTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

function makeMessages(spec: readonly { id: string; role: "user" | "char"; text: string }[]): {
    messages: Message[];
    history: OpenAIChat[];
    entries: ReadEntry[];
} {
    const messages: Message[] = spec.map(({ id, role, text }) => ({ chatId: id, role, data: text }));
    const history: OpenAIChat[] = spec.map(({ id, role, text }) => ({
        role: role === "user" ? "user" : "assistant",
        content: text,
        memo: id,
    }));
    const entries = readEntries(history, messages);
    return { messages, history, entries };
}

function makeEventFor(
    id: string,
    messages: readonly Message[],
    sourceIds: readonly string[],
    overrides: Partial<MemoryEvent> = {},
): MemoryEvent {
    const byId = new Map(messages.map((message, index) => [message.chatId!, { message, index }]));
    return event(id, [...sourceIds], {
        createdRevision: 1,
        sources: sourceIds.map((messageId) => {
            const found = byId.get(messageId)!;
            return { messageId, index: found.index, hash: messageSourceHash(found.message) };
        }),
        ...overrides,
    });
}

function makeSelectionInput(overrides: {
    messages: Message[];
    history: OpenAIChat[];
    windowTurns?: number;
    useDynamicSlot?: boolean;
    maxContextTokens?: number;
    memoryBudgetTokens?: number;
    extraTokens?: number;
    laneTargets?: { flow: number; pages: number; events: number; evidence: number; threads: number };
    flowEvents?: number;
    flowKeyLineEvents?: number;
    placement?: MemorySelectionInput["placement"];
    tokenizer?: MemoryTokenizer;
    embeddings?: MemorySelectionInput["host"]["embeddings"];
}): MemorySelectionInput {
    const chats = [...overrides.history];
    const entries = readEntries(overrides.history, overrides.messages);
    const tokenizer = overrides.tokenizer ?? charTokenizer;
    const currentTokens = (overrides.extraTokens ?? 0) + chats.reduce((sum, chat) => sum + chat.content.length, 0);
    const preset = createHypaV3Preset(
        "CoalesceTest",
        {
            budgetMode: "tokens",
            memoryBudgetTokens: overrides.memoryBudgetTokens ?? 2000,
            lookaheadHeadroomTokens: 0,
            extraSummarizationTokens: 0,
            structured: {
                windowTurns: overrides.windowTurns ?? 1,
                laneSplit: "manual",
                flowEvents: overrides.flowEvents ?? 5,
                flowKeyLineEvents: overrides.flowKeyLineEvents ?? 1,
                laneTargets: overrides.laneTargets ?? { flow: 1000, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
        },
        "coalesce-test",
    );
    const h = harness();
    return {
        host: {
            db: { ...h.host.db, maxResponse: 0 },
            embeddings: overrides.embeddings ?? h.host.embeddings,
            fence: h.host.fence,
        },
        settings: preset.settings,
        tokenizer,
        chats,
        historyStart: 0,
        entries,
        messages: overrides.messages,
        currentTokens,
        maxContextTokens: overrides.maxContextTokens ?? 20_000,
        continueMessageId: undefined,
        tooMuchToken: "TOO_MUCH",
        useDynamicSlot: overrides.useDynamicSlot ?? true,
        ...(overrides.placement ? { placement: overrides.placement } : {}),
    };
}

function emptySnapshot(overrides: Partial<PlacementSnapshot> = {}): PlacementSnapshot {
    return {
        prefixItems: [],
        laneOrders: {},
        prefixTokens: 0,
        prefixFlowCount: 0,
        committedAt: 10_000,
        compactionCount: 0,
        rebuilt: false,
        ...overrides,
    };
}

function flowLaneOf(
    events: { id: string; order: number; tier: MemoryTier; fullLine: string; titleLine?: string }[],
    options: { target?: number; titles?: number } = {},
): Lane<LaneCandidate> {
    const newestFirst = [...events].sort((a, b) => b.order - a.order);
    return {
        lane: "flow",
        target: options.target ?? 4000,
        items: newestFirst.map((ev) => ({
            lane: "flow",
            kind: "event",
            id: ev.id,
            line: ev.titleLine ?? `[m:flow:${ev.id}] Turn ${ev.order + 1}: Title ${ev.id}`,
            order: ev.order,
            tier: ev.tier,
            reason: "recent",
            score: 0,
        })),
        flow: {
            timeline: true,
            titles: options.titles ?? 5,
            full: newestFirst.map((ev) => ({
                lane: "flow",
                kind: "event",
                id: ev.id,
                line: ev.fullLine,
                order: ev.order,
                tier: ev.tier,
                reason: "timeline",
                score: 0,
            })),
        },
    };
}

async function placedCard(...args: Parameters<typeof buildPlacedMemoryCard>): Promise<PlacedMemoryCard> {
    const result = await buildPlacedMemoryCard(...args);
    if (result.type !== "card") {
        throw new Error(`Expected card, got requiredOverLimit (${result.tokens}/${result.limit})`);
    }
    return result;
}

const charterPage = (body = "Every vessel pays one silver lantern at dusk."): MemoryPage =>
    page("charter", {
        title: "Harbor Charter",
        contextMode: "always",
        sections: [section("overview", body)],
    });

describe("estimateCacheExpiry and placement policy bounds", () => {
    it("handles missing snapshots, disabled TTL, exact boundaries, and backward clock skew", () => {
        const ttlMs = 300_000;
        const previous = emptySnapshot({ committedAt: 1_000_000 });

        expect(estimateCacheExpiry(undefined, 1_500_000, { estimatedCacheTtlMs: ttlMs })).toBeUndefined();
        expect(estimateCacheExpiry(previous, 1_500_000, { estimatedCacheTtlMs: 0 })).toBeUndefined();
        expect(estimateCacheExpiry(previous, 1_500_000, { estimatedCacheTtlMs: -1 })).toBeUndefined();

        expect(estimateCacheExpiry(previous, 1_000_000 + ttlMs - 1, { estimatedCacheTtlMs: ttlMs })).toEqual({
            expired: false,
            elapsedMs: ttlMs - 1,
            ttlMs,
            source: "estimated",
        });

        expect(estimateCacheExpiry(previous, 1_000_000 + ttlMs, { estimatedCacheTtlMs: ttlMs })).toEqual({
            expired: true,
            elapsedMs: ttlMs,
            ttlMs,
            source: "estimated",
        });

        expect(estimateCacheExpiry(previous, 1_000_000 + ttlMs + 42_000, { estimatedCacheTtlMs: ttlMs })).toEqual({
            expired: true,
            elapsedMs: ttlMs + 42_000,
            ttlMs,
            source: "estimated",
        });

        // Clock skew (now < committedAt) clamps elapsedMs to 0 and never falsely marks expired.
        expect(estimateCacheExpiry(previous, 900_000, { estimatedCacheTtlMs: ttlMs })).toEqual({
            expired: false,
            elapsedMs: 0,
            ttlMs,
            source: "estimated",
        });
    });

    it("resolves default and clamped coalescing/TTL policy fields", () => {
        expect(DEFAULT_PLACEMENT_POLICY.coalesceMaintenance).toBe(true);
        expect(DEFAULT_PLACEMENT_POLICY.estimatedCacheTtlMs).toBe(300_000);
        expect(resolvePlacementPolicy({ coalesceMaintenance: false, estimatedCacheTtlMs: -50 })).toMatchObject({
            coalesceMaintenance: false,
            estimatedCacheTtlMs: 0,
        });
        expect(resolvePlacementPolicy({ estimatedCacheTtlMs: 12_345.9 })).toMatchObject({
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 12_345,
        });
    });
});

describe("estimated TTL expiry coalescing", () => {
    it("coalesces raw buffer trim, staged promotion, and timeline sweep onto one turn when TTL expires", async () => {
        const secret = "SECRET-TTL-MARKER-7741";
        const allSpec = [
            { id: "m1", role: "user" as const, text: `Turn 1 user ${secret} AAAAA` },
            { id: "m2", role: "char" as const, text: "Turn 1 char BBBBBBBBBBBBBBBBBB" },
            { id: "m3", role: "user" as const, text: "Turn 2 user CCCCCCCCCCCCCCCCCC" },
            { id: "m4", role: "char" as const, text: "Turn 2 char DDDDDDDDDDDDDDDDDD" },
            { id: "m5", role: "user" as const, text: "Turn 3 user EEEEEEEEEEEEEEEEEE" },
            { id: "m6", role: "char" as const, text: "Turn 3 char FFFFFFFFFFFFFFFFFF" },
            { id: "m7", role: "user" as const, text: "Turn 4 user GGGGGGGGGGGGGGGGGG" },
            { id: "m8", role: "char" as const, text: "Turn 4 char HHHHHHHHHHHHHHHHHH" },
            { id: "m9", role: "user" as const, text: "Turn 5 user IIIIIIIIIIIIIIIIII" },
            { id: "m10", role: "char" as const, text: "Turn 5 char JJJJJJJJJJJJJJJJJJ" },
            { id: "m11", role: "user" as const, text: "Turn 6 user KKKKKKKKKKKKKKKKKK" },
        ];
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 2000,
            rawBufferLowWaterTokens: 0,
            prefixFlushItems: 8,
            prefixFlushTokens: 1200,
            flowHighWaterCount: 10,
            flowLowWaterCount: 2,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 300_000,
        };

        // Turn A (t = 1_000_000): m1..m7 with e1, e2 covered -> cold prefix build commits [charter, e1, e2], anchor m5.
        const t1Data = makeMessages(allSpec.slice(0, 7));
        const e1 = makeEventFor("e1", t1Data.messages, ["m1", "m2"], { title: "E1", summary: `First ${secret}` });
        const e2 = makeEventFor("e2", t1Data.messages, ["m3", "m4"], { title: "E2", summary: "Second event" });
        const t1 = await selectMemory(
            makeSelectionInput({
                ...t1Data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { now: 1_000_000, policy },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage(secret)], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.placement?.rebuilt).toBe(true);
        expect(t1.placement?.rawBufferAnchorId).toBe("m5");
        expect(t1.placement?.cacheExpiryEstimate).toBeUndefined();

        // Turn B (t = 1_030_000, elapsed 30s < 300s): m1..m9, e3 covers m5..m6 -> fast reuse stages e3, buffers m5..m6.
        const t2Data = makeMessages(allSpec.slice(0, 9));
        const e3 = makeEventFor("e3", t2Data.messages, ["m5", "m6"], { title: "E3", summary: "Third event" });
        const t2 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { previous: t1.placement, now: 1_030_000, policy },
            }),
            { events: [e1, e2, e3], threads: [], pages: [charterPage(secret)], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.placement?.cacheExpiryEstimate).toEqual({
            expired: false,
            elapsedMs: 30_000,
            ttlMs: 300_000,
            source: "estimated",
        });
        expect(t2.placement?.coalescedMaintenance).toBeUndefined();
        expect(t2.placement?.coalescedCount).toBe(0);
        expect(t2.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m5", "m6"]);

        // Turn C (t = 1_330_000, elapsed 300s === ttlMs): m1..m11, e4 covers m7..m8.
        // Still below prefixFlushItems (2 < 8), flowHighWaterCount (4 <= 10), and rawBufferMaxTokens (120 <= 2000),
        // yet estimated TTL expiry forces BOTH raw buffer trim AND prefix rebuild (promoting e3, e4 + sweeping flow to lowWater=2) in ONE turn!
        const t3Data = makeMessages(allSpec);
        const e4 = makeEventFor("e4", t3Data.messages, ["m7", "m8"], { title: "E4", summary: "Fourth event" });
        const t3 = await selectMemory(
            makeSelectionInput({
                ...t3Data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { previous: t2.placement, now: 1_330_000, policy },
            }),
            { events: [e1, e2, e3, e4], threads: [], pages: [charterPage(secret)], facts: [], stage: [] },
        );
        expect(t3.type).toBe("selected");
        if (t3.type !== "selected") return;

        expect(t3.placement?.rebuilt).toBe(true);
        expect(t3.placement?.compactionCount).toBe(1);
        expect(t3.placement?.rawBufferTrimmed).toBe(true);
        expect(t3.placement?.rawBufferTrimCount).toBe(1);
        expect(t3.placement?.rawBufferTokens).toBe(0);
        expect(t3.placement?.rawBufferAnchorId).toBe("m9");
        expect(t3.bufferedCoveredEntries).toEqual([]);
        expect(t3.chats.slice(1).map((c) => c.memo)).toEqual(["m9", "m10", "m11"]);

        // Timeline swept down to flowLowWaterCount = 2 (the newest 2 settled events: e3, e4) while charter stays.
        const timelinePrefixIds = t3.placement?.prefixItems
            .filter((item) => item.lane === "flow" && item.reason === "timeline")
            .map((item) => item.id);
        expect([...(timelinePrefixIds ?? [])].sort()).toEqual(["e3", "e4"]);
        expect(t3.placement?.prefixFlowCount).toBe(2);
        // Rendered stable card stays chronological (E3 before E4) and demotes evicted E1/E2 out of full timeline summaries.
        expect(t3.chats[0].content).not.toContain("Second event");
        expect(t3.chats[0].content.indexOf("Third event")).toBeGreaterThan(-1);
        expect(t3.chats[0].content.indexOf("Fourth event")).toBeGreaterThan(t3.chats[0].content.indexOf("Third event"));

        expect(t3.placement?.cacheExpiryEstimate).toEqual({
            expired: true,
            elapsedMs: 300_000,
            ttlMs: 300_000,
            source: "estimated",
        });
        expect(t3.placement?.coalescedMaintenance).toEqual({
            reason: "estimated_ttl_expired",
            rawBufferCoalesced: true,
            timelineCompacted: true,
            tierPromoted: true,
        });
        expect(t3.placement?.coalescedCount).toBe(1);

        // Token count conservation: currentTokens equals exact sum of tag-stripped card + volatile + surviving raw history.
        const expectedTokens =
            t3.chats.reduce(
                (sum, chat) =>
                    sum + (chat.memo === "supaMemory" ? stripCardItemTags(chat.content).length : chat.content.length),
                0,
            ) + (t3.volatile ? stripCardItemTags(t3.volatile.content).length : 0);
        expect(t3.currentTokens).toBe(expectedTokens);

        // Privacy hygiene: PlacementSnapshot never leaks raw text or secrets.
        const serialized = JSON.stringify(t3.placement);
        expect(serialized).not.toContain(secret);
        expect(serialized).not.toContain("Turn 1 user");
    });

    it("trims buffered covered entries down to non-zero rawBufferLowWaterTokens on TTL expiry while preserving turn pairs", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "A".repeat(20) },
            { id: "m2", role: "char", text: "B".repeat(20) },
            { id: "m3", role: "user", text: "C".repeat(20) },
            { id: "m4", role: "char", text: "D".repeat(20) },
            { id: "m5", role: "user", text: "E".repeat(20) },
            { id: "m6", role: "char", text: "F".repeat(20) },
            { id: "m7", role: "user", text: "latest" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
        const previous = emptySnapshot({
            committedAt: 1_000_000,
            rawBufferAnchorId: "m1",
            rawBufferTokens: 80,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        });

        // 80 tokens buffered (m1..m4); low-water 50 keeps only newest pair (m3, m4 = 40 tokens) and drops (m1, m2).
        const selected = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: {
                    previous,
                    now: 1_400_000,
                    policy: {
                        rawBufferMaxTokens: 500,
                        rawBufferLowWaterTokens: 50,
                        coalesceMaintenance: true,
                        estimatedCacheTtlMs: 300_000,
                    },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") return;
        expect(selected.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m3", "m4"]);
        expect(selected.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5", "m6", "m7"]);
        expect(selected.placement?.rawBufferAnchorId).toBe("m3");
        expect(selected.placement?.rawBufferTokens).toBe(40);
        expect(selected.placement?.rawBufferTrimmed).toBe(true);
        expect(selected.placement?.rawBufferTrimCount).toBe(1);
        expect(selected.placement?.coalescedMaintenance?.reason).toBe("estimated_ttl_expired");
        expect(selected.placement?.coalescedMaintenance?.rawBufferCoalesced).toBe(true);
    });

    it("does not force prefix rebuild or raw buffer trim on TTL expiry when coalesceMaintenance is false, TTL is 0, or useDynamicSlot is false", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "Turn 1 user AAAAAAAAAAAAA" },
            { id: "m2", role: "char" as const, text: "Turn 1 char BBBBBBBBBBBBB" },
            { id: "m3", role: "user" as const, text: "Turn 2 user CCCCCCCCCCCCC" },
            { id: "m4", role: "char" as const, text: "Turn 2 char DDDDDDDDDDDDD" },
            { id: "m5", role: "user" as const, text: "Turn 3 user EEEEEEEEEEEEE" },
            { id: "m6", role: "char" as const, text: "Turn 3 char FFFFFFFFFFFFF" },
            { id: "m7", role: "user" as const, text: "Turn 4 user GGGGGGGGGGGGG" },
        ];
        const t1Data = makeMessages(allSpec.slice(0, 5));
        const e1 = makeEventFor("e1", t1Data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const t1 = await selectMemory(
            makeSelectionInput({
                ...t1Data,
                windowTurns: 1,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500 } },
            }),
            { events: [e1], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;

        const t2Data = makeMessages(allSpec);
        const e2 = makeEventFor("e2", t2Data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });

        // Case 1: coalesceMaintenance: false with elapsed >= ttlMs.
        const noCoalesce = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                placement: {
                    previous: t1.placement,
                    now: 2_000_000,
                    policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false, estimatedCacheTtlMs: 300_000 },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(noCoalesce.type).toBe("selected");
        if (noCoalesce.type !== "selected") return;
        expect(noCoalesce.placement?.rebuilt).toBe(false);
        expect(noCoalesce.chats[0].content).toBe(t1.chats[0].content);
        expect(noCoalesce.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m3", "m4"]);
        expect(noCoalesce.placement?.rawBufferTrimmed).toBe(false);
        expect(noCoalesce.placement?.coalescedMaintenance).toBeUndefined();
        expect(noCoalesce.placement?.coalescedCount).toBe(0);
        // Expiry estimate is still recorded for observability when TTL > 0.
        expect(noCoalesce.placement?.cacheExpiryEstimate).toEqual({
            expired: true,
            elapsedMs: 1_000_000,
            ttlMs: 300_000,
            source: "estimated",
        });

        // Case 2: estimatedCacheTtlMs: 0 disables TTL estimation and coalescing.
        const zeroTtl = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                placement: {
                    previous: t1.placement,
                    now: 2_000_000,
                    policy: { rawBufferMaxTokens: 500, coalesceMaintenance: true, estimatedCacheTtlMs: 0 },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(zeroTtl.type).toBe("selected");
        if (zeroTtl.type !== "selected") return;
        expect(zeroTtl.placement?.rebuilt).toBe(false);
        expect(zeroTtl.chats[0].content).toBe(t1.chats[0].content);
        expect(zeroTtl.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m3", "m4"]);
        expect(zeroTtl.placement?.rawBufferTrimmed).toBe(false);
        expect(zeroTtl.placement?.cacheExpiryEstimate).toBeUndefined();
        expect(zeroTtl.placement?.coalescedMaintenance).toBeUndefined();

        // Case 3: useDynamicSlot: false preserves legacy combined behavior without coalescing.
        const combined = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                useDynamicSlot: false,
                placement: {
                    previous: t1.placement,
                    now: 2_000_000,
                    policy: { rawBufferMaxTokens: 500, coalesceMaintenance: true, estimatedCacheTtlMs: 300_000 },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(combined.type).toBe("selected");
        if (combined.type !== "selected") return;
        expect(combined.volatile).toBeNull();
        expect(combined.placement?.rebuilt).toBe(false);
        expect(combined.placement?.coalescedMaintenance).toBeUndefined();
        expect(combined.bufferedCoveredEntries).toEqual([]);
    });

    it("never resurrects dropped entries or marks trimmed when forceTrim runs with nothing to trim", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "u1".padEnd(20, ".") },
            { id: "m2", role: "char", text: "c1".padEnd(20, ".") },
            { id: "m3", role: "user", text: "u2".padEnd(20, ".") },
            { id: "m4", role: "char", text: "c2".padEnd(20, ".") },
            { id: "m5", role: "user", text: "u3".padEnd(20, ".") },
            { id: "m6", role: "char", text: "c3".padEnd(20, ".") },
            { id: "m7", role: "user", text: "latest" },
        ]);
        const covered = coveredMessages([
            makeEventFor("e1", data.messages, ["m1", "m2"]),
            makeEventFor("e2", data.messages, ["m3", "m4"]),
        ]);
        const window = rawWindow(data.entries, { windowTurns: 1, covered });
        expect(window.start).toBe(4);

        // Anchor already at window.start (m5) with lowWater=0: 0 entries buffered, so forceTrim trims nothing.
        const atWindowZero = await selectRawBuffer({
            entries: data.entries,
            history: data.history,
            window,
            previousAnchorId: "m5",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0 },
            forceTrim: true,
            tokenizer: charTokenizer,
        });
        expect([...atWindowZero.buffered]).toEqual([]);
        expect(atWindowZero.trimmed).toBe(false);

        // Anchor at window.start (m5) with lowWater=40: MUST NOT resurrect already-dropped m3/m4 or mark trimmed.
        const atWindowLowWater = await selectRawBuffer({
            entries: data.entries,
            history: data.history,
            window,
            previousAnchorId: "m5",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 40 },
            forceTrim: true,
            tokenizer: charTokenizer,
        });
        expect([...atWindowLowWater.buffered]).toEqual([]);
        expect(atWindowLowWater.trimmed).toBe(false);

        // Anchor at m3 (only [2, 3] = 40 tokens buffered) with lowWater=80: MUST NOT resurrect dropped m1/m2 or mark trimmed.
        const belowLowWater = await selectRawBuffer({
            entries: data.entries,
            history: data.history,
            window,
            previousAnchorId: "m3",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 80 },
            forceTrim: true,
            tokenizer: charTokenizer,
        });
        expect([...belowLowWater.buffered].sort((a, b) => a - b)).toEqual([2, 3]);
        expect(belowLowWater.trimmed).toBe(false);

        // End-to-end TTL expiry in selectMemory when previous anchor is already at window.start (0 buffered entries):
        // must not mark rawBufferTrimmed/rawBufferCoalesced or increment rawBufferTrimCount.
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
        const cold = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0 } },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(cold.type).toBe("selected");
        if (cold.type !== "selected") return;
        expect(cold.placement?.rawBufferAnchorId).toBe("m5");
        expect(cold.placement?.rawBufferTrimCount).toBe(0);

        const afterTtl = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: {
                    previous: cold.placement,
                    now: 1_500_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, estimatedCacheTtlMs: 300_000 },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(afterTtl.type).toBe("selected");
        if (afterTtl.type !== "selected") return;
        expect(afterTtl.placement?.rawBufferTrimmed).toBe(false);
        expect(afterTtl.placement?.rawBufferTrimCount).toBe(0);
        expect(afterTtl.placement?.coalescedMaintenance?.rawBufferCoalesced).toBe(false);
    });

    it("never leaks retracted or edited records on TTL-coalesced rebuild", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "User turn 1 text" },
            { id: "m2", role: "char", text: "Char turn 1 text" },
            { id: "m3", role: "user", text: "User turn 2 text" },
            { id: "m4", role: "char", text: "Char turn 2 text" },
            { id: "m5", role: "user", text: "User turn 3 text" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "Secret Pact", summary: "OLD_PACT_FACT" });
        const t1 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500 } },
            }),
            { events: [e1], threads: [], pages: [charterPage("OLD_CHARTER_RULE")], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.chats[0].content).toContain("OLD_PACT_FACT");

        // Retract e1 and edit charter before TTL expires.
        const t2 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: {
                    previous: t1.placement,
                    now: 1_400_000,
                    policy: { rawBufferMaxTokens: 500, estimatedCacheTtlMs: 300_000 },
                },
            }),
            {
                events: [{ ...e1, status: "retracted" }],
                threads: [],
                pages: [charterPage("NEW_CHARTER_RULE")],
                facts: [],
                stage: [],
            },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;
        expect(t2.chats[0].content).toContain("NEW_CHARTER_RULE");
        expect(t2.chats[0].content).not.toContain("OLD_CHARTER_RULE");
        expect(t2.chats[0].content).not.toContain("OLD_PACT_FACT");
        expect(t2.volatile?.content ?? "").not.toContain("OLD_PACT_FACT");
        expect(t2.items.some((item) => item.id === "e1")).toBe(false);
    });
});

describe("prefix-rebuild coalescing and asymmetry invariant", () => {
    it("coalesces raw buffer trim onto a prefix rebuild without double-tokenizing buffered entries and keeps currentTokens exact", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "Turn 1 user AAAAAAAAAAAAAAAAAA" },
            { id: "m2", role: "char" as const, text: "Turn 1 char BBBBBBBBBBBBBBBBBB" },
            { id: "m3", role: "user" as const, text: "Turn 2 user CCCCCCCCCCCCCCCCCC" },
            { id: "m4", role: "char" as const, text: "Turn 2 char DDDDDDDDDDDDDDDDDD" },
            { id: "m5", role: "user" as const, text: "Turn 3 user EEEEEEEEEEEEEEEEEE" },
            { id: "m6", role: "char" as const, text: "Turn 3 char FFFFFFFFFFFFFFFFFF" },
            { id: "m7", role: "user" as const, text: "Turn 4 user GGGGGGGGGGGGGGGGGG" },
        ];
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 2000,
            rawBufferLowWaterTokens: 0,
            prefixFlushItems: 2,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 300_000,
        };

        // Turn 1: anchor m3, prefix has [charter, e1].
        const t1Data = makeMessages(allSpec.slice(0, 5));
        const e1 = makeEventFor("e1", t1Data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const t1 = await selectMemory(
            makeSelectionInput({ ...t1Data, windowTurns: 1, placement: { now: 1_000_000, policy } }),
            { events: [e1], threads: [], pages: [charterPage("Charter v1")], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.placement?.rawBufferAnchorId).toBe("m3");

        // Turn 2 (within TTL, 10s elapsed): charter is edited -> prefix invalidates & rebuilds while (m3, m4) are buffered!
        const t2Data = makeMessages(allSpec);
        const e2 = makeEventFor("e2", t2Data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
        const tokenizeCounts = new Map<OpenAIChat, number>();
        const countingTokenizer: MemoryTokenizer = {
            tokenizeChat: async (chat) => {
                tokenizeCounts.set(chat, (tokenizeCounts.get(chat) ?? 0) + 1);
                return chat.content.length;
            },
        };

        const t2 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                tokenizer: countingTokenizer,
                placement: { previous: t1.placement, now: 1_010_000, policy },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage("Charter v2 edited")], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;

        expect(t2.placement?.rebuilt).toBe(true);
        expect(t2.placement?.rawBufferTrimmed).toBe(true);
        expect(t2.placement?.rawBufferTrimCount).toBe(1);
        expect(t2.placement?.rawBufferTokens).toBe(0);
        expect(t2.placement?.rawBufferAnchorId).toBe("m5");
        expect(t2.bufferedCoveredEntries).toEqual([]);
        expect(t2.chats.slice(1).map((c) => c.memo)).toEqual(["m5", "m6", "m7"]);
        expect(t2.placement?.cacheExpiryEstimate?.expired).toBe(false);
        expect(t2.placement?.coalescedMaintenance).toMatchObject({
            reason: "prefix_rebuilt",
            rawBufferCoalesced: true,
        });
        expect(t2.placement?.coalescedCount).toBe(1);

        // Buffered entries m3 and m4 were tokenized at most ONCE (no double-tokenization across initial select + Trigger B + currentTokens).
        expect(tokenizeCounts.get(t2Data.history[2])).toBe(1);
        expect(tokenizeCounts.get(t2Data.history[3])).toBe(1);

        // currentTokens accurately reflects the post-Trigger-B dropped entries (with card tags stripped).
        const expectedTokens =
            t2.chats.reduce(
                (sum, chat) =>
                    sum + (chat.memo === "supaMemory" ? stripCardItemTags(chat.content).length : chat.content.length),
                0,
            ) + (t2.volatile ? stripCardItemTags(t2.volatile.content).length : 0);
        expect(t2.currentTokens).toBe(expectedTokens);
    });

    it("coalesces raw buffer trim on flush-threshold rebuild and sweeps flow timeline down to flowLowWaterCount", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "Turn 1 user AAAAAAAAAAAAA" },
            { id: "m2", role: "char" as const, text: "Turn 1 char BBBBBBBBBBBBB" },
            { id: "m3", role: "user" as const, text: "Turn 2 user CCCCCCCCCCCCC" },
            { id: "m4", role: "char" as const, text: "Turn 2 char DDDDDDDDDDDDD" },
            { id: "m5", role: "user" as const, text: "Turn 3 user EEEEEEEEEEEEE" },
            { id: "m6", role: "char" as const, text: "Turn 3 char FFFFFFFFFFFFF" },
            { id: "m7", role: "user" as const, text: "Turn 4 user GGGGGGGGGGGGG" },
            { id: "m8", role: "char" as const, text: "Turn 4 char HHHHHHHHHHHHH" },
            { id: "m9", role: "user" as const, text: "Turn 5 user IIIIIIIIIIIII" },
        ];
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 2000,
            rawBufferLowWaterTokens: 0,
            prefixFlushItems: 2,
            flowHighWaterCount: 10,
            flowLowWaterCount: 2,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 300_000,
        };

        const t1Data = makeMessages(allSpec.slice(0, 5));
        const e1 = makeEventFor("e1", t1Data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const t1 = await selectMemory(
            makeSelectionInput({
                ...t1Data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { now: 1_000_000, policy },
            }),
            { events: [e1], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;

        // Add e2 and e3 (2 newly settled flow events === prefixFlushItems: 2) within TTL -> triggers flush rebuild + raw trim + flow sweep to lowWater=2.
        const t2Data = makeMessages(allSpec);
        const e2 = makeEventFor("e2", t2Data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
        const e3 = makeEventFor("e3", t2Data.messages, ["m5", "m6"], { title: "E3", summary: "Third" });
        const t2 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                flowKeyLineEvents: 0,
                placement: { previous: t1.placement, now: 1_010_000, policy },
            }),
            { events: [e1, e2, e3], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;

        expect(t2.placement?.rebuilt).toBe(true);
        expect(t2.placement?.rawBufferTrimmed).toBe(true);
        expect(t2.placement?.coalescedMaintenance).toEqual({
            reason: "prefix_rebuilt",
            rawBufferCoalesced: true,
            timelineCompacted: true,
            tierPromoted: true,
        });
        expect(t2.placement?.coalescedCount).toBe(1);
        expect(t2.placement?.prefixFlowCount).toBe(2);
        expect(
            [
                ...(t2.placement?.prefixItems
                    .filter((i) => i.lane === "flow" && i.reason === "timeline")
                    .map((i) => i.id) ?? []),
            ].sort(),
        ).toEqual(["e2", "e3"]);
        expect(t2.chats[0].content).not.toContain("First");
        expect(t2.chats[0].content.indexOf("Second")).toBeGreaterThan(-1);
        expect(t2.chats[0].content.indexOf("Third")).toBeGreaterThan(t2.chats[0].content.indexOf("Second"));
        expect(t2.chats.slice(1).map((c) => c.memo)).toEqual(["m7", "m8", "m9"]);
    });

    it("preserves the asymmetry invariant: raw-history-only trim never forces a memory_prefix rebuild", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "A".repeat(40) },
            { id: "m2", role: "char" as const, text: "B".repeat(40) },
            { id: "m3", role: "user" as const, text: "C".repeat(40) },
            { id: "m4", role: "char" as const, text: "D".repeat(40) },
            { id: "m5", role: "user" as const, text: "E".repeat(40) },
            { id: "m6", role: "char" as const, text: "F".repeat(40) },
            { id: "m7", role: "user" as const, text: "G".repeat(40) },
            { id: "m8", role: "char" as const, text: "H".repeat(40) },
            { id: "m9", role: "user" as const, text: "I".repeat(40) },
        ];
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 100,
            rawBufferLowWaterTokens: 0,
            prefixFlushItems: 8,
            prefixFlushTokens: 1200,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 300_000,
        };

        // Turn 1: anchor m3, prefix = [charter, e1].
        const t1Data = makeMessages(allSpec.slice(0, 5));
        const e1 = makeEventFor("e1", t1Data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const t1 = await selectMemory(
            makeSelectionInput({ ...t1Data, windowTurns: 1, placement: { now: 1_000_000, policy } }),
            { events: [e1], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        const stableBefore = t1.chats[0].content;

        // Turn 2 (within TTL): m3..m6 are covered (160 tokens > rawBufferMaxTokens=100) so raw buffer trims!
        // Only 2 staged events (< prefixFlushItems=8) and charter unchanged -> memory_prefix MUST stay byte-identical!
        const t2Data = makeMessages(allSpec);
        const e2 = makeEventFor("e2", t2Data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
        const e3 = makeEventFor("e3", t2Data.messages, ["m5", "m6"], { title: "E3", summary: "Third" });
        const t2 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                placement: { previous: t1.placement, now: 1_020_000, policy },
            }),
            { events: [e1, e2, e3], threads: [], pages: [charterPage()], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;

        expect(t2.placement?.rawBufferTrimmed).toBe(true);
        expect(t2.placement?.rawBufferTrimCount).toBe(1);
        expect(t2.chats.slice(1).map((c) => c.memo)).toEqual(["m7", "m8", "m9"]);

        // Asymmetry: memory_prefix did NOT rebuild and stayed 100% byte-identical.
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.placement?.compactionCount).toBe(0);
        expect(t2.chats[0].content).toBe(stableBefore);
        expect(t2.placement?.coalescedMaintenance).toBeUndefined();
        expect(t2.placement?.coalescedCount).toBe(0);
    });

    it("does not mark rawBufferCoalesced or increment rawBufferTrimCount when prefix rebuilds with zero buffered raw entries or buffer already at low water", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "A".repeat(20) },
            { id: "m2", role: "char", text: "B".repeat(20) },
            { id: "m3", role: "user", text: "C".repeat(20) },
            { id: "m4", role: "char", text: "D".repeat(20) },
            { id: "m5", role: "user", text: "E".repeat(20) },
            { id: "m6", role: "char", text: "F".repeat(20) },
            { id: "m7", role: "user", text: "G".repeat(20) },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });

        // Case 1: Zero buffered entries (cold start anchor = m5). Edit charter to trigger prefix rebuild.
        const t1 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0 } },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage("v1")], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.placement?.rawBufferAnchorId).toBe("m5");

        const noBuffered = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: true },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage("v2")], facts: [], stage: [] },
        );
        expect(noBuffered.type).toBe("selected");
        if (noBuffered.type !== "selected") return;
        expect(noBuffered.placement?.rebuilt).toBe(true);
        expect(noBuffered.placement?.rawBufferTrimmed).toBe(false);
        expect(noBuffered.placement?.rawBufferTrimCount).toBe(0);
        expect(noBuffered.placement?.coalescedMaintenance?.rawBufferCoalesced).not.toBe(true);

        // Case 2: Buffered entries (m3, m4 = 40 tokens) already <= rawBufferLowWaterTokens (60): Trigger B trims 0 entries.
        const prevAtM3: PlacementSnapshot = {
            ...t1.placement!,
            rawBufferAnchorId: "m3",
            rawBufferTokens: 40,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };
        const alreadyAtLowWater = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                placement: {
                    previous: prevAtM3,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 60, coalesceMaintenance: true },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charterPage("v2")], facts: [], stage: [] },
        );
        expect(alreadyAtLowWater.type).toBe("selected");
        if (alreadyAtLowWater.type !== "selected") return;
        expect(alreadyAtLowWater.placement?.rebuilt).toBe(true);
        expect(alreadyAtLowWater.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m3", "m4"]);
        expect(alreadyAtLowWater.placement?.rawBufferTrimmed).toBe(false);
        expect(alreadyAtLowWater.placement?.rawBufferTrimCount).toBe(0);
        expect(alreadyAtLowWater.placement?.coalescedMaintenance).toBeUndefined();
    });

    it("reports timelineCompacted as false when a prefix rebuild had fewer flow events than flowLowWaterCount and trimmed no flow items", async () => {
        const flow = flowLaneOf([
            { id: "e1", order: 0, tier: "longTerm", fullLine: "[m:flow:e1] Turn 1: E1: First event" },
            { id: "e2", order: 1, tier: "longTerm", fullLine: "[m:flow:e2] Turn 2: E2: Second event" },
        ]);
        const required: Lane<LaneCandidate> = {
            lane: "required",
            target: 500,
            items: [
                {
                    lane: "required",
                    kind: "page",
                    id: "charter",
                    line: "[m:charter] Charter | overview: v1",
                    order: 0,
                    tier: "longTerm",
                    reason: "always",
                    score: 0,
                },
            ],
        };
        const policy: Partial<PlacementPolicy> = {
            flowHighWaterCount: 200,
            flowLowWaterCount: 160,
            coalesceMaintenance: true,
        };

        const first = await placedCard(
            charTokenizer,
            { maximum: 4000, lanes: [required, flow], useDynamicSlot: true },
            { now: 1_000_000, policy },
        );

        // Rebuild via forceRebuild (same 2 flow items, 2 < 160 lowWater, zero flow compaction).
        const rebuilt = await placedCard(
            charTokenizer,
            { maximum: 4000, lanes: [required, flow], useDynamicSlot: true },
            { previous: first.placement, now: 1_500_000, forceRebuild: true, policy },
        );

        expect(rebuilt.placement?.rebuilt).toBe(true);
        expect(rebuilt.placement?.prefixFlowCount).toBe(2);
        expect(rebuilt.placementRebuildDetail?.timelineCompacted).toBe(false);
    });

    it("allows the evidence lane to excerpt entries dropped by prefix-rebuild coalescing even without context-pressure trim", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "ancient obsidian lantern crypt" },
            { id: "m2", role: "char", text: "harbor tide rises" },
            { id: "m3", role: "user", text: "ok" },
            { id: "m4", role: "char", text: "ok" },
            { id: "m5", role: "user", text: "obsidian lantern crypt" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "Lantern", summary: "Found the lantern." });

        // Cold build on Turn 1 with charter v1 (anchor m1 if m1..m2 were uncovered, so simulate prior anchor m1 with committed charter).
        const t1 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500 } },
            }),
            { events: [], threads: [], pages: [charterPage("Charter v1")], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.placement?.rawBufferAnchorId).toBe("m1");

        // Turn 2 (within TTL, roomy maxContextTokens=20000): e1 now covers m1..m2 (buffered initially),
        // charter edits to v2 -> prefix rebuilds -> Trigger B coalesces trim of m1..m2!
        // Because m1..m2 leave raw history, evidence MUST be able to excerpt them even with zero context-pressure trim.
        const t2 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                maxContextTokens: 20_000,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: true },
                },
            }),
            { events: [e1], threads: [], pages: [charterPage("Charter v2")], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;

        // m1 and m2 left raw history via Trigger B coalescing.
        expect(t2.placement?.coalescedMaintenance?.reason).toBe("prefix_rebuilt");
        expect(t2.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5"]);
        const evidenceIds = t2.items.filter((item) => item.lane === "evidence").map((item) => item.id);
        expect(evidenceIds.some((id) => id === "m1" || id === "m2")).toBe(true);
    });
});

describe("Pass 2 evidence rebuild and rollback safety with coalescing", () => {
    it("exposes coalesced-dropped entries to Pass 2 evidence and preserves coalesced telemetry on both accepted and discarded Pass 2", async () => {
        // m1..m2 are covered & buffered initially (Trigger B drops them); m3..m4 are uncovered (context pressure trims m3);
        // m5..m7 are the protected window (windowTurns=1).
        const data = makeMessages([
            { id: "m1", role: "user", text: "cobalt astrolabe vault " + "x".repeat(25) },
            { id: "m2", role: "char", text: "quiet tide shifts " + "y".repeat(25) },
            { id: "m3", role: "user", text: "amber compass tower " + "z".repeat(40) },
            { id: "m4", role: "char", text: "harbor wind blows " + "w".repeat(160) },
            { id: "m5", role: "user", text: "ok" },
            { id: "m6", role: "char", text: "ok" },
            { id: "m7", role: "user", text: "cobalt astrolabe amber compass" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], {
            title: "Astrolabe",
            summary: "Found cobalt astrolabe.",
        });

        // Turn 1: anchor m1, charter v1 committed.
        const t1 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 800,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: { now: 1_000_000, policy: { rawBufferMaxTokens: 500 } },
            }),
            { events: [], threads: [], pages: [charterPage("Charter v1")], facts: [], stage: [] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.placement?.rawBufferAnchorId).toBe("m1");

        // Measure unconstrained Trigger B selection (charter edited to v2, e1 covers m1..m2, evidence off to know Pass 1 size).
        const basePass1 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 800,
                maxContextTokens: 10_000,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                flowEvents: 0,
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: true },
                },
            }),
            { events: [e1], threads: [], pages: [charterPage("Charter v2")], facts: [], stage: [] },
        );
        expect(basePass1.type).toBe("selected");
        if (basePass1.type !== "selected") return;
        expect(basePass1.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5", "m6", "m7"]);

        // Accepted Pass 2: pressure trims uncovered m3 (60 chars), leaving plenty of room for Pass 2 evidence.
        const accepted = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 800,
                maxContextTokens: 2000,
                extraTokens: 2000 - basePass1.currentTokens + 15,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: true },
                },
            }),
            { events: [e1], threads: [], pages: [charterPage("Charter v2")], facts: [], stage: [] },
        );
        expect(accepted.type).toBe("selected");
        if (accepted.type !== "selected") return;
        expect(accepted.gapTokens).toBeGreaterThan(0);
        const acceptedEvidenceIds = accepted.items.filter((item) => item.lane === "evidence").map((item) => item.id);
        expect(acceptedEvidenceIds).toContain("m3");
        // Pass 2 saw coalesced-dropped m1/m2 as well as trimmed m3.
        expect(acceptedEvidenceIds.some((id) => id === "m1" || id === "m2")).toBe(true);
        expect(accepted.placement?.cacheExpiryEstimate).toEqual({
            expired: false,
            elapsedMs: 10_000,
            ttlMs: 300_000,
            source: "estimated",
        });
        expect(accepted.placement?.coalescedMaintenance).toMatchObject({
            reason: "prefix_rebuilt",
            rawBufferCoalesced: true,
        });
        expect(accepted.placement?.coalescedCount).toBe(1);
        expect(accepted.placement?.rawBufferTrimmed).toBe(true);
        expect(accepted.placement?.rawBufferTrimCount).toBe(1);

        // Discarded Pass 2: trim BOTH uncovered m3 and m4 so Pass 1 barely fits (0 tokens spare),
        // making Pass 2's added evidence fail to fit and roll back to Pass 1.
        const m3AndM4Tokens = data.history[2].content.length + data.history[3].content.length;
        const discarded = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 800,
                maxContextTokens: 2000,
                extraTokens: 2000 - (basePass1.currentTokens - m3AndM4Tokens),
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: true },
                },
            }),
            { events: [e1], threads: [], pages: [charterPage("Charter v2")], facts: [], stage: [] },
        );
        expect(discarded.type).toBe("selected");
        if (discarded.type !== "selected") return;
        // Pass 2 was discarded, so evidence items were rolled back while Pass 1's fit and coalesced telemetry survived.
        expect(discarded.items.filter((item) => item.lane === "evidence")).toEqual([]);
        expect(discarded.chats.slice(1).map((c) => c.memo)).toEqual(["m5", "m6", "m7"]);
        expect(discarded.placement?.cacheExpiryEstimate).toEqual({
            expired: false,
            elapsedMs: 10_000,
            ttlMs: 300_000,
            source: "estimated",
        });
        expect(discarded.placement?.coalescedMaintenance).toMatchObject({
            reason: "prefix_rebuilt",
            rawBufferCoalesced: true,
        });
        expect(discarded.placement?.coalescedCount).toBe(1);
        expect(discarded.placement?.rawBufferTrimmed).toBe(true);
        expect(discarded.placement?.rawBufferTrimCount).toBe(1);
    });

    it("refreshes midTerm in place on midTerm changes/drops without compacting longTerm timeline or force-trimming rawBuffer", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "Turn 1 user AAAAAAAAAAAAA" },
            { id: "m2", role: "char" as const, text: "Turn 1 char BBBBBBBBBBBBB" },
            { id: "m3", role: "user" as const, text: "Turn 2 user CCCCCCCCCCCCC" },
            { id: "m4", role: "char" as const, text: "Turn 2 char DDDDDDDDDDDDD" },
            { id: "m5", role: "user" as const, text: "Turn 3 user EEEEEEEEEEEEE" },
            { id: "m6", role: "char" as const, text: "Turn 3 char FFFFFFFFFFFFF" },
            { id: "m7", role: "user" as const, text: "Turn 4 user GGGGGGGGGGGGG" },
        ];
        const t1Data = makeMessages(allSpec.slice(0, 5));
        const t2Data = makeMessages(allSpec);
        const e1 = makeEventFor("e1", t2Data.messages, ["m1", "m2"], { summary: "First event" });
        const e2 = makeEventFor("e2", t2Data.messages, ["m3", "m4"], { summary: "Second event" });
        const makeAda = (invText?: string): MemoryPage =>
            page("ada", {
                type: "character",
                title: "Ada",
                contextMode: "always",
                sections: [section("identity", "Harbor archivist"), section("currentState", "On watch")],
                entries: invText
                    ? [
                          {
                              id: "inv-1",
                              slot: "inventory",
                              label: "Key",
                              text: invText,
                              pinned: true,
                              updatedAt: 1,
                              provenance: [],
                              sources: [],
                              locked: false,
                          },
                      ]
                    : [],
            });
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 500,
            rawBufferLowWaterTokens: 0,
            flowHighWaterCount: 10,
            flowLowWaterCount: 1,
            coalesceMaintenance: true,
            estimatedCacheTtlMs: 300_000,
        };

        // Turn 1: establishes longTerm (Ada identity + e1), midTerm (Ada inventory), and rawBufferAnchorId = m3.
        const t1 = await selectMemory(
            makeSelectionInput({
                ...t1Data,
                windowTurns: 1,
                placement: { now: 1_000_000, policy },
            }),
            { events: [e1], threads: [], pages: [makeAda("Brass key")], facts: [], stage: ["ada"] },
        );
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.chats[0].content).toContain("Harbor archivist");
        expect(t1.midTerm?.content).toContain("Brass key");

        // Turn 2: advance conversation so m3..m4 become covered & buffered in rawBuffer, AND mutate ONLY Ada's midTerm inventory.
        // longTerm must stay byte-identical, timeline must NOT compact, and rawBuffer must NOT force-trim!
        const t2 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                placement: { previous: t1.placement, now: 1_010_000, policy },
            }),
            { events: [e1, e2], threads: [], pages: [makeAda("Silver compass")], facts: [], stage: ["ada"] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.placement?.longTermRebuilt).toBe(false);
        expect(t2.placement?.midTermRebuilt).toBe(false);
        expect(t2.placement?.rebuildScope).toBe("none");
        expect(t2.placement?.rebuildReason).toBe("none");
        expect(t2.placement?.compactionCount).toBe(t1.placement?.compactionCount);
        expect(t2.placement?.rawBufferTrimmed).toBe(false);
        expect(t2.placement?.coalescedMaintenance).toBeUndefined();
        expect(t2.chats[0].content).toBe(t1.chats[0].content);
        expect(t2.midTerm?.content).toContain("Silver compass");
        expect(t2.midTerm?.content).not.toContain("Brass key");
        expect(t2.bufferedCoveredEntries.map((e) => e.memo)).toEqual(["m3", "m4"]);

        // Turn 3: Ada's midTerm inventory is removed completely -> dropped immediately with zero stale leak,
        // while longTerm and rawBuffer remain intact!
        const t3 = await selectMemory(
            makeSelectionInput({
                ...t2Data,
                windowTurns: 1,
                placement: { previous: t2.placement, now: 1_020_000, policy },
            }),
            { events: [e1, e2], threads: [], pages: [makeAda(undefined)], facts: [], stage: ["ada"] },
        );
        expect(t3.type).toBe("selected");
        if (t3.type !== "selected") return;
        expect(t3.placement?.rebuilt).toBe(false);
        expect(t3.placement?.longTermRebuilt).toBe(false);
        expect(t3.placement?.midTermRebuilt).toBe(false);
        expect(t3.placement?.rebuildScope).toBe("none");
        expect(t3.placement?.rawBufferTrimmed).toBe(false);
        expect(t3.chats[0].content).toBe(t1.chats[0].content);
        expect(t3.midTerm).toBeNull();
        expect([t3.chats.map((c) => c.content).join("\n"), t3.volatile?.content ?? ""].join("\n")).not.toContain(
            "Silver compass",
        );
        expect(t3.bufferedCoveredEntries.map((e) => e.memo)).toEqual(["m3", "m4"]);
    });

    it("retrim keeps the decided memory card while restoring or yielding buffered and uncovered history", async () => {
        const spec = [
            { id: "m1", role: "user" as const, text: "covered-one-" + "a".repeat(30) },
            { id: "m2", role: "char" as const, text: "covered-two-" + "b".repeat(30) },
            { id: "m3", role: "user" as const, text: "uncovered-mid-" + "c".repeat(60) },
            { id: "m4", role: "char" as const, text: "reply-mid" },
            { id: "m5", role: "user" as const, text: "window-turn" },
            { id: "m6", role: "char" as const, text: "window-reply" },
            { id: "m7", role: "user" as const, text: "latest-turn" },
        ];
        const data = makeMessages(spec);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], {
            title: "Arrival",
            summary: "Met at the dock.",
            createdRevision: 1,
        });
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [section("identity", "Harbor archivist")],
            entries: [],
        });
        const policy: Partial<PlacementPolicy> = {
            rawBufferMaxTokens: 300,
            rawBufferLowWaterTokens: 200,
            coalesceMaintenance: true,
        };
        const baseInput = makeSelectionInput({
            ...data,
            windowTurns: 1,
            maxContextTokens: 800,
            memoryBudgetTokens: 400,
            flowKeyLineEvents: 0,
            laneTargets: { flow: 200, pages: 200, events: 0, evidence: 0, threads: 0 },
            placement: { now: 1_000_000, policy },
        });
        const records = { events: [e1], threads: [], pages: [ada], facts: [], stage: ["ada"] };

        // Start with a baseline that fits everything to measure exact headroom.
        const roomy = await selectMemoryWithCoalesce(baseInput, records);
        expect(roomy.selection.type).toBe("selected");
        if (roomy.selection.type !== "selected") return;
        const fullTokens = roomy.selection.currentTokens;
        expect(roomy.selection.chats[0].memo).toBe("supaMemory");
        expect(roomy.selection.bufferedCoveredEntries.map((e) => e.memo)).toEqual(["m1", "m2"]);
        expect(roomy.selection.chats.map((e) => e.memo)).toContain("m3");
        expect(roomy.selection.gapTokens).toBe(0);

        // Now start tight enough (extra +120 tokens) to yield buffered m1..m2 and drop uncovered m3.
        const tight = await selectMemoryWithCoalesce(
            { ...baseInput, currentTokens: baseInput.currentTokens + (800 - fullTokens) + 120 },
            records,
        );
        expect(tight.selection.type).toBe("selected");
        expect(tight.retrim).toBeTypeOf("function");
        if (tight.selection.type !== "selected" || !tight.retrim) return;
        expect(tight.selection.chats[0].memo).toBe("supaMemory");
        expect(tight.selection.bufferedCoveredEntries).toHaveLength(0);
        expect(tight.selection.chats.map((e) => e.memo)).not.toContain("m3");
        expect(tight.selection.gapTokens).toBeGreaterThan(0);
        expect(tight.selection.coverage).toBe("gap");

        // Releasing those 120 tokens via retrim restores both buffered covered entries and uncovered m3
        // while keeping the exact decided memory card entry intact.
        const restored = await tight.retrim(-120);
        expect(restored.type).toBe("selected");
        if (restored.type !== "selected") return;
        expect(restored.chats[0]).toBe(tight.selection.chats[0]);
        expect(restored.bufferedCoveredEntries.map((e) => e.memo)).toEqual(["m1", "m2"]);
        expect(restored.chats.map((e) => e.memo)).toContain("m3");
        expect(restored.gapTokens).toBe(0);
        expect(restored.coverage).toBe("covered");
        expect(restored.placement?.rawBufferAnchorId).toBe("m1");
        expect(restored.placement?.rawBufferTokens).toBeGreaterThan(0);

        // Growing later by +120 trims again cleanly without mutating the memory card.
        const regrown = await tight.retrim(120);
        expect(regrown.type).toBe("selected");
        if (regrown.type !== "selected") return;
        expect(regrown.chats[0]).toBe(tight.selection.chats[0]);
        expect(regrown.bufferedCoveredEntries).toHaveLength(0);
        expect(regrown.chats.map((e) => e.memo)).not.toContain("m3");
        expect(regrown.gapTokens).toBeGreaterThan(0);
        expect(regrown.coverage).toBe("gap");
    });
});
