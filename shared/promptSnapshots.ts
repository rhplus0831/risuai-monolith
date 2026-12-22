/**
 * Wire shapes for per-chat prompt snapshots (`save/data/prompt-snapshots.sqlite`) and
 * `/api/prompt-snapshots` routes used by the Prompt & Cache Inspector and chat cost dashboard.
 */

import {
    dynamicSlotFigures,
    parseContextReport,
    type ContextMemoryPlacement,
    type ContextReport,
    type DynamicSlotFigures,
} from "./contextReport.ts";
import type { MessageGenerationCost, MessageTokenUsage } from "./llm/usage.ts";

export const PROMPT_SNAPSHOTS_PATH = "/api/prompt-snapshots";
export const PROMPT_SNAPSHOTS_CHAT_PATH = "/api/prompt-snapshots/chat";

/** Whether a send attempted prompt-cache preservation via the template's dynamic slot. */
export type PromptCachePreservationMode = "dynamic" | "none";

/**
 * Compact cache-preservation and dynamic-slot diagnostics projected from `Message.generationInfo.context`
 * (or a reroll candidate's `generationInfo.context`). Absent/null when message context is unavailable.
 */
export interface PromptSnapshotCachePlacement {
    preservation: PromptCachePreservationMode;
    /** Structured Memory placement state when Structured Memory ran on this send. */
    memory?: {
        placement?: ContextMemoryPlacement;
        /** Dynamic-slot memory tokens (mid-term + volatile), when confirmed by the final recheck. */
        dynamicTokens?: number;
    };
    /** Lorebook prompt-cache placement when `loreCacheMode` took effect on this send. */
    lore?: NonNullable<ContextReport["lore"]["cache"]>;
    /** What the send placed at the `dynamic` card (`dynamicSlotFigures`), as the context meter shows it. */
    dynamic?: DynamicSlotFigures;
}

/**
 * Projects a stored `ContextReport` into a lightweight cache-preservation summary for the Prompt & Cache
 * Inspector. Returns null when the report is missing, invalid, or predates `memory.placement` on a
 * Structured Memory send without positive dynamic tokens, lore caching or a dynamic section. The
 * figures come from the reply's own report, so they stay the ones that send had.
 */
export function extractPromptSnapshotCachePlacement(rawContext: unknown): PromptSnapshotCachePlacement | null {
    const context = parseContextReport(rawContext);
    if (!context) return null;
    const placement = projectCachePlacement(context);
    const dynamic = dynamicSlotFigures(context);
    if (!dynamic) return placement;
    // A send that placed a dynamic section used the slot, whatever older fields say.
    return {
        ...(placement ?? {}),
        preservation: placement?.preservation === "dynamic" || dynamic.section ? "dynamic" : "none",
        dynamic,
    };
}

function projectCachePlacement(context: ContextReport): PromptSnapshotCachePlacement | null {
    const lore = context.lore.cache ? { ...context.lore.cache } : undefined;
    if (context.memory?.kind === "structuredMemory") {
        const placement = context.memory.placement;
        const dynamicTokens = context.memory.dynamic;
        if (placement) {
            const dynamicUsed = placement.action !== "unsplit" || lore !== undefined;
            return {
                preservation: dynamicUsed ? "dynamic" : "none",
                memory: {
                    placement: { ...placement },
                    ...(dynamicTokens !== undefined ? { dynamicTokens } : {}),
                },
                ...(lore ? { lore } : {}),
            };
        }
        if ((dynamicTokens !== undefined && dynamicTokens > 0) || lore !== undefined) {
            return {
                preservation: "dynamic",
                ...(dynamicTokens !== undefined ? { memory: { dynamicTokens } } : {}),
                ...(lore ? { lore } : {}),
            };
        }
        return null;
    }

    if (lore) {
        return {
            preservation: "dynamic",
            lore,
        };
    }

    return { preservation: "none" };
}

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
    /** Dynamic-slot cache-preservation summary from the linked reply's `ContextReport`, when available. */
    cachePlacement?: PromptSnapshotCachePlacement | null;
    /** True when the redacted wire request JSON is stored and available for diffing. */
    hasWireBody: boolean;
    wireBodyBytes: number;
    truncated: boolean;
}

/** Full snapshot record including the stored wire request body JSON. */
export interface PromptSnapshotRecord extends PromptSnapshotSummary {
    wireBody: string | null;
}

/**
 * Aggregated usage and cost across all recorded replies in a chat. The token sums cover the `turnsWithUsage`
 * replies, and the cache sums and the average the `turnsWithCacheReport` ones; with none, they are 0 only for
 * want of a figure.
 */
export interface ChatUsageTotals {
    turns: number;
    turnsWithUsage: number;
    /** Replies whose usage says how much was read from cache (`reportsCacheRead`). */
    turnsWithCacheReport: number;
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
    /** Weighted average cache hit rate across the replies that reported a cache read count. */
    avgCacheHitRate: number | null;
}

/** `GET /api/prompt-snapshots/chat/:chaId/:chatId`: chronological turn list (oldest → newest) + chat totals. */
export interface ChatPromptSnapshotsResponse {
    chaId: string;
    chatId: string;
    items: PromptSnapshotSummary[];
    totals: ChatUsageTotals;
}
