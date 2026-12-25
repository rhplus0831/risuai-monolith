import { describe, expect, it, vi } from "vitest";
import {
    ABSENT,
    ENTRY_UNIT,
    lostWrite,
    mergeItemCollection,
    mergeRecordDraft,
    mergeSectionFields,
    ORDER_UNIT,
} from "../recordMerge";

describe("collection membership after merging", () => {
    it("refuses disjoint deletions that empty a required collection but permits an optional collection to become empty", () => {
        const a = { id: "a", name: "A" };
        const b = { id: "b", name: "B" };
        // Each side kept one item, but together their deletions remove both.
        expect(mergeItemCollection("presets", [a, b], [a], [b])).toBeNull();
        expect(mergeItemCollection("togglePresets", [a, b], [a], [b])).toEqual([]);
    });
});

describe("folder collection merging", () => {
    const base = [
        { id: "filing", name: "Filing", data: ["item"] },
        { id: "other", name: "Other", data: ["kept"] },
    ];

    it("merges a move to the root with another folder's rename", () => {
        const moved = [{ id: "filing", name: "Filing", data: [] }, base[1]];
        const renamed = [base[0], { id: "other", name: "Renamed", data: ["kept"] }];
        for (const kind of ["moduleFolders", "personaFolders"] as const) {
            expect(mergeItemCollection(kind, base, moved, renamed)).toEqual([
                { id: "filing", name: "Filing", data: [] },
                { id: "other", name: "Renamed", data: ["kept"] },
            ]);
        }
    });

    it("converges on equal changes of the same folder", () => {
        const changed = [{ id: "filing", name: "Filed", data: ["item", "new"] }, base[1]];
        for (const kind of ["moduleFolders", "personaFolders"] as const) {
            expect(mergeItemCollection(kind, base, changed, structuredClone(changed))).toEqual([
                { id: "filing", name: "Filed", data: ["item", "new"] },
                { id: "other", name: "Other", data: ["kept"] },
            ]);
        }
    });

    it("conflicts on differing changes of one folder even when they edit different fields", () => {
        const moved = [{ id: "filing", name: "Filing", data: [] }, base[1]];
        const renamed = [{ id: "filing", name: "Renamed", data: ["item"] }, base[1]];
        for (const kind of ["moduleFolders", "personaFolders"] as const) {
            expect(mergeItemCollection(kind, base, moved, renamed)).toBeNull();
        }
    });
});

describe("merging after a write whose answer was lost", () => {
    const at = (seq: number, revision: number) => `00000000-0000-4000-8000-000000000000:${seq}:${revision}`;

    it.each<[string, string | null, string, string, boolean]>([
        ["one write on, holding something else", at(3, 5), at(3, 6), "theirs", false],
        ["one write on, holding exactly it", at(3, 5), at(3, 6), "sent", true],
        ["two writes on", at(3, 5), at(3, 7), "theirs", true],
        ["another writer created", null, at(3, 1), "theirs", false],
        ["written again after its creation", null, at(3, 2), "theirs", true],
        ["another writer created anew", at(3, 5), at(9, 1), "theirs", false],
    ])("the record %s can hold it or not", (_case, baseRevision, revision, theme, possible) => {
        const text = JSON.stringify({ theme: "sent" });
        expect(lostWrite({ text, baseRevision }, { revision, data: { theme } })).toEqual(
            possible ? { sent: { theme: "sent" }, replaced: undefined } : undefined,
        );
    });

    it("takes the default the server stored for an emptied number as the lost write, unless something else differs", () => {
        const preset = (depth: number | null, name = "sent") => ({ items: [{ id: "a", name, settings: { depth } }] });
        const write = { text: JSON.stringify(preset(null)), baseRevision: at(3, 5) };
        const lost = (data: unknown) => lostWrite(write, { revision: at(3, 6), data });
        expect(lost(preset(5))).toEqual({ sent: preset(5), replaced: undefined });
        expect(lost(preset(5, "theirs"))).toBeUndefined();
        expect(lost({ ...preset(5), folder: "theirs" })).toBeUndefined();
        expect(lost({ items: [] })).toBeUndefined();
    });

    it("keeps coupled fields and a selection that were set back, each as one unit", () => {
        const base = { font: "old", customFont: "", zoomsize: 100 };
        const sent = { font: "custom", customFont: "lost", zoomsize: 100 };
        const theirs = { ...sent, zoomsize: 120 };
        expect(mergeSectionFields("ui", base, theirs, base, undefined, { sent })).toEqual({ ...base, zoomsize: 120 });

        const list = (selectedId: string, b = "B") => ({
            items: [
                { id: "a", name: "A" },
                { id: "b", name: b },
            ],
            selectedId,
        });
        expect(
            mergeItemCollection("translatorPresets", list("a"), list("b", "theirs"), list("a"), undefined, {
                sent: list("b"),
            }),
        ).toEqual(list("a", "theirs"));
    });

    it("gives way where nothing was typed since, tells that this value may never have arrived, and keeps the rest", () => {
        const base = { theme: "old", notes: "" };
        const sent = { ...base, theme: "sent" };
        const [theirs, ours] = [
            { ...base, theme: "theirs" },
            { ...sent, notes: "typed" },
        ];
        const replaced = vi.fn();
        const merge = (lost: Parameters<typeof mergeSectionFields>[5]) =>
            mergeSectionFields("ui", base, theirs, ours, undefined, lost);
        expect(merge({ sent, replaced })).toEqual({ theme: "theirs", notes: "typed" });
        expect(replaced.mock.calls).toEqual([[true]]);
        // Applying a recovery draft (no `replaced`) asks about the field instead.
        expect(merge({ sent })).toBeNull();
    });

    it("never takes a pair of coupled fields apart: one the other device changed further counts as its own", () => {
        const base = { font: "old", customFont: "" };
        const sent = { font: "custom", customFont: "lost" };
        const replaced = vi.fn();
        const theirs = { font: "custom", customFont: "theirs" };
        expect(mergeSectionFields("ui", base, theirs, base, undefined, { sent, replaced })).toEqual(theirs);
        expect(replaced).toHaveBeenCalled();
        const typed = { font: "custom", customFont: "typed" };
        expect(mergeSectionFields("ui", base, theirs, typed, undefined, { sent })).toBeNull();
    });
});

