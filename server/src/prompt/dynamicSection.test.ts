// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    appendDynamicPatch,
    commitDynamicSection,
    composeDynamicSection,
    createDynamicSectionStore,
    DYNAMIC_UPDATE_GUIDANCE,
    dynamicBaseShowsNames,
    dynamicItemBlock,
    dynamicSectionEntries,
    estimateDynamicSection,
    latestDynamicItems,
    mergeDynamicUpdates,
    planDynamicSection,
    rebuildDynamicSection,
    renderDynamicPatch,
    type DynamicItem,
    type DynamicNamedItem,
    type DynamicRenderer,
    type DynamicSection,
    type DynamicSectionScope,
    sentDynamicItems,
} from "./dynamicSection.ts";
import { loreTailEntry } from "./lorePlacement.ts";

/** A base like the `dynamic` card's: Structured Memory's mid-term part, then the lore tail, each item under its name. */
const render: DynamicRenderer = (items) => {
    const memory = items.filter((item) => item.group === "memory").map(dynamicItemBlock);
    const tail = loreTailEntry(items.filter((item) => item.group === "lore").map(dynamicItemBlock));
    return [
        ...(memory.length > 0
            ? [{ role: "system" as const, content: ["Ongoing details:", ...memory].join("\n") }]
            : []),
        ...(tail ? [{ role: "system" as const, content: tail.content }] : []),
    ];
};

const page = (id: string, text: string): DynamicItem => ({ key: `memory:${id}`, label: id, text, group: "memory" });
const lore = (id: string, text: string): DynamicItem => ({ key: `lore:${id}`, label: id, text, group: "lore" });
const named = (item: DynamicItem, name = item.label): DynamicNamedItem => ({ ...item, name });

const scope: DynamicSectionScope = { chaId: "c", chatId: "chat", epoch: "e1", modelKey: "m" };
const TTL = 300_000;

/** Plans each send from the store's committed section and commits it, as a successful send would. */
function sender(store = createDynamicSectionStore()) {
    let now = 1_000;
    return {
        store,
        send(items: readonly DynamicItem[], requestId: string, extra: { compact?: boolean; maxPatches?: number } = {}) {
            const plan = planDynamicSection({
                committed: store.get(scope),
                items,
                render,
                requestId,
                now,
                ttlMs: TTL,
                compact: extra.compact,
                policy: extra.maxPatches === undefined ? undefined : { maxPatches: extra.maxPatches },
            });
            store.commit(scope, plan.section, now);
            now += 1_000;
            return plan;
        },
    };
}

