// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OpenAIChat } from "../../../../../../shared/openai.ts";
import {
    comparePromptRequests,
    createPromptCachePool,
    type PromptSnapshot,
    type PromptTokenizer,
} from "./cacheDiagnostics.ts";
import { createStubTokenizers } from "./harness.ts";
import { runLoreReplay, type LoreReplayResult } from "./loreReplay.ts";

describe("provider prefix reuse", () => {
    // One token per ASCII byte, with a shared system prefix above the cache minimum.
    const tokenizer: PromptTokenizer = {
        encode: async (text) => Buffer.from(text),
        count: async (text) => Buffer.byteLength(text),
    };
    const system: OpenAIChat = { role: "system", content: "s".repeat(1200), cachePoint: true };
    const prompt = (text: string): PromptSnapshot => ({
        formated: [system, { role: "user", content: text, cachePoint: true }],
    });

    it("limits opt-in Anthropic lookback to 20 positions", async () => {
        const user = "u".repeat(200);
        // The shared assistant block follows the old marker and was never cached.
        const baseline: PromptSnapshot = { formated: [...prompt(user).formated, { role: "assistant", content: "x" }] };
        const read = async (distance: number, anthropicLookbackBlocks?: number) => {
            const appended = Array.from({ length: distance }, (_, i): OpenAIChat => ({
                role: i % 2 === 0 ? "assistant" : "user",
                content: "x",
                cachePoint: i === distance - 1,
            }));
            const diff = await comparePromptRequests({
                provider: "anthropic",
                modelId: "claude-sonnet-4-5",
                tokenizer,
                baseline,
                target: { formated: [system, { role: "user", content: user }, ...appended] },
                anthropicLookbackBlocks,
            });
            return diff.tokenMetrics.cacheReadTokens;
        };

        // Anthropic counts the new breakpoint itself as the first of the 20 positions.
        expect(await read(19)).toBe(1200);
        expect(await read(19, 20)).toBe(1400);
        expect(await read(20, 20)).toBe(1200);
    });

    it("reads the best live prefix and expires it one lifetime after last use", async () => {
        const pool = createPromptCachePool({ provider: "openai", modelId: "gpt-4.1", tokenizer, lifetimeMs: 100 });
        const a = prompt("a".repeat(200));
        const b = prompt("b".repeat(200));
        await pool.request(a, 0, 1);

        // B reuses A's system prefix just before expiry, keeping A alive until time 199.
        const changed = await pool.request(b, 99, 2);
        expect(changed.comparison.tokenMetrics.cacheReadTokens).toBe(1200);
        const returned = await pool.request(a, 198, 3);
        expect(returned).toMatchObject({ cold: false, baselineTag: 1 });
        expect(returned.comparison.tokenMetrics.cacheReadTokens).toBe(1400);

        const expired = await pool.request(a, 298, 4);
        expect(expired.cold).toBe(true);
        expect(expired.comparison.tokenMetrics.cacheReadTokens).toBe(0);
    });
});

describe("lorebook prompt-cache replay", () => {
    let replay: LoreReplayResult;
    const providers = ["anthropic", "openai"] as const;

    beforeAll(async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 1_700_000_000_000 });
        try {
            replay = await runLoreReplay({
                language: "en",
                turns: 20,
                seed: 17,
                structuredMemory: false,
                tokenizers: createStubTokenizers(),
                // The description alone clears the providers' cache minimum with the four-character stub.
                characterDescription: "The harbor faces west. ".repeat(200),
                // With just the previous reply and current user line in scope, the closing small talk
                // gives us consecutive turns with no keyword changes as well.
                loreScanDepth: 2,
                turnIntervalMs: 30_000,
                session: { turns: 10, pauseMs: 600_000 },
                providerCacheLifetimeMs: 300_000,
                assumedCacheLifetimeMs: 300_000,
                lanes: [
                    { name: "off", mode: "off" },
                    { name: "split", mode: "split" },
                    { name: "snapshot", mode: "snapshot" },
                    { name: "forced", mode: "snapshot", forcedRebuildEvery: 3 },
                ],
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps keyword changes in the off prefix and out of the split prefix", () => {
        const [off, split] = replay.lanes;
        expect(replay.churn.lanesAgree).toBe(true);
        expect(replay.churn.avgTurnedOn).toBeGreaterThan(0);
        expect(replay.churn.avgTurnedOff).toBeGreaterThan(0);
        expect(replay.churn.turnsWithChange).toBeLessThan(off.turns.length - 1);
        expect(off.summary.leadingStaticChanges).toBe(replay.churn.turnsWithChange);
        expect(split.summary.leadingStaticChanges).toBe(0);
        expect(new Set(split.turns.map((turn) => turn.leadingStatic)).size).toBe(1);
        for (let i = 1; i < off.turns.length; i++) {
            const turn = off.turns[i];
            const previous = off.turns[i - 1];
            const keywordsChanged = turn.activeKeywordEntries.join() !== previous.activeKeywordEntries.join();
            expect(turn.leadingStatic !== previous.leadingStatic).toBe(keywordsChanged);
        }
        // The first reply introduces keywords. Split still sends them in the tail.
        expect(split.turns[1].lore.cache?.tail).toBeGreaterThan(0);
        for (const provider of providers) {
            expect(off.turns[1].providers[provider].firstBreakCategory).toBe("static");
            expect(split.turns[1].providers[provider].cacheReadTokens).toBeGreaterThan(0);
        }
        const serialized = JSON.stringify(replay);
        expect(serialized).not.toContain('"content":');
        expect(serialized).not.toContain("The harbor faces west.");
    });

    it("distinguishes cold session starts from forced snapshot rebuilds", () => {
        const [, , snapshot, forced] = replay.lanes;
        expect(snapshot.turns.map((t) => t.lore.cache?.reason)).toEqual([
            "initial",
            ...Array(9).fill(null),
            "expired",
            ...Array(9).fill(null),
        ]);
        for (const { turns, summary } of replay.lanes) {
            expect(turns.map((t) => t.turn)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
            for (const provider of providers) {
                const cold = turns.filter((t) => t.providers[provider].cold);
                expect(cold.map((t) => t.turn)).toEqual([1, 11]);
                expect(cold.map((t) => t.providers[provider].cacheReadTokens)).toEqual([0, 0]);
                expect(summary.providers[provider]).toMatchObject({ coldTurns: 2, comparableTurns: 18 });
                const cost = turns.reduce((sum, t) => sum + (t.providers[provider].totalUsd ?? NaN), 0);
                expect(cost).toBeGreaterThan(0);
                expect(summary.providers[provider].cost?.totalUsd).toBeCloseTo(cost, 8);
            }
        }
        const rebuilds = forced.turns.filter((t) => t.forcedRebuild);
        expect(rebuilds.length).toBeGreaterThan(0);
        for (const turn of rebuilds) {
            expect(turn.lore.cache?.reason).toBe("expired");
            for (const provider of providers) {
                expect(turn.providers[provider].cold).toBe(false);
            }
        }
    });
});
