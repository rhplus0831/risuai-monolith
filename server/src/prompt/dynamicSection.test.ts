// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY, type DynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import {
    appendDynamicPatch,
    commitDynamicSection,
    composeDynamicSection,
    createDynamicSectionStore,
    diffDynamicItems,
    DYNAMIC_UPDATE_GUIDANCE,
    dynamicBaseShowsNames,
    dynamicItemBlock,
    dynamicSectionEntries,
    latestDynamicItems,
    measureDynamicSection,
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

const scope: DynamicSectionScope = {
    chaId: "c",
    chatId: "chat",
    epoch: "e1",
    modelKey: "m",
    fmIndex: -1,
    settingsFingerprint: "s",
};
const TTL = 300_000;

/** A policy whose only automatic compaction is the cache lifetime's, for sends that are about something else. */
const UNLIMITED: DynamicCompactionPolicy = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: true,
};
const characters = (text: string) => text.length;

type PlanArg = Parameters<typeof planDynamicSection>[0];
/** `planDynamicSection` without limits, unless a test sets them. */
const planSend = (arg: Pick<PlanArg, "committed" | "items" | "now" | "ttlMs"> & Partial<PlanArg>) =>
    planDynamicSection({ render, policy: UNLIMITED, countTokens: characters, ...arg });

/** Plans each send from the store's committed section and commits it, as a successful send would. */
function sender(store = createDynamicSectionStore()) {
    let now = 1_000;
    return {
        store,
        async send(items: readonly DynamicItem[], requestId: string, extra: Partial<PlanArg> = {}) {
            const plan = await planSend({
                committed: store.get(scope),
                items,
                requestId,
                now,
                ttlMs: TTL,
                ...extra,
            });
            store.commit(scope, plan.section, now);
            now += 1_000;
            return plan;
        },
    };
}