describe("a section's base and patches", () => {
    it("keeps every earlier entry in front through a change, a send without one, and another change", () => {
        const { store, send } = sender();
        const first = send([page("Alice", "Alice | present: kitchen"), lore("Bell", "A brass bell.")], "r1");
        expect(first).toMatchObject({ action: "compose", reason: "initial" });
        expect(first.entries).toEqual([
            { role: "system", content: "Ongoing details:\n[Alice]\nAlice | present: kitchen" },
            { role: "system", content: "<Active Lorebook Entries>\n[Bell]\nA brass bell.\n</Active Lorebook Entries>" },
        ]);

        const changed = [
            page("Alice", "Alice | present: garden"),
            lore("Bell", "A brass bell."),
            lore("Gate", "  An iron gate.  "),
        ];
        const second = send(changed, "r2");
        expect(second.action).toBe("append");
        expect(second.entries.slice(0, first.entries.length)).toEqual(first.entries);
        expect(second.entries.slice(first.entries.length)).toEqual([
            {
                role: "system",
                content: `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Alice]\nAlice | present: garden\n\nUpdated: [Gate]\nAn iron gate.\n</Update 1>`,
            },
        ]);

        const third = send(changed, "r3");
        expect(third.action).toBe("reuse");
        expect(third.entries).toEqual(second.entries);

        const fourth = send([page("Alice", "Alice | present: garden"), lore("Gate", "An iron gate.")], "r4");
        expect(fourth.action).toBe("append");
        expect(fourth.entries.slice(0, third.entries.length)).toEqual(third.entries);
        expect(fourth.entries.slice(third.entries.length)).toEqual([
            { role: "system", content: "<Update 2>\nRemoved: [Bell]\n</Update 2>" },
        ]);
        expect(store.get(scope)?.patches.map((patch) => patch.ordinal)).toEqual([1, 2]);
    });

    it("sends a value that comes back, and a rebuild keeps only the latest value with no patch", () => {
        const { store, send } = sender();
        send([page("Alice", "A")], "r1");
        send([page("Alice", "B")], "r2");
        const back = send([page("Alice", "A")], "r3");
        expect(back.action).toBe("append");
        expect(back.entries.at(-1)?.content).toBe("<Update 2>\nUpdated: [Alice]\nA\n</Update 2>");

        const committed = store.get(scope)!;
        expect(committed.patches).toHaveLength(2);
        const rebuilt = rebuildDynamicSection(committed, render);
        expect(rebuilt.patches).toEqual([]);
        expect(rebuilt.base.items).toEqual([named(page("Alice", "A"))]);
        expect(dynamicSectionEntries(rebuilt)).toEqual([{ role: "system", content: "Ongoing details:\n[Alice]\nA" }]);

        const compacted = send([page("Alice", "A")], "r4", { compact: true });
        expect(compacted).toMatchObject({ action: "rebuild", reason: "compact" });
        expect(compacted.section).toEqual(rebuilt);
    });

    it("lets the last of several changes to one item win and leaves blank items out", () => {
        const section = composeDynamicSection(
            [page("Alice", "first"), lore("Empty", "   "), page("Alice", "second")],
            render,
        );
        expect(section.base.items).toEqual([named(page("Alice", "second"))]);

        const patched = appendDynamicPatch(section, [
            lore("Gate", "open"),
            page("Alice", "third"),
            lore("Gate", "shut"),
            page("Alice", "second"),
        ]);
        expect(patched.patches).toHaveLength(1);
        expect(patched.patches[0].changes).toEqual([named(lore("Gate", "shut"))]);
        expect(appendDynamicPatch(patched, [page("Alice", " ")]).patches[1].changes).toEqual([
            { key: "memory:Alice", name: "Alice", removed: true },
        ]);
    });
});

