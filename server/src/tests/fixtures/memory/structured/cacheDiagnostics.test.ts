// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenAIChat } from "../../../../../../shared/openai.ts";
import { itemTag, type MemoryManifestItem } from "../../../../../../shared/structuredMemory.ts";

const uuidState = vi.hoisted(() => ({ next: null as number | null }));

// Keep `node:crypto` intact, allowing the replay determinism test to seed `randomUUID` so
// tie-breaking of equal-priority records cannot vary between runs.
vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    return {
        ...actual,
        randomUUID: () => {
            if (uuidState.next === null) return actual.randomUUID();
            const seq = (++uuidState.next).toString(16).padStart(12, "0");
            return `00000000-0000-4000-8000-${seq}` as `${string}-${string}-${string}-${string}-${string}`;
        },
    };
});
import {
    classifyPromptEntries,
    compareMemoryItems,
    comparePromptRequests,
    extractTaggedMemoryItems,
    normalizeRelativeTimeText,
    toClaudeWireBody,
    toOpenAIWireBody,
    type PromptSnapshot,
    type PromptTokenizer,
    type TrackedMemoryItem,
} from "./cacheDiagnostics.ts";
import { runCacheReplay } from "./cacheReplay.ts";
import { createStubTokenizers } from "./harness.ts";

