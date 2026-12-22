import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";
import { alertConfirm } from "src/ts/alert";
import type { PromptInspectorRequest } from "src/ts/promptInspector.svelte";
import { LLMTokenizer } from "../../../shared/llm.ts";
import type {
    ChatPromptSnapshotsResponse,
    PromptSnapshotRecord,
    PromptSnapshotSummary,
} from "../../../shared/promptSnapshots.ts";
import type { TabTokenScope } from "../../../shared/tokenizerChoice.ts";

const mockList = vi.hoisted(() => vi.fn<(chaId: string, chatId: string) => Promise<ChatPromptSnapshotsResponse>>());
const mockRead = vi.hoisted(() => vi.fn<(id: string) => Promise<PromptSnapshotRecord | null>>());
const mockClear = vi.hoisted(() => vi.fn<(chaId: string, chatId: string) => Promise<void>>());
const defaultTokenScope: TabTokenScope = {
    aiModel: "gpt-4o",
    currentPluginProvider: "",
    modelTokenizer: LLMTokenizer.tiktokenO200Base,
    pluginTokenizer: "none",
    customTokenizer: "",
    googleClaudeTokenizing: false,
    useTokenizerCaching: true,
};
const mockJobTokenScope = vi.hoisted(() => vi.fn<() => TabTokenScope>());
const mockCountTokensBatch = vi.hoisted(() =>
    vi.fn<(texts: readonly string[], scope: TabTokenScope, signal: AbortSignal) => Promise<number[]>>(),
);

vi.mock("src/ts/network/promptSnapshots", () => ({
    listChatPromptSnapshots: mockList,
    readPromptSnapshot: mockRead,
    clearChatPromptSnapshots: mockClear,
}));

vi.mock("src/ts/tokenizer", () => ({
    jobTokenScope: mockJobTokenScope,
    countTokensBatchInScope: mockCountTokensBatch,
}));

vi.mock("src/ts/alert", () => ({
    alertConfirm: vi.fn(async () => true),
    alertError: vi.fn(),
}));

import PromptCacheInspectorModal from "./PromptCacheInspectorModal.svelte";

const mounted: Record<string, unknown>[] = [];

afterEach(() => {
    while (mounted.length > 0) {
        unmount(mounted.pop()!);
    }
    document.body.innerHTML = "";
    vi.clearAllMocks();
});

async function flushAsync() {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
    }
    flushSync();
}

