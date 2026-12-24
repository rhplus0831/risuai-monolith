// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, ChatLoreOverride, loreBook, Message } from "../../../shared/database.ts";
import type { DynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import { activateLore, type LoreHost, type LoreScanned } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import {
    commitDynamicSection,
    type DynamicItem,
    type DynamicOwnerUpdate,
    type DynamicSection,
    type DynamicSectionPlan,
    latestDynamicItems,
    mergeDynamicUpdates,
    planDynamicSection,
} from "./dynamicSection.ts";
import {
    isLoreDynamicItem,
    loreDynamicKeys,
    loreDynamicSelection,
    planLoreDynamicUpdate,
    retainedLoreDynamicItems,
    retainedLoreSourceText,
    sharedDynamicRenderer,
} from "./loreDynamicItems.ts";
import {
    composeLoreSnapshot,
    loreCachePlacement,
    loreCardEntries,
    loreEntryIdentities,
    type LoreSlot,
    loreSnapshotReasons,
    loreTextHash,
    splitLore,
} from "./lorePlacement.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { MemoryPage, MemoryRelationship } from "../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "./memory/host.ts";
import {
    MEMORY_ONGOING_GROUP,
    memoryDynamicPatchLead,
    planMemoryDynamicUpdate,
} from "./memory/structured/dynamicItems.ts";
import { changeRelationship, type PageChanges } from "./memory/structured/pages.ts";
import type { PlacementSnapshot } from "./memory/structured/placementState.ts";
import { type MemoryRecords, readEntries, selectMemory } from "./memory/structured/step.ts";
import { harness, page, section } from "./memory/structured/tests/retrieveHarness.ts";

/**
 * The lorebook's items in the dynamic section, from the real activation through placement to the
 * plan a send would transmit. Each `send` commits its plan, as a successful reply does.
 */

const entry = (id: string, key: string, content: string, extra: Partial<loreBook> = {}): loreBook => ({
    id,
    key,
    secondkey: "",
    insertorder: 100,
    comment: `${id} note`,
    content,
    mode: "normal",
    alwaysActive: false,
    selective: false,
    ...extra,
});

/** The entry as activation lists it. */
const scan = (lore: loreBook, list: LoreScanned["list"] = "character"): LoreScanned => ({
    ...lore,
    text: lore.content,
    list,
});

const X = entry("x", "xylo", "X lore");
const Y = entry("y", "yarrow", "Y lore");
const FIXED = entry("fixed", "", "Fixed lore", { alwaysActive: true });

/** A host of plain functions: tokens are the text's length. */
const host: LoreHost = {
    findCharacterName: () => undefined,
    getChatVar: () => "null",
    setChatVar: () => {},
    pickHashRand: (cid, word) => cid + word.length,
    parseCBS: (text) => text,
    tokenize: async (text) => text.length,
    testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
};

const APPLIES: PromptItem[] = [
    { type: "lorebook" },
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
    { type: "dynamic" },
];
const WITHOUT_DYNAMIC: PromptItem[] = [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }];

const render = sharedDynamicRenderer({ rule: false });

/** No automatic compaction, so a rebuild here is one the lorebook requires or the test asks for. */
const UNLIMITED: DynamicCompactionPolicy = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};

const memoryItem = (text: string): DynamicItem => ({
    key: 'memory:["relationship","mina","jun"]',
    label: "Mina: relationship with Jun",
    text,
    group: MEMORY_ONGOING_GROUP,
});
const memoryUpdate = (text: string): DynamicOwnerUpdate => ({
    items: [memoryItem(text)],
    rebuildItems: [memoryItem(text)],
});

type SendOptions = {
    /** The latest user message: the only text the keys are searched in. */
    says: string;
    lore?: loreBook[];
    overrides?: ChatLoreOverride[];
    template?: PromptItem[];
    mode?: unknown;
    tokenBudget?: number;
    moduleLore?: loreBook[];
    memory?: DynamicOwnerUpdate | ((committed: DynamicSection | undefined) => Promise<DynamicOwnerUpdate>);
    /** `renderMemoryDynamicBase`'s `rule`, for a send whose memory has no stable part. */
    rule?: boolean;
    compact?: boolean;
    retained?: (key: string) => string;
};