describe("a section's base and patches", () => {
    it("keeps every earlier entry in front through a change, a send without one, and another change", async () => {
        const { store, send } = sender();
        const first = await send([page("Alice", "Alice | present: kitchen"), lore("Bell", "A brass bell.")], "r1");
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
        const second = await send(changed, "r2");
        expect(second.action).toBe("append");
        expect(second.entries.slice(0, first.entries.length)).toEqual(first.entries);
        expect(second.entries.slice(first.entries.length)).toEqual([
            {
                role: "system",
                content: `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Alice]\nAlice | present: garden\n\nUpdated: [Gate]\nAn iron gate.\n</Update 1>`,
            },
        ]);

        const third = await send(changed, "r3");
        expect(third.action).toBe("reuse");
        expect(third.entries).toEqual(second.entries);

        const fourth = await send([page("Alice", "Alice | present: garden"), lore("Gate", "An iron gate.")], "r4");
        expect(fourth.action).toBe("append");
        expect(fourth.entries.slice(0, third.entries.length)).toEqual(third.entries);
        expect(fourth.entries.slice(third.entries.length)).toEqual([
            { role: "system", content: "<Update 2>\nRemoved: [Bell]\n</Update 2>" },
        ]);
        expect(store.get(scope)?.patches.map((patch) => patch.ordinal)).toEqual([1, 2]);
    });

    it("sends a value that comes back, and a rebuild keeps only the latest value with no patch", async () => {
        const { store, send } = sender();
        await send([page("Alice", "A")], "r1");
        await send([page("Alice", "B")], "r2");
        const back = await send([page("Alice", "A")], "r3");
        expect(back.action).toBe("append");
        expect(back.entries.at(-1)?.content).toBe("<Update 2>\nUpdated: [Alice]\nA\n</Update 2>");

        const committed = store.get(scope)!;
        expect(committed.patches).toHaveLength(2);
        const rebuilt = rebuildDynamicSection(committed, render);
        expect(rebuilt.patches).toEqual([]);
        expect(rebuilt.base.items).toEqual([named(page("Alice", "A"))]);
        expect(dynamicSectionEntries(rebuilt)).toEqual([{ role: "system", content: "Ongoing details:\n[Alice]\nA" }]);

        const compacted = await send([page("Alice", "A")], "r4", { compact: true });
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
    it("tell apart two items with one label, in the base and in the patch that removes either", async () => {
        const items = [page("Gate", "The door is shut."), lore("Gate", "The portal glows.")];
        const removeMemory = sender();
        const removeLore = sender();
        const first = await removeMemory.send(items, "r1");
        expect((await removeLore.send(items, "r1")).entries).toEqual(first.entries);
        expect(first.entries).toEqual([
            { role: "system", content: "Ongoing details:\n[Gate]\nThe door is shut." },
            {
                role: "system",
                content: "<Active Lorebook Entries>\n[Gate (2)]\nThe portal glows.\n</Active Lorebook Entries>",
            },
        ]);

        const withoutMemory = await removeMemory.send([items[1]], "r2");
        const withoutLore = await removeLore.send([items[0]], "r2");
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

    it("compose a new base for a change when the base does not show them, and reuse it without one", async () => {
        const bare: DynamicRenderer = (items) => [
            { role: "system", content: items.map((item) => item.text).join("\n") },
        ];
        const items = [page("Gate", "The door is shut."), lore("Gate", "The portal glows.")];
        const committed = commitDynamicSection(composeDynamicSection(items, bare), 1_000);
        expect(dynamicBaseShowsNames(committed)).toBe(false);

        const plan = (next: readonly DynamicItem[]) =>
            planSend({ committed, items: next, render: bare, now: 2_000, ttlMs: TTL });
        expect((await plan(items)).action).toBe("reuse");
        const changed = await plan([items[1]]);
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
    it("stays as committed through planning, patching and measuring", async () => {
        const { store, send } = sender();
        await send([page("Alice", "A"), lore("Bell", "ring")], "r1");
        await send([page("Alice", "B"), lore("Bell", "ring")], "r2");
        const committed = store.get(scope)!;
        const before = structuredClone(committed);

        const candidates = await Promise.all([
            planSend({ committed, items: [page("Alice", "C")], now: 3_000, ttlMs: TTL }),
            planSend({ committed, items: [page("Alice", "C")], now: 3_000, ttlMs: TTL }),
            planSend({ committed, items: [page("Alice", "C")], now: 1e9, ttlMs: TTL }),
            planSend({ committed, items: [], now: 3_000, ttlMs: TTL, policy: { ...UNLIMITED, patchCount: 2 } }),
            planSend({ committed, items: [page("Alice", "B")], now: 3_000, ttlMs: TTL, compact: true }),
        ]);
        expect(candidates.map((plan) => [plan.action, plan.reason])).toEqual([
            ["append", undefined],
            ["append", undefined],
            ["rebuild", "expired"],
            ["rebuild", "patchCount"],
            ["rebuild", "compact"],
        ]);
        expect(candidates[1].section).toEqual(candidates[0].section);
        expect(candidates[0].section.patches).toHaveLength(2);
        candidates[0].entries[0].content = "changed by the caller";
        appendDynamicPatch(committed, [page("Alice", "D")], { requestId: "r2" });
        rebuildDynamicSection(committed, render);
        latestDynamicItems(committed)[0].text = "changed by the caller";
        expect(await measureDynamicSection(committed, characters)).toEqual({
            patches: 1,
            itemChanges: 1,
            baseTokens: "Ongoing details:\n[Alice]\nA".length + loreTailEntry(["[Bell]\nring"])!.content.length,
            patchTokens: committed.patches[0].entry.content.length,
            staleTokens: "A".length,
        });

        expect(store.get(scope)).toBe(committed);
        expect(committed).toEqual(before);
        expect(store.size()).toBe(1);
        expect(() => {
            (committed.patches[0].changes[0] as DynamicItem).text = "changed";
        }).toThrow(TypeError);
    });

    it("is composed anew when the renderer no longer reproduces it", async () => {
        const { store, send } = sender();
        await send([page("Alice", "A")], "r1");
        await send([page("Alice", "B")], "r2");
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
            const plan = await planSend({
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
    it("folds the patches into a new base at a limit or past the cache lifetime, the same way as asked", async () => {
        const { store, send } = sender();
        await send([page("Alice", "A"), lore("Bell", "ring")], "r1");
        await send([page("Alice", "B"), lore("Bell", "ring")], "r2");
        const committed = store.get(scope)!;
        const next = [page("Alice", "B"), lore("Gate", "shut")];

        const limited = await planSend({
            committed,
            items: next,
            now: 3_000,
            ttlMs: TTL,
            policy: { ...UNLIMITED, patchCount: 2 },
        });
        const asked = await planSend({ committed, items: next, now: 3_000, ttlMs: TTL, compact: true });
        expect(limited).toMatchObject({ action: "rebuild", reason: "patchCount" });
        expect(limited.section).toEqual(asked.section);
        expect(limited.section.base.items).toEqual(next.map((item) => named(item)));
        expect(limited.entries).toEqual([...render(next.map((item) => named(item)))]);

        const expired = await planSend({ committed, items: next, now: 2_000 + TTL, ttlMs: TTL });
        expect(expired).toMatchObject({ action: "rebuild", reason: "expired" });
        expect(expired.section).toEqual(asked.section);
        expect((await planSend({ committed, items: next, now: 1_999 + TTL, ttlMs: TTL })).action).toBe("append");
        expect((await planSend({ committed, items: next, now: 2_000 + TTL, ttlMs: 0 })).action).toBe("append");
        const kept = { committed, items: next, now: 1e9, ttlMs: TTL, policy: { ...UNLIMITED, onCacheExpiry: false } };
        expect((await planSend(kept)).action).toBe("append");

        const rebuilt = store.commit(scope, expired.section, 3_000);
        const quiet = await planSend({ committed: rebuilt, items: next, now: 1e9, ttlMs: TTL });
        expect(quiet.action).toBe("reuse");
        const restarted = await planSend({
            committed: rebuilt,
            items: [page("Alice", "C")],
            now: 4_000,
            ttlMs: TTL,
        });
        expect(restarted.entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Alice]\nC\n\nRemoved: [Gate]\n</Update 1>`,
        );
    });

    it("names the items from their current labels, asked or automatic, though a patch keeps the old names", async () => {
        const gate: DynamicItem = { key: "lore:1", label: "Gate", text: "Open", group: "lore" };
        const door: DynamicItem = { ...gate, label: "Door" };
        const closed: DynamicItem = { key: "lore:2", label: "Gate", text: "Closed", group: "lore" };
        const { store, send } = sender();
        await send([gate], "r1");
        const committed = store.get(scope)!;
        const plan = (items: readonly DynamicItem[], extra: Partial<PlanArg> = {}) =>
            planSend({ committed, items, now: 2_000, ttlMs: TTL, ...extra });
        const names = (section: DynamicSection) => section.base.items.map((item) => [item.key, item.name]);

        expect((await plan([door])).action).toBe("reuse");
        expect((await plan([door, closed])).entries.at(-1)?.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Gate (2)]\nClosed\n</Update 1>`,
        );

        const fresh = composeDynamicSection([door, closed], render);
        const rebuilds = await Promise.all([
            plan([door, closed], { compact: true }),
            plan([door, closed], { policy: { ...UNLIMITED, patchCount: 1 } }),
            plan([door, closed], { now: 1_000 + TTL }),
        ]);
        expect(rebuilds.map((rebuilt) => [rebuilt.action, rebuilt.reason])).toEqual([
            ["rebuild", "compact"],
            ["rebuild", "patchCount"],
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
        expect((await plan([door], { compact: true })).section).toEqual(composeDynamicSection([door], render));
        expect(names((await plan([closed, door], { compact: true })).section)).toEqual([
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

describe("the compaction policy", () => {
    const NEVER: DynamicCompactionPolicy = { ...UNLIMITED, onCacheExpiry: false };
    const committedWith = (...sends: DynamicItem[][]) => {
        const [first, ...rest] = sends;
        const section = rest.reduce(
            (sent, items) => appendDynamicPatch(sent, diffDynamicItems(latestDynamicItems(sent), items)),
            composeDynamicSection(first, render),
        );
        return commitDynamicSection(section, 1_000);
    };
    const plan = (committed: DynamicSection, items: DynamicItem[], extra: Partial<PlanArg> = {}) =>
        planSend({ committed, items, now: 2_000, ttlMs: TTL, policy: NEVER, ...extra });

    it("measures replaced and removed text once per version sent, and none for a new item", async () => {
        const usage = async (section: DynamicSection) => {
            const { itemChanges, staleTokens } = await measureDynamicSection(section, characters);
            return { itemChanges, staleTokens };
        };
        const base = [page("Alice", "aaaa"), lore("Bell", "bb")];
        expect(await usage(committedWith(base))).toEqual({ itemChanges: 0, staleTokens: 0 });

        const grown = committedWith(
            base,
            [...base, lore("Gate", "ggg")],
            [...base, lore("Gate", "ggg"), lore("D", "d")],
        );
        expect(await measureDynamicSection(grown, characters)).toEqual({
            patches: 2,
            itemChanges: 0,
            baseTokens: grown.base.entries.reduce((sum, { content }) => sum + content.length, 0),
            patchTokens: grown.patches.reduce((sum, { entry }) => sum + entry.content.length, 0),
            staleTokens: 0,
        });

        // Replaced (4), then removed (5): the first version is not counted again.
        const replaced = committedWith(base, [page("Alice", "AAAAA"), base[1]]);
        expect(await usage(replaced)).toEqual({ itemChanges: 1, staleTokens: 4 });
        const removed = committedWith(base, [page("Alice", "AAAAA"), base[1]], [base[1]]);
        expect(await usage(removed)).toEqual({ itemChanges: 2, staleTokens: 9 });
        // Its return is a change of the item, and makes no more text outdated.
        const returned = committedWith(base, [page("Alice", "AAAAA"), base[1]], [base[1]], base);
        expect(await usage(returned)).toEqual({ itemChanges: 3, staleTokens: 9 });

        // Changes of different items do not add up to one item's, while their text does.
        const both = committedWith(base, [page("Alice", "A"), lore("Bell", "B")]);
        expect(await usage(both)).toEqual({ itemChanges: 1, staleTokens: 6 });
        // An item that a patch brought counts from then on, not for having come.
        const added = committedWith([], [lore("Gate", "ggg")], [lore("Gate", "open")]);
        expect(await usage(added)).toEqual({ itemChanges: 1, staleTokens: 3 });
    });

    it("judges the section with this send's patch: one update before the limit appends, the next rebuilds", async () => {
        const sent = committedWith([page("Alice", "0")], [page("Alice", "1")]);
        const next = [page("Alice", "2")];
        const appended = await plan(sent, next);
        expect(appended.action).toBe("append");
        const { patches, itemChanges, baseTokens, patchTokens, staleTokens } = await measureDynamicSection(
            appended.section,
            characters,
        );
        expect([patches, itemChanges, staleTokens]).toEqual([2, 2, 2]);
        for (const [reason, reached] of [
            ["patchCount", 2],
            ["itemChanges", 2],
            ["patchTokens", patchTokens],
        ] as const) {
            const before = await plan(sent, next, { policy: { ...NEVER, [reason]: reached + 1 } });
            expect(before.action, `${reason} not reached`).toBe("append");
            const at = await plan(sent, next, { policy: { ...NEVER, [reason]: reached } });
            expect(at, `${reason} reached`).toMatchObject({ action: "rebuild", reason, reached: [reason] });
            expect(at.section, reason).toEqual(composeDynamicSection(next, render));
        }
        // The counter decides the share alone here: each of the two outdated versions weighs a tenth of the section.
        const total = baseTokens + patchTokens;
        const weighted = (text: string) => (text.length === 1 ? total : text.length * 10);
        const share = (stalePercent: number) =>
            plan(sent, next, { policy: { ...NEVER, stalePercent }, countTokens: weighted });
        expect((await share(21)).action).toBe("append");
        expect(await share(20)).toMatchObject({ action: "rebuild", reason: "stalePercent" });
        expect(await share(19)).toMatchObject({ action: "rebuild", reason: "stalePercent" });
    });

    it("reaches 10% when 3,500 of the section's 35,000 tokens were replaced", async () => {
        const marks = (text: string) => text.split("#").length - 1;
        const kept = lore("Bell", "#".repeat(28_000));
        const sent = committedWith([page("Alice", "#".repeat(3_500)), kept]);
        const next = [page("Alice", `now ${"#".repeat(3_500)}`), kept];
        const at = (stalePercent: number, items = next) =>
            plan(sent, items, { policy: { ...NEVER, stalePercent }, countTokens: marks });
        const appended = await at(11);
        expect(appended.action).toBe("append");
        expect(await measureDynamicSection(appended.section, marks)).toMatchObject({
            baseTokens: 31_500,
            patchTokens: 3_500,
            staleTokens: 3_500,
        });
        expect(await at(10)).toMatchObject({ action: "rebuild", reason: "stalePercent" });
        // One new item beside the change makes the section larger and the same text less than a tenth of it.
        expect((await at(10, [...next, lore("Gate", "#")])).action).toBe("append");
    });

    it("reports everything reached at once, the passed cache lifetime first", async () => {
        const sent = committedWith([page("Alice", "old ".repeat(20))], [page("Alice", "1")]);
        const lowest = { patchCount: 1, itemChanges: 1, stalePercent: 1, patchTokens: 1, onCacheExpiry: true };
        const all = await plan(sent, [page("Alice", "2")], { now: 1_000 + TTL, policy: lowest });
        expect(all).toMatchObject({
            action: "rebuild",
            reason: "expired",
            reached: ["expired", "patchCount", "itemChanges", "stalePercent", "patchTokens"],
        });
        const kept = await plan(sent, [page("Alice", "2")], {
            now: 1_000 + TTL,
            policy: { ...lowest, onCacheExpiry: false },
        });
        expect(kept).toMatchObject({ reason: "patchCount" });
        expect(kept.reached).not.toContain("expired");
    });

    it("turned off entirely still rebuilds what may not stand, and counts no tokens", async () => {
        const sent = committedWith(
            [page("Alice", "0")],
            ...Array.from({ length: 30 }, (_, n) => [page("Alice", `v${n}`)]),
        );
        const refuse = () => {
            throw new Error("Nothing asks for a token count");
        };
        const next = [page("Alice", "last")];
        const off = { countTokens: refuse, now: 1e9 };
        expect(await plan(sent, next, off)).toMatchObject({ action: "append" });
        for (const rebuild of ["revoked", "promoted", "budget"] as const) {
            const required = await plan(sent, next, { ...off, rebuild });
            expect(required, rebuild).toMatchObject({ action: "rebuild", reason: rebuild });
            expect(required, rebuild).not.toHaveProperty("reached");
            expect(JSON.stringify(required.entries), rebuild).not.toContain("v29");
        }
        expect(await plan(sent, next, { ...off, compact: true })).toMatchObject({ reason: "compact" });
    });

    it("compacts without a change when a stricter policy arrives, and leaves a section without updates alone", async () => {
        const items = [page("Alice", "1")];
        const sent = committedWith([page("Alice", "old ".repeat(20))], items);
        expect((await plan(sent, items, { policy: { ...NEVER, patchCount: 2 } })).action).toBe("reuse");
        const strict = await plan(sent, items, { policy: { ...NEVER, patchCount: 1 } });
        expect(strict).toMatchObject({ action: "rebuild", reason: "patchCount" });

        const lowest = { patchCount: 1, itemChanges: 1, stalePercent: 1, patchTokens: 1, onCacheExpiry: true };
        for (const [name, section, held] of [
            ["empty", committedWith([]), []],
            ["just compacted", commitDynamicSection(strict.section, 1_000), items],
        ] as const) {
            const quiet = await plan(section, [...held], { now: 1e9, policy: lowest });
            expect(quiet.action, name).toBe("reuse");
        }
        // Everything the section sent is gone: it compacts to nothing rather than dividing by it.
        const cleared = await plan(sent, [], { policy: { ...NEVER, stalePercent: 1 } });
        expect(cleared).toMatchObject({ action: "rebuild", reason: "stalePercent", entries: [] });
    });

    it("lets additions alone through the default limits until their count or size reaches one", async () => {
        let items: DynamicItem[] = [page("Alice", "here")];
        let committed = committedWith(items);
        const actions: string[] = [];
        for (let n = 1; n <= 20; n += 1) {
            items = [...items, lore(`Entry ${n}`, `text ${n}`)];
            const sent = await plan(committed, items, { policy: DEFAULT_DYNAMIC_COMPACTION_POLICY });
            actions.push(sent.reason ?? sent.action);
            committed = commitDynamicSection(sent.section, 1_000);
        }
        expect(actions).toEqual([...Array(19).fill("append"), "patchCount"]);
        expect(latestDynamicItems(committed)).toHaveLength(21);
    });
});

describe("items a caller only keeps", () => {
    const base = [page("Alice", "A"), page("Bob", "B")];
    const plan = (committed: DynamicSection, arg: Partial<PlanArg>): ReturnType<typeof planDynamicSection> =>
        planSend({ committed, items: base, now: 2_000, ttlMs: 0, ...arg });

    it("stay in the section through a patch and leave with any new base", async () => {
        const committed = commitDynamicSection(composeDynamicSection(base, render), 1_000);
        const items = [...base, page("Cara", "C")];
        const rebuildItems = [page("Cara", "C"), page("Alice", "A")];
        const patched = await plan(committed, { items, rebuildItems });
        expect(patched.action).toBe("append");
        expect(latestDynamicItems(patched.section).map(({ label }) => label)).toEqual(["Alice", "Bob", "Cara"]);

        const fresh = composeDynamicSection(rebuildItems, render);
        expect((await plan(committed, { items, rebuildItems, compact: true })).section).toEqual(fresh);
        expect(await plan(committed, { items, rebuildItems, policy: { ...UNLIMITED, patchCount: 1 } })).toMatchObject({
            action: "rebuild",
            reason: "patchCount",
            section: fresh,
        });
        expect((await plan({ ...committed, version: 0 }, { items, rebuildItems })).section).toEqual(fresh);
    });

    it("force a new base with no change to send when the caller cannot let the section stand", async () => {
        const committed = commitDynamicSection(composeDynamicSection(base, render), 1_000);
        expect((await plan(committed, {})).action).toBe("reuse");
        const revoked = await plan(committed, { rebuildItems: [page("Alice", "A")], rebuild: "revoked" });
        expect(revoked).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(JSON.stringify(revoked.section)).not.toContain("Bob");
    });

    it("leave once no cache holds the section, though it never got a patch", async () => {
        const committed = commitDynamicSection(composeDynamicSection(base, render), 1_000);
        const quiet = { now: 1_000 + TTL, ttlMs: TTL };
        const fewer = { rebuildItems: [page("Alice", "A")] };
        for (const [reason, arg] of [
            ["expired", quiet],
            ["prefixChanged", { rebuild: "prefixChanged" as const }],
        ] as const) {
            const rebuilt = await plan(committed, { ...arg, ...fewer });
            expect(rebuilt).toMatchObject({ action: "rebuild", reason });
            expect(latestDynamicItems(rebuilt.section).map(({ label }) => label)).toEqual(["Alice"]);
            // A new base would say the same, so there is nothing to rebuild.
            expect((await plan(committed, { ...arg, rebuildItems: base })).action, reason).toBe("reuse");
        }
        const kept = { ...quiet, ...fewer, policy: { ...UNLIMITED, onCacheExpiry: false } };
        expect((await plan(committed, kept)).action).toBe("reuse");
    });

    it("keep the sources of every version sent, without making a change of them", async () => {
        const from = (text: string, ...sources: string[]): DynamicItem => ({ ...page("Alice", text), sources });
        const committed = commitDynamicSection(composeDynamicSection([from("A", "one")], render), 1_000);
        expect((await plan(committed, { items: [from("A", "two")] })).action).toBe("reuse");
        const patched = commitDynamicSection((await plan(committed, { items: [from("A2", "two")] })).section, 2_000);
        const removed = await plan(patched, { items: [] });
        expect(sentDynamicItems(removed.section).map(({ text, sources }) => [text, sources])).toEqual([
            ["A", ["one"]],
            ["A2", ["two"]],
        ]);
        expect(Object.isFrozen(patched.base.items[0].sources)).toBe(true);
        sentDynamicItems(patched)[0].sources = [];
        expect(patched.base.items[0].sources).toEqual(["one"]);
    });
});

describe("a send's lease on the store", () => {
    const section = (text: string) => composeDynamicSection([page("Alice", text)], render);
    const text = (committed: DynamicSection | undefined) => committed && latestDynamicItems(committed)[0].text;

    it("commits for its own scope alone, or discards what the scope had", () => {
        const store = createDynamicSectionStore({ now: () => 7_000 });
        store.lease(scope).commit(section("A"), 1_000);
        expect(store.get(scope)).toMatchObject({ committedAt: 1_000 });
        for (const other of [
            { chaId: "d" },
            { chatId: "other" },
            { epoch: "e2" },
            { modelKey: "n" },
            { fmIndex: 0 },
            { settingsFingerprint: "t" },
        ]) {
            const lease = store.lease({ ...scope, ...other });
            expect(lease.committed, Object.keys(other)[0]).toBeUndefined();
            lease.discard();
        }
        const lease = store.lease(scope);
        expect(text(lease.committed)).toBe("A");
        lease.commit(section("B"));
        expect(store.get(scope)).toMatchObject({ committedAt: 7_000 });
        expect(text(store.get(scope))).toBe("B");
        store.lease(scope).discard();
        expect(store.size()).toBe(0);
    });

    it.each([
        { end: "invalidateChat" as const, others: "beside" },
        { end: "clear" as const, others: undefined },
    ])("ends with $end, so a late reply brings nothing back", ({ end, others }) => {
        const store = createDynamicSectionStore();
        const other = { ...scope, chatId: "other" };
        const [late, beside] = [store.lease(scope), store.lease(other)];
        store[end](scope.chaId, scope.chatId);
        late.commit(section("late"));
        expect(store.size()).toBe(0);
        store.lease(scope).commit(section("new"));
        late.commit(section("late"));
        late.discard();
        expect(text(store.get(scope))).toBe("new");
        // Replacing one chat leaves another's send alone.
        beside.commit(section("beside"));
        expect(text(store.get(other))).toBe(others);
    });

    it("carries a request to compact until a send that saw it settles it", () => {
        const store = createDynamicSectionStore();
        store.lease(scope).commit(section("A"));
        const before = store.lease(scope);
        store.requestCompaction(scope.chaId, scope.chatId);
        expect(before.compact).toBe(false);
        before.commit(section("B"));
        // A preview takes a lease and settles nothing, and another model's send serves the chat as well.
        expect(store.lease(scope).compact).toBe(true);
        const seen = store.lease({ ...scope, modelKey: "n" });
        expect(seen.compact).toBe(true);
        expect(store.lease({ ...scope, chatId: "other" }).compact).toBe(false);
        store.requestCompaction(scope.chaId, scope.chatId);
        seen.commit(section("C"));
        expect(store.lease(scope).compact).toBe(true);
        store.lease(scope).commit(section("D"));
        expect(store.lease(scope).compact).toBe(false);
        store.requestCompaction(scope.chaId, scope.chatId);
        store.invalidateChat(scope.chaId, scope.chatId);
        expect(store.lease(scope).compact).toBe(false);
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
