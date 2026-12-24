// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ContextLoreCacheReason } from "../../../shared/contextReport.ts";
import type { LoreScanned } from "../../../shared/lore/activation.ts";
import {
    composeLoreSnapshot,
    createLoreSnapshotStore,
    loreCacheReason,
    loreEntryIdentities,
    loreSnapshotReasons,
    loreTextHash,
    type LoreCardEntry,
    type LoreSnapshot,
} from "../prompt/lorePlacement.ts";

it("identifies slots by all ten stored fields and numbers only identical entries", () => {
    const original: LoreScanned = {
        id: "door",
        mode: "normal",
        key: "bell",
        secondkey: "",
        selective: false,
        useRegex: false,
        alwaysActive: false,
        comment: "Door",
        content: "@@unrecursive\nChime",
        insertorder: 10,
        text: "Chime",
        list: "character",
    };
    const edits = {
        id: "gate",
        mode: "constant",
        key: "knock",
        secondkey: "hall",
        selective: true,
        useRegex: true,
        alwaysActive: true,
        comment: "Gate",
        content: "Chime",
        insertorder: 20,
    } satisfies Partial<LoreScanned>;
    const [first, second] = loreEntryIdentities([original, { ...original }]);
    expect(first).not.toBe(second);
    expect(first).not.toContain("Chime");
    for (const [field, value] of Object.entries(edits)) {
        const other = { ...original, [field]: value };
        const [edited] = loreEntryIdentities([other]);
        expect(edited, field).not.toBe(first);
        expect(loreEntryIdentities([{ ...original, text: "different rendering" }, other, original]), field).toEqual([
            first,
            edited,
            second,
        ]);
    }
});

function active(entry: string, content: string, cacheable = true): LoreCardEntry {
    return {
        entry,
        role: "system",
        cacheable,
        chat: { role: "system", content },
        text: loreTextHash(content),
        tokens: content.length,
    };
}

const previous: LoreSnapshot = {
    slots: [
        { entry: "lamp", text: loreTextHash("Lamp"), tokens: 4 },
        { entry: "fog", text: loreTextHash("Fog"), tokens: 3 },
    ],
    tail: [loreTextHash("Rain"), loreTextHash("Chance")],
    prefix: "prefix-hash",
    committedAt: 1000,
};

describe("lore snapshot rebuilds", () => {
    // Rain was in the tail, Lamp in the card, Fog is inactive, and Snow is new.
    // Chance is still active but is never eligible for a slot.
    const cases: [ContextLoreCacheReason, string[], string[]][] = [
        ["initial", ["Rain", "Lamp", "Snow"], ["Chance"]],
        ["expired", ["Rain", "Lamp"], ["Snow", "Chance"]],
        ["entryChanged", ["Lamp"], ["Rain", "Snow", "Chance"]],
        ["prefixChanged", ["Rain", "Lamp"], ["Snow", "Chance"]],
        ["memoryRebuilt", ["Rain", "Lamp"], ["Snow", "Chance"]],
        ["overBudget", ["Rain", "Lamp"], ["Snow", "Chance"]],
    ];
    it.each(cases)("rebuilds for %s alone", (reason, card, tail) => {
        const entries = [
            active("rain", "Rain"),
            active("lamp", "Lamp"),
            active("snow", "Snow"),
            active("chance", "Chance", false),
        ];
        const snapshot = reason === "initial" ? undefined : previous;
        const { reasons } = loreSnapshotReasons({
            previous: snapshot,
            entries,
            inactive: new Set(reason === "entryChanged" ? [] : ["fog"]),
            now: reason === "expired" ? 2001 : 1999,
            ttlMs: 1000,
            budget: { used: 18, limit: reason === "overBudget" ? 20 : 21 },
        });
        // The format and memory passes supply these two reasons after activation.
        if (reason === "prefixChanged" || reason === "memoryRebuilt") reasons.add(reason);
        expect([...reasons]).toEqual([reason]);
        expect(loreCacheReason(reasons)).toBe(reason);
        const placed = composeLoreSnapshot({ previous: snapshot, reasons, entries });
        expect(placed.card.map((chat) => chat.content)).toEqual(card);
        expect(placed.retained).toEqual([]);
        expect(placed.tail).toEqual({
            role: "system",
            content: "<Active Lorebook Entries>\n" + tail.join("\n\n") + "\n</Active Lorebook Entries>",
        });
        expect(placed.next.slots.map((slot) => slot.text)).toEqual(card.map(loreTextHash));
        expect(placed.next.tail).toEqual(tail.map(loreTextHash));
    });

    it("reports the highest priority reason but admits settled text on a combined rebuild", () => {
        const reasons = new Set<ContextLoreCacheReason>();
        expect(loreCacheReason(reasons)).toBeUndefined();
        for (const reason of [
            "overBudget",
            "memoryRebuilt",
            "prefixChanged",
            "entryChanged",
            "expired",
            "initial",
        ] as const) {
            reasons.add(reason);
            expect(loreCacheReason(reasons)).toBe(reason);
        }
        const entries = [active("replacement", "Lamp"), active("rain", "Rain"), active("snow", "Snow")];
        const combined = loreSnapshotReasons({
            previous,
            entries,
            inactive: new Set(["fog"]),
            now: 5000,
            ttlMs: 0,
            budget: { used: 12, limit: 14 },
        });
        expect(combined.reasons).toEqual(new Set(["entryChanged", "overBudget"]));
        expect(loreCacheReason(combined.reasons)).toBe("entryChanged");
        const placed = composeLoreSnapshot({ previous, entries, reasons: combined.reasons });
        expect(placed.card.map((chat) => chat.content)).toEqual(["Lamp", "Rain"]);
        expect(placed.tail?.content).toBe("<Active Lorebook Entries>\nSnow\n</Active Lorebook Entries>");
    });
});

it("keeps 256 chat snapshots and evicts the least recently read one", () => {
    const store = createLoreSnapshotStore();
    const scope = (chat: number) => ({
        chaId: "owner",
        chatId: String(chat),
        epoch: "a",
        modelKey: "model",
        fmIndex: -1,
    });
    for (let i = 0; i < 256; i++) store.commit(scope(i), previous);
    expect(store.size()).toBe(256);
    expect(store.get({ ...scope(0), epoch: "b" })).toBeUndefined();
    expect(store.get(scope(0))).toEqual(previous);
    store.commit(scope(256), previous);
    expect(store.size()).toBe(256);
    expect(store.get(scope(1))).toBeUndefined();
    expect(store.get(scope(0))).toEqual(previous);
    expect(store.get(scope(256))).toEqual(previous);
    expect(createLoreSnapshotStore().get(scope(0))).toBeUndefined();
});
