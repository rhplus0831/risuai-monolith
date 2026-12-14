// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calculateGenerationCost, formatUsd } from "../llm/pricing.ts";
import {
    cacheHitRate,
    mergeTokenUsages,
    parseAnthropicUsage,
    parseGeminiUsageMetadata,
    parseOpenAIUsage,
} from "../llm/usage.ts";
import { analyzePromptCacheDiff, normalizeWirePayload } from "../promptCacheDiff.ts";

describe("shared/llm/usage", () => {
    it("parses Gemini usageMetadata including cached and thinking tokens", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 10_000,
            cachedContentTokenCount: 8_000,
            candidatesTokenCount: 400,
            thoughtsTokenCount: 600,
            totalTokenCount: 11_000,
        });
        expect(usage).toEqual({
            inputTokens: 10_000,
            uncachedInputTokens: 2_000,
            cacheReadTokens: 8_000,
            outputTokens: 400,
            reasoningTokens: 600,
            totalTokens: 11_000,
            calls: 1,
            source: "provider",
        });
        expect(cacheHitRate(usage)).toBeCloseTo(0.8);
    });

    it("parses Anthropic and OpenAI usage and merges multi-call tool loops", () => {
        const claude = parseAnthropicUsage({
            input_tokens: 1_000,
            cache_read_input_tokens: 4_000,
            cache_creation_input_tokens: 500,
            output_tokens: 200,
        });
        expect(claude).toMatchObject({
            inputTokens: 5_500,
            uncachedInputTokens: 1_000,
            cacheReadTokens: 4_000,
            cacheWriteTokens: 500,
            outputTokens: 200,
        });

        const openai = parseOpenAIUsage({
            prompt_tokens: 3_000,
            completion_tokens: 500,
            prompt_tokens_details: { cached_tokens: 2_400 },
            completion_tokens_details: { reasoning_tokens: 300 },
            cost: 0.0123,
        });
        expect(openai).toMatchObject({
            inputTokens: 3_000,
            uncachedInputTokens: 600,
            cacheReadTokens: 2_400,
            outputTokens: 200,
            reasoningTokens: 300,
            providerCostUsd: 0.0123,
        });

        const merged = mergeTokenUsages([claude!, openai!]);
        expect(merged).toMatchObject({
            inputTokens: 8_500,
            cacheReadTokens: 6_400,
            calls: 2,
        });
    });
});

describe("shared/llm/pricing", () => {
    it("calculates Gemini 2.5 Pro cost with cache savings, thinking tokens, and >200K long-context tier", () => {
        const standardUsage = parseGeminiUsageMetadata({
            promptTokenCount: 100_000,
            cachedContentTokenCount: 80_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;
        const stdCost = calculateGenerationCost("gemini-2.5-pro-preview", standardUsage)!;
        // uncached 20k * $1.25/M = $0.025; cached 80k * $0.125/M = $0.01; output+thinking 2k * $10/M = $0.02
        expect(stdCost.totalUsd).toBeCloseTo(0.055, 6);
        expect(stdCost.savedUsd).toBeCloseTo(0.09, 6);
        expect(stdCost.longContext).toBeUndefined();

        const longUsage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
        })!;
        const longCost = calculateGenerationCost("google/gemini-2.5-pro", longUsage)!;
        // >200K tier: uncached 50k * $2.5/M = $0.125; cached 200k * $0.25/M = $0.05; output 1k * $15/M = $0.015
        expect(longCost.longContext).toBe(true);
        expect(longCost.totalUsd).toBeCloseTo(0.19, 6);
        expect(formatUsd(longCost.totalUsd)).toBe("$0.190");
    });

    it("calculates Gemini 4 Carbon flat rates across >200K prompts without a long-context surcharge", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;
        const cost = calculateGenerationCost("gemini-4-carbon", usage)!;
        // uncached 50k * $4/M = $0.20; cached 200k * $0.20/M = $0.04; output+thinking 2k * $20/M = $0.04
        expect(cost.longContext).toBeUndefined();
        expect(cost.totalUsd).toBeCloseTo(0.28, 6);
        expect(cost.savedUsd).toBeCloseTo(0.76, 6);
        expect(calculateGenerationCost("gemini-4-carbon-vertex", usage)?.totalUsd).toBeCloseTo(0.28, 6);
    });

    it("prefers provider-reported cost when available and supports custom overrides", () => {
        const usage = parseOpenAIUsage({
            prompt_tokens: 1_000,
            completion_tokens: 500,
            cost: 0.0042,
        })!;
        expect(calculateGenerationCost("unknown-openrouter-model", usage)).toMatchObject({
            totalUsd: 0.0042,
            pricingSource: "provider",
        });

        const custom = calculateGenerationCost("my-custom-gemini", usage, {
            customOverrides: {
                "my-custom-gemini": {
                    inputPerMillion: 1.0,
                    cacheReadPerMillion: 0.1,
                    outputPerMillion: 2.0,
                },
            },
        });
        expect(custom?.pricingSource).toBe("provider");
        expect(custom?.inputUsd).toBeCloseTo(0.001, 6);
    });
});

