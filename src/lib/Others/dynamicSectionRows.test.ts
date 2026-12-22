import { describe, expect, it } from "vitest";
import { language } from "src/lang";
import type { ContextDynamicSection, DynamicSlotFigures } from "../../../shared/contextReport.ts";
import { dynamicSectionRows, stalePercentOf } from "./dynamicSectionRows";
import {
    backLoreSection,
    compactedSection,
    composedSection,
    offLoreSection,
    olderSection,
    patchedSection,
    SENT_AT,
} from "./tests/dynamicSectionFixtures";

// The rows the context meter and the prompt inspector both show for one request's `dynamic` card: each value
// comes from that request's report alone, and a limit that was off, a figure an older report lacks and an
// unknown one each read differently, never as 0.

const s = language.dynamicSectionReport;
const tokens = language.contextUsage.tokens;
const figuresOf = (section: ContextDynamicSection, memory: number | null = 100): DynamicSlotFigures => ({
    lore: 30,
    memory,
    total: memory === null ? null : 30 + memory,
    section,
});
const values = (figures: DynamicSlotFigures, totals = false) =>
    Object.fromEntries(dynamicSectionRows(figures, { totals }).map((row) => [row.key, row.value]));
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

describe("dynamicSectionRows", () => {
    it("shows a first snapshot with its owners and the policy it was judged by", () => {
        expect(values(figuresOf(composedSection), true)).toEqual({
            total: tokens("130"),
            owners: s.splitValue("100", "30"),
            action: s.composed(s.reasons.initial),
            base: s.baseValue("120", "120"),
            split: s.splitValue("80", "40"),
            patchCount: s.ofLimit("0", "20"),
            itemChanges: s.ofLimit("0", "5"),
            stalePercent: s.ofLimit(s.stale("0", 0), "20%"),
            patchTokens: s.ofLimit(tokens("0"), "10,000"),
            offLore: tokens("0"),
            expiry: s.expiryCompacts(timeOf(SENT_AT + 300_000)),
        });
    });

    it("counts several updates, the entry that changed most, and outdated text against their limits", () => {
        const rows = values(figuresOf(patchedSection));
        expect(rows).toMatchObject({
            action: s.appended(3),
            base: s.baseValue("120", "180"),
            split: s.splitValue("130", "50"),
            patchCount: s.ofLimit("3", "20"),
            itemChanges: s.ofLimit(s.changesOf("2", s.itemRef(s.owners.memory, 2)), "5"),
            stalePercent: s.ofLimit(s.stale("27", 15), "20%"),
            patchTokens: s.ofLimit(tokens("60"), "10,000"),
        });
        // The totals are the meter's heading, so only the inspector asks for them.
        expect(rows).not.toHaveProperty("total");
        // Items of one owner, or of both, that changed equally often each keep their place.
        const tied = (changedMost: ContextDynamicSection["changedMost"]) =>
            values(figuresOf({ ...patchedSection, changedMost })).itemChanges;
        const memory = s.owners.memory;
        expect(
            tied([
                { owner: "memory", item: 2 },
                { owner: "memory", item: 5 },
            ]),
        ).toBe(s.ofLimit(s.changesOf("2", `${s.itemRef(memory, 2)}, ${s.itemRef(memory, 5)}`), "5"));
        expect(tied([{ owner: "memory", item: 5 }])).not.toBe(tied([{ owner: "memory", item: 2 }]));
        expect(
            tied([
                { owner: "memory", item: 2 },
                { owner: "lore", item: 1 },
            ]),
        ).toBe(s.ofLimit(s.changesOf("2", `${s.itemRef(memory, 2)}, ${s.itemRef(s.owners.lore, 1)}`), "5"));
    });

    it("shows an entry kept while it is off as inactive, and nothing more once it is back", () => {
        const off = values(figuresOf(offLoreSection));
        const back = values(figuresOf(backLoreSection));
        expect(off.offLore).toBe(tokens("12"));
        expect(back.offLore).toBe(tokens("0"));
        expect(back.split).toBe(off.split);
        expect(back.base).toBe(off.base);
    });

    it("tells an automatic compaction by what it reached, with its effect and the updates it cleared", () => {
        const rows = dynamicSectionRows(figuresOf(compactedSection));
        const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
        expect(byKey.action.value).toBe(s.compactedAutomatic(`${s.reasons.patchCount}, ${s.reasons.stalePercent}`));
        expect(byKey.compaction.value).toBe(s.compactionValue("520", "150", "−370", 20));
        expect(rows.filter((row) => row.reached).map((row) => row.key)).toEqual([
            "action",
            "patchCount",
            "stalePercent",
        ]);
        expect(byKey.itemChanges.value).toBe(s.noLimit("0"));
        expect(byKey.expiry.value).toBe(s.expiryCompacts(timeOf(SENT_AT + 3_600_000)));
        const manual = values(figuresOf({ ...compactedSection, reason: "compact", reached: undefined }));
        expect(manual.action).toBe(s.compactedManual);
        const now = values(figuresOf({ ...compactedSection, reason: "compact", reached: undefined, requested: "now" }));
        expect(now.action).toBe(s.compactedManual);
        expect(now.compaction).toBe(s.compactionValue("520", "150", "−370", 20));
        const scheduled = {
            ...compactedSection,
            reason: "compact" as const,
            reached: undefined,
            requested: "expiry" as const,
        };
        expect(values(figuresOf(scheduled)).action).toBe(s.compactedAtExpiry);
    });

    it("says what an older report did not record, and what is unknown, instead of 0", () => {
        const rows = values(figuresOf(olderSection, null), true);
        expect(rows).toMatchObject({
            total: s.unknown,
            owners: s.splitValue(s.unknown, "30"),
            split: s.notRecorded,
            offLore: s.notRecorded,
            expiry: s.notRecorded,
            patchCount: s.limitNotRecorded("2"),
            itemChanges: s.limitNotRecorded("1"),
        });
        for (const value of Object.values(rows)) {
            expect(value).not.toBe("0");
            expect(value).not.toBe(tokens("0"));
        }
    });

    it("tells a lifetime that never expires and an expiry that compacts nothing apart", () => {
        const never = values(figuresOf({ ...composedSection, cacheTtlMs: 0 }));
        expect(never.expiry).toBe(s.expiryNever);
        const kept = values(
            figuresOf({ ...composedSection, policy: { ...composedSection.policy!, onCacheExpiry: false } }),
        );
        expect(kept.expiry).toBe(s.expiryKept(timeOf(SENT_AT + 300_000)));
    });

    it("rounds the outdated share down, so it shows a limit as reached only when it was", () => {
        expect(stalePercentOf({ baseTokens: 100, patchTokens: 0, staleTokens: 19.99 })).toBe(19);
        expect(stalePercentOf({ baseTokens: 100, patchTokens: 0, staleTokens: 20 })).toBe(20);
        expect(stalePercentOf({ baseTokens: 0, patchTokens: 0, staleTokens: 0 })).toBe(0);
    });

    it("shows only the totals when the card sent no section", () => {
        const rows = dynamicSectionRows({ lore: 30, memory: 0, total: 30 }, { totals: true });
        expect(rows.map((row) => row.key)).toEqual(["total", "owners"]);
        expect(dynamicSectionRows({ lore: 30, memory: 0, total: 30 })).toEqual([]);
    });
});
