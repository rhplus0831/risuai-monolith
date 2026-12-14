/**
 * Wire shapes for per-chat prompt snapshots (`save/data/prompt-snapshots.sqlite`) and
 * `/api/prompt-snapshots` routes used by the Prompt & Cache Inspector and chat cost dashboard.
 */

import type { MessageGenerationCost, MessageTokenUsage } from "./llm/usage.ts";

export const PROMPT_SNAPSHOTS_PATH = "/api/prompt-snapshots";
export const PROMPT_SNAPSHOTS_CHAT_PATH = "/api/prompt-snapshots/chat";

/** One captured chat send request's metadata, usage, and cost (wire body omitted from list responses). */
export interface PromptSnapshotSummary {
    id: string;
    requestId: string;
    jobId: string | null;
    chaId: string;
    chatId: string;
    messageId: string | null;
    /** 0-based index of the message in the chat when still present, else null. */
    messageIndex: number | null;
    /** Short preview of the generated reply text (for dropdown labels). */
    replyPreview: string | null;
    modelId: string | null;
    provider: string | null;
    endpoint: string | null;
    createdAt: number;
    usage: MessageTokenUsage | null;
    cost: MessageGenerationCost | null;
    /** True when the redacted wire request JSON is stored and available for diffing. */
    hasWireBody: boolean;
    wireBodyBytes: number;
    truncated: boolean;
}

/** Full snapshot record including the stored wire request body JSON. */
export interface PromptSnapshotRecord extends PromptSnapshotSummary {
    wireBody: string | null;
}

/** Aggregated usage and cost across all recorded replies in a chat. */
export interface ChatUsageTotals {
    turns: number;
    turnsWithUsage: number;
    turnsWithSnapshot: number;
    inputTokens: number;
    uncachedInputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    totalTokens: number;
    totalUsd: number;
    savedUsd: number;
    /** Weighted average cache hit rate across all turns with input tokens (`cacheReadTokens / inputTokens`). */
    avgCacheHitRate: number | null;
}

/** `GET /api/prompt-snapshots/chat/:chaId/:chatId`: chronological turn list (oldest → newest) + chat totals. */
export interface ChatPromptSnapshotsResponse {
    chaId: string;
    chatId: string;
    items: PromptSnapshotSummary[];
    totals: ChatUsageTotals;
}