describe("shared/promptCacheDiff (Gemini-first prefix analysis)", () => {
    const geminiBody = (opts: {
        system?: string;
        tools?: unknown[];
        contents: { role: string; parts: Record<string, unknown>[] }[];
    }) =>
        JSON.stringify({
            ...(opts.tools ? { tools: { functionDeclarations: opts.tools } } : {}),
            ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
            contents: opts.contents,
        });

    it("recognizes a clean Gemini prefix cache hit when only new turns were appended", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000,
            wireBody: geminiBody({
                system: "You are an RPG narrator.",
                contents: [
                    { role: "user", parts: [{ text: "Enter the tavern." }] },
                    { role: "model", parts: [{ text: "The door creaks open." }] },
                ],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 20_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 5_000,
                cachedContentTokenCount: 4_500,
                candidatesTokenCount: 200,
            }),
            wireBody: geminiBody({
                system: "You are an RPG narrator.",
                contents: [
                    { role: "user", parts: [{ text: "Enter the tavern." }] },
                    { role: "model", parts: [{ text: "The door creaks open." }] },
                    { role: "user", parts: [{ text: "Order an ale." }] },
                ],
            }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("cache_hit");
        expect(result.diagnosis.firstBreakRowIndex).toBeNull();
        expect(result.rows.map((r) => r.status)).toEqual(["cached", "cached", "cached", "cached", "appended"]);
    });

    it("detects system instruction edits with exact line/offset and classifies as system_changed", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:00",
                contents: [{ role: "user", parts: [{ text: "Hello" }] }],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 4_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:05",
                contents: [
                    { role: "user", parts: [{ text: "Hello" }] },
                    { role: "model", parts: [{ text: "Hi!" }] },
                ],
            }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("system_changed");
        expect(result.diagnosis.firstBreakLabel).toBe("System Instruction");
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect(breakRow.status).toBe("first_break");
        expect(breakRow.firstDiffLine).toBe(2);
    });

    it("detects sliding-window context trimming when leading Gemini contents are dropped", () => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: long opening message" }] },
            { role: "model", parts: [{ text: "Turn 2: long opening reply" }] },
            { role: "user", parts: [{ text: "Turn 3: walk into town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards greet you" }] },
            { role: "user", parts: [{ text: "Turn 5: ask about rumors" }] },
        ];
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-2.5-pro",
            wireBody: geminiBody({ system: "Narrator", contents: turns.slice(0, 4) }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-2.5-pro",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 12_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 200,
            }),
            wireBody: geminiBody({ system: "Narrator", contents: turns.slice(2) }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("context_trimmed");
        expect(result.diagnosis.trimmedTurns).toBe(2);
        expect(result.rows.some((r) => r.status === "trimmed")).toBe(true);
    });

    it("detects Gemini thoughtSignature changes and TTL misses on identical prefixes", () => {
        const baseSig = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000,
            wireBody: geminiBody({
                system: "Narrator",
                contents: [
                    { role: "user", parts: [{ text: "Hi" }] },
                    { role: "model", parts: [{ text: "Hello", thoughtSignature: "sig_aaaa1111" }] },
                ],
            }),
        };
        const changedSig = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 10_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 4_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "Narrator",
                contents: [
                    { role: "user", parts: [{ text: "Hi" }] },
                    { role: "model", parts: [{ text: "Hello", thoughtSignature: "sig_bbbb2222" }] },
                ],
            }),
        };
        expect(analyzePromptCacheDiff(baseSig, changedSig).diagnosis.cause).toBe("thought_signature_changed");

        const ttlMiss = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000 + 8 * 60_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 5_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: baseSig.wireBody,
        };
        const ttlDiff = analyzePromptCacheDiff(baseSig, ttlMiss);
        expect(ttlDiff.diagnosis.cause).toBe("ttl_or_provider_miss");
        expect(ttlDiff.diagnosis.elapsedMs).toBe(8 * 60_000);
    });

    it("detects Anthropic cache_control breakpoint movement separately from text changes", () => {
        const base = {
            provider: "Anthropic",
            modelId: "claude-sonnet-4",
            wireBody: JSON.stringify({
                system: [{ type: "text", text: "System prompt", cache_control: { type: "ephemeral" } }],
                messages: [{ role: "user", content: "Hi" }],
            }),
        };
        const moved = {
            provider: "Anthropic",
            modelId: "claude-sonnet-4",
            wireBody: JSON.stringify({
                system: [{ type: "text", text: "System prompt" }],
                messages: [
                    { role: "user", content: [{ type: "text", text: "Hi", cache_control: { type: "ephemeral" } }] },
                ],
            }),
        };
        expect(normalizeWirePayload(base).some((s) => s.cacheBreakpoint)).toBe(true);
        expect(analyzePromptCacheDiff(base, moved).diagnosis.cause).toBe("cache_breakpoint_changed");
    });
});