describe("PromptCacheInspectorModal", () => {
    it("renders session overview KPIs and switches into Gemini prefix-break diff on click", async () => {
        const snap1: PromptSnapshotRecord = {
            id: "req-1",
            requestId: "req-1",
            jobId: "job-1",
            chaId: "char-1",
            chatId: "chat-1",
            messageId: "m-1",
            messageIndex: 1,
            replyPreview: "Opening reply",
            modelId: "gemini-3.6-flash",
            provider: "GoogleCloud",
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent",
            createdAt: 10_000,
            usage: {
                inputTokens: 5_000,
                uncachedInputTokens: 5_000,
                cacheReadTokens: 0,
                outputTokens: 200,
                totalTokens: 5_200,
                source: "provider",
            },
            cost: {
                totalUsd: 0.0031,
                inputUsd: 0.0025,
                cacheReadUsd: 0,
                outputUsd: 0.0006,
                pricingSource: "catalog",
            },
            hasWireBody: true,
            wireBodyBytes: 120,
            truncated: false,
            wireBody: JSON.stringify({
                systemInstruction: { parts: [{ text: "Persona\nTime: 10:00" }] },
                contents: [{ role: "user", parts: [{ text: "Hello" }] }],
            }),
        };

        const snap2: PromptSnapshotRecord = {
            ...snap1,
            id: "req-2",
            requestId: "req-2",
            messageId: "m-2",
            messageIndex: 3,
            replyPreview: "Second reply",
            createdAt: 20_000,
            usage: {
                inputTokens: 6_000,
                uncachedInputTokens: 6_000,
                cacheReadTokens: 0,
                outputTokens: 250,
                reasoningTokens: 300,
                totalTokens: 6_550,
                source: "provider",
            },
            cost: {
                totalUsd: 0.00465,
                inputUsd: 0.003,
                cacheReadUsd: 0,
                outputUsd: 0.00165,
                pricingSource: "catalog",
            },
            wireBody: JSON.stringify({
                systemInstruction: { parts: [{ text: "Persona\nTime: 10:05" }] },
                contents: [
                    { role: "user", parts: [{ text: "Hello" }] },
                    { role: "model", parts: [{ text: "Opening reply" }] },
                    { role: "user", parts: [{ text: "Next" }] },
                ],
            }),
        };

        mockList.mockResolvedValue({
            chaId: "char-1",
            chatId: "chat-1",
            items: [{ ...snap1 }, { ...snap2 }],
            totals: {
                turns: 2,
                turnsWithUsage: 2,
                turnsWithSnapshot: 2,
                inputTokens: 11_000,
                uncachedInputTokens: 11_000,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 450,
                reasoningTokens: 300,
                totalTokens: 11_750,
                totalUsd: 0.00775,
                savedUsd: 0,
                avgCacheHitRate: 0,
            },
        });
        mockRead.mockImplementation(async (id) => (id === "req-1" ? snap1 : id === "req-2" ? snap2 : null));
        mockJobTokenScope.mockReturnValue(defaultTokenScope);
        // Matched prefix ("Persona\nTime: 10:0") gets 200 tokens, invalidated suffix ("0") + turn ("Hello") get 800 tokens -> 20% cacheable.
        mockCountTokensBatch.mockResolvedValue([200, 100, 700]);

        const target = document.createElement("div");
        document.body.appendChild(target);
        const onClose = vi.fn();

        mounted.push(
            mount(PromptCacheInspectorModal, {
                target,
                props: {
                    request: { chatRef: { chaId: "char-1", chatId: "chat-1" }, tab: "overview" },
                    onClose,
                },
            }),
        );
        await flushAsync();

        expect(target.querySelector("[data-inspector-overview]")).not.toBeNull();
        expect(target.textContent).toContain("$0.0077");
        expect(target.textContent).toContain("Second reply");

        // Switch to the Diff tab (defaults to comparing req-1 -> req-2).
        const diffTabBtn = target.querySelector<HTMLButtonElement>('[data-inspector-tab="diff"]')!;
        diffTabBtn.click();
        await flushAsync();

        const diagnosisEl = target.querySelector("[data-cache-diagnosis]");
        expect(diagnosisEl?.getAttribute("data-cache-diagnosis")).toBe("system_changed");
        expect(diagnosisEl?.getAttribute("data-cache-partial-hit")).toBeNull();
        expect(diagnosisEl?.textContent).toContain("About 20% of the previous prefix could have been cached");
        const tokenSummary = diagnosisEl?.querySelector("[data-cache-token-summary]");
        expect(tokenSummary?.textContent).toContain("Cached 0 tokens");
        expect(tokenSummary?.textContent).toContain("Matched prefix ~1,000 tokens");
        expect(tokenSummary?.textContent).toContain("Invalidated ~4,000 tokens");
        expect(mockCountTokensBatch).toHaveBeenCalledTimes(1);
        const firstBreak = target.querySelector('[data-diff-status="first_break"]');
        expect(firstBreak).not.toBeNull();
        expect(firstBreak?.textContent).toContain("System Instruction");
        expect(firstBreak?.textContent).toContain("10:05");
    });

    it("surfaces actual cached ratio, partial-hit tone, and tokenized invalidated counts on context trimming", async () => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
        ];
        const snap1: PromptSnapshotRecord = {
            id: "trim-1",
            requestId: "trim-1",
            jobId: "job-1",
            chaId: "char-1",
            chatId: "chat-1",
            messageId: "m-1",
            messageIndex: 1,
            replyPreview: "First",
            modelId: "gemini-2.5-pro",
            provider: "GoogleCloud",
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent",
            createdAt: 10_000,
            usage: {
                inputTokens: 10_000,
                uncachedInputTokens: 10_000,
                cacheReadTokens: 0,
                outputTokens: 200,
                totalTokens: 10_200,
                source: "provider",
            },
            cost: null,
            hasWireBody: true,
            wireBodyBytes: 200,
            truncated: false,
            wireBody: JSON.stringify({
                systemInstruction: { parts: [{ text: "Long system prompt" }] },
                contents: turns,
            }),
        };
        const snap2: PromptSnapshotRecord = {
            ...snap1,
            id: "trim-2",
            requestId: "trim-2",
            messageId: "m-2",
            messageIndex: 3,
            replyPreview: "Trimmed",
            createdAt: 20_000,
            usage: {
                inputTokens: 10_000,
                uncachedInputTokens: 6_000,
                cacheReadTokens: 4_000,
                outputTokens: 200,
                totalTokens: 10_200,
                source: "provider",
            },
            wireBody: JSON.stringify({
                systemInstruction: { parts: [{ text: "Long system prompt" }] },
                contents: [...turns.slice(2), { role: "user", parts: [{ text: "Turn 5: follow up" }] }],
            }),
        };

        mockList.mockResolvedValue({
            chaId: "char-1",
            chatId: "chat-1",
            items: [{ ...snap1 }, { ...snap2 }],
            totals: {
                turns: 2,
                turnsWithUsage: 2,
                turnsWithSnapshot: 2,
                inputTokens: 20_000,
                uncachedInputTokens: 16_000,
                cacheReadTokens: 4_000,
                cacheWriteTokens: 0,
                outputTokens: 400,
                reasoningTokens: 0,
                totalTokens: 20_400,
                totalUsd: 0,
                savedUsd: 0,
                avgCacheHitRate: 0.2,
            },
        });
        mockRead.mockImplementation(async (id) => (id === "trim-1" ? snap1 : id === "trim-2" ? snap2 : null));
        // Google Cloud remote counting should join each side into a single chunk (2 texts total instead of 5).
        mockJobTokenScope.mockReturnValue({
            ...defaultTokenScope,
            modelTokenizer: LLMTokenizer.GoogleCloud,
            googleClaudeTokenizing: true,
        });
        mockCountTokensBatch.mockResolvedValue([400, 600]);

        const target = document.createElement("div");
        document.body.appendChild(target);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target,
                props: { request: { chatRef: { chaId: "char-1", chatId: "chat-1" }, tab: "diff" } },
            }),
        );
        await flushAsync();

        expect(mockCountTokensBatch).toHaveBeenCalledTimes(1);
        expect(mockCountTokensBatch.mock.calls[0][0]).toHaveLength(2);

        const diagnosisEl = target.querySelector("[data-cache-diagnosis]");
        expect(diagnosisEl?.getAttribute("data-cache-diagnosis")).toBe("context_trimmed");
        expect(diagnosisEl?.getAttribute("data-cache-partial-hit")).toBe("true");
        expect(diagnosisEl?.textContent).toContain("40% of the input was cached.");
        const tokenSummary = diagnosisEl?.querySelector("[data-cache-token-summary]");
        expect(tokenSummary?.textContent).toContain("Cached 4,000 tokens");
        expect(tokenSummary?.textContent).toContain("Invalidated ~6,000 tokens");
        expect(tokenSummary?.textContent).not.toContain("Matched prefix");
    });

    it("skips tokenizer RPC on 100% cache hit and 0% model change, and falls back quietly on tokenizer refusal", async () => {
        const makeRec = (
            id: string,
            opts: { modelId?: string; tools: unknown[]; usage: PromptSnapshotRecord["usage"] },
        ): PromptSnapshotRecord => ({
            id,
            requestId: id,
            jobId: `job-${id}`,
            chaId: "char-1",
            chatId: "chat-1",
            messageId: `m-${id}`,
            messageIndex: id === "a" ? 1 : id === "b" ? 3 : id === "c" ? 5 : 7,
            replyPreview: id,
            modelId: opts.modelId ?? "gemini-3.6-flash",
            provider: "GoogleCloud",
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent",
            createdAt: id === "a" ? 10_000 : id === "b" ? 20_000 : id === "c" ? 30_000 : 40_000,
            usage: opts.usage,
            cost: null,
            hasWireBody: true,
            wireBodyBytes: 150,
            truncated: false,
            wireBody: JSON.stringify({
                tools: { functionDeclarations: opts.tools },
                systemInstruction: { parts: [{ text: "Narrator" }] },
                contents:
                    id === "b"
                        ? [
                              { role: "user", parts: [{ text: "Hi" }] },
                              { role: "model", parts: [{ text: "Hello" }] },
                          ]
                        : [{ role: "user", parts: [{ text: "Hi" }] }],
            }),
        });

        const recA = makeRec("a", {
            tools: [{ name: "alpha" }],
            usage: {
                inputTokens: 5_000,
                uncachedInputTokens: 5_000,
                cacheReadTokens: 0,
                outputTokens: 100,
                totalTokens: 5_100,
                calls: 1,
                source: "provider",
            },
        });
        const recB = makeRec("b", {
            tools: [{ name: "alpha" }],
            usage: {
                inputTokens: 6_000,
                uncachedInputTokens: 1_000,
                cacheReadTokens: 5_000,
                outputTokens: 100,
                totalTokens: 6_100,
                calls: 1,
                source: "provider",
            },
        });
        const recC = makeRec("c", {
            modelId: "gemini-2.5-pro",
            tools: [{ name: "alpha" }],
            usage: {
                inputTokens: 5_000,
                uncachedInputTokens: 5_000,
                cacheReadTokens: 0,
                outputTokens: 100,
                totalTokens: 5_100,
                calls: 1,
                source: "provider",
            },
        });
        const recD = makeRec("d", {
            modelId: "gemini-2.5-pro",
            tools: [{ name: "beta" }],
            usage: {
                inputTokens: 5_000,
                uncachedInputTokens: 5_000,
                cacheReadTokens: 0,
                outputTokens: 100,
                totalTokens: 5_100,
                calls: 1,
                source: "provider",
            },
        });

        mockList.mockResolvedValue({
            chaId: "char-1",
            chatId: "chat-1",
            items: [{ ...recA }, { ...recB }, { ...recC }, { ...recD }],
            totals: {
                turns: 4,
                turnsWithUsage: 4,
                turnsWithSnapshot: 4,
                inputTokens: 21_000,
                uncachedInputTokens: 16_000,
                cacheReadTokens: 5_000,
                cacheWriteTokens: 0,
                outputTokens: 400,
                reasoningTokens: 0,
                totalTokens: 21_400,
                totalUsd: 0,
                savedUsd: 0,
                avgCacheHitRate: 5_000 / 21_000,
            },
        });
        mockRead.mockImplementation(async (id) =>
            id === "a" ? recA : id === "b" ? recB : id === "c" ? recC : id === "d" ? recD : null,
        );
        mockJobTokenScope.mockReturnValue(defaultTokenScope);

        // 1. Clean 100% prefix match (a -> b): no tokenizer call needed, shows exact cached + 0 invalidated.
        const targetHit = document.createElement("div");
        document.body.appendChild(targetHit);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetHit,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetRequestId: "b",
                    },
                },
            }),
        );
        await flushAsync();
        const hitDiag = targetHit.querySelector("[data-cache-diagnosis]");
        expect(hitDiag?.getAttribute("data-cache-diagnosis")).toBe("cache_hit");
        expect(hitDiag?.textContent).toContain("83% of the input was cached.");
        expect(hitDiag?.querySelector("[data-cache-token-summary]")?.textContent).toContain("Cached 5,000 tokens");
        expect(hitDiag?.querySelector("[data-cache-token-summary]")?.textContent).toContain("Invalidated 0 tokens");
        expect(mockCountTokensBatch).not.toHaveBeenCalled();

        // 2. 0% match (model change b -> c): skips tokenizer RPC and avoids "About 0%" phrasing.
        const targetModel = document.createElement("div");
        document.body.appendChild(targetModel);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetModel,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetRequestId: "c",
                    },
                },
            }),
        );
        await flushAsync();
        const modelDiag = targetModel.querySelector("[data-cache-diagnosis]");
        expect(modelDiag?.getAttribute("data-cache-diagnosis")).toBe("model_changed");
        expect(modelDiag?.textContent).toContain("None of the previous prefix could be cached.");
        expect(modelDiag?.querySelector("[data-cache-token-summary]")?.textContent).toContain("Cached 0 tokens");
        expect(modelDiag?.querySelector("[data-cache-token-summary]")?.textContent).toContain(
            "Invalidated ~6,000 tokens",
        );
        expect(mockCountTokensBatch).not.toHaveBeenCalled();

        // 3. Tokenizer refusal on mid-segment diff (c -> d) keeps char-proportional fallback quietly.
        mockCountTokensBatch.mockRejectedValue(new Error("tokenizer refused the text"));
        const targetTools = document.createElement("div");
        document.body.appendChild(targetTools);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetTools,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetRequestId: "d",
                    },
                },
            }),
        );
        await flushAsync();
        const toolDiag = targetTools.querySelector("[data-cache-diagnosis]");
        expect(toolDiag?.getAttribute("data-cache-diagnosis")).toBe("tools_changed");
        expect(toolDiag?.querySelector("[data-cache-token-summary]")?.textContent).toContain("Cached 0 tokens");
        expect(mockCountTokensBatch).toHaveBeenCalledTimes(1);
    });

    it("prioritizes targetRequestId across rerolls on the same messageId and never silently falls back to another request when missing", async () => {
        const makeSnap = (id: string, messageId: string, text: string): PromptSnapshotRecord => ({
            id,
            requestId: id,
            jobId: `job-${id}`,
            chaId: "char-1",
            chatId: "chat-1",
            messageId,
            messageIndex: 3,
            replyPreview: text,
            modelId: "claude-sonnet-4-5-20250929",
            provider: "Anthropic",
            endpoint: "https://api.anthropic.com/v1/messages",
            createdAt: 10_000,
            usage: {
                inputTokens: 4_000,
                uncachedInputTokens: 1_000,
                cacheReadTokens: 3_000,
                outputTokens: 120,
                totalTokens: 4_120,
                source: "provider",
            },
            cost: null,
            hasWireBody: true,
            wireBodyBytes: 100,
            truncated: false,
            wireBody: JSON.stringify({
                system: [{ type: "text", text }],
                messages: [{ role: "user", content: "Hi" }],
            }),
        });

        const baseSnap = makeSnap("req-base", "m-1", "Baseline system");
        const rerollA = makeSnap("req-reroll-a", "m-2", "Candidate A prompt");
        const rerollB = makeSnap("req-reroll-b", "m-2", "Candidate B prompt");

        mockList.mockResolvedValue({
            chaId: "char-1",
            chatId: "chat-1",
            items: [{ ...baseSnap }, { ...rerollA }, { ...rerollB }],
            totals: {
                turns: 3,
                turnsWithUsage: 3,
                turnsWithSnapshot: 3,
                inputTokens: 12_000,
                uncachedInputTokens: 3_000,
                cacheReadTokens: 9_000,
                cacheWriteTokens: 0,
                outputTokens: 360,
                reasoningTokens: 0,
                totalTokens: 12_360,
                totalUsd: 0,
                savedUsd: 0,
                avgCacheHitRate: 0.75,
            },
        });
        mockRead.mockImplementation(async (id) =>
            id === "req-base" ? baseSnap : id === "req-reroll-a" ? rerollA : id === "req-reroll-b" ? rerollB : null,
        );
        mockJobTokenScope.mockReturnValue(defaultTokenScope);
        mockCountTokensBatch.mockResolvedValue([100, 100]);

        // 1. Opening Candidate A by targetRequestId selects req-reroll-a (NOT the newer req-reroll-b on the same messageId m-2!).
        const targetA = document.createElement("div");
        document.body.appendChild(targetA);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetA,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetMessageId: "m-2",
                        targetRequestId: "req-reroll-a",
                    },
                },
            }),
        );
        await flushAsync();
        const selectA = targetA.querySelector<HTMLSelectElement>("[data-inspector-target-select]")!;
        expect(selectA.value).toBe("req-reroll-a");
        expect(targetA.querySelector("[data-inspector-target-missing]")).toBeNull();

        // 2. Opening a reply whose targetRequestId was evicted/not recorded MUST NOT fall back to m-2's other candidate or list.at(-1)!
        const targetMissing = document.createElement("div");
        document.body.appendChild(targetMissing);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetMissing,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetMessageId: "m-2",
                        targetRequestId: "req-evicted",
                    },
                },
            }),
        );
        await flushAsync();
        expect(targetMissing.querySelector("[data-inspector-target-missing]")).not.toBeNull();
        expect(targetMissing.querySelector("[data-cache-diagnosis]")).toBeNull();

        // 3. Opening a legacy reply with no targetRequestId on a messageId with multiple ambiguous snapshots also refuses to guess.
        const targetAmbiguous = document.createElement("div");
        document.body.appendChild(targetAmbiguous);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target: targetAmbiguous,
                props: {
                    request: {
                        chatRef: { chaId: "char-1", chatId: "chat-1" },
                        tab: "diff",
                        targetMessageId: "m-2",
                        targetRequestId: null,
                    },
                },
            }),
        );
        await flushAsync();
        expect(targetAmbiguous.querySelector("[data-inspector-target-missing]")).not.toBeNull();
    });

    it("shows dynamic-slot cache preservation badges in overview rows and side-by-side in the diff tab", async () => {
        const makeRec = (
            id: string,
            messageIndex: number,
            cachePlacement: PromptSnapshotRecord["cachePlacement"],
        ): PromptSnapshotRecord => ({
            id,
            requestId: id,
            jobId: `job-${id}`,
            chaId: "char-1",
            chatId: "chat-1",
            messageId: `m-${id}`,
            messageIndex,
            replyPreview: `Reply ${id}`,
            modelId: "gemini-3.6-flash",
            provider: "GoogleCloud",
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent",
            createdAt: messageIndex * 10_000,
            usage: {
                inputTokens: 5_000,
                uncachedInputTokens: 2_000,
                cacheReadTokens: 3_000,
                outputTokens: 120,
                totalTokens: 5_120,
                calls: 1,
                source: "provider",
            },
            cost: null,
            cachePlacement,
            hasWireBody: true,
            wireBodyBytes: 120,
            truncated: false,
            wireBody: JSON.stringify({
                systemInstruction: { parts: [{ text: "Static system" }] },
                contents: [{ role: "user", parts: [{ text: `Turn ${id}` }] }],
            }),
        });

        const legacyRec = makeRec("legacy", 1, null);
        const unsplitRec = makeRec("unsplit", 3, {
            preservation: "none",
            memory: { placement: { action: "unsplit" }, dynamicTokens: 0 },
        });
        const dynamicRec = makeRec("dynamic", 5, {
            preservation: "dynamic",
            memory: {
                placement: { action: "reused", staged: true, midTermIncluded: true },
                dynamicTokens: 420,
            },
            lore: { mode: "split", card: 300, retained: 0, tail: 180 },
        });

        mockList.mockResolvedValue({
            chaId: "char-1",
            chatId: "chat-1",
            items: [{ ...legacyRec }, { ...unsplitRec }, { ...dynamicRec }],
            totals: {
                turns: 3,
                turnsWithUsage: 3,
                turnsWithSnapshot: 3,
                inputTokens: 15_000,
                uncachedInputTokens: 6_000,
                cacheReadTokens: 9_000,
                cacheWriteTokens: 0,
                outputTokens: 360,
                reasoningTokens: 0,
                totalTokens: 15_360,
                totalUsd: 0,
                savedUsd: 0,
                avgCacheHitRate: 0.6,
            },
        });
        mockRead.mockImplementation(async (id) =>
            id === "legacy" ? legacyRec : id === "unsplit" ? unsplitRec : id === "dynamic" ? dynamicRec : null,
        );
        mockJobTokenScope.mockReturnValue(defaultTokenScope);
        mockCountTokensBatch.mockResolvedValue([200, 100]);

        const target = document.createElement("div");
        document.body.appendChild(target);
        mounted.push(
            mount(PromptCacheInspectorModal, {
                target,
                props: { request: { chatRef: { chaId: "char-1", chatId: "chat-1" }, tab: "overview" } },
            }),
        );
        await flushAsync();

        // Overview table renders badges for known preservation states and omits them on legacy rows.
        const overviewBadges = [...target.querySelectorAll<HTMLElement>("[data-overview-preservation]")];
        expect(overviewBadges.map((el) => el.dataset.overviewPreservation)).toEqual(["dynamic", "none"]);
        expect(overviewBadges[0].textContent?.trim()).toBe("Dynamic");
        expect(overviewBadges[0].getAttribute("title")).toContain("Reused");
        expect(overviewBadges[0].getAttribute("title")).toContain("Keyword entries separated");
        expect(overviewBadges[1].textContent?.trim()).toBe("Not attempted");
        expect(overviewBadges[1].getAttribute("title")).toContain("Combined card");

        // Switch to Diff tab: compares baseline (`unsplit`) -> target (`dynamic`).
        target.querySelector<HTMLButtonElement>('[data-inspector-tab="diff"]')!.click();
        await flushAsync();

        const baselineStrip = target.querySelector<HTMLElement>('[data-inspector-preservation="baseline"]');
        const targetStrip = target.querySelector<HTMLElement>('[data-inspector-preservation="target"]');
        expect(baselineStrip?.dataset.preservationState).toBe("none");
        expect(baselineStrip?.textContent).toContain("Not attempted");
        expect(baselineStrip?.textContent).toContain("Combined card");
        expect(baselineStrip?.textContent).toContain("Cache mode off");

        expect(targetStrip?.dataset.preservationState).toBe("dynamic");
        expect(targetStrip?.textContent).toContain("Dynamic slot used");
        expect(targetStrip?.textContent).toContain("Reused");
        expect(targetStrip?.textContent).toContain("420 tokens");
        expect(targetStrip?.textContent).toContain("Keyword entries separated");
        expect(targetStrip?.textContent).toContain("180 tokens");

        // Compare legacy (`null`) -> unsplit: legacy side explicitly shows Unavailable.
        const targetSelect = target.querySelector<HTMLSelectElement>("[data-inspector-target-select]")!;
        changeSelect(targetSelect, "unsplit");
        await flushAsync();

        const legacyBaselineStrip = target.querySelector<HTMLElement>('[data-inspector-preservation="baseline"]');
        expect(legacyBaselineStrip?.dataset.preservationState).toBe("unavailable");
        expect(legacyBaselineStrip?.textContent).toContain("Unavailable");

        // Selecting a turn with no baseline omits the baseline preservation strip while keeping target visible.
        changeSelect(targetSelect, "legacy");
        await flushAsync();

        expect(target.querySelector('[data-inspector-preservation="baseline"]')).toBeNull();
        const legacyTargetStrip = target.querySelector<HTMLElement>('[data-inspector-preservation="target"]');
        expect(legacyTargetStrip?.dataset.preservationState).toBe("unavailable");
        expect(legacyTargetStrip?.textContent).toContain("Unavailable");
    });

    it("shows a prefix that matched as a hit only when the provider reported a cache read", async () => {
        const block = (text: string, marked = false) => ({
            type: "text",
            text,
            ...(marked ? { cache_control: { type: "ephemeral" } } : {}),
        });
        const makeRec = (
            id: string,
            system: unknown[],
            usage: PromptSnapshotRecord["usage"],
        ): PromptSnapshotRecord => ({
            id,
            requestId: id,
            jobId: `job-${id}`,
            chaId: "char-1",
            chatId: "chat-1",
            messageId: `m-${id}`,
            messageIndex: id === "a" ? 1 : id === "b" ? 3 : 5,
            replyPreview: id,
            modelId: "claude-sonnet-4-5",
            provider: "Anthropic",
            endpoint: "https://api.anthropic.com/v1/messages",
            createdAt: id === "a" ? 10_000 : id === "b" ? 20_000 : 30_000,
            usage,
            cost: null,
            hasWireBody: true,
            wireBodyBytes: 150,
            truncated: false,
            wireBody: JSON.stringify({ system, messages: [{ role: "user", content: [block("Hi")] }] }),
        });
        // The marker moves from the base to the update behind it; the turn number behind both changes.
        const recA = makeRec("a", [block("Rules"), block("Base", true), block("Turn 2")], null);
        const withUpdate = [block("Rules"), block("Base"), block("Update 1", true)];
        const recB = makeRec("b", [...withUpdate, block("Turn 2")], null);
        const read: NonNullable<PromptSnapshotRecord["usage"]> = {
            inputTokens: 6_000,
            uncachedInputTokens: 1_500,
            cacheReadTokens: 4_500,
            outputTokens: 100,
            totalTokens: 6_100,
            calls: 1,
            source: "provider",
        };
        const recC = makeRec("c", [...withUpdate, block("Turn 2")], read);
        const list = (items: PromptSnapshotRecord[]) =>
            mockList.mockResolvedValue({
                chaId: "char-1",
                chatId: "chat-1",
                items,
                totals: {
                    turns: 3,
                    turnsWithUsage: 1,
                    turnsWithSnapshot: 3,
                    inputTokens: 6_000,
                    uncachedInputTokens: 1_500,
                    cacheReadTokens: 4_500,
                    cacheWriteTokens: 0,
                    outputTokens: 100,
                    reasoningTokens: 0,
                    totalTokens: 6_100,
                    totalUsd: 0,
                    savedUsd: 0,
                    avgCacheHitRate: 0.75,
                },
            });
        list([recA, recB, recC]);
        mockRead.mockImplementation(async (id) => (id === "a" ? recA : id === "b" ? recB : id === "c" ? recC : null));
        mockJobTokenScope.mockReturnValue(defaultTokenScope);
        mockCountTokensBatch.mockImplementation(async (texts) => texts.map(() => 100));
        const open = async (targetRequestId: string) => {
            const target = document.createElement("div");
            document.body.appendChild(target);
            const request: PromptInspectorRequest = {
                chatRef: { chaId: "char-1", chatId: "chat-1" },
                tab: "diff",
                targetRequestId,
            };
            mounted.push(mount(PromptCacheInspectorModal, { target, props: { request } }));
            await flushAsync();
            return target;
        };

        // The body in front of the update is the last request's, and the moved marker ends nothing: the first
        // difference is the update itself. Without usage the summary holds estimates alone.
        const appended = await open("b");
        const appendedDiag = appended.querySelector("[data-cache-diagnosis]")!;
        expect(appendedDiag.getAttribute("data-cache-diagnosis")).toBe("system_changed");
        expect(appendedDiag.textContent).toContain("System #3");
        const appendedSummary = appendedDiag.querySelector("[data-cache-token-summary]")!;
        expect(appendedSummary.querySelector('[data-token-summary-kind="cached"]')).toBeNull();
        expect(appendedSummary.querySelector('[data-token-summary-kind="cacheable"]')?.textContent).toContain("~");
        appended.querySelector<HTMLButtonElement>('[data-inspector-filter="all"]')!.click();
        flushSync();
        const statuses = [...appended.querySelectorAll<HTMLElement>("[data-diff-status]")].map(
            (row) => row.dataset.diffStatus,
        );
        expect(statuses.slice(0, 4)).toEqual(["matched", "matched", "matched", "first_break"]);
        expect(appended.querySelector('[data-diff-row-index="1"]')?.textContent).toContain(
            language.promptInspector.statusMatched,
        );

        // The whole body matched and the provider reported a read: the one case shown as a hit.
        const measured = await open("c");
        const measuredDiag = measured.querySelector("[data-cache-diagnosis]")!;
        expect(measuredDiag.getAttribute("data-cache-diagnosis")).toBe("cache_hit");
        expect(measuredDiag.textContent).toContain("75% of the input was cached.");
        expect(measuredDiag.querySelector('[data-token-summary-kind="cached"]')?.textContent).toBe(
            "Cached 4,500 tokens",
        );

        // The same match without a count is not one.
        list([recA, recB, { ...recC, usage: null }]);
        const unmeasured = await open("c");
        const unmeasuredDiag = unmeasured.querySelector("[data-cache-diagnosis]")!;
        expect(unmeasuredDiag.getAttribute("data-cache-diagnosis")).toBe("prefix_matched");
        expect(unmeasuredDiag.textContent).toContain(language.promptInspector.causePrefixMatched);
        expect(unmeasuredDiag.textContent).not.toMatch(/was cached|Cached \d/);
        expect(unmeasuredDiag.querySelector('[data-token-summary-kind="cached"]')).toBeNull();
    });
});