function chatSession() {
    let committed: DynamicSection | undefined;
    let turn = 0;
    return {
        section: () => committed,
        async send(options: SendOptions): Promise<DynamicSectionPlan & { card: string[]; update: DynamicOwnerUpdate }> {
            turn += 1;
            const message: Message[] = [{ role: "user", data: options.says }];
            const chat: Chat = {
                id: "chat",
                name: "Chat",
                note: "",
                localLore: [],
                message,
                fmIndex: -1,
                loreOverrides: options.overrides ?? [],
            };
            const activation = await activateLore(
                {
                    character: { name: "Bot", globalLore: options.lore ?? [FIXED, X, Y] },
                    chat,
                    moduleLorebooks: options.moduleLore ?? [],
                    loreBookDepth: 1,
                    loreBookToken: options.tokenBudget ?? 10_000,
                    userName: "User",
                },
                host,
            );
            const placed = activation.actives.filter((active) => active.pos === "" && active.inject === null);
            const rendered: OpenAIChat[] = placed.map((active) => ({ role: active.role, content: active.prompt }));
            const placement = loreCachePlacement(options.mode ?? "split", options.template ?? APPLIES);
            const split = placement === "split" ? splitLore(placed, rendered) : { card: rendered, moved: [] };
            const selection = loreDynamicSelection({
                applies: placement !== null,
                scanned: activation.scanned,
                actives: activation.actives,
                placed,
                rendered,
                moved: split.moved,
            });
            const keys = loreDynamicKeys(activation.scanned);
            const retained = new Map(
                retainedLoreDynamicItems(committed, selection).flatMap((item) => {
                    if (options.retained) return [[item.key, options.retained(item.key)] as const];
                    const text = retainedLoreSourceText(item, activation.scanned, keys);
                    return text === undefined ? [] : [[item.key, text] as const];
                }),
            );
            const update = planLoreDynamicUpdate({ committed, selection, budget: activation.budget, retained });
            const memory = typeof options.memory === "function" ? await options.memory(committed) : options.memory;
            const plan = await planDynamicSection({
                committed,
                ...mergeDynamicUpdates([...(memory ? [memory] : []), update]),
                render: options.rule ? sharedDynamicRenderer({ rule: true }) : render,
                patchLead: memoryDynamicPatchLead({ rule: Boolean(options.rule) }),
                requestId: `request-${turn}`,
                now: turn,
                ttlMs: 0,
                policy: UNLIMITED,
                countTokens: (text) => text.length,
                compact: options.compact,
            });
            committed = commitDynamicSection(plan.section, turn);
            return { ...plan, card: split.card.map((chat) => chat.content), update };
        },
    };
}

