import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatPromptSnapshotsResponse, PromptSnapshotRecord } from "../../../shared/promptSnapshots.ts";

const mockList = vi.hoisted(() => vi.fn<() => Promise<ChatPromptSnapshotsResponse>>());
const mockRead = vi.hoisted(() => vi.fn<(id: string) => Promise<PromptSnapshotRecord | null>>());
const mockClear = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock("src/ts/network/promptSnapshots", () => ({
    listChatPromptSnapshots: mockList,
    readPromptSnapshot: mockRead,
    clearChatPromptSnapshots: mockClear,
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
        const firstBreak = target.querySelector('[data-diff-status="first_break"]');
        expect(firstBreak).not.toBeNull();
        expect(firstBreak?.textContent).toContain("System Instruction");
        expect(firstBreak?.textContent).toContain("10:05");
    });
});