/** Deterministic content-sensitive tokenizer mapping each whitespace-separated word to a stable 32-bit ID. */
function createWordTokenizer(): PromptTokenizer {
    const hashWord = (word: string): number => {
        let hash = 2166136261;
        for (let i = 0; i < word.length; i++) {
            hash ^= word.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return hash >>> 0;
    };
    const encode = async (text: string): Promise<number[]> => {
        const trimmed = text.trim();
        if (!trimmed) return [];
        return trimmed.split(/\s+/).map(hashWord);
    };
    return {
        encode,
        count: async (text) => (await encode(text)).length,
    };
}

/** Generates a text block containing exactly `count` distinct word tokens for `createWordTokenizer`. */
function makeTokens(prefix: string, count: number): string {
    return Array.from({ length: count }, (_, i) => `${prefix}_${i}`).join(" ");
}

function manifestItem(
    overrides: Partial<MemoryManifestItem> & Pick<MemoryManifestItem, "id" | "lane">,
): MemoryManifestItem {
    return {
        kind:
            overrides.lane === "pages" || overrides.lane === "required"
                ? "page"
                : overrides.lane === "threads"
                  ? "thread"
                  : overrides.lane === "evidence"
                    ? "evidence"
                    : "event",
        tokens: 10,
        reason: "selected",
        verified: true,
        ...overrides,
    };
}

function tracked(
    overrides: Partial<TrackedMemoryItem> & Pick<TrackedMemoryItem, "id" | "lane" | "rawHash">,
): TrackedMemoryItem {
    return {
        kind:
            overrides.lane === "pages" || overrides.lane === "required"
                ? "page"
                : overrides.lane === "threads"
                  ? "thread"
                  : "event",
        reason: "selected",
        entryIndex: 0,
        lineIndex: 0,
        part: "prefix",
        normalizedHash: overrides.rawHash,
        tokens: 10,
        ...overrides,
    };
}

describe("structured memory cache diagnostics", () => {
    describe("relative time normalization and tagged memory item tracking", () => {
        it("normalizes turn-distance prefixes and relative day labels while keeping fixed content", () => {
            expect(normalizeRelativeTimeText("1 turn ago: (today) Harbor meeting")).toBe("Harbor meeting");
            expect(normalizeRelativeTimeText("17 turns ago: (yesterday) Harbor meeting")).toBe("Harbor meeting");
            expect(normalizeRelativeTimeText("4 turns ago: (3 days ago, 2025-03-31) Harbor meeting")).toBe(
                "(2025-03-31) Harbor meeting",
            );
            expect(normalizeRelativeTimeText("12 turns ago: (2 weeks ago, 2025-03-31) Harbor meeting")).toBe(
                "(2025-03-31) Harbor meeting",
            );
            expect(normalizeRelativeTimeText("(same day) Lantern lit")).toBe("Lantern lit");
            expect(normalizeRelativeTimeText("(3 months ago) Lantern lit")).toBe("Lantern lit");
            expect(normalizeRelativeTimeText("(2 years ago) Lantern lit")).toBe("Lantern lit");
            expect(normalizeRelativeTimeText("  Plain   fact   text  ")).toBe("Plain fact text");
        });

        it("extracts tagged items across prefix and volatile parts without leaking raw text", () => {
            const secret = "TOP-SECRET-PASSPHRASE-9942";
            const items: MemoryManifestItem[] = [
                manifestItem({ id: "p1", lane: "required", tokens: 25, reason: "always" }),
                manifestItem({ id: "ev1", lane: "flow", tokens: 18, reason: "timeline" }),
                manifestItem({ id: "ev1", lane: "events", tokens: 30, reason: "similar" }),
                manifestItem({ id: "t1", lane: "threads", tokens: 0, reason: "open" }),
            ];
            const formated: OpenAIChat[] = [
                { role: "system", content: "Static prompt instructions." },
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        "Current facts:",
                        `${itemTag({ lane: "required", id: "p1" })} Mina holds ${secret}`,
                        `${itemTag({ lane: "flow", id: "ev1" })} 1 turn ago: (today) Bridge crossing ${secret}`,
                    ].join("\n"),
                },
                { role: "user", content: "Earlier user message" },
                { role: "assistant", content: "Earlier assistant reply" },
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        "Earlier events:",
                        `${itemTag({ lane: "events", id: "ev1" })} (3 days ago) Bridge crossing details ${secret}`,
                        `[m:not-a-manifest-item] Unrelated bracket text`,
                        `${itemTag({ lane: "threads", id: "t1" })} Keep promise ${itemTag({ lane: "threads", id: "t1" })} ${secret}`,
                    ].join("\n"),
                },
                { role: "user", content: "Latest user question" },
            ];

            const extracted = extractTaggedMemoryItems(formated, items, {
                tokenizeLine: (line) => line.trim().split(/\s+/).length,
            });

            expect(extracted).toHaveLength(4);
            expect(extracted.map(({ lane, id, part, tokens }) => ({ lane, id, part, tokens }))).toEqual([
                { lane: "required", id: "p1", part: "prefix", tokens: 25 },
                { lane: "flow", id: "ev1", part: "prefix", tokens: 18 },
                { lane: "events", id: "ev1", part: "volatile", tokens: 30 },
                { lane: "threads", id: "t1", part: "volatile", tokens: 3 },
            ]);
            for (const row of extracted) {
                expect(row.rawHash).toMatch(/^[0-9a-f]{64}$/);
                expect(row.normalizedHash).toMatch(/^[0-9a-f]{64}$/);
            }
            // No raw memory text or secret may ever appear in serialized diagnostics.
            const serialized = JSON.stringify(extracted);
            expect(serialized).not.toContain(secret);
            expect(serialized).not.toContain("Bridge crossing");
            expect(serialized).not.toContain("Keep promise");
        });

        it("classifies unchanged, order_only, relative_time_only, content_changed, added, and excluded accurately", () => {
            const baseItems: MemoryManifestItem[] = [
                manifestItem({ id: "a", lane: "required", tokens: 40 }),
                manifestItem({ id: "b", lane: "required", tokens: 50 }),
                manifestItem({ id: "c", lane: "required", tokens: 60 }),
                manifestItem({ id: "rt1", lane: "flow", tokens: 22 }),
                manifestItem({ id: "rt2", lane: "events", tokens: 24 }),
                manifestItem({ id: "rt3", lane: "events", tokens: 26 }),
                manifestItem({ id: "edit", lane: "pages", tokens: 35 }),
                manifestItem({ id: "drop", lane: "threads", tokens: 77 }),
                manifestItem({ id: "movePart", lane: "pages", tokens: 33 }),
            ];
            const prevFormated: OpenAIChat[] = [
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        `${itemTag({ lane: "required", id: "a" })} Alpha line`,
                        `${itemTag({ lane: "required", id: "b" })} Beta line`,
                        `${itemTag({ lane: "required", id: "c" })} Gamma line`,
                        `${itemTag({ lane: "flow", id: "rt1" })} 1 turn ago: (today) Harbor watch`,
                        `${itemTag({ lane: "pages", id: "movePart" })} Lantern keeper note`,
                    ].join("\n"),
                },
                { role: "user", content: "Past turn" },
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        `${itemTag({ lane: "events", id: "rt2" })} (yesterday) Gate opened`,
                        `${itemTag({ lane: "events", id: "rt3" })} (3 days ago, 2025-03-31) Bell rang`,
                        `${itemTag({ lane: "pages", id: "edit" })} Secret room: locked`,
                        `${itemTag({ lane: "threads", id: "drop" })} Find the compass (open)`,
                    ].join("\n"),
                },
                { role: "user", content: "Current turn" },
            ];

            const currItems: MemoryManifestItem[] = [
                manifestItem({ id: "c", lane: "required", tokens: 60 }),
                manifestItem({ id: "a", lane: "required", tokens: 40 }),
                manifestItem({ id: "b", lane: "required", tokens: 50 }),
                manifestItem({ id: "rt1", lane: "flow", tokens: 23 }),
                manifestItem({ id: "rt2", lane: "events", tokens: 25 }),
                manifestItem({ id: "rt3", lane: "events", tokens: 27 }),
                manifestItem({ id: "edit", lane: "pages", tokens: 38 }),
                manifestItem({ id: "movePart", lane: "pages", tokens: 33 }),
                manifestItem({ id: "newItem", lane: "events", tokens: 45 }),
            ];
            const currFormated: OpenAIChat[] = [
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        // `c` jumped ahead of `a, b`: LIS retains `a, b` and flags `c` as order_only.
                        `${itemTag({ lane: "required", id: "c" })} Gamma line`,
                        `${itemTag({ lane: "required", id: "a" })} Alpha line`,
                        `${itemTag({ lane: "required", id: "b" })} Beta line`,
                        `${itemTag({ lane: "flow", id: "rt1" })} 17 turns ago: (yesterday) Harbor watch`,
                    ].join("\n"),
                },
                { role: "user", content: "Past turn" },
                {
                    role: "system",
                    memo: "supaMemory",
                    content: [
                        `${itemTag({ lane: "events", id: "rt2" })} (3 days ago) Gate opened`,
                        `${itemTag({ lane: "events", id: "rt3" })} (2 weeks ago, 2025-03-31) Bell rang`,
                        `${itemTag({ lane: "pages", id: "edit" })} Secret room: unlocked with brass key`,
                        // `movePart` kept identical text but moved from prefix to volatile.
                        `${itemTag({ lane: "pages", id: "movePart" })} Lantern keeper note`,
                        `${itemTag({ lane: "events", id: "newItem" })} Brand new discovery`,
                    ].join("\n"),
                },
                { role: "user", content: "Next turn" },
            ];

            const prevTracked = extractTaggedMemoryItems(prevFormated, baseItems);
            const currTracked = extractTaggedMemoryItems(currFormated, currItems);
            const diff = compareMemoryItems(prevTracked, currTracked);

            const byId = Object.fromEntries(diff.items.map((entry) => [entry.id, entry.category]));
            expect(byId).toEqual({
                c: "order_only",
                a: "unchanged",
                b: "unchanged",
                rt1: "relative_time_only",
                rt2: "relative_time_only",
                rt3: "relative_time_only",
                edit: "content_changed",
                movePart: "order_only",
                newItem: "added",
            });
            expect(diff.counts).toEqual({
                unchanged: 2,
                order_only: 2,
                relative_time_only: 3,
                content_changed: 1,
                added: 1,
                excluded: 1,
            });
            expect(diff.tokens).toEqual({
                unchanged: 40 + 50,
                order_only: 60 + 33,
                relative_time_only: 23 + 25 + 27,
                content_changed: 38,
                added: 45,
                // Excluded tokens must come from the previous turn's token count (77).
                excluded: 77,
            });
            expect(diff.excludedItems).toEqual([
                {
                    id: "drop",
                    kind: "thread",
                    lane: "threads",
                    reason: "selected",
                    part: "volatile",
                    tokens: 77,
                },
            ]);
            // Privacy check: comparison structure must never contain raw text.
            const serialized = JSON.stringify(diff);
            expect(serialized).not.toContain("Secret room");
            expect(serialized).not.toContain("Find the compass");
            expect(serialized).not.toContain("Lantern keeper");
        });

        it("tracks the same record ID independently across flow and events lanes and preserves previous excluded tokens", () => {
            const prev: TrackedMemoryItem[] = [
                tracked({ id: "ev-shared", lane: "flow", part: "prefix", rawHash: "h-flow", tokens: 15 }),
                tracked({ id: "ev-shared", lane: "events", part: "volatile", rawHash: "h-events", tokens: 95 }),
            ];
            const curr: TrackedMemoryItem[] = [
                tracked({ id: "ev-shared", lane: "flow", part: "prefix", rawHash: "h-flow", tokens: 18 }),
            ];

            const diff = compareMemoryItems(prev, curr);
            expect(diff.items).toEqual([
                expect.objectContaining({ id: "ev-shared", lane: "flow", category: "unchanged", tokens: 18 }),
            ]);
            expect(diff.excludedItems).toEqual([
                expect.objectContaining({ id: "ev-shared", lane: "events", tokens: 95 }),
            ]);
            expect(diff.tokens.excluded).toBe(95);
            expect(diff.tokens.unchanged).toBe(18);
        });
    });

    describe("wire body formatting", () => {
        it("formats Anthropic system blocks, merges same-role turns, handles late system prompts, and caps cache breakpoints at 4", () => {
            const formated: OpenAIChat[] = [
                { role: "system", content: "  System part 1  ", cachePoint: true },
                { role: "system", content: "   ", cachePoint: true },
                { role: "system", content: "System part 2", cachePoint: true },
                { role: "function", content: "ignored function output" },
                { role: "assistant", content: "Opening greeting", cachePoint: true },
                { role: "user", content: "Turn 1 user", cachePoint: true },
                { role: "user", content: "   ", cachePoint: true },
                { role: "assistant", content: "Turn 1 assistant", cachePoint: true },
                { role: "system", memo: "supaMemory", content: "Volatile memory block" },
                { role: "user", content: "Turn 2 user", cachePoint: true },
            ];

            const body = toClaudeWireBody(formated, "claude-sonnet-4-5");

            expect(body.model).toBe("claude-sonnet-4-5");
            expect(body.system?.map((b) => b.text)).toEqual(["System part 1", "System part 2"]);
            // Assistant-first conversation must prepend synthetic "Start" user message.
            expect(body.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "Start" }] });
            expect(body.messages[1].role).toBe("assistant");
            expect(body.messages[1].content.map((b) => b.text)).toEqual(["Opening greeting"]);
            expect(body.messages[2].role).toBe("user");
            expect(body.messages[2].content.map((b) => b.text)).toEqual(["Turn 1 user"]);
            expect(body.messages[3].role).toBe("assistant");
            expect(body.messages[3].content.map((b) => b.text)).toEqual(["Turn 1 assistant"]);
            // Late system entry becomes a user block prefixed with "System: " merged with the following user turn.
            expect(body.messages[4].role).toBe("user");
            expect(body.messages[4].content.map((b) => b.text)).toEqual([
                "System: Volatile memory block",
                "Turn 2 user",
            ]);

            // limitCacheControls keeps first breakpoint + last 3 breakpoints = 4 total.
            const allBlocks = [...(body.system ?? []), ...body.messages.flatMap((m) => m.content)];
            const markedTexts = allBlocks.filter((b) => b.cache_control !== undefined).map((b) => b.text);
            expect(markedTexts).toHaveLength(4);
            expect(markedTexts).toEqual(["System part 1", "Turn 1 user", "Turn 1 assistant", "Turn 2 user"]);
        });

        it("moves system-only input into user turns on Anthropic and preserves OpenAI wire roles", () => {
            const systemOnly: OpenAIChat[] = [
                { role: "system", content: "Only system A", cachePoint: true },
                { role: "system", content: "Only system B" },
            ];
            const claude = toClaudeWireBody(systemOnly, "claude-sonnet-4-5");
            expect(claude.system).toBeUndefined();
            expect(claude.messages).toEqual([
                {
                    role: "user",
                    content: [
                        { type: "text", text: "Only system A", cache_control: { type: "ephemeral" } },
                        { type: "text", text: "Only system B" },
                    ],
                },
            ]);

            const openai = toOpenAIWireBody(
                [
                    { role: "system", content: "Sys" },
                    { role: "function", content: "Drop me" },
                    { role: "user", content: "Hello", name: "Alice" },
                    { role: "assistant", content: "Hi" },
                ],
                "gpt-4.1",
            );
            expect(openai).toEqual({
                model: "gpt-4.1",
                messages: [
                    { role: "system", content: "Sys" },
                    { role: "user", content: "Hello", name: "Alice" },
                    { role: "assistant", content: "Hi" },
                ],
            });
        });
    });

    describe("prompt request comparison, cache simulation, and pricing", () => {
        const tokenizer = createWordTokenizer();

        it("simulates Anthropic explicit breakpoints, minCacheTokens threshold, and token conservation", async () => {
            const staticText = makeTokens("sys", 1200);
            const turn1User = makeTokens("u1", 200);
            const turn1Assistant = makeTokens("a1", 200);
            const turn2User = makeTokens("u2", 150);

            const baseline: PromptSnapshot = {
                formated: [
                    { role: "system", content: staticText, cachePoint: true },
                    { role: "user", content: turn1User, cachePoint: true },
                ],
            };
            const target: PromptSnapshot = {
                formated: [
                    { role: "system", content: staticText, cachePoint: true },
                    { role: "user", content: turn1User, cachePoint: true },
                    { role: "assistant", content: turn1Assistant, cachePoint: true },
                    { role: "user", content: turn2User },
                ],
            };

            // Initial request (no baseline): writes up to last breakpoint (1400), 0 read.
            const initial = await comparePromptRequests({
                baseline: null,
                target: baseline,
                provider: "anthropic",
                modelId: "claude-sonnet-4-5",
                tokenizer,
            });
            expect(initial.telemetrySource).toBe("estimated");
            expect(initial.tokenMetrics.cacheHit).toBe(false);
            expect(initial.tokenMetrics.cacheReadTokens).toBe(0);
            expect(initial.tokenMetrics.cacheWriteTokens).toBe(1400);
            expect(initial.tokenMetrics.uncachedInputTokens).toBe(0);
            expect(initial.tokenMetrics.totalInputTokens).toBe(1400);
            expect(initial.charMetrics.cause).toBe("no_baseline");

            // Pure append with matching breakpoint at 1400 >= 1024: reads 1400, writes 200, uncached 150.
            const hit = await comparePromptRequests({
                baseline,
                target,
                provider: "anthropic",
                modelId: "claude-sonnet-4-5",
                tokenizer,
            });
            expect(hit.tokenMetrics.cacheHit).toBe(true);
            expect(hit.tokenMetrics.matchedPrefixTokens).toBe(1400);
            expect(hit.tokenMetrics.cacheReadTokens).toBe(1400);
            expect(hit.tokenMetrics.cacheWriteTokens).toBe(200);
            expect(hit.tokenMetrics.uncachedInputTokens).toBe(150);
            expect(
                hit.tokenMetrics.cacheReadTokens +
                    hit.tokenMetrics.cacheWriteTokens +
                    hit.tokenMetrics.uncachedInputTokens,
            ).toBe(hit.tokenMetrics.totalInputTokens);
            expect(hit.tokenMetrics.firstBreakIndex).toBeNull();
            expect(hit.tokenMetrics.firstBreakCategory).toBe("none");
            expect(hit.pricingKnown).toBe(true);
            // claude-sonnet-4-5 catalog: input $3/M, cacheRead $0.3/M, cacheWrite $3.75/M.
            expect(hit.cost).toMatchObject({
                inputUsd: 0.00045,
                cacheReadUsd: 0.00042,
                cacheWriteUsd: 0.00075,
                pricingSource: "catalog",
            });
            expect(hit.cost!.totalUsd).toBeCloseTo(
                hit.cost!.inputUsd + hit.cost!.cacheReadUsd + hit.cost!.cacheWriteUsd!,
                9,
            );
            expect(hit.cost!.savedUsd).toBeCloseTo((1400 / 1_000_000) * (3.0 - 0.3), 9);

            // Breakpoint shifted after first divergence produces 0 read tokens even with large matching prefix.
            const shiftedBaseline: PromptSnapshot = {
                formated: [
                    { role: "system", content: staticText },
                    { role: "system", memo: "supaMemory", content: makeTokens("mem_a", 300), cachePoint: true },
                    { role: "user", content: turn1User },
                ],
            };
            const shiftedTarget: PromptSnapshot = {
                formated: [
                    { role: "system", content: staticText },
                    { role: "system", memo: "supaMemory", content: makeTokens("mem_b", 300), cachePoint: true },
                    { role: "user", content: turn1User },
                ],
            };
            const shifted = await comparePromptRequests({
                baseline: shiftedBaseline,
                target: shiftedTarget,
                provider: "anthropic",
                modelId: "claude-sonnet-4-5",
                tokenizer,
            });
            expect(shifted.tokenMetrics.matchedPrefixTokens).toBe(1200);
            expect(shifted.tokenMetrics.cacheReadTokens).toBe(0);
            expect(shifted.tokenMetrics.cacheWriteTokens).toBe(1500);
            expect(shifted.tokenMetrics.uncachedInputTokens).toBe(200);
            expect(shifted.tokenMetrics.cacheHit).toBe(false);
            expect(shifted.tokenMetrics.firstBreakCategory).toBe("memory_prefix");

            // Matching breakpoint below minCacheTokens (1024) produces 0 read tokens.
            const smallStatic = makeTokens("tiny", 500);
            const belowMin = await comparePromptRequests({
                baseline: {
                    formated: [
                        { role: "system", content: smallStatic, cachePoint: true },
                        { role: "user", content: makeTokens("va", 700), cachePoint: true },
                    ],
                },
                target: {
                    formated: [
                        { role: "system", content: smallStatic, cachePoint: true },
                        { role: "user", content: makeTokens("vb", 700), cachePoint: true },
                    ],
                },
                provider: "anthropic",
                modelId: "claude-sonnet-4-5",
                tokenizer,
            });
            expect(belowMin.tokenMetrics.matchedPrefixTokens).toBe(500);
            expect(belowMin.tokenMetrics.cacheReadTokens).toBe(0);
            expect(belowMin.tokenMetrics.cacheWriteTokens).toBe(1200);
            expect(belowMin.tokenMetrics.cacheHit).toBe(false);
        });

        it("simulates OpenAI implicit prefix matching, zero cache writes, and exact pricing", async () => {
            const sysText = makeTokens("oai_sys", 1100);
            const histUser = makeTokens("oai_u1", 200);
            const histAsst = makeTokens("oai_a1", 200);
            const latestUser = makeTokens("oai_u2", 100);

            const hit = await comparePromptRequests({
                baseline: {
                    formated: [
                        { role: "system", content: sysText },
                        { role: "user", content: histUser },
                    ],
                },
                target: {
                    formated: [
                        { role: "system", content: sysText },
                        { role: "user", content: histUser },
                        { role: "assistant", content: histAsst },
                        { role: "user", content: latestUser },
                    ],
                },
                provider: "openai",
                modelId: "gpt-4.1",
                tokenizer,
            });

            expect(hit.telemetrySource).toBe("estimated");
            expect(hit.tokenMetrics.cacheHit).toBe(true);
            expect(hit.tokenMetrics.matchedPrefixTokens).toBe(1300);
            expect(hit.tokenMetrics.cacheReadTokens).toBe(1300);
            expect(hit.tokenMetrics.cacheWriteTokens).toBe(0);
            expect(hit.tokenMetrics.uncachedInputTokens).toBe(300);
            expect(hit.tokenMetrics.cacheReadTokens + hit.tokenMetrics.uncachedInputTokens).toBe(
                hit.tokenMetrics.totalInputTokens,
            );
            expect(hit.pricingKnown).toBe(true);
            // gpt-4.1 catalog: input $2/M, cacheRead $0.5/M, no cache write surcharge.
            expect(hit.cost).toMatchObject({
                inputUsd: (300 / 1_000_000) * 2.0,
                cacheReadUsd: (1300 / 1_000_000) * 0.5,
                pricingSource: "catalog",
            });
            expect(hit.cost!.cacheWriteUsd).toBeUndefined();
            expect(hit.cost!.totalUsd).toBeCloseTo(hit.cost!.inputUsd + hit.cost!.cacheReadUsd, 9);

            // Unknown model reports pricingKnown: false and cost: undefined.
            const unknown = await comparePromptRequests({
                baseline: { formated: [{ role: "system", content: sysText }] },
                target: {
                    formated: [
                        { role: "system", content: sysText },
                        { role: "user", content: latestUser },
                    ],
                },
                provider: "openai",
                modelId: "custom-unknown-model",
                tokenizer,
            });
            expect(unknown.pricingKnown).toBe(false);
            expect(unknown.cost).toBeUndefined();
            expect(unknown.tokenMetrics.cacheHit).toBe(true);
        });

        it("counts scattered matching blocks and surviving lines after the first divergence point", async () => {
            const sys = makeTokens("sys", 100);
            const sharedLine1 = makeTokens("line1", 20);
            const sharedLine3 = makeTokens("line3", 30);
            const rawTurnA = makeTokens("rawA", 80);
            const rawTurnB = makeTokens("rawB", 90);

            const baseline: PromptSnapshot = {
                formated: [
                    { role: "system", content: sys },
                    {
                        role: "system",
                        memo: "supaMemory",
                        content: `${sharedLine1}\n${makeTokens("oldLine2", 25)}\n${sharedLine3}`,
                    },
                    { role: "user", content: rawTurnA },
                    { role: "assistant", content: rawTurnB },
                    { role: "user", content: makeTokens("uPrev", 40) },
                ],
            };
            const target: PromptSnapshot = {
                formated: [
                    { role: "system", content: sys },
                    {
                        role: "system",
                        memo: "supaMemory",
                        content: `${sharedLine1}\n${makeTokens("newLine2", 25)}\n${sharedLine3}`,
                    },
                    { role: "user", content: rawTurnA },
                    { role: "assistant", content: rawTurnB },
                    { role: "user", content: makeTokens("uCurr", 40) },
                ],
            };

            const diff = await comparePromptRequests({
                baseline,
                target,
                provider: "openai",
                modelId: "gpt-4.1",
                tokenizer,
            });
            expect(diff.tokenMetrics.firstBreakIndex).toBe(1);
            expect(diff.tokenMetrics.firstBreakCategory).toBe("memory_prefix");
            // Prefix matches static (100) + line1 inside the diverged memory block (20).
            expect(diff.tokenMetrics.matchedPrefixTokens).toBe(120);
            // Scattered matches: surviving line3 (30) + rawTurnA (80) + rawTurnB (90) = 200.
            expect(diff.tokenMetrics.scatteredMatchTokens).toBe(200);
            expect(diff.charMetrics.matchedPrefixChars).toBeGreaterThan(0);
            expect(diff.charMetrics.alignedSegmentCounts.first_break).toBe(1);
        });

        it("distinguishes first-break categories across static, memory_prefix, raw_history, memory_volatile, and latest_user", async () => {
            const makeBase = (overrides: {
                staticText?: string;
                memPrefix?: string;
                rawHist?: string;
                memVolatile?: string;
                latestUser?: string;
            }): PromptSnapshot => ({
                formated: [
                    { role: "system", content: overrides.staticText ?? "Static system prompt" },
                    { role: "system", memo: "supaMemory", content: overrides.memPrefix ?? "Stable memory prefix" },
                    { role: "user", content: overrides.rawHist ?? "Earlier user turn" },
                    { role: "assistant", content: "Earlier assistant reply" },
                    { role: "system", memo: "supaMemory", content: overrides.memVolatile ?? "Volatile memory card" },
                    { role: "user", content: overrides.latestUser ?? "Latest user message" },
                ],
            });

            const base = makeBase({});
            expect(classifyPromptEntries(base.formated)).toEqual([
                "static",
                "memory_prefix",
                "raw_history",
                "raw_history",
                "memory_volatile",
                "latest_user",
            ]);

            const cases = [
                { field: "staticText", expected: "static" },
                { field: "memPrefix", expected: "memory_prefix" },
                { field: "rawHist", expected: "raw_history" },
                { field: "memVolatile", expected: "memory_volatile" },
                { field: "latestUser", expected: "latest_user" },
            ] as const;

            for (const provider of ["anthropic", "openai"] as const) {
                for (const testCase of cases) {
                    const diff = await comparePromptRequests({
                        baseline: base,
                        target: makeBase({ [testCase.field]: `CHANGED ${testCase.field}` }),
                        provider,
                        modelId: provider === "anthropic" ? "claude-sonnet-4-5" : "gpt-4.1",
                        tokenizer,
                    });
                    expect(diff.tokenMetrics.firstBreakCategory).toBe(testCase.expected);
                }
            }
        });
    });

    describe("multi-turn cache replay integration", () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
        afterEach(() => {
            uuidState.next = null;
            vi.useRealTimers();
        });

        it("replays turns deterministically with privacy hygiene and supports useDynamicSlot=false", async () => {
            const tokenizers = createStubTokenizers();
            const baseOptions = {
                language: "en" as const,
                turns: 20,
                seed: 17,
                replayStartTurn: 14,
                replayEndTurn: 18,
                tokenizers,
            };

            uuidState.next = 0;
            const first = await runCacheReplay(baseOptions);
            uuidState.next = 0;
            const second = await runCacheReplay(baseOptions);
            uuidState.next = null;

            expect(first.turns).toHaveLength(5);
            expect(first.turns.map((row) => row.turn)).toEqual([14, 15, 16, 17, 18]);
            expect(first.summary).toEqual(second.summary);
            expect(first.turns).toEqual(second.turns);

            // Turn 0 of replay has no prior baseline; subsequent turns have item diffs and provider comparisons.
            expect(first.turns[0].itemsDiff).toBeNull();
            expect(first.turns[0].providers.anthropic.vsLastHit).toBeNull();
            expect(first.turns[0].providers.openai.vsLastHit).toBeNull();

            for (const row of first.turns.slice(1)) {
                expect(row.itemsDiff).not.toBeNull();
                expect(row.recordedEvents).toBeGreaterThan(0);
                expect(row.memoryItemCount).toBeGreaterThan(0);
                for (const provider of ["anthropic", "openai"] as const) {
                    const vsPrev = row.providers[provider].vsPrevious;
                    expect(vsPrev.telemetrySource).toBe("estimated");
                    expect(vsPrev.pricingKnown).toBe(true);
                    expect(vsPrev.cost).toBeDefined();
                    expect(
                        vsPrev.tokenMetrics.cacheReadTokens +
                            vsPrev.tokenMetrics.cacheWriteTokens +
                            vsPrev.tokenMetrics.uncachedInputTokens,
                    ).toBe(vsPrev.tokenMetrics.totalInputTokens);
                }
            }

            // Once OpenAI achieves a cache hit, subsequent turns record a vsLastHit anchor.
            const firstOaiHitIndex = first.turns.findIndex(
                (row) => row.providers.openai.vsPrevious.tokenMetrics.cacheHit,
            );
            if (firstOaiHitIndex >= 0 && firstOaiHitIndex + 1 < first.turns.length) {
                const afterHit = first.turns[firstOaiHitIndex + 1].providers.openai.vsLastHit;
                expect(afterHit).not.toBeNull();
                expect(afterHit!.baselineTurn).toBe(first.turns[firstOaiHitIndex].turn);
            }

            // Privacy/hygiene: no raw prompt/story text or sentinel API keys may appear in output.
            const serialized = JSON.stringify(first);
            expect(serialized).not.toContain("sk-proxy-SENTINEL-1111");
            expect(serialized).not.toContain("memory-SENTINEL-3333");
            expect(serialized).not.toContain('"content":');
            expect(serialized).not.toContain("These records are authoritative");

            // Combined useDynamicSlot=false mode runs cleanly and places items in prefix.
            const combined = await runCacheReplay({
                ...baseOptions,
                replayStartTurn: 16,
                replayEndTurn: 18,
                useDynamicSlot: false,
            });
            expect(combined.conditions.useDynamicSlot).toBe(false);
            expect(combined.turns).toHaveLength(3);
            expect(combined.turns.some((row) => row.trackedItems.length > 0)).toBe(true);
            expect(combined.turns.every((row) => row.trackedItems.every((item) => item.part === "prefix"))).toBe(true);
        });

        it("returns finite zero medians when replaying a single turn with zero comparable pairs", async () => {
            const single = await runCacheReplay({
                language: "en",
                turns: 20,
                seed: 17,
                replayStartTurn: 14,
                replayEndTurn: 14,
                tokenizers: createStubTokenizers(),
            });
            expect(single.summary.turnsReplayed).toBe(1);
            expect(single.summary.comparableTurns).toBe(0);
            for (const provider of ["anthropic", "openai"] as const) {
                const stats = single.summary.providers[provider];
                expect(Number.isFinite(stats.medianMatchedPrefixTokens)).toBe(true);
                expect(stats.medianMatchedPrefixTokens).toBe(0);
                expect(Number.isFinite(stats.medianEffectiveCacheReadTokens)).toBe(true);
                expect(stats.medianEffectiveCacheReadTokens).toBe(0);
            }
        });

        it("tracks estimated TTL expiries and coalesced turns deterministically via turnIntervalMs", async () => {
            const tokenizers = createStubTokenizers();
            const base = {
                language: "en" as const,
                turns: 20,
                seed: 17,
                replayStartTurn: 14,
                replayEndTurn: 17,
                tokenizers,
            };

            // Default 30s interval stays well under 5-minute TTL -> zero estimated TTL expiries.
            const shortGap = await runCacheReplay({ ...base, turnIntervalMs: 30_000 });
            expect(shortGap.conditions.turnIntervalMs).toBe(30_000);
            expect(shortGap.summary.estimatedTtlExpiries).toBe(0);

            // Interval >= 300_000ms triggers estimated TTL expiry and coalesced maintenance on every comparable turn.
            const expiredGap = await runCacheReplay({ ...base, turnIntervalMs: 300_000 });
            expect(expiredGap.conditions.turnIntervalMs).toBe(300_000);
            expect(expiredGap.summary.comparableTurns).toBe(3);
            expect(expiredGap.summary.estimatedTtlExpiries).toBe(3);
            expect(expiredGap.summary.coalescedTurns).toBe(3);
            expect(expiredGap.turns[0].estimatedTtlExpired).toBe(false);
            expect(expiredGap.turns[0].coalescedReason).toBeNull();
            for (const row of expiredGap.turns.slice(1)) {
                expect(row.estimatedTtlExpired).toBe(true);
                expect(row.coalescedReason).toBe("estimated_ttl_expired");
            }

            // Disabling coalesceMaintenance still reports estimated TTL expiries without coalescing turns.
            const expiredNoCoalesce = await runCacheReplay({
                ...base,
                turnIntervalMs: 300_000,
                placementPolicy: { coalesceMaintenance: false },
            });
            expect(expiredNoCoalesce.summary.estimatedTtlExpiries).toBe(3);
            expect(expiredNoCoalesce.summary.coalescedTurns).toBe(0);
            expect(expiredNoCoalesce.turns.every((row) => row.coalescedReason === null)).toBe(true);
        });
    });
});
