import { type HypaModel, isVoyageContextModel, isVoyageEmbeddingModel } from "./memory.ts";

/**
 * Shared token-budget batching helpers for embedding API requests across client and server.
 * Keeps each request within the provider token cap while placing any single oversized item or
 * contextual group in its own batch so batching always makes forward progress.
 */

export const MAX_EMBEDDING_TOKENS_PER_REQUEST = 110_000;

export type EmbeddingTokenCounter = (text: string) => number | Promise<number>;

const utf8Encoder = new TextEncoder();

/** Returns the UTF-8 byte length of `text`, used as a conservative fallback estimate for non-Voyage models. */
export function countUtf8Bytes(text: string): number {
    return utf8Encoder.encode(text).byteLength;
}

/** Whether `model` (plus optional custom model id) should be counted with the Voyage tokenizer. */
export function usesVoyageTokenizer(model: HypaModel, customModelName?: string): boolean {
    return (
        isVoyageEmbeddingModel(model) ||
        isVoyageContextModel(model) ||
        (model === "custom" && !!customModelName?.trim().toLowerCase().startsWith("voyage-"))
    );
}

/** Deduplicates `texts`, invokes `countBatch` once with unique texts, and returns counts in input order. */
export async function countEmbeddingTokensBatch(
    texts: readonly string[],
    countBatch: (uniqueTexts: readonly string[]) => Promise<number[]>,
): Promise<number[]> {
    if (texts.length === 0) return [];
    const unique = [...new Set(texts)];
    const uniqueCounts = await countBatch(unique);
    if (uniqueCounts.length !== unique.length) {
        throw new RangeError(
            `Embedding token counter length mismatch: ${unique.length} texts vs ${uniqueCounts.length} counts`,
        );
    }
    const byText = new Map<string, number>();
    for (let i = 0; i < unique.length; i++) {
        byText.set(unique[i], uniqueCounts[i]);
    }
    return texts.map((text) => byText.get(text)!);
}

/**
 * Partitions `items` in order so each batch has at most `maxItems` entries and at most `maxTokens`
 * tokens (per `tokenCounts`), except that a single entry over `maxTokens` goes alone in its batch.
 */
export function batchByTokenBudget<T>(
    items: readonly T[],
    tokenCounts: readonly number[],
    maxItems: number,
    maxTokens = MAX_EMBEDDING_TOKENS_PER_REQUEST,
): T[][] {
    if (items.length !== tokenCounts.length) {
        throw new RangeError(
            `batchByTokenBudget length mismatch: ${items.length} items vs ${tokenCounts.length} token counts`,
        );
    }
    if (!Number.isInteger(maxItems) || maxItems < 1) {
        throw new RangeError(`batchByTokenBudget requires maxItems >= 1, got ${maxItems}`);
    }
    const batches: T[][] = [];
    let batch: T[] = [];
    let tokens = 0;

    for (let index = 0; index < items.length; index++) {
        if (batch.length > 0 && (batch.length >= maxItems || tokens + tokenCounts[index] > maxTokens)) {
            batches.push(batch);
            batch = [];
            tokens = 0;
        }
        batch.push(items[index]);
        tokens += tokenCounts[index];
    }

    if (batch.length > 0) {
        batches.push(batch);
    }
    return batches;
}

/**
 * Partitions contextual document groups in order by group count, chunk count, and token budget,
 * keeping each group intact. A single group exceeding chunk or token limits is sent alone.
 */
export function batchContextualGroupsByBudget<G extends readonly unknown[]>(
    groups: readonly G[],
    groupTokenCounts: readonly number[],
    maxGroups: number,
    maxChunks: number,
    maxTokens = MAX_EMBEDDING_TOKENS_PER_REQUEST,
): G[][] {
    if (groups.length !== groupTokenCounts.length) {
        throw new RangeError(
            `batchContextualGroupsByBudget length mismatch: ${groups.length} groups vs ${groupTokenCounts.length} token counts`,
        );
    }
    if (!Number.isInteger(maxGroups) || maxGroups < 1) {
        throw new RangeError(`batchContextualGroupsByBudget requires maxGroups >= 1, got ${maxGroups}`);
    }
    const batches: G[][] = [];
    let currentBatch: G[] = [];
    let currentChunkCount = 0;
    let currentTokenCount = 0;

    for (let index = 0; index < groups.length; index++) {
        const group = groups[index];
        const groupTokens = groupTokenCounts[index];
        if (
            currentBatch.length > 0 &&
            (currentBatch.length + 1 > maxGroups ||
                currentChunkCount + group.length > maxChunks ||
                currentTokenCount + groupTokens > maxTokens)
        ) {
            batches.push(currentBatch);
            currentBatch = [];
            currentChunkCount = 0;
            currentTokenCount = 0;
        }
        currentBatch.push(group);
        currentChunkCount += group.length;
        currentTokenCount += groupTokens;
    }

    if (currentBatch.length > 0) {
        batches.push(currentBatch);
    }
    return batches;
}