describe("applying a recovery draft", () => {
    const item = (id: string, value = "old") => ({ id, value });
    const base = [item("a"), item("b"), item("c")];

    it.each<{
        name: string;
        kind: string;
        base: unknown;
        current: unknown;
        draft: unknown;
        data: unknown;
        units: string[];
    }>([
        {
            name: "a changed, a removed and an added item, each only where the draft changed the list",
            kind: "modules",
            base,
            current: [item("a"), item("b", "theirs"), item("c"), item("d", "theirs")],
            draft: [item("a", "ours"), item("b"), item("e", "ours")],
            data: [item("a", "ours"), item("b", "theirs"), item("d", "theirs"), item("e", "ours")],
            units: [],
        },
        {
            name: "items both sides changed, removed or restored, naming each",
            kind: "modules",
            base,
            current: [item("a", "theirs"), item("b", "theirs")],
            draft: [item("a", "ours"), item("c", "ours")],
            data: [item("a", "ours"), item("c", "ours")],
            units: ["a", "b", "c"],
        },
        {
            name: "two orders",
            kind: "modules",
            base,
            current: [item("b"), item("a"), item("c")],
            draft: [item("c"), item("b"), item("a")],
            data: [item("c"), item("b"), item("a")],
            units: [ORDER_UNIT],
        },
        {
            name: "a list without its saved copy: nothing is removed, what differs is named",
            kind: "modules",
            base: ABSENT,
            current: [item("a"), item("b", "theirs"), item("d", "theirs")],
            draft: [item("a"), item("b"), item("e", "ours")],
            data: [item("a"), item("b"), item("d", "theirs"), item("e", "ours")],
            units: ["b"],
        },
        {
            name: "a selection whose item the draft removed",
            kind: "translatorPresets",
            base: { items: base, selectedId: "a" },
            current: { items: base, selectedId: "c" },
            draft: { items: [item("a"), item("b")], selectedId: "a" },
            data: { items: [item("a"), item("b")], selectedId: "a" },
            units: [],
        },
        {
            name: "coupled settings fields together, naming only the ones that differ",
            kind: "ui",
            base: { font: "old", customFont: "", theme: "", zoomsize: 100 },
            current: { font: "theirs", customFont: "", theme: "", zoomsize: 120 },
            draft: { font: "old", customFont: "ours", theme: "ours", zoomsize: 100 },
            data: { font: "old", customFont: "ours", theme: "ours", zoomsize: 120 },
            units: ["font", "customFont"],
        },
        {
            name: "a list that has no ids, whole, naming the entries it loses",
            kind: "loreBook",
            base: [{ name: "one" }],
            current: [{ name: "one" }, { name: "theirs" }],
            draft: [{ name: "ours" }, { name: "one" }],
            data: [{ name: "ours" }, { name: "one" }],
            units: [`${ENTRY_UNIT}{"name":"theirs"}`],
        },
        {
            name: "a whole list that both sides only reordered",
            kind: "hotkeys",
            base: [{ action: "a" }, { action: "b" }, { action: "c" }],
            current: [{ action: "b" }, { action: "a" }, { action: "c" }],
            draft: [{ action: "a" }, { action: "c" }, { action: "b" }],
            data: [{ action: "a" }, { action: "c" }, { action: "b" }],
            units: [ORDER_UNIT],
        },
        {
            name: "a whole list nobody else changed",
            kind: "loreBook",
            base: [{ name: "one" }],
            current: [{ name: "one" }],
            draft: [],
            data: [],
            units: [],
        },
        {
            name: "chat variables, whole, naming the ones it changes",
            kind: "globalChatVariables",
            base: { a: "old", b: "old" },
            current: { a: "old", b: "theirs", c: "theirs" },
            draft: { a: "ours", b: "old" },
            data: { a: "ours", b: "old" },
            units: ["b", "c"],
        },
    ])("takes $name", ({ kind, base, current, draft, data, units }) => {
        expect(mergeRecordDraft(kind, base, current, draft)).toEqual({ data, overruled: units });
    });
});