const sent = (plan: Pick<DynamicSectionPlan, "entries">) => plan.entries.map((entry) => entry.content).join("\n---\n");
const count = (text: string, part: string) => text.split(part).length - 1;
const loreTexts = (section: DynamicSection | undefined) =>
    section
        ? latestDynamicItems(section)
              .filter(isLoreDynamicItem)
              .map((item) => item.text)
        : [];

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("lorebook items in the dynamic section", () => {
    it("keeps X and Y once each while their keywords come and go, and only the active Y after compaction", async () => {
        const chat = chatSession();
        const first = await chat.send({ says: "xylo", memory: memoryUpdate("Mina trusts Jun.") });
        expect(first.action).toBe("compose");
        expect(first.card).toEqual(["Fixed lore"]);
        expect(sent(first)).toBe(
            [
                "Ongoing details:\n[Mina: relationship with Jun]\nMina trusts Jun.",
                "<Active Lorebook Entries>\n[Lore]\nX lore\n</Active Lorebook Entries>",
            ].join("\n---\n"),
        );

        // Y turns on in the turn the relationship changes: one patch carries both, after the base.
        const second = await chat.send({ says: "xylo yarrow", memory: memoryUpdate("Mina doubts Jun.") });
        expect(second.action).toBe("append");
        expect(second.entries.slice(0, first.entries.length)).toEqual(first.entries);
        expect(second.section.patches).toHaveLength(1);
        expect(second.section.patches[0].changes.map(({ name }) => name)).toEqual([
            "Mina: relationship with Jun",
            "Lore (2)",
        ]);
        expect(second.entries.at(-1)?.content).toContain(
            "Updated: [Mina: relationship with Jun]\nMina doubts Jun.\n\nUpdated: [Lore (2)]\nY lore",
        );

        // Neither keyword matches: nothing is added and nothing is marked removed.
        const third = await chat.send({ says: "nothing", memory: memoryUpdate("Mina doubts Jun.") });
        expect(third.action).toBe("reuse");
        expect(third.entries).toEqual(second.entries);

        // Y returns with the same text, activating before X would: no second copy and no move.
        const fourth = await chat.send({ says: "yarrow", memory: memoryUpdate("Mina doubts Jun.") });
        expect(fourth.action).toBe("reuse");
        expect(fourth.entries).toEqual(second.entries);
        expect(count(sent(fourth), "X lore")).toBe(1);
        expect(count(sent(fourth), "Y lore")).toBe(1);
        expect(loreTexts(chat.section())).toEqual(["X lore", "Y lore"]);

        const compacted = await chat.send({
            says: "yarrow",
            memory: memoryUpdate("Mina doubts Jun."),
            compact: true,
        });
        expect(compacted).toMatchObject({ action: "rebuild", reason: "compact" });
        expect(compacted.section.patches).toEqual([]);
        expect(sent(compacted)).toBe(
            [
                "Ongoing details:\n[Mina: relationship with Jun]\nMina doubts Jun.",
                "<Active Lorebook Entries>\n[Lore]\nY lore\n</Active Lorebook Entries>",
            ].join("\n---\n"),
        );
    });

    it("patches an edited entry under its name and leaves the earlier text in front of the patch", async () => {
        const revised = [FIXED, { ...X, content: "X lore, revised" }, Y];
        const chat = chatSession();
        const first = await chat.send({ says: "xylo" });
        const active = await chat.send({ says: "xylo", lore: revised });
        expect(active.action).toBe("append");
        expect(active.entries.slice(0, first.entries.length)).toEqual(first.entries);
        expect(active.entries.at(-1)?.content).toContain("Updated: [Lore]\nX lore, revised");
        expect(loreTexts(chat.section())).toEqual(["X lore, revised"]);
    });

    it("marks an entry edited while it is off removed, and names it again when it activates", async () => {
        const revised = [FIXED, { ...X, content: "X lore, revised" }, Y];
        const chat = chatSession();
        await chat.send({ says: "xylo" });
        // Nothing has evaluated the edited entry's rules, and the section never sent its text.
        const edited = await chat.send({ says: "nothing", lore: revised });
        expect(edited.action).toBe("append");
        expect(edited.entries.at(-1)?.content).toContain("Removed: [Lore]");
        expect(loreTexts(chat.section())).toEqual([]);
        const active = await chat.send({ says: "xylo", lore: revised });
        expect(active.entries.at(-1)?.content).toContain("Updated: [Lore]\nX lore, revised");
    });

    it("keeps an entry as sent when only its order, comment or key changed, active or off", async () => {
        const moved = [FIXED, { ...X, insertorder: 2, comment: "renamed", secondkey: "unused" }, Y];
        const chat = chatSession();
        const first = await chat.send({ says: "xylo", lore: [FIXED, { ...X, insertorder: 1 }, Y] });
        expect(first.action).toBe("compose");
        for (const says of ["xylo", "nothing", "xylo"]) {
            const next = await chat.send({ says, lore: moved });
            expect(next.action, says).toBe("reuse");
            expect(next.entries, says).toEqual(first.entries);
        }
        expect(count(sent(first), "X lore")).toBe(1);

        // Changed while the entry is off, it stays as well.
        const again = [FIXED, { ...X, insertorder: 3, key: "xylo, xylem" }, Y];
        expect((await chat.send({ says: "nothing", lore: again })).action).toBe("reuse");
        expect((await chat.send({ says: "xylem", lore: again })).action).toBe("reuse");
        expect(loreTexts(chat.section())).toEqual(["X lore"]);
    });

    it("follows a rule added under the same text: the entry no longer stays once it is off", async () => {
        const gated = [FIXED, { ...X, content: "@@exclude_keys storm\nX lore" }, Y];
        const chat = chatSession();
        await chat.send({ says: "xylo" });
        const ruled = await chat.send({ says: "xylo", lore: gated });
        expect(ruled.action).toBe("append");
        expect(loreTexts(chat.section())).toEqual(["X lore"]);
        const excluded = await chat.send({ says: "xylo storm", lore: gated });
        expect(excluded.action).toBe("append");
        expect(excluded.entries.at(-1)?.content).toContain("Removed: [Lore]");
        expect(loreTexts(chat.section())).toEqual([]);

        // The same rule added while the entry is off: the entry is not kept as if nothing changed.
        const other = chatSession();
        await other.send({ says: "xylo" });
        const off = await other.send({ says: "storm", lore: gated });
        expect(off.entries.at(-1)?.content).toContain("Removed: [Lore]");
        expect(loreTexts(other.section())).toEqual([]);
    });

    it.each([
        ["the setting is turned off", { mode: "off" }],
        ["the template loses its dynamic card", { template: WITHOUT_DYNAMIC }],
    ] satisfies [string, Partial<SendOptions>][])(
        "takes the kept lore out when %s, though no keyword matches",
        async (_, change) => {
            const chat = chatSession();
            await chat.send({ says: "yarrow" });
            await chat.send({ says: "xylo yarrow" });
            const after = await chat.send({ says: "nothing", ...change });
            expect(after).toMatchObject({ action: "rebuild", reason: "revoked" });
            expect(after.entries).toEqual([]);
            expect(after.card).toEqual(["Fixed lore"]);
            // Nothing is left to take out on the next send.
            const next = await chat.send({ says: "nothing", ...change });
            expect(next.action).toBe("reuse");
            expect(next.update).toEqual({ items: [], rebuildItems: [] });
        },
    );

    it("does not pass a deleted entry's key to another entry with its id", async () => {
        // A character's entry and a module's can share an id; only the first matches here.
        const twin = entry("x", "zinnia", "Twin lore");
        const chat = chatSession();
        await chat.send({ says: "yarrow", moduleLore: [twin] });
        const both = await chat.send({ says: "xylo yarrow", moduleLore: [twin] });
        expect(both.action).toBe("append");
        expect(sent(both)).toContain("X lore");

        const deleted = await chat.send({ says: "yarrow", lore: [FIXED, Y], moduleLore: [twin] });
        expect(deleted).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(sent(deleted)).not.toContain("X lore");
        expect(loreTexts(chat.section())).toEqual(["Y lore"]);
    });

    it("patches a kept entry that is off when its current rendering differs", async () => {
        const chat = chatSession();
        await chat.send({ says: "xylo" });
        const off = await chat.send({ says: "nothing", retained: () => "X lore for Ana" });
        expect(off.action).toBe("append");
        expect(off.entries.at(-1)?.content).toContain("Updated: [Lore]\nX lore for Ana");
        const same = await chat.send({ says: "nothing", retained: () => "X lore for Ana" });
        expect(same.action).toBe("reuse");
    });

    it.each([
        ["deleted", { lore: [FIXED, Y] }],
        ["turned off for the chat", { overrides: [{ entry: X, off: true }] }],
        ["left without a key", { lore: [FIXED, { ...X, key: "" }, Y] }],
    ] satisfies [string, Partial<SendOptions>][])(
        "sends no earlier text of an entry a person %s, in the base or in a patch",
        async (_, change) => {
            for (const where of ["base", "patch"]) {
                const chat = chatSession();
                if (where === "patch") {
                    await chat.send({ says: "yarrow" });
                }
                await chat.send({ says: "xylo yarrow" });
                expect(
                    count(
                        sent({
                            entries: [
                                ...chat.section()!.base.entries,
                                ...chat.section()!.patches.map((patch) => patch.entry),
                            ],
                        }),
                        "X lore",
                    ),
                    where,
                ).toBe(1);

                const after = await chat.send({ says: "yarrow", ...change });
                expect(after, where).toMatchObject({ action: "rebuild", reason: "revoked" });
                expect(after.update.rebuild, where).toBe("revoked");
                expect(sent(after), where).not.toContain("X lore");
                expect(sent(after), where).toContain("Y lore");
                expect(after.section.patches, where).toEqual([]);
            }
        },
    );

    it("rebuilds for an entry deleted after it was marked removed, since its text is still sent", async () => {
        const gated = entry("gated", "gale", "@@exclude_keys storm\nGated lore");
        const chat = chatSession();
        await chat.send({ says: "yarrow", lore: [gated, Y] });
        await chat.send({ says: "gale yarrow", lore: [gated, Y] });
        const off = await chat.send({ says: "yarrow", lore: [gated, Y] });
        expect(off.action).toBe("append");
        expect(off.entries.at(-1)?.content).toContain("Removed: [Lore (2)]");
        expect(sent(off)).toContain("Gated lore");

        const deleted = await chat.send({ says: "yarrow", lore: [Y] });
        expect(deleted).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(sent(deleted)).not.toContain("Gated lore");
    });

    it("marks an entry that may not stay while off as removed, and names it again when it returns", async () => {
        const gated = entry("gated", "gale", "@@exclude_keys storm\nGated lore");
        const chat = chatSession();
        await chat.send({ says: "gale", lore: [gated] });
        const off = await chat.send({ says: "gale storm", lore: [gated] });
        expect(off.action).toBe("append");
        expect(off.entries.at(-1)?.content).toContain("Removed: [Lore]");
        expect(loreTexts(chat.section())).toEqual([]);
        const back = await chat.send({ says: "gale", lore: [gated] });
        expect(back.action).toBe("append");
        expect(back.entries.at(-1)?.content).toContain("Updated: [Lore]\nGated lore");
    });

    it("counts kept entries that are off against the lore budget and rebuilds past it", async () => {
        const chat = chatSession();
        // "Fixed lore" is 10 tokens and "X lore" and "Y lore" 6 each.
        await chat.send({ says: "xylo", tokenBudget: 22 });
        const within = await chat.send({ says: "yarrow", tokenBudget: 22 });
        expect(within.action).toBe("append");
        expect(loreTexts(chat.section())).toEqual(["X lore", "Y lore"]);

        const over = await chat.send({ says: "yarrow", tokenBudget: 21 });
        expect(over).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent(over)).not.toContain("X lore");
        expect(loreTexts(chat.section())).toEqual(["Y lore"]);
    });

    it("never repeats the card's entries, and rebuilds when a held entry moves into the card", async () => {
        const chat = chatSession();
        const first = await chat.send({ says: "xylo" });
        expect(first.card).toEqual(["Fixed lore"]);
        expect(sent(first)).not.toContain("Fixed lore");

        const always = await chat.send({ says: "nothing", lore: [FIXED, { ...X, alwaysActive: true }, Y] });
        expect(always.card).toEqual(["X lore", "Fixed lore"]);
        expect(always).toMatchObject({ action: "rebuild", reason: "promoted" });
        expect(always.entries).toEqual([]);
    });

    it.each([
        ["the setting is off", { mode: undefined, template: APPLIES }],
        ["the setting is unknown", { mode: "ledger", template: APPLIES }],
        ["the template has no dynamic card", { mode: "split", template: WITHOUT_DYNAMIC }],
    ])("gives the section no lore while %s", async (_, { mode, template }) => {
        expect(loreCachePlacement(mode, template)).toBeNull();
        const chat = chatSession();
        // `mode: undefined` would fall back to the session's default, so the off setting is spelled out.
        const plan = await chat.send({ says: "xylo yarrow", mode: mode ?? "off", template });
        expect(plan.card).toEqual(["Y lore", "X lore", "Fixed lore"]);
        expect(plan.entries).toEqual([]);
        expect(plan.update).toEqual({ items: [], rebuildItems: [] });
    });

    it("takes a snapshot's moved entries and leaves its card slots to the card", () => {
        const scanned = [FIXED, X, Y].map((lore) => scan(lore));
        const placed = [1, 2].map((index) => ({
            entry: index,
            role: "system" as const,
            constant: false,
            cacheable: true,
            tokens: 6,
        }));
        const rendered: OpenAIChat[] = [
            { role: "system", content: "X lore" },
            { role: "system", content: "Y lore" },
        ];
        const keys = loreDynamicKeys(scanned);
        const identities = loreEntryIdentities(scanned);
        const entries = loreCardEntries(placed, rendered, identities);
        const snapshot = composeLoreSnapshot({
            previous: { slots: [{ entry: identities[1], text: entries[0].text, tokens: 6 }], tail: [] },
            reasons: new Set(),
            entries,
        });
        expect(snapshot.card).toEqual([rendered[0]]);
        expect(snapshot.moved).toEqual([rendered[1]]);
        const selection = loreDynamicSelection({
            applies: true,
            scanned,
            actives: placed,
            placed,
            rendered,
            moved: snapshot.moved,
        });
        expect(selection.entries).toEqual([
            { key: keys[2], rules: selection.rules.get(keys[2]), text: "Y lore", tokens: 6, cacheable: true },
        ]);
        expect([...selection.states]).toEqual([
            [keys[0], "off"],
            [keys[1], "elsewhere"],
        ]);
    });

    it("counts the snapshot card's kept slots with the section's kept entries against one budget", async () => {
        const Z = entry("z", "zinnia", "Z lore 10!");
        const scanned = [X, Y, Z].map((lore) => scan(lore));
        const identities = loreEntryIdentities(scanned);
        const limit = 16;
        /** A snapshot send with the entries at `on` active: the card reuses `slots`, the rest moves. */
        const snapshotSend = async (
            committed: DynamicSection | undefined,
            slots: LoreSlot[],
            on: number[],
            sum: "card and section" | "section alone",
        ) => {
            const placed = on.map((index) => ({
                entry: index,
                role: "system" as const,
                constant: false,
                cacheable: true,
                tokens: scanned[index].content.length,
            }));
            const rendered: OpenAIChat[] = placed.map(({ entry }) => ({
                role: "system",
                content: scanned[entry].content,
            }));
            const budget = { used: placed.reduce((used, { tokens }) => used + tokens, 0), limit };
            const entries = loreCardEntries(placed, rendered, identities);
            const active = new Set(on);
            const previous = { slots, tail: [], prefix: "", committedAt: 1 };
            const { reasons, retained } = loreSnapshotReasons({
                previous,
                now: 1,
                ttlMs: 0,
                entries,
                inactive: new Set(identities.filter((_, index) => !active.has(index))),
                budget,
            });
            // The card alone fits, so it is reused and keeps sending its slots that are off.
            expect([...reasons]).toEqual([]);
            const kept = new Map(retained.map((slot) => [slot.entry, { role: "system", content: "X lore" } as const]));
            const card = composeLoreSnapshot({ previous, reasons, entries, retained: kept });
            const selection = loreDynamicSelection({
                applies: true,
                scanned,
                actives: placed,
                placed,
                rendered,
                moved: card.moved,
            });
            const update = planLoreDynamicUpdate({
                committed,
                selection,
                budget,
                ...(sum === "card and section"
                    ? { cardRetainedTokens: retained.reduce((tokens, slot) => tokens + slot.tokens, 0) }
                    : {}),
            });
            const plan = await planDynamicSection({
                committed,
                ...update,
                render,
                now: 1,
                ttlMs: 0,
                policy: UNLIMITED,
                countTokens: (text) => text.length,
            });
            return { card: card.card.map((chat) => chat.content), update, plan };
        };
        const slots: LoreSlot[] = [{ entry: identities[0], text: loreTextHash("X lore"), tokens: 6 }];
        // X sits in the card, and Y joins the section while X is active.
        const first = await snapshotSend(undefined, slots, [0, 1], "card and section");
        expect(first.card).toEqual(["X lore"]);
        const committed = commitDynamicSection(first.plan.section, 1);
        expect(loreTexts(committed)).toEqual(["Y lore"]);

        // X (6) and Y (6) are off and Z (10) is active: 22 tokens against a budget of 16.
        const alone = await snapshotSend(committed, slots, [2], "section alone");
        expect(alone.card).toEqual(["X lore"]);
        expect(alone.update.rebuild).toBeUndefined();
        const summed = await snapshotSend(committed, slots, [2], "card and section");
        expect(summed.card).toEqual(["X lore"]);
        expect(summed.update.rebuild).toBe("budget");
        expect(summed.plan).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(loreTexts(summed.plan.section)).toEqual(["Z lore 10!"]);
    });

    it("keys an entry by its id in its list, and by its fields without an id or with a shared one", () => {
        const keysOf = (...lore: loreBook[]) => loreDynamicKeys(lore.map((one) => scan(one)));
        const child = entry("x", "kid", "", { mode: "child" });
        const bare = { ...entry("", "bare", "Bare lore"), id: undefined };
        const [alone, linked, without] = keysOf(X, child, bare);
        expect(new Set([alone, linked, without]).size).toBe(3);
        // An edit keeps an id's key and changes a key made of the fields.
        expect(keysOf({ ...X, content: "edited", comment: "renamed" })).toEqual([alone]);
        expect(keysOf(bare)).toEqual([without]);
        expect(keysOf({ ...bare, content: "Bare lore, edited" })).not.toEqual([without]);

        // Two entries of a list with one id: neither takes the id's key, so deleting one cannot hand it on.
        const twin = { ...X, content: "another" };
        const shared = keysOf(X, twin);
        expect(new Set([...shared, alone]).size).toBe(3);
        expect(keysOf(twin, X)).toEqual([shared[1], shared[0]]);
        expect(keysOf(twin)).toEqual([alone]);
        // Copies in the chat and in a module have keys of their own and leave the original its key.
        const copies = loreDynamicKeys([scan(X), scan(twin, "chat"), scan(twin, "module")]);
        expect(copies[0]).toBe(alone);
        expect(new Set(copies).size).toBe(3);
        expect(loreDynamicKeys([scan(twin, "module")])).toEqual([copies[2]]);
        for (const key of [linked, without, ...shared, ...copies]) {
            expect(key).not.toMatch(/Bare lore|X lore|another|note/);
            expect(isLoreDynamicItem({ key })).toBe(true);
        }
    });

    it("revokes an entry turned off for the chat as a module with a copy of its id is turned on", async () => {
        const chat = chatSession();
        expect(sent(await chat.send({ says: "xylo" }))).toContain("X lore");
        const moduleLore = [{ ...X, content: "Module lore" }];
        const second = await chat.send({ says: "xylo", moduleLore, overrides: [{ entry: X, off: true }] });
        expect(sent(second)).toBe("<Active Lorebook Entries>\n[Lore]\nModule lore\n</Active Lorebook Entries>");
        expect(second.update.rebuild).toBe("revoked");
        const third = await chat.send({ says: "xylo", moduleLore, overrides: [{ entry: X, off: true }] });
        expect(third.action).toBe("reuse");
        expect(third.entries).toEqual(second.entries);
    });

    it.each([
        ["append", "@@inject_lore target\nWITHDRAWN_LINE", "Cloud base", "Cloud base WITHDRAWN_LINE"],
        [
            "prepend",
            "@@inject_lore target\n@@inject_prepend\nWITHDRAWN_LINE",
            "Cloud base",
            "WITHDRAWN_LINE Cloud base",
        ],
        [
            "replace",
            "@@inject_lore target\n@@inject_replace slot\nWITHDRAWN_LINE",
            "Cloud slot",
            "Cloud WITHDRAWN_LINE",
        ],
    ] as const)(
        "revokes %s @@inject_lore text after delete or chat disable in base and earlier patches, while keeping normal reuse",
        async (op, injectorContent, targetContent, combined) => {
            const target = entry("target", "rain", targetContent, { comment: "target" });
            const injector = entry("inj", "storm", injectorContent, { comment: "inj" });

            for (const where of ["base", "patch", "supersededPatch"] as const) {
                for (const withdrawal of ["delete", "disable"] as const) {
                    const chat = chatSession();
                    if (where !== "base") {
                        await chat.send({ says: "rain", lore: [FIXED, target, injector] });
                    }
                    const injected = await chat.send({ says: "rain storm", lore: [FIXED, target, injector] });
                    expect(sent(injected), `${op}/${where}/${withdrawal}`).toContain(combined);

                    // Unchanged turn reuses the section without adding a patch.
                    const steady = await chat.send({ says: "rain storm", lore: [FIXED, target, injector] });
                    expect(steady.action, `${op}/${where}/${withdrawal}`).toBe("reuse");

                    // Temporary keyword miss keeps the injected text intact without patching.
                    const off = await chat.send({ says: "quiet", lore: [FIXED, target, injector] });
                    expect(off.action, `${op}/${where}/${withdrawal}`).toBe("reuse");
                    expect(sent(off), `${op}/${where}/${withdrawal}`).toContain(combined);

                    if (where === "supersededPatch") {
                        // Injector stops matching on a later turn, leaving WITHDRAWN_LINE in an earlier patch.
                        const later = await chat.send({ says: "rain", lore: [FIXED, target, injector] });
                        expect(later.action).toBe("append");
                        expect(sent(later)).toContain("WITHDRAWN_LINE");
                    }

                    const withdrawn = await chat.send({
                        says: "rain",
                        lore: withdrawal === "delete" ? [FIXED, target] : [FIXED, target, injector],
                        overrides: withdrawal === "disable" ? [{ entry: injector, off: true }] : [],
                    });
                    expect(withdrawn, `${op}/${where}/${withdrawal}`).toMatchObject({
                        action: "rebuild",
                        reason: "revoked",
                    });
                    expect(sent(withdrawn), `${op}/${where}/${withdrawal}`).not.toContain("WITHDRAWN_LINE");
                    expect(sent(withdrawn), `${op}/${where}/${withdrawal}`).toContain(targetContent);
                    expect(withdrawn.section.patches, `${op}/${where}/${withdrawal}`).toEqual([]);
                }
            }
        },
    );

    it("counts superseded and removed lore versions once each against the lore budget without over-rebuilding", async () => {
        const a = entry("a", "fog", "A".repeat(60));
        const v1 = entry("b", "fog", "1".repeat(20));
        const v2 = entry("b", "fog", "2".repeat(20));
        const v3 = entry("b", "fog", "3".repeat(20));
        const c = entry("c", "mist", "C".repeat(15));

        // Exact fit: 60 (a) + 20 (v1 superseded) + 20 (v2 active) = 100 fits budget 100 without rebuilding.
        const chat = chatSession();
        const first = await chat.send({ says: "fog", lore: [a, v1], tokenBudget: 100 });
        expect(first.action).toBe("compose");
        const second = await chat.send({ says: "fog", lore: [a, v2], tokenBudget: 100 });
        expect(second.action).toBe("append");
        expect(sent(second)).toContain("1".repeat(20));
        expect(sent(second)).toContain("2".repeat(20));

        // Consecutive replacement: 60 + 20 (v1) + 20 (v2) + 20 (v3) = 120 > 100 rebuilds to latest 80.
        const third = await chat.send({ says: "fog", lore: [a, v3], tokenBudget: 100 });
        expect(third).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent(third)).toContain("3".repeat(20));
        expect(sent(third)).not.toContain("1".repeat(20));
        expect(sent(third)).not.toContain("2".repeat(20));

        // Reverting back to v1 (v3 -> v2 -> v3) counts every carried version once (60 + 20 + 20 + 20 = 120).
        await chat.send({ says: "fog", lore: [a, v2], tokenBudget: 100 });
        const reverted = await chat.send({ says: "fog", lore: [a, v3], tokenBudget: 100 });
        expect(reverted).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent(reverted)).not.toContain("2".repeat(20));

        // After a replacement, keyword deactivation still counts both versions (v3 superseded + v2 kept).
        const offChat = chatSession();
        const bKeyed1 = entry("b", "rain", "1".repeat(20));
        const bKeyed2 = entry("b", "rain", "2".repeat(20));
        await offChat.send({ says: "fog rain", lore: [a, bKeyed1], tokenBudget: 105 });
        const replaced = await offChat.send({ says: "fog rain", lore: [a, bKeyed2], tokenBudget: 105 });
        expect(replaced.action).toBe("append");
        // b is now off: 60 (a) + 20 (b1) + 20 (b2) = 100 <= 105 -> reuses.
        const quiet = await offChat.send({ says: "fog", lore: [a, bKeyed2, c], tokenBudget: 105 });
        expect(quiet.action).toBe("reuse");
        // Adding c (15): 60 + 15 + 20 (b1) + 20 (b2) = 115 > 105 -> rebuilds to active a + c (75).
        const added = await offChat.send({ says: "fog mist", lore: [a, bKeyed2, c], tokenBudget: 105 });
        expect(added).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent(added)).toContain("C".repeat(15));
        expect(sent(added)).not.toContain("1".repeat(20));
        expect(sent(added)).not.toContain("2".repeat(20));

        // Non-cacheable entry marked Removed still sits in base and counts against budget.
        const gated = entry("g", "rain", "@@exclude_keys storm\n" + "G".repeat(20));
        const gatedChat = chatSession();
        await gatedChat.send({ says: "fog rain", lore: [a, gated, c], tokenBudget: 90 });
        // storm removes gated (20 still in base) and mist activates c (15): 60 + 15 + 20 = 95 > 90 -> rebuilds.
        const overGated = await gatedChat.send({ says: "fog storm mist", lore: [a, gated, c], tokenBudget: 90 });
        expect(overGated).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent(overGated)).not.toContain("G".repeat(20));
        expect(sent(overGated)).toContain("C".repeat(15));
    });

    it("does not count memory items in a shared base or mixed patch against the lore budget", async () => {
        const a = entry("a", "fog", "A".repeat(60));
        const v1 = entry("b", "fog", "1".repeat(20));
        const v2 = entry("b", "fog", "2".repeat(20));
        const hugeMemory1 = memoryUpdate("M".repeat(500));
        const hugeMemory2 = memoryUpdate("N".repeat(500));

        const chat = chatSession();
        const first = await chat.send({ says: "fog", lore: [a, v1], memory: hugeMemory1, tokenBudget: 100 });
        expect(first.action).toBe("compose");
        // 60 + 20 + 20 = 100 fits despite 1,000 tokens of memory in base + mixed patch.
        const second = await chat.send({ says: "fog", lore: [a, v2], memory: hugeMemory2, tokenBudget: 100 });
        expect(second.action).toBe("append");
        expect(sent(second)).toContain("M".repeat(500));
        expect(sent(second)).toContain("N".repeat(500));
    });
});

