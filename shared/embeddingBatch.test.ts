// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { HypaModel } from "./memory.ts";
import {
    batchByTokenBudget,
    batchContextualGroupsByBudget,
    countEmbeddingTokensBatch,
    countUtf8Bytes,
    MAX_EMBEDDING_TOKENS_PER_REQUEST,
    usesVoyageTokenizer,
} from "./embeddingBatch.ts";

describe("countUtf8Bytes", () => {
    it.each([
        ["", 0],
        ["a", 1],
        ["가", 3],
        ["🙂", 4],
    ] as const)("counts %j as %i UTF-8 bytes", (text, bytes) => {
        expect(countUtf8Bytes(text)).toBe(bytes);
    });
});

describe("usesVoyageTokenizer", () => {
    it.each<[HypaModel, string | undefined]>([
        ["voyageContext3", undefined],
        ["voyageContext4", undefined],
        ["voyage4Large", undefined],
        ["voyage4", undefined],
        ["voyage4Lite", undefined],
        ["custom", "voyage-3-large"],
        ["custom", "  Voyage-4-Lite "],
    ])("selects Voyage tokenizer for %s / %s", (model, customModelName) => {
        expect(usesVoyageTokenizer(model, customModelName)).toBe(true);
    });

    it.each<[HypaModel, string | undefined]>([
        ["custom", "text-embedding-3-small"],
        ["custom", ""],
        ["custom", undefined],
        ["openai3large", undefined],
        ["openai3small", undefined],
        ["ada", undefined],
    ])("uses UTF-8 byte estimate for %s / %s", (model, customModelName) => {
        expect(usesVoyageTokenizer(model, customModelName)).toBe(false);
    });
});

describe("countEmbeddingTokensBatch", () => {
    it("deduplicates repeated texts and restores counts in input order", async () => {
        const countBatch = vi.fn(async (unique: readonly string[]) => unique.map((text) => text.length));
        await expect(countEmbeddingTokensBatch(["ab", "c", "ab", "def", "c"], countBatch)).resolves.toEqual([
            2, 1, 2, 3, 1,
        ]);
        expect(countBatch).toHaveBeenCalledExactlyOnceWith(["ab", "c", "def"]);
    });

    it("returns empty array without calling the counter for empty input", async () => {
        const countBatch = vi.fn(async () => []);
        await expect(countEmbeddingTokensBatch([], countBatch)).resolves.toEqual([]);
        expect(countBatch).not.toHaveBeenCalled();
    });

    it("rejects mismatched counter result lengths", async () => {
        await expect(countEmbeddingTokensBatch(["a", "b"], async () => [1])).rejects.toThrow(RangeError);
    });
});

describe("batchByTokenBudget", () => {
    it("exposes the 110,000 token budget constant", () => {
        expect(MAX_EMBEDDING_TOKENS_PER_REQUEST).toBe(110_000);
    });

    it.each([
        [
            [60_000, 60_000],
            [[0], [1]],
        ],
        [[50_000, 50_000, 10_000], [[0, 1, 2]]],
        [
            [200_000, 1_000, 1_000],
            [[0], [1, 2]],
        ],
    ])("splits token counts %j cleanly and isolates oversized items", (counts, expected) => {
        const items = counts.map((_, index) => index);
        expect(batchByTokenBudget(items, counts, 50)).toEqual(expected);
    });

    it("respects the item limit and preserves order", () => {
        const items = Array.from({ length: 120 }, (_, index) => index);
        const batches = batchByTokenBudget(
            items,
            items.map(() => 1),
            50,
        );
        expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
        expect(batches.flat()).toEqual(items);
    });

    it("returns no batches for empty input and validates arguments", () => {
        expect(batchByTokenBudget([], [], 50)).toEqual([]);
        expect(() => batchByTokenBudget(["a"], [], 50)).toThrow(RangeError);
        expect(() => batchByTokenBudget(["a"], [1], 0)).toThrow(RangeError);
    });
});

describe("batchContextualGroupsByBudget", () => {
    it("splits groups at the token budget and sends an oversized group alone", () => {
        const groups = [["g0a", "g0b"], ["g1"], ["g2"]];
        expect(batchContextualGroupsByBudget(groups, [60_000, 60_000, 5_000], 1000, 16_000)).toEqual([
            [groups[0]],
            [groups[1], groups[2]],
        ]);
        expect(batchContextualGroupsByBudget(groups, [200_000, 1_000, 1_000], 1000, 16_000)).toEqual([
            [groups[0]],
            [groups[1], groups[2]],
        ]);
    });

    it("respects group count and chunk count caps without breaking groups", () => {
        const g1 = ["a", "b", "c"];
        const g2 = ["d", "e"];
        const g3 = ["f"];
        expect(batchContextualGroupsByBudget([g1, g2, g3], [1, 1, 1], 2, 10)).toEqual([[g1, g2], [g3]]);
        expect(batchContextualGroupsByBudget([g1, g2, g3], [1, 1, 1], 10, 4)).toEqual([[g1], [g2, g3]]);
    });
});
