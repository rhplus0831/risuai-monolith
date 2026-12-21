// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CustomModel } from "../database.ts";
import { calculateGenerationCost, customModelPriceOverrides, formatUsd, resolveModelPricing } from "../llm/pricing.ts";
import type { MessageTokenUsage } from "../llm/usage.ts";
import {
    cacheHitRate,
    mergeTokenUsages,
    parseAnthropicUsage,
    parseGeminiUsageMetadata,
    parseOpenAIUsage,
} from "../llm/usage.ts";
import {
    analyzePromptCacheDiff,
    chunkTokenTexts,
    computeCacheTokenBreakdown,
    extractBaselinePrefixSplit,
    normalizeWirePayload,
} from "../promptCacheDiff.ts";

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

    it("calculates flat rates for Gemini 4 Neon, Gemini 4 Hydrogen, and Gemini Helium across >200K prompts", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;

        // Neon: uncached 50k * $3/M = $0.15; cached 200k * $0.15/M = $0.03; output+thinking 2k * $15/M = $0.03
        const neonCost = calculateGenerationCost("gemini-4-neon", usage)!;
        expect(neonCost.longContext).toBeUndefined();
        expect(neonCost.totalUsd).toBeCloseTo(0.21, 6);
        expect(neonCost.savedUsd).toBeCloseTo(0.57, 6);
        expect(calculateGenerationCost("gemini-4-neon-vertex", usage)?.totalUsd).toBeCloseTo(0.21, 6);

        // Hydrogen & Helium: uncached 50k * $1.50/M = $0.075; cached 200k * $0.075/M = $0.015; output 2k * $7.50/M = $0.015
        for (const modelId of [
            "gemini-4-hydrogen",
            "gemini-4-hydrogen-vertex",
            "gemini-helium",
            "gemini-helium-vertex",
        ]) {
            const cost = calculateGenerationCost(modelId, usage)!;
            expect(cost.longContext, modelId).toBeUndefined();
            expect(cost.totalUsd, modelId).toBeCloseTo(0.105, 6);
            expect(cost.savedUsd, modelId).toBeCloseTo(0.285, 6);
        }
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

    /** 1,000 uncached input, 4,000 cache read, 500 cache write, 300 output and 200 reasoning tokens. */
    const cacheUsage: MessageTokenUsage = {
        inputTokens: 5_500,
        uncachedInputTokens: 1_000,
        cacheReadTokens: 4_000,
        cacheWriteTokens: 500,
        outputTokens: 300,
        reasoningTokens: 200,
        totalTokens: 6_000,
        source: "provider",
    };

    it("customModelPriceOverrides: prices an xcustom::: id only when its input and output prices are both set; a cache price falls back to the input price", () => {
        const model = (id: string, prices: Partial<CustomModel>): CustomModel => ({
            id,
            internalId: "upstream-model",
            url: "https://example.test/v1",
            format: 0,
            tokenizer: 0,
            name: id,
            params: "",
            flags: [],
            ...prices,
        });
        const overrides = customModelPriceOverrides([
            model("xcustom:::full", {
                inputPricePerMillion: 2,
                outputPricePerMillion: 8,
                cacheReadPricePerMillion: 0.5,
                cacheWritePricePerMillion: 2.5,
            }),
            model("xcustom:::plain", { inputPricePerMillion: 1, outputPricePerMillion: 4 }),
            model("xcustom:::free", { inputPricePerMillion: 0, outputPricePerMillion: 0 }),
            model("xcustom:::input-only", { inputPricePerMillion: 1 }),
            model("xcustom:::output-only", { outputPricePerMillion: 4 }),
            model("xcustom:::bad", { inputPricePerMillion: -1, outputPricePerMillion: Number.NaN }),
            model("xcustom:::none", {}),
            // A definition whose id is not an `xcustom:::` id never reprices a catalog model.
            model("gemini-2.5-pro", { inputPricePerMillion: 99, outputPricePerMillion: 99 }),
            // Request dispatch runs the first definition of an id, so its prices are the ones used.
            model("xcustom:::plain", { inputPricePerMillion: 50, outputPricePerMillion: 50 }),
            model("xcustom:::none", { inputPricePerMillion: 50, outputPricePerMillion: 50 }),
        ]);
        expect({ ...overrides }).toEqual({
            "xcustom:::full": {
                inputPerMillion: 2,
                cacheReadPerMillion: 0.5,
                cacheWritePerMillion: 2.5,
                outputPerMillion: 8,
            },
            "xcustom:::plain": { inputPerMillion: 1, cacheReadPerMillion: 1, outputPerMillion: 4 },
            "xcustom:::free": { inputPerMillion: 0, cacheReadPerMillion: 0, outputPerMillion: 0 },
        });
        expect(customModelPriceOverrides(undefined)).toEqual({});
        expect(customModelPriceOverrides(null)).toEqual({});
        // No prototype: an id such as `constructor` resolves to nothing rather than to Object's members.
        expect(Object.getPrototypeOf(overrides)).toBeNull();
        expect(resolveModelPricing("constructor", overrides)).toBeNull();
        expect(resolveModelPricing("toString", overrides)).toBeNull();
        expect(calculateGenerationCost("gemini-2.5-pro", { ...cacheUsage }, { customOverrides: overrides })).toEqual(
            calculateGenerationCost("gemini-2.5-pro", { ...cacheUsage }),
        );
        expect(
            calculateGenerationCost("gemini-2.5-pro", { ...cacheUsage }, { customOverrides: overrides })?.pricingSource,
        ).toBe("catalog");

        expect(calculateGenerationCost("xcustom:::full", { ...cacheUsage }, { customOverrides: overrides })).toEqual({
            totalUsd: 0.00925,
            inputUsd: 0.002,
            cacheReadUsd: 0.002,
            cacheWriteUsd: 0.00125,
            outputUsd: 0.004,
            savedUsd: 0.006,
            pricingSource: "custom",
        });
        // Cache reads at the input price save nothing; cache writes are billed at the input price.
        expect(calculateGenerationCost("xcustom:::plain", { ...cacheUsage }, { customOverrides: overrides })).toEqual({
            totalUsd: 0.0075,
            inputUsd: 0.001,
            cacheReadUsd: 0.004,
            cacheWriteUsd: 0.0005,
            outputUsd: 0.002,
            pricingSource: "custom",
        });
        expect(calculateGenerationCost("xcustom:::free", { ...cacheUsage }, { customOverrides: overrides })).toEqual({
            totalUsd: 0,
            inputUsd: 0,
            cacheReadUsd: 0,
            outputUsd: 0,
            pricingSource: "custom",
        });
        // An unpriced custom model has no cost unless the provider reports one.
        for (const id of ["xcustom:::input-only", "xcustom:::output-only", "xcustom:::bad", "xcustom:::none"]) {
            expect(calculateGenerationCost(id, { ...cacheUsage }, { customOverrides: overrides }), id).toBeUndefined();
            expect(
                calculateGenerationCost(id, { ...cacheUsage, providerCostUsd: 0.03 }, { customOverrides: overrides }),
                id,
            ).toEqual({ totalUsd: 0.03, inputUsd: 0, cacheReadUsd: 0, outputUsd: 0, pricingSource: "provider" });
        }
        // A provider-reported total still wins over the custom prices; the breakdown uses them.
        expect(
            calculateGenerationCost(
                "xcustom:::full",
                { ...cacheUsage, providerCostUsd: 0.01 },
                { customOverrides: overrides },
            ),
        ).toMatchObject({ totalUsd: 0.01, inputUsd: 0.002, outputUsd: 0.004, pricingSource: "provider" });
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

    it("attributes the break to a changed system instruction even when leading turns were dropped with it", () => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
            { role: "user", parts: [{ text: "Turn 5: rumors" }] },
        ];
        const model = { provider: "GoogleCloud", modelId: "gemini-2.5-pro" };
        const result = analyzePromptCacheDiff(
            { ...model, wireBody: geminiBody({ system: "Persona\nTime: 10:00", contents: turns.slice(0, 4) }) },
            { ...model, wireBody: geminiBody({ system: "Persona\nTime: 10:05", contents: turns.slice(2) }) },
        );

        expect(result.diagnosis.cause).toBe("system_changed");
        expect(result.diagnosis.firstBreakLabel).toBe("System Instruction");
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect([breakRow.status, breakRow.baseline?.text, breakRow.target?.text]).toEqual([
            "first_break",
            "Persona\nTime: 10:00",
            "Persona\nTime: 10:05",
        ]);
        // The unchanged start of the instruction is still a reusable prefix.
        expect(result.diagnosis.matchedPrefixChars).toBe("Persona\nTime: 10:0".length);
        expect(extractBaselinePrefixSplit(result)).toEqual({
            hasBaseline: true,
            matchedTexts: ["Persona\nTime: 10:0"],
            invalidatedTexts: ["0", "Turn 1: opening", "Turn 2: reply", "Turn 3: town", "Turn 4: guards"],
        });
    });

    it.each([
        { kind: "meta", cause: "model_changed", modelId: "gemini-3.6-flash", tool: "roll_dice" },
        { kind: "tools", cause: "tools_changed", modelId: "gemini-2.5-pro", tool: "draw_card" },
    ])("reports $cause when leading turns were dropped in the same request", ({ kind, cause, modelId, tool }) => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
        ];
        const result = analyzePromptCacheDiff(
            {
                modelId: "gemini-2.5-pro",
                wireBody: geminiBody({ system: "Narrator", tools: [{ name: "roll_dice" }], contents: turns }),
            },
            {
                modelId,
                wireBody: geminiBody({ system: "Narrator", tools: [{ name: tool }], contents: turns.slice(2) }),
            },
        );

        expect(result.diagnosis.cause).toBe(cause);
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect([breakRow.status, breakRow.baseline?.kind, breakRow.target?.kind]).toEqual(["first_break", kind, kind]);
    });

    it("keeps surviving turns paired after a trim when system messages sit between the turns", () => {
        const body = (messages: [role: string, content: string][]) => ({
            modelId: "gpt-4o",
            wireBody: JSON.stringify({ messages: messages.map(([role, content]) => ({ role, content })) }),
        });
        const result = analyzePromptCacheDiff(
            body([
                ["system", "Narrator"],
                ["user", "Question 1"],
                ["system", "Lore in the dropped range"],
                ["assistant", "Answer 1"],
                ["user", "Question 2"],
                ["system", "Memory v1"],
                ["assistant", "Answer 2"],
                ["system", "Lore only in the baseline"],
                ["user", "Question 3"],
                ["assistant", "Answer 3"],
            ]),
            body([
                ["system", "Narrator"],
                ["user", "Question 2"],
                ["system", "Memory v2"],
                ["assistant", "Answer 2"],
                ["user", "Question 3"],
                ["developer", "Note only in the target"],
                ["assistant", "Answer 3"],
                ["user", "Question 4"],
            ]),
        );

        expect(result.diagnosis.cause).toBe("context_trimmed");
        // Two turns were dropped; the lore message between them is not a turn.
        expect(result.diagnosis.trimmedTurns).toBe(2);
        expect(result.rows.map((row) => [row.status, row.baseline?.text ?? null, row.target?.text ?? null])).toEqual([
            ["cached", "gpt-4o", "gpt-4o"],
            ["cached", "Narrator", "Narrator"],
            ["first_break", "Question 1", null],
            ["trimmed", "Lore in the dropped range", null],
            ["trimmed", "Answer 1", null],
            ["invalidated", "Question 2", "Question 2"],
            ["invalidated", "Memory v1", "Memory v2"],
            ["invalidated", "Answer 2", "Answer 2"],
            ["trimmed", "Lore only in the baseline", null],
            ["invalidated", "Question 3", "Question 3"],
            ["appended", null, "Note only in the target"],
            ["invalidated", "Answer 3", "Answer 3"],
            ["appended", null, "Question 4"],
        ]);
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

    it("splits matched prefix vs invalidated baseline texts accurately across break causes", () => {
        // 1. Mid-segment edit in system instruction splits at firstDiffCharOffset.
        const baseEdit = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:00",
                contents: [{ role: "user", parts: [{ text: "안녕하세요" }] }],
            }),
        };
        const nextEdit = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:05",
                contents: [{ role: "user", parts: [{ text: "안녕하세요" }] }],
            }),
        };
        const editSplit = extractBaselinePrefixSplit(analyzePromptCacheDiff(baseEdit, nextEdit));
        expect(editSplit).toEqual({
            hasBaseline: true,
            matchedTexts: ["Line 1: Persona\nLine 2: Time is 10:0"],
            invalidatedTexts: ["0", "안녕하세요"],
        });

        // 2. Context trimming preserves the matched system prompt and invalidates trimmed + shifted turns.
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
        ];
        const trimSplit = extractBaselinePrefixSplit(
            analyzePromptCacheDiff(
                {
                    provider: "GoogleCloud",
                    modelId: "gemini-2.5-pro",
                    wireBody: geminiBody({ system: "Narrator", contents: turns }),
                },
                {
                    provider: "GoogleCloud",
                    modelId: "gemini-2.5-pro",
                    wireBody: geminiBody({ system: "Narrator", contents: turns.slice(2) }),
                },
            ),
        );
        expect(trimSplit).toEqual({
            hasBaseline: true,
            matchedTexts: ["Narrator"],
            invalidatedTexts: ["Turn 1: opening", "Turn 2: reply", "Turn 3: town", "Turn 4: guards"],
        });

        // 3. Mismatched kind/role at the break point does not count shared leading characters as matched prefix.
        const baseRole = {
            provider: "OpenAI",
            modelId: "gpt-4o",
            wireBody: JSON.stringify({
                messages: [
                    { role: "system", content: "Base system" },
                    { role: "assistant", content: "[Tag] Earlier reply" },
                ],
            }),
        };
        const nextInjected = {
            provider: "OpenAI",
            modelId: "gpt-4o",
            wireBody: JSON.stringify({
                messages: [
                    { role: "system", content: "Base system" },
                    { role: "user", content: "[Tag] Injected memory" },
                    { role: "assistant", content: "[Tag] Earlier reply" },
                ],
            }),
        };
        const injectedDiff = analyzePromptCacheDiff(baseRole, nextInjected);
        expect(injectedDiff.diagnosis.cause).toBe("dynamic_injection");
        expect(extractBaselinePrefixSplit(injectedDiff)).toEqual({
            hasBaseline: true,
            matchedTexts: ["Base system"],
            invalidatedTexts: ["[Tag] Earlier reply"],
        });

        // 4. Model change excludes meta segment and invalidates the entire baseline prompt.
        const modelDiff = analyzePromptCacheDiff(
            {
                provider: "GoogleCloud",
                modelId: "gemini-2.5-pro",
                wireBody: geminiBody({ system: "Sys", contents: [{ role: "user", parts: [{ text: "Hi" }] }] }),
            },
            {
                provider: "GoogleCloud",
                modelId: "gemini-3.6-flash",
                wireBody: geminiBody({ system: "Sys", contents: [{ role: "user", parts: [{ text: "Hi" }] }] }),
            },
        );
        expect(modelDiff.diagnosis.cause).toBe("model_changed");
        expect(extractBaselinePrefixSplit(modelDiff)).toEqual({
            hasBaseline: true,
            matchedTexts: [],
            invalidatedTexts: ["Sys", "Hi"],
        });
    });

    it("chunks oversized token texts on newline boundaries under the cap", () => {
        const longText = "line1\nline2\nline3\nline4";
        expect(chunkTokenTexts([longText], 12)).toEqual(["line1\nline2\n", "line3\nline4"]);
        expect(chunkTokenTexts(["", "short"], 100)).toEqual(["short"]);
    });

    it("computes cache token breakdowns using tokenized ratios, single-call normalization, and multi-call guards", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 10_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100), // Equal char count to Korean turn, but far fewer tokens.
                contents: [{ role: "user", parts: [{ text: "가".repeat(100) }] }],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 12_000,
                cachedContentTokenCount: 2_000,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100),
                contents: [{ role: "user", parts: [{ text: "나".repeat(100) }] }],
            }),
        };
        const diff = analyzePromptCacheDiff(base, next);

        // Before tokenizer resolves, char ratio is 50/50.
        const charFallback = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: base.usage,
            targetUsage: next.usage,
        });
        expect(charFallback).toEqual({
            actualCachedTokens: 2_000,
            actualHitRate: 2_000 / 12_000,
            targetInputTokens: 12_000,
            cacheablePrefixShare: 0.5,
            cacheablePrefixTokens: 5_000,
            invalidatedTokens: 5_000,
            estimateSource: "char_proportional",
        });

        // With tokenizer counts (20% English system, 80% Korean turn), ratios normalize to single-call baseline inputTokens.
        const tokenized = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: base.usage,
            targetUsage: next.usage,
            tokenizedSplit: { matchedTokens: 200, invalidatedTokens: 800 },
        });
        expect(tokenized).toEqual({
            actualCachedTokens: 2_000,
            actualHitRate: 2_000 / 12_000,
            targetInputTokens: 12_000,
            cacheablePrefixShare: 0.2,
            cacheablePrefixTokens: 2_000,
            invalidatedTokens: 8_000,
            estimateSource: "tokenizer_normalized",
        });

        // Multi-round tool loops (`calls > 1`) must use direct tokenizer counts rather than scaling by summed inputTokens.
        const multiCallBaseline = { ...base.usage!, inputTokens: 30_000, calls: 3 };
        const multiCall = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: multiCallBaseline,
            targetUsage: next.usage,
            tokenizedSplit: { matchedTokens: 200, invalidatedTokens: 800 },
        });
        expect(multiCall).toMatchObject({
            cacheablePrefixShare: 0.2,
            cacheablePrefixTokens: 200,
            invalidatedTokens: 800,
            estimateSource: "tokenizer",
        });

        // Full prefix match reports exact 0 invalidated tokens.
        const cleanDiff = analyzePromptCacheDiff(base, {
            ...base,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 11_000,
                cachedContentTokenCount: 9_900,
                candidatesTokenCount: 50,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100),
                contents: [
                    { role: "user", parts: [{ text: "가".repeat(100) }] },
                    { role: "model", parts: [{ text: "reply" }] },
                ],
            }),
        });
        expect(
            computeCacheTokenBreakdown({
                diagnosis: cleanDiff.diagnosis,
                hasBaseline: true,
                baselineUsage: base.usage,
                targetUsage: parseGeminiUsageMetadata({
                    promptTokenCount: 11_000,
                    cachedContentTokenCount: 9_900,
                    candidatesTokenCount: 50,
                }),
            }),
        ).toEqual({
            actualCachedTokens: 9_900,
            actualHitRate: 0.9,
            targetInputTokens: 11_000,
            cacheablePrefixShare: 1,
            cacheablePrefixTokens: 10_000,
            invalidatedTokens: 0,
            estimateSource: "exact_zero",
        });
    });
});