/**
 * Structured Memory's own selection and plan over records, for a section the lorebook shares. Each
 * call selects as a send does and plans against the section it is given.
 */
function memorySession() {
    const person = (id: string, title: string, relationships: MemoryRelationship[] = []): MemoryPage =>
        page(id, {
            type: "character",
            title,
            sections: [section("currentState", `${title} waits on the pier`)],
            relationships,
        });
    const state = {
        pages: [
            person("ada", "Ada", [
                {
                    id: "rel-ben",
                    target: { kind: "page", pageId: "ben" },
                    standing: "Trusts him with the archive key",
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                },
            ]),
            person("ben", "Ben"),
        ],
        placement: undefined as PlacementSnapshot | undefined,
        now: 1_000,
    };
    const turns = [
        { id: "u1", role: "user", text: "The harbor bell rings." },
        { id: "a1", role: "char", text: "Ada bars the harbor gate." },
    ] as const;
    const tokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };
    const { host } = harness((text) => (turns.some((turn) => turn.text === text) ? [1, 0] : [0, 1]));
    const { settings } = createHypaV3Preset(
        "Shared section",
        {
            budgetMode: "tokens",
            memoryBudgetTokens: 20_000,
            lookaheadHeadroomTokens: 0,
            extraSummarizationTokens: 0,
            structured: {
                windowTurns: 1,
                laneSplit: "manual",
                flowEvents: 0,
                flowKeyLineEvents: 1,
                laneTargets: { flow: 0, pages: 8000, events: 0, evidence: 0, threads: 1000 },
            },
        },
        "shared-section-test",
    );
    return {
        /** The writer changes what Ada thinks of Ben. */
        changeStanding(standing: string) {
            const ada = state.pages[0];
            const changes: PageChanges = new Map();
            changeRelationship(
                changes,
                ada,
                { target: { kind: "page", pageId: "ben" }, standing, kind: "change" },
                { eventId: "writer", sources: [], at: 2, newId: () => "new" },
                state.pages,
                new Map(),
            );
            state.pages = [changes.get("ada")!.page, state.pages[1]];
        },
        async plan(committed: DynamicSection | undefined): Promise<DynamicOwnerUpdate> {
            const messages: Message[] = turns.map(({ id, role, text }) => ({ chatId: id, role, data: text }));
            const chats: OpenAIChat[] = messages.map(({ role, data }) => ({
                role: role === "user" ? "user" : "assistant",
                content: data,
            }));
            const records: MemoryRecords = {
                events: [],
                threads: [],
                pages: state.pages,
                trash: [],
                facts: [],
                stage: ["ada", "ben"],
            } as unknown as MemoryRecords;
            const selected = await selectMemory(
                {
                    host: { ...host, db: { ...host.db, maxResponse: 0 } },
                    settings,
                    tokenizer,
                    chats,
                    historyStart: 0,
                    entries: readEntries(chats, messages),
                    messages,
                    currentTokens: 0,
                    maxContextTokens: 100_000,
                    continueMessageId: undefined,
                    tooMuchToken: "TOO_MUCH",
                    useDynamicSlot: true,
                    placement: { previous: state.placement, now: state.now, policy: { rawBufferMaxTokens: 0 } },
                },
                records,
            );
            if (selected.type !== "selected") throw new Error(selected.error);
            // This memory has no long-term part, so the section's base carries the card's rule.
            expect(selected.dynamic!.stable).toBe("");
            const update = await planMemoryDynamicUpdate({
                committed,
                selection: selected.dynamic!,
                tokenizer,
                maximum: selected.budget.maximum,
            });
            if (update.type !== "update") throw new Error("The required items do not fit");
            state.placement = selected.placement;
            state.now += 1_000;
            return update;
        },
    };
}