describe("item names", () => {
    it("tell apart two items with one label, in the base and in the patch that removes either", () => {
        const items = [page("Gate", "The door is shut."), lore("Gate", "The portal glows.")];
        const removeMemory = sender();
        const removeLore = sender();
        const first = removeMemory.send(items, "r1");
        expect(removeLore.send(items, "r1").entries).toEqual(first.entries);
        expect(first.entries).toEqual([
            { role: "system", content: "Ongoing details:\n[Gate]\nThe door is shut." },
            {
                role: "system",
                content: "<Active Lorebook Entries>\n[Gate (2)]\nThe portal glows.\n</Active Lorebook Entries>",
            },
        ]);

        const withoutMemory = removeMemory.send([items[1]], "r2");
        const withoutLore = removeLore.send([items[0]], "r2");
        expect([withoutMemory.action, withoutLore.action]).toEqual(["append", "append"]);
        expect(withoutMemory.entries.slice(0, -1)).toEqual(first.entries);
        expect(withoutLore.entries.slice(0, -1)).toEqual(first.entries);
        expect(withoutMemory.entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nRemoved: [Gate]\n</Update 1>`,
        );
        expect(withoutLore.entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nRemoved: [Gate (2)]\n</Update 1>`,
        );
    });

    it("stay with their keys until a rebuild, which names the latest items afresh", () => {
        const odd: DynamicItem = { key: "lore:Odd", label: " Side [B]\n", text: "odd", group: "lore" };
        const arch: DynamicItem = { key: "lore:Arch", label: "Gate", text: "an arch", group: "lore" };
        let section = composeDynamicSection([page("Gate", "shut"), lore("Gate", "glows"), odd], render);
        expect(section.base.items.map((item) => item.name)).toEqual(["Gate", "Gate (2)", "Side (B)"]);

        section = appendDynamicPatch(section, [{ key: "memory:Gate", removed: true }]);
        section = appendDynamicPatch(section, [arch]);
        section = appendDynamicPatch(section, [{ ...page("Gate", "open"), label: "Door" }]);
        expect(section.patches.map((patch) => patch.entry.content)).toEqual([
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nRemoved: [Gate]\n</Update 1>`,
            "<Update 2>\nUpdated: [Gate (3)]\nan arch\n</Update 2>",
            "<Update 3>\nUpdated: [Gate]\nopen\n</Update 3>",
        ]);

        const rebuilt = rebuildDynamicSection(section, render);
        expect(rebuilt.base.items.map((item) => [item.key, item.name])).toEqual([
            ["lore:Gate", "Gate"],
            ["lore:Odd", "Side (B)"],
            ["lore:Arch", "Gate (2)"],
            ["memory:Gate", "Door"],
        ]);
        expect(dynamicBaseShowsNames(rebuilt)).toBe(true);
    });

    it("compose a new base for a change when the base does not show them, and reuse it without one", () => {
        const bare: DynamicRenderer = (items) => [
            { role: "system", content: items.map((item) => item.text).join("\n") },
        ];
        const items = [page("Gate", "The door is shut."), lore("Gate", "The portal glows.")];
        const committed = commitDynamicSection(composeDynamicSection(items, bare), 1_000);
        expect(dynamicBaseShowsNames(committed)).toBe(false);

        const plan = (next: readonly DynamicItem[]) =>
            planDynamicSection({ committed, items: next, render: bare, now: 2_000, ttlMs: TTL });
        expect(plan(items).action).toBe("reuse");
        const changed = plan([items[1]]);
        expect(changed).toMatchObject({ action: "rebuild", reason: "unnamed" });
        expect(changed.section.patches).toEqual([]);
        expect(changed.entries).toEqual([{ role: "system", content: "The portal glows." }]);
    });
});

describe("one request's changes", () => {
    it("join one patch until a commit seals it and drop what the request took back", () => {
        const store = createDynamicSectionStore();
        const committed = store.commit(scope, composeDynamicSection([page("Alice", "A")], render), 1_000);

        const memory = appendDynamicPatch(committed, [page("Alice", "B"), page("Bob", "here")], { requestId: "r2" });
        const both = appendDynamicPatch(memory, [lore("Gate", "shut"), { key: "memory:Bob", removed: true }], {
            requestId: "r2",
        });
        expect(both.patches).toHaveLength(1);
        expect(both.patches[0].changes).toEqual([named(page("Alice", "B")), named(lore("Gate", "shut"))]);
        expect(both.patches[0].entry.content).toContain("<Update 1>");

        const takenBack = appendDynamicPatch(both, [page("Alice", "A"), { key: "lore:Gate", removed: true }], {
            requestId: "r2",
        });
        expect(takenBack.patches).toEqual([]);
        expect(dynamicSectionEntries(takenBack)).toEqual(dynamicSectionEntries(committed));

        const sealed = store.commit(scope, both, 2_000);
        const again = appendDynamicPatch(sealed, [page("Alice", "C")], { requestId: "r2" });
        expect(again.patches.map((patch) => patch.ordinal)).toEqual([1, 2]);
        expect(again.patches[0]).toEqual(sealed.patches[0]);
        expect(appendDynamicPatch(sealed, [page("Alice", "B"), lore("Gate", "shut")], { requestId: "r3" })).toBe(
            sealed,
        );
    });
});

describe("the committed section", () => {
    it("stays as committed through planning, patching and estimating", () => {
        const { store, send } = sender();
        send([page("Alice", "A"), lore("Bell", "ring")], "r1");
        send([page("Alice", "B"), lore("Bell", "ring")], "r2");
        const committed = store.get(scope)!;
        const before = structuredClone(committed);

        const candidates = [
            planDynamicSection({ committed, items: [page("Alice", "C")], render, now: 3_000, ttlMs: TTL }),
            planDynamicSection({ committed, items: [page("Alice", "C")], render, now: 3_000, ttlMs: TTL }),
            planDynamicSection({ committed, items: [page("Alice", "C")], render, now: 1e9, ttlMs: TTL }),
            planDynamicSection({ committed, items: [], render, now: 3_000, ttlMs: TTL, policy: { maxPatches: 1 } }),
            planDynamicSection({
                committed,
                items: [page("Alice", "B")],
                render,
                now: 3_000,
                ttlMs: TTL,
                compact: true,
            }),
        ];
        expect(candidates.map((plan) => [plan.action, plan.reason])).toEqual([
            ["append", undefined],
            ["append", undefined],
            ["rebuild", "expired"],
            ["rebuild", "patchLimit"],
            ["rebuild", "compact"],
        ]);
        expect(candidates[1].section).toEqual(candidates[0].section);
        expect(candidates[0].section.patches).toHaveLength(2);
        candidates[0].entries[0].content = "changed by the caller";
        appendDynamicPatch(committed, [page("Alice", "D")], { requestId: "r2" });
        rebuildDynamicSection(committed, render);
        latestDynamicItems(committed)[0].text = "changed by the caller";
        expect(estimateDynamicSection(committed)).toEqual({
            patches: 1,
            baseChars: "Ongoing details:\n[Alice]\nA".length + loreTailEntry(["[Bell]\nring"])!.content.length,
            patchChars: committed.patches[0].entry.content.length,
        });

        expect(store.get(scope)).toBe(committed);
        expect(committed).toEqual(before);
        expect(store.size()).toBe(1);
        expect(() => {
            (committed.patches[0].changes[0] as DynamicItem).text = "changed";
        }).toThrow(TypeError);
    });

    it("is composed anew when the renderer no longer reproduces it", () => {
        const { store, send } = sender();
        send([page("Alice", "A")], "r1");
        send([page("Alice", "B")], "r2");
        const committed = store.get(scope)!;
        const renamed: DynamicRenderer = (items) =>
            render(items).map((entry) => ({ ...entry, content: entry.content.replace("Ongoing", "Current") }));
        const tampered: DynamicSection = {
            ...committed,
            patches: [
                { ...committed.patches[0], entry: { role: "system", content: "<Update 1>\nother\n</Update 1>" } },
            ],
        };
        const renamedChanges = committed.patches[0].changes.map((change) => ({ ...change, name: "Alicia" }));
        const misnamed: DynamicSection = {
            ...committed,
            patches: [
                { ...committed.patches[0], changes: renamedChanges, entry: renderDynamicPatch(1, renamedChanges) },
            ],
        };
        const cases: [string, DynamicSection, DynamicRenderer][] = [
            ["renderer", committed, renamed],
            ["version", { ...committed, version: 0 }, render],
            ["patch entry", tampered, render],
            ["patch name", misnamed, render],
        ];
        for (const [name, section, renderer] of cases) {
            const plan = planDynamicSection({
                committed: section,
                items: [page("Alice", "B")],
                render: renderer,
                now: 3_000,
                ttlMs: TTL,
            });
            expect(plan, name).toMatchObject({ action: "compose", reason: "unreproducible" });
            expect(plan.section.patches, name).toEqual([]);
            expect(plan.entries, name).toEqual([...renderer([named(page("Alice", "B"))])]);
        }
    });
});

describe("compaction", () => {
    it("folds the patches into a new base past the policy or the cache lifetime, the same way as asked", () => {
        const { store, send } = sender();
        send([page("Alice", "A"), lore("Bell", "ring")], "r1");
        send([page("Alice", "B"), lore("Bell", "ring")], "r2", { maxPatches: 1 });
        const committed = store.get(scope)!;
        const next = [page("Alice", "B"), lore("Gate", "shut")];

        const limited = planDynamicSection({
            committed,
            items: next,
            render,
            now: 3_000,
            ttlMs: TTL,
            policy: { maxPatches: 1 },
        });
        const asked = planDynamicSection({ committed, items: next, render, now: 3_000, ttlMs: TTL, compact: true });
        expect(limited).toMatchObject({ action: "rebuild", reason: "patchLimit" });
        expect(limited.section).toEqual(asked.section);
        expect(limited.section.base.items).toEqual(next.map((item) => named(item)));
        expect(limited.entries).toEqual([...render(next.map((item) => named(item)))]);

        const expired = planDynamicSection({ committed, items: next, render, now: 2_000 + TTL, ttlMs: TTL });
        expect(expired).toMatchObject({ action: "rebuild", reason: "expired" });
        expect(expired.section).toEqual(asked.section);
        expect(planDynamicSection({ committed, items: next, render, now: 2_000 + TTL, ttlMs: 0 }).action).toBe(
            "append",
        );

        const rebuilt = store.commit(scope, expired.section, 3_000);
        const quiet = planDynamicSection({ committed: rebuilt, items: next, render, now: 1e9, ttlMs: TTL });
        expect(quiet.action).toBe("reuse");
        const restarted = planDynamicSection({
            committed: rebuilt,
            items: [page("Alice", "C")],
            render,
            now: 4_000,
            ttlMs: TTL,
        });
        expect(restarted.entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Alice]\nC\n\nRemoved: [Gate]\n</Update 1>`,
        );
    });

    it("names the items from their current labels, asked or automatic, though a patch keeps the old names", () => {
        const gate: DynamicItem = { key: "lore:1", label: "Gate", text: "Open", group: "lore" };
        const door: DynamicItem = { ...gate, label: "Door" };
        const closed: DynamicItem = { key: "lore:2", label: "Gate", text: "Closed", group: "lore" };
        const { store, send } = sender();
        send([gate], "r1");
        const committed = store.get(scope)!;
        const plan = (items: readonly DynamicItem[], extra: Partial<Parameters<typeof planDynamicSection>[0]> = {}) =>
            planDynamicSection({ committed, items, render, now: 2_000, ttlMs: TTL, ...extra });
        const names = (section: DynamicSection) => section.base.items.map((item) => [item.key, item.name]);

        expect(plan([door]).action).toBe("reuse");
        expect(plan([door, closed]).entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Gate (2)]\nClosed\n</Update 1>`,
        );

        const fresh = composeDynamicSection([door, closed], render);
        const rebuilds = [
            plan([door, closed], { compact: true }),
            plan([door, closed], { policy: { maxPatches: 0 } }),
            plan([door, closed], { now: 1_000 + TTL }),
        ];
        expect(rebuilds.map((rebuilt) => [rebuilt.action, rebuilt.reason])).toEqual([
            ["rebuild", "compact"],
            ["rebuild", "patchLimit"],
            ["rebuild", "expired"],
        ]);
        for (const rebuilt of rebuilds) {
            expect(rebuilt.section, rebuilt.reason).toEqual(fresh);
            expect(rebuilt.entries, rebuilt.reason).toEqual([
                {
                    role: "system",
                    content: "<Active Lorebook Entries>\n[Door]\nOpen\n\n[Gate]\nClosed\n</Active Lorebook Entries>",
                },
            ]);
        }
        expect(plan([door], { compact: true }).section).toEqual(composeDynamicSection([door], render));
        expect(names(plan([closed, door], { compact: true }).section)).toEqual([
            ["lore:1", "Door"],
            ["lore:2", "Gate"],
        ]);

        const pair = composeDynamicSection([gate, { ...closed, label: "Door" }], render);
        expect(names(rebuildDynamicSection(pair, render))).toEqual([
            ["lore:1", "Gate"],
            ["lore:2", "Door"],
        ]);
        expect(names(rebuildDynamicSection(pair, render, [door, closed]))).toEqual([
            ["lore:1", "Door"],
            ["lore:2", "Gate"],
        ]);
    });

    it("puts an item that returns after a removal last", () => {
        const section = appendDynamicPatch(
            appendDynamicPatch(composeDynamicSection([page("Alice", "A"), page("Bob", "B")], render), [
                { key: "memory:Alice", removed: true },
            ]),
            [page("Alice", "A again")],
        );
        expect(latestDynamicItems(section)).toEqual([named(page("Bob", "B")), named(page("Alice", "A again"))]);
        expect(rebuildDynamicSection(section, render).base.entries).toEqual([
            { role: "system", content: "Ongoing details:\n[Bob]\nB\n[Alice]\nA again" },
        ]);
    });
});

describe("items a caller only keeps", () => {
    const base = [page("Alice", "A"), page("Bob", "B")];
    const plan = (
        committed: DynamicSection,
        arg: Partial<Parameters<typeof planDynamicSection>[0]>,
    ): ReturnType<typeof planDynamicSection> =>
        planDynamicSection({ committed, items: base, render, now: 2_000, ttlMs: 0, ...arg });

    it("stay in the section through a patch and leave with any new base", () => {
        const committed = commitDynamicSection(composeDynamicSection(base, render), 1_000);
        const items = [...base, page("Cara", "C")];
        const rebuildItems = [page("Cara", "C"), page("Alice", "A")];
        const patched = plan(committed, { items, rebuildItems });
        expect(patched.action).toBe("append");
        expect(latestDynamicItems(patched.section).map(({ label }) => label)).toEqual(["Alice", "Bob", "Cara"]);

        const fresh = composeDynamicSection(rebuildItems, render);
        expect(plan(committed, { items, rebuildItems, compact: true }).section).toEqual(fresh);
        expect(plan(committed, { items, rebuildItems, policy: { maxPatches: 0 } })).toMatchObject({
            action: "rebuild",
            reason: "patchLimit",
            section: fresh,
        });
        expect(plan({ ...committed, version: 0 }, { items, rebuildItems }).section).toEqual(fresh);
    });

    it("force a new base with no change to send when the caller cannot let the section stand", () => {
        const committed = commitDynamicSection(composeDynamicSection(base, render), 1_000);
        expect(plan(committed, {}).action).toBe("reuse");
        const revoked = plan(committed, { rebuildItems: [page("Alice", "A")], rebuild: "revoked" });
        expect(revoked).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(JSON.stringify(revoked.section)).not.toContain("Bob");
    });

    it("keep the sources of every version sent, without making a change of them", () => {
        const from = (text: string, ...sources: string[]): DynamicItem => ({ ...page("Alice", text), sources });
        const committed = commitDynamicSection(composeDynamicSection([from("A", "one")], render), 1_000);
        expect(plan(committed, { items: [from("A", "two")] }).action).toBe("reuse");
        const patched = commitDynamicSection(plan(committed, { items: [from("A2", "two")] }).section, 2_000);
        const removed = plan(patched, { items: [] });
        expect(sentDynamicItems(removed.section).map(({ text, sources }) => [text, sources])).toEqual([
            ["A", ["one"]],
            ["A2", ["two"]],
        ]);
        expect(Object.isFrozen(patched.base.items[0].sources)).toBe(true);
        sentDynamicItems(patched)[0].sources = [];
        expect(patched.base.items[0].sources).toEqual(["one"]);
    });
});

describe("several owners of one section", () => {
    const item = (key: string, text: string) => ({ key, label: key, text });

    it("joins the owners' items in their order and names the first required rebuild by its weight", () => {
        const memory = { items: [item("m", "kept"), item("m2", "new")], rebuildItems: [item("m2", "new")] };
        const lore = { items: [item("l", "lore")], rebuildItems: [item("l", "lore")] };
        expect(mergeDynamicUpdates([memory, lore])).toEqual({
            items: [...memory.items, ...lore.items],
            rebuildItems: [...memory.rebuildItems, ...lore.rebuildItems],
        });
        expect(
            mergeDynamicUpdates([
                { ...memory, rebuild: "budget" },
                { ...lore, rebuild: "revoked" },
            ]).rebuild,
        ).toBe("revoked");
        expect(mergeDynamicUpdates([memory, { ...lore, rebuild: "promoted" }]).rebuild).toBe("promoted");
        expect(mergeDynamicUpdates([])).toEqual({ items: [], rebuildItems: [] });
    });
});