describe("PromptCacheInspectorModal's snapshot list", () => {
    /** The server's snapshots by chat, one per chat until cleared. */
    let stored: Map<string, PromptSnapshotSummary[]>;

    const snapshot = (chatId: string): PromptSnapshotSummary => ({
        id: `req-${chatId}`,
        requestId: `req-${chatId}`,
        jobId: "job",
        chaId: "char-1",
        chatId,
        messageId: "m-1",
        messageIndex: 1,
        replyPreview: `Reply in ${chatId}`,
        modelId: "gpt-4o",
        provider: "OpenAI",
        endpoint: "https://api.openai.com/v1/chat/completions",
        createdAt: 10_000,
        usage: null,
        cost: null,
        hasWireBody: false,
        wireBodyBytes: 0,
        truncated: false,
    });
    /** A list answer as the server holds the chat now. */
    const answer = (chaId: string, chatId: string): ChatPromptSnapshotsResponse => {
        const items = stored.get(chatId) ?? [];
        return {
            chaId,
            chatId,
            items,
            totals: {
                turns: items.length,
                turnsWithUsage: 0,
                turnsWithSnapshot: items.length,
                inputTokens: 0,
                uncachedInputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0,
                reasoningTokens: 0,
                totalTokens: 0,
                totalUsd: 0,
                savedUsd: 0,
                avgCacheHitRate: null,
            },
        };
    };

    beforeEach(() => {
        stored = new Map(["chat-1", "chat-2"].map((chatId) => [chatId, [snapshot(chatId)]]));
        mockList.mockImplementation(async (chaId, chatId) => answer(chaId, chatId));
        mockClear.mockImplementation(async (_chaId, chatId) => void stored.delete(chatId));
    });

    async function openInspector() {
        const request = (chatId: string): PromptInspectorRequest => ({
            chatRef: { chaId: "char-1", chatId },
            tab: "overview",
        });
        const props = reactiveProps({ request: request("chat-1") });
        const target = document.createElement("div");
        document.body.appendChild(target);
        const inspector = mount(PromptCacheInspectorModal, { target, props });
        mounted.push(inspector);
        await flushAsync();
        expect(target.textContent).toContain("Reply in chat-1");
        return {
            target,
            press: (label: string) =>
                [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click(),
            show: async (chatId: string) => {
                props.request = request(chatId);
                await flushAsync();
            },
            close: async () => {
                mounted.splice(mounted.indexOf(inspector), 1);
                await unmount(inspector);
            },
        };
    }

    /** Presses Clear and leaves the question open; the returned function confirms it. */
    function askToClear(inspector: Awaited<ReturnType<typeof openInspector>>) {
        let confirm!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockReturnValueOnce(new Promise((resolve) => (confirm = resolve)));
        inspector.press(language.promptInspector.clearSnapshots);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.promptInspector.clearConfirm);
        return async () => {
            confirm(true);
            await flushAsync();
        };
    }

    /** Presses Refresh with an answer read now that arrives only when the returned function is called. */
    function refreshSlowly(inspector: Awaited<ReturnType<typeof openInspector>>) {
        let arrive!: () => void;
        mockList.mockImplementationOnce((chaId, chatId) => {
            const read = answer(chaId, chatId);
            return new Promise((resolve) => (arrive = () => resolve(read)));
        });
        inspector.press(language.promptInspector.refresh);
        return async () => {
            arrive();
            await flushAsync();
        };
    }

    it.each(["shows another chat", "was closed"])(
        "clears nothing when the inspector %s before the question is confirmed",
        async (change) => {
            const inspector = await openInspector();
            const confirm = askToClear(inspector);
            await (change === "was closed" ? inspector.close() : inspector.show("chat-2"));
            await confirm();
            expect(mockClear).not.toHaveBeenCalled();
        },
    );

    it("keeps cleared snapshots away when a Refresh from before the clear answers last", async () => {
        const inspector = await openInspector();
        const arrive = refreshSlowly(inspector);
        await askToClear(inspector)();
        expect(mockClear).toHaveBeenCalledExactlyOnceWith("char-1", "chat-1");
        expect(inspector.target.textContent).not.toContain("Reply in chat-1");
        await arrive();
        expect(inspector.target.textContent).not.toContain("Reply in chat-1");
    });

    it("keeps the new chat's list when the previous chat's Refresh answers last", async () => {
        const inspector = await openInspector();
        const arrive = refreshSlowly(inspector);
        await inspector.show("chat-2");
        await arrive();
        expect(inspector.target.textContent).toContain("Reply in chat-2");
        expect(inspector.target.textContent).not.toContain("Reply in chat-1");
    });
});