describe("a section Structured Memory's plan and the lorebook's plan share", () => {
    it("joins a changed relationship record and a new lore entry in one patch, and compacts to the latest of both", async () => {
        const memory = memorySession();
        const chat = chatSession();
        const send = (says: string, extra: Partial<SendOptions> = {}) =>
            chat.send({ says, memory: memory.plan, rule: true, ...extra });

        const first = await send("xylo");
        expect(first.action).toBe("compose");
        expect(sent(first)).toContain("[Ada: relationship with Ben]\nBen: Trusts him with the archive key");
        expect(sent(first)).toContain("<Active Lorebook Entries>\n[Lore]\nX lore\n</Active Lorebook Entries>");

        // Both planners read the committed section that holds the other's items.
        memory.changeStanding("Suspects he sold the key");
        const second = await send("xylo yarrow");
        expect(second.action).toBe("append");
        expect(second.entries.slice(0, -1)).toEqual(first.entries);
        expect(second.section.patches).toHaveLength(1);
        expect(second.section.patches[0].changes.map(({ name }) => name)).toEqual([
            "Ada: relationship with Ben",
            "Lore (2)",
        ]);
        const patch = second.entries.at(-1)!.content;
        expect(patch).toContain("Updated: [Ada: relationship with Ben]\nBen: Suspects he sold the key");
        expect(patch).toContain("Updated: [Lore (2)]\nY lore");
        expect(patch).not.toContain("X lore");
        expect(patch).not.toContain("waits on the pier");

        // Neither keyword matches, then Y returns: both planners leave the section as sent.
        const third = await send("nothing");
        expect(third.action).toBe("reuse");
        expect(third.entries).toEqual(second.entries);
        const fourth = await send("yarrow");
        expect(fourth.action).toBe("reuse");
        expect(fourth.entries).toEqual(second.entries);
        expect(count(sent(fourth), "X lore")).toBe(1);
        expect(count(sent(fourth), "Y lore")).toBe(1);

        const compacted = await send("yarrow", { compact: true });
        expect(compacted).toMatchObject({ action: "rebuild", reason: "compact" });
        expect(compacted.section.patches).toEqual([]);
        expect(sent(compacted)).toContain("[Ada: relationship with Ben]\nBen: Suspects he sold the key");
        expect(sent(compacted)).not.toContain("Trusts him");
        expect(sent(compacted)).toContain("<Active Lorebook Entries>\n[Lore]\nY lore\n</Active Lorebook Entries>");
        expect(sent(compacted)).not.toContain("X lore");
    });

    it("rebuilds both owners' items from what is current when the lorebook alone requires it", async () => {
        const memory = memorySession();
        const chat = chatSession();
        const first = await chat.send({ says: "xylo yarrow", memory: memory.plan, rule: true });
        memory.changeStanding("Suspects he sold the key");
        await chat.send({ says: "xylo yarrow", memory: memory.plan, rule: true });

        const deleted = await chat.send({ says: "yarrow", lore: [FIXED, Y], memory: memory.plan, rule: true });
        expect(deleted).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(sent(deleted)).not.toContain("X lore");
        expect(sent(deleted)).toContain("Y lore");
        expect(sent(deleted)).toContain("Ben: Suspects he sold the key");
        expect(sent(deleted)).not.toContain("Trusts him");
        expect(deleted.entries).toHaveLength(first.entries.length);
    });
});
