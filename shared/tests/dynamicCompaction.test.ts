// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    DEFAULT_DYNAMIC_COMPACTION_POLICY,
    DYNAMIC_COMPACTION_LIMITS,
    type DynamicCompactionLimit,
    type DynamicCompactionPolicy,
    type DynamicSectionUsage,
    normalizeDynamicCompactionOverrides,
    reachedDynamicLimits,
    resolveDynamicCompactionPolicy,
} from "../dynamicCompaction.ts";

const OFF: DynamicCompactionPolicy = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};
const EMPTY: DynamicSectionUsage = { patches: 0, itemChanges: 0, baseTokens: 0, patchTokens: 0, staleTokens: 0 };

describe("the compaction settings", () => {
    it("start from 20 updates, 5 changes of one item, 20% outdated text, 10,000 tokens and cache expiry", () => {
        expect(resolveDynamicCompactionPolicy()).toEqual({
            patchCount: 20,
            itemChanges: 5,
            stalePercent: 20,
            patchTokens: 10_000,
            onCacheExpiry: true,
        });
        for (const damaged of [undefined, null, "20", 20, [], { unknown: 1 }]) {
            expect(resolveDynamicCompactionPolicy(damaged)).toEqual(DEFAULT_DYNAMIC_COMPACTION_POLICY);
        }
    });

    it("inherit an absent setting, keep null as no limit, and return to the inherited one when it is removed", () => {
        const preset = resolveDynamicCompactionPolicy({ patchCount: 8, stalePercent: null });
        const effective = (connection: unknown) => resolveDynamicCompactionPolicy(preset, connection);
        expect(effective(undefined)).toEqual(preset);
        expect(effective({ patchCount: 3 })).toEqual({ ...preset, patchCount: 3 });
        expect(effective({ patchCount: null, onCacheExpiry: false })).toEqual({
            ...preset,
            patchCount: null,
            onCacheExpiry: false,
        });
        expect(effective({ stalePercent: 40 })).toEqual({ ...preset, stalePercent: 40 });
        expect(effective({})).toEqual(preset);
        expect(preset).toEqual({ ...DEFAULT_DYNAMIC_COMPACTION_POLICY, patchCount: 8, stalePercent: null });
    });

    it("survive JSON with null and absence apart, and leave out what no control could have stored", () => {
        const stored = { patchCount: null, itemChanges: 1, stalePercent: 100, onCacheExpiry: false };
        expect(normalizeDynamicCompactionOverrides(JSON.parse(JSON.stringify(stored)))).toStrictEqual(stored);
        for (const bad of [0, -1, 1.5, "5", true, Number.NaN, Number.POSITIVE_INFINITY, {}, [3]]) {
            for (const limit of DYNAMIC_COMPACTION_LIMITS) {
                expect(normalizeDynamicCompactionOverrides({ [limit]: bad }), `${limit} = ${bad}`).toStrictEqual({});
            }
        }
        expect(normalizeDynamicCompactionOverrides({ stalePercent: 101, patchTokens: 101 })).toStrictEqual({
            patchTokens: 101,
        });
        for (const bad of [null, 0, "false"]) {
            expect(normalizeDynamicCompactionOverrides({ onCacheExpiry: bad })).toStrictEqual({});
        }
        expect(normalizeDynamicCompactionOverrides(Object.create({ patchCount: 3 }))).toStrictEqual({});
    });
});

describe("the limits a section reached", () => {
    /** A section of `total` tokens with one update, plus what a case is about. */
    const usage = (over: Partial<DynamicSectionUsage>): DynamicSectionUsage => ({
        ...EMPTY,
        patches: 1,
        baseTokens: 900,
        patchTokens: 100,
        ...over,
    });

    it.each<[DynamicCompactionLimit, number, (value: number) => Partial<DynamicSectionUsage>]>([
        ["patchCount", 20, (patches) => ({ patches })],
        ["itemChanges", 5, (itemChanges) => ({ itemChanges })],
        ["patchTokens", 10_000, (patchTokens) => ({ patchTokens })],
        // Of 1,000 tokens, 200 are 20%.
        ["stalePercent", 20, (percent) => ({ staleTokens: percent * 10 })],
    ])("counts %s from its value on, and only when it is set", (limit, at, usageOf) => {
        const policy = { ...OFF, [limit]: at };
        expect(reachedDynamicLimits(usage(usageOf(at - 1)), policy)).toEqual([]);
        expect(reachedDynamicLimits(usage(usageOf(at)), policy)).toEqual([limit]);
        expect(reachedDynamicLimits(usage(usageOf(at + 1)), policy)).toEqual([limit]);
        expect(reachedDynamicLimits(usage(usageOf(at + 1)), OFF)).toEqual([]);
    });

    it("measure the outdated share against the whole section: 3,500 of 35,000 tokens are 10%", () => {
        const section = usage({ baseTokens: 30_000, patchTokens: 5_000, staleTokens: 3_500 });
        const at = (stalePercent: number, over: Partial<DynamicSectionUsage> = {}) =>
            reachedDynamicLimits({ ...section, ...over }, { ...OFF, stalePercent });
        expect(at(10)).toEqual(["stalePercent"]);
        expect(at(11)).toEqual([]);
        expect(at(10, { staleTokens: 3_499 })).toEqual([]);
        expect(at(10, { patchTokens: 5_001 })).toEqual([]);
    });

    it("name every limit reached at once, in one order", () => {
        const all = usage({ patches: 20, itemChanges: 5, patchTokens: 10_000, staleTokens: 5_000 });
        expect(reachedDynamicLimits(all, DEFAULT_DYNAMIC_COMPACTION_POLICY)).toEqual([...DYNAMIC_COMPACTION_LIMITS]);
        expect(reachedDynamicLimits(all, { ...DEFAULT_DYNAMIC_COMPACTION_POLICY, itemChanges: null })).toEqual([
            "patchCount",
            "stalePercent",
            "patchTokens",
        ]);
    });

    it("are none for an empty section or one without updates, even at the lowest limits", () => {
        const lowest = { patchCount: 1, itemChanges: 1, stalePercent: 1, patchTokens: 1, onCacheExpiry: true };
        expect(reachedDynamicLimits(EMPTY, lowest)).toEqual([]);
        expect(reachedDynamicLimits({ ...EMPTY, baseTokens: 50_000 }, lowest)).toEqual([]);
        // An update of new items alone is outdated by nothing, whatever a counter says of its size.
        expect(reachedDynamicLimits({ ...EMPTY, patches: 1 }, { ...OFF, stalePercent: 1 })).toEqual([]);
    });
});
