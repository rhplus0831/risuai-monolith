// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import type { MemoryPage, MemoryRelationship, MemoryThread } from "../../../shared/structuredMemory.ts";
import { RULE_HEADER } from "../prompt/memory/structured/card.ts";
import { dynamicFrontHash } from "../prompt/dynamicPlacement.ts";
import { DYNAMIC_UPDATE_GUIDANCE, dynamicSectionEntries } from "../prompt/dynamicSection.ts";
import type { Entry } from "./assembleHarness.ts";
import { memoryRecords } from "./memoryFixtures.ts";
import { charPage, loreEntry, placementHarness, settledEvent } from "./placementHarness.ts";

// Consecutive sends through assembly with the `dynamic` card's section: what each prompt transmits, against
// the section it hands over to commit. One character is one token, with three more per message.

const memoryCard: PromptItem = { type: "memory" };
const loreCard: PromptItem = { type: "lorebook" };
const dynamic: PromptItem = { type: "dynamic" };
const wholeChat: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: "end" };
/** Long-term memory, the lorebook card, the section, the history. */
const SECTION_FIRST = [memoryCard, loreCard, dynamic, wholeChat];
/** The history, the section, then the last message. */
const HISTORY_FIRST: PromptItem[] = [
    memoryCard,
    loreCard,
    { type: "chat", rangeStart: 0, rangeEnd: -1 },
    dynamic,
    { type: "chat", rangeStart: -1, rangeEnd: "end" },
];

/** No limit compacts by itself; the assumed cache lifetime still does. */
const UNLIMITED: Partial<DynamicCompactionPolicy> = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
};

/** Neither long-term memory nor the lorebook card is built anew on a send this late. */
const FRONT_STAYS = { loreTtlMs: 1e12, memoryTtlMs: 1e12 };

const thread = (title: string, id = "pier"): MemoryThread => ({
    ...memoryRecords([id], "x").threads[0],
    title,
});
const cloud = loreEntry("Cloud", { key: "rain", id: "cloud" });
const hail = loreEntry("Hail", { key: "hail", id: "hail" });
const mist = loreEntry("Mist", { id: "mist" });
const FIRST: Entry[] = [
    { chatId: "u1", role: "user", data: "first" },
    { chatId: "a1", role: "char", data: "reply1" },
    { chatId: "u2", role: "user", data: "fog" },
];

type HarnessOptions = Parameters<typeof placementHarness>[0];

function chatOf(options: Partial<HarnessOptions> = {}) {
    const messages = options.messages ?? FIRST.map((entry) => ({ ...entry }));
    const h = placementHarness({
        template: SECTION_FIRST,
        lore: [mist, cloud, hail],
        pages: [charPage("ada", "Ada", "Lighthouse keeper", "always")],
        threads: [thread("Inspect the pier")],
        section: UNLIMITED,
        ...options,
        messages,
    });
    let turn = messages.length;
    return {
        ...h,
        /** Adds the last reply and a new user message, then sends. */
        async next(text: string, send: Parameters<typeof h.send>[1] = {}, reply = `reply${turn}`) {
            turn += 1;
            h.addMessages(
                { chatId: `a${turn}`, role: "char", data: reply },
                { chatId: `u${turn}`, role: "user", data: "" },
            );
            return h.send(text, send);
        },
    };
}
type Sent = Awaited<ReturnType<ReturnType<typeof chatOf>["send"]>>;

const bare = (chats: readonly OpenAIChat[]) => chats.map(({ role, content }) => ({ role, content }));

/** The prompt around the section, which must stand in it whole, exactly as the send would commit it. */
function around({ formated, section }: Sent) {
    const entries = dynamicSectionEntries(section!);
    expect(entries.length).toBeGreaterThan(0);
    const prompt = bare(formated);
    const at = prompt.findIndex(({ content }) => content === entries[0].content);
    expect(prompt.slice(at, at + entries.length)).toEqual(entries);
    return { front: prompt.slice(0, at), entries, after: prompt.slice(at + entries.length) };
}

/** `next` starts with everything `before` sent up to the end of its section, byte for byte. */
function expectContinued(before: Sent, next: Sent) {
    const { front, entries } = around(before);
    expect(bare(next.formated).slice(0, front.length + entries.length)).toEqual([...front, ...entries]);
}

/** What the send commits of the prompt in front of its section is what it sent there. */
function expectSentFront(sent: Sent) {
    const { front } = around(sent);
    expect(sent.section!.front!.sent).toBe(dynamicFrontHash(sent.formated.slice(0, front.length)));
}

const sectionText = (sent: Sent) =>
    around(sent)
        .entries.map(({ content }) => content)
        .join("\n");

describe("the dynamic section across sends", () => {
    it("adds one numbered update a turn in front of a history that slides", async () => {
        const long = (n: number) => `${n}`.padEnd(150, ".");
        const h = chatOf({
            maxContext: 2400,
            messages: Array.from({ length: 13 }, (_, i) => ({
                chatId: i % 2 ? `a${i}` : `u${i}`,
                role: i % 2 ? "char" : "user",
                data: long(i),
            })),
        });
        let before = await h.send("fog");
        expect(before.sectionReport).toMatchObject({ action: "compose", reason: "initial", patches: 0 });
        const turns = [
            { text: "rain", title: "Inspect the pier", says: "Updated: [Lore]\nCloud" },
            {
                text: "quiet",
                title: "Watch the pier",
                says: "Updated: [Thread: Inspect the pier]\nWatch the pier (open)",
            },
            { text: "hail rain", title: "Leave the pier", says: "Leave the pier (open)\n\nUpdated: [Lore (2)]\nHail" },
        ];
        for (const [index, { text, title, says }] of turns.entries()) {
            h.setThreads([thread(title)]);
            const next = await h.next(text, {}, long(index));
            expect(next.sectionReport).toMatchObject({ action: "append", patches: index + 1 });
            expect(next.sectionReport).not.toHaveProperty("reason");
            expectContinued(before, next);
            const { entries, after } = around(next);
            expect(entries.at(-1)!.content).toContain(`<Update ${index + 1}>\n`);
            expect(entries.at(-1)!.content).toContain(says);
            expect(entries.at(-1)!.content.includes(DYNAMIC_UPDATE_GUIDANCE)).toBe(index === 0);
            expect(after[0].content).toMatch(/^Current point: Turn \d+\.$/);
            // The history lost its oldest entries behind the section, and the whole prompt still fits.
            expect(after[1]).not.toEqual(around(before).after[1]);
            expect(next.report.history.kept).toBeLessThan(next.report.history.total);
            expect(next.report.input).toBeLessThanOrEqual(2400 - 10);
            before = next;
        }
        // Every update is still there with what it replaced: `Hail`, `Cloud` and three thread titles.
        expect(sectionText(before).match(/ the pier \(open\)/g)).toHaveLength(3);
    });

    it("sends the section as it was when nothing in it changed, however the selection was made", async () => {
        const h = chatOf();
        await h.send("fog");
        const before = await h.next("rain");
        const committed = h.committedSection();
        const same = await h.next("quiet");
        // `Cloud` turned off, and `Mist` with it: neither the card nor the section says so.
        expect(same.sectionReport).toMatchObject({ action: "reuse", patches: 1 });
        expectContinued(before, same);
        expect(same.section).toEqual(committed);
        const back = await h.next("hail rain");
        expect(back.sectionReport).toMatchObject({ action: "append", patches: 2 });
        expect(around(back).entries.at(-1)!.content).not.toContain("Cloud");
    });

    it("compacts once when long-term memory or the lorebook card in front of it changed", async () => {
        const h = chatOf();
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        const patched = await h.next("rain");
        expect(patched.sectionReport).toMatchObject({ action: "append", patches: 1 });

        h.setPages([charPage("ada", "Ada", "Harbor master", "always")]);
        const memory = await h.next("fog");
        expect(memory.memoryPlacement).toMatchObject({ action: "rebuilt" });
        expect(memory.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "prefixChanged",
            patches: 0,
            before: { patches: 1 },
        });
        expect(sectionText(memory)).toContain("[Thread: Watch the pier]\nWatch the pier (open)");
        expect(sectionText(memory)).not.toMatch(/Inspect|Cloud|Update/);

        const next = await h.next("hail");
        expect(next.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(around(next).entries.at(-1)!.content).toContain("<Update 1>\nUpdated: [Lore]\nHail\n</Update 1>");
        expectContinued(memory, next);

        h.setLore([loreEntry("Dense mist", { id: "mist" }), cloud, hail]);
        const lore = await h.next("quiet");
        expect(lore.loreCache?.reason).toBe("entryChanged");
        expect(lore.sectionReport).toMatchObject({ action: "rebuild", patches: 0, before: { patches: 1 } });
        expect(lore.sectionReport?.reason).toBe("prefixChanged");
        expect(sectionText(lore)).not.toContain("Hail");
    });

    it("keeps the section when long-term memory and the card were only evaluated again", async () => {
        const h = chatOf();
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        const patched = await h.next("fog");
        // The two parts in front are built anew, and both come out exactly as they were sent.
        const next = await h.next("fog", { loreTtlMs: 1, memoryForceRebuild: true });
        expect(next.loreCache?.reason).toBe("expired");
        expect(next.sectionReport).toMatchObject({ action: "reuse", patches: 1 });
        expectContinued(patched, next);
    });

    it("composes a new section behind history that grew, where the template puts the card there", async () => {
        const h = chatOf({
            template: HISTORY_FIRST,
        });
        await h.send("fog");
        const first = await h.next("rain");
        expect(around(first).front.at(-1)!.content).toBe("reply3");
        const second = await h.next("hail");
        expect(second.sectionReport).toMatchObject({ action: "rebuild", reason: "prefixChanged", patches: 0 });
        expect(around(second).front.at(-1)!.content).toBe("reply4");
        expect(around(second).after.map(({ content }) => content)).toEqual(["Current point: Turn 4.", "hail"]);
        expect(sectionText(second)).not.toContain("Cloud");
        // Another answer to the same message finds the same history in front of the card.
        const again = await h.send("hail");
        expect(again.sectionReport).toMatchObject({ action: "reuse" });
        expect(again.formated).toEqual(second.formated);
    });

    it("compacts rather than take history from in front of the section for one more update", async () => {
        const h = chatOf({
            template: HISTORY_FIRST,
            maxContext: 2400,
            messages: Array.from({ length: 17 }, (_, i) => ({
                chatId: i % 2 ? `a${i}` : `u${i}`,
                role: i % 2 ? "char" : "user",
                data: `${i}`.padEnd(150, "."),
            })),
        });
        await h.send("fog");
        const first = await h.next("rain");
        expect(first.report.history.kept).toBeLessThan(first.report.history.total);
        h.setThreads([thread("Watch the pier")]);
        const again = await h.send("rain");
        expect(again.sectionReport).toMatchObject({ action: "rebuild", reason: "context", patches: 0 });
        expect(around(again).front).toEqual(around(first).front);
    });

    it("says so too where the tools already took history from there on the last send", async () => {
        const h = chatOf({
            template: HISTORY_FIRST,
            messages: Array.from({ length: 17 }, (_, i) => ({
                chatId: i % 2 ? `a${i}` : `u${i}`,
                role: i % 2 ? "char" : "user",
                data: `${i}`.padEnd(150, "."),
            })),
        });
        const toolSchemaTokens = 6000;
        await h.send("fog", { toolSchemaTokens });
        const first = await h.next("rain", { toolSchemaTokens });
        h.setThreads([thread("Watch the pier")]);
        const again = await h.send("rain", { toolSchemaTokens });
        expect(around(again).front).toEqual(around(first).front);
        expect(again.sectionReport).toMatchObject({ action: "rebuild", reason: "context", patches: 0 });
        expectSentFront(again);
    });

    it("compares the front with what the last send kept of it, not with what was cut for the tools", async () => {
        const h = chatOf({
            template: HISTORY_FIRST,
            maxContext: 2000,
            messages: [...FIRST.slice(0, 2), { chatId: "u2", role: "user", data: "x".repeat(300) }],
        });
        await h.send("fog");
        const roomy = await h.next("rain", { skipCommit: true });
        const toolSchemaTokens = 2000 - 10 - roomy.report.input + 5;
        const cut = await h.send("rain", { toolSchemaTokens });
        expect(cut.report.history.kept).toBeLessThan(roomy.report.history.kept);
        h.setThreads([thread("Watch the pier")]);
        const back = await h.send("rain");
        expect(around(back).front).not.toEqual(around(cut).front);
        expect(back.sectionReport).toMatchObject({ action: "rebuild", reason: "prefixChanged" });
        const same = await h.send("rain");
        expect(same.sectionReport).toMatchObject({ action: "reuse" });
    });

    it("continues behind history the tools cut from in front of it on every send", async () => {
        const h = chatOf({
            template: [
                memoryCard,
                loreCard,
                { type: "chat", rangeStart: 0, rangeEnd: 2 },
                dynamic,
                { type: "chat", rangeStart: 2, rangeEnd: "end" },
            ],
            messages: Array.from({ length: 11 }, (_, i) => ({
                chatId: i % 2 ? `a${i}` : `u${i}`,
                role: i % 2 ? "char" : "user",
                data: `${i}`.padEnd(150, "."),
            })),
        });
        const whole = around(await h.send("fog", { skipCommit: true })).front;
        expect(whole.slice(2).map(({ content }) => content)).toContain("0".padEnd(150, "."));
        const toolSchemaTokens = 6490;
        let before = await h.send("fog", { toolSchemaTokens });
        for (const [index, text] of ["rain", "hail", "quiet"].entries()) {
            // The change is in history no send has room for either.
            if (index === 2) h.chat.message[0].data = "edited".padEnd(150, ".");
            const next = await h.next(text, { toolSchemaTokens }, "r".repeat(150));
            expect(around(next).front).toEqual(whole.slice(0, 2));
            expectSentFront(next);
            expect(next.sectionReport).toMatchObject(
                index < 2 ? { action: "append", patches: index + 1 } : { action: "reuse", patches: 2 },
            );
            expectContinued(before, next);
            before = next;
        }
    });

    it("leaves a template without the card alone", async () => {
        const template = [memoryCard, loreCard, wholeChat];
        const [plain, offered] = await Promise.all(
            [undefined, UNLIMITED].map((section) => {
                const h = chatOf({ template, section });
                h.host.db.promptSettings.ignoreDynamicSlotPreference = true;
                return h.send("rain");
            }),
        );
        expect(offered.formated).toEqual(plain.formated);
        expect(offered.report).toEqual(plain.report);
        expect(offered).toMatchObject({ section: undefined, sectionReport: undefined });
    });
});

describe("compacting the dynamic section", () => {
    it.each([
        { limit: { patchCount: 2 }, reason: "patchCount" },
        { limit: { itemChanges: 2 }, reason: "itemChanges" },
        { limit: { stalePercent: 5 }, reason: "stalePercent" },
        { limit: { patchTokens: 380 }, reason: "patchTokens" },
    ])("starts over at the user's limit ($reason), and counts anew", async ({ limit, reason }) => {
        const h = chatOf({ section: { ...UNLIMITED, ...limit } });
        await h.send("fog");
        const actions: unknown[] = [];
        for (const title of ["Watch the pier", "Leave the pier", "Burn the pier"]) {
            h.setThreads([thread(title)]);
            const sent = await h.next("quiet");
            actions.push([sent.sectionReport?.action, sent.sectionReport?.reason, sent.sectionReport?.patches]);
            expect(sectionText(sent)).toContain(`${title} (open)`);
            if (sent.sectionReport?.action === "rebuild") {
                expect(sectionText(sent).match(/ the pier \(open\)/g)).toHaveLength(1);
                expect(sent.sectionReport).toMatchObject({ itemChanges: 0, patchTokens: 0, staleTokens: 0 });
            }
        }
        const append = ["append", undefined, 1];
        const rebuild = ["rebuild", reason, 0];
        expect(actions).toEqual(reason === "stalePercent" ? [rebuild, rebuild, rebuild] : [append, rebuild, append]);
    });

    it("rebuilds once for several reasons together", async () => {
        const h = chatOf({ section: { ...UNLIMITED, patchCount: 2, itemChanges: 2 } });
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        await h.next("rain");
        h.setThreads([thread("Leave the pier")]);
        const sent = await h.next("quiet", { ...FRONT_STAYS, elapsed: 300_000 });
        expect(sent.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "expired",
            reached: ["expired", "patchCount", "itemChanges"],
            patches: 0,
        });
        h.setThreads([thread("Burn the pier")]);
        expect((await h.next("quiet")).sectionReport).toMatchObject({ action: "append", patches: 1 });
    });

    it("compacts when the assumed cache lifetime passed, unless the option or the lifetime is off", async () => {
        const run = async (section: Partial<DynamicCompactionPolicy>, elapsed: number, sectionTtlMs = 300_000) => {
            const h = chatOf({ section: { ...UNLIMITED, ...section } });
            await h.send("fog", { sectionTtlMs });
            await h.next("rain", { sectionTtlMs });
            return (await h.next("hail", { ...FRONT_STAYS, elapsed, sectionTtlMs })).sectionReport;
        };
        expect(await run({}, 299_999)).toMatchObject({ action: "append", patches: 2 });
        expect(await run({}, 300_000)).toMatchObject({ action: "rebuild", reason: "expired", reached: ["expired"] });
        expect(await run({ onCacheExpiry: false }, 86_400_000)).toMatchObject({ action: "append", patches: 2 });
        expect(await run({}, 86_400_000, 0)).toMatchObject({ action: "append", patches: 2 });
    });

    it("drops entries it only kept once the lifetime passed, though it never sent an update", async () => {
        const h = chatOf();
        await h.send("fog");
        h.loseSection();
        await h.next("rain");
        const kept = await h.next("quiet");
        expect(kept.sectionReport).toMatchObject({ action: "reuse", patches: 0 });
        expect(sectionText(kept)).toContain("Cloud");
        const expired = await h.next("quiet", { ...FRONT_STAYS, elapsed: 300_000 });
        expect(expired.sectionReport).toMatchObject({ action: "rebuild", reason: "expired" });
        expect(sectionText(expired)).not.toContain("Cloud");
        // Already compact: the next expiry has nothing to leave out.
        const again = await h.next("quiet", { ...FRONT_STAYS, elapsed: 300_000 });
        expect(again.sectionReport).toMatchObject({ action: "reuse" });
    });

    it("compacts on request through the same path", async () => {
        const h = chatOf();
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        await h.next("rain");
        const sent = await h.next("quiet", { compact: true });
        expect(sent.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "compact",
            patches: 0,
            before: { patches: 1, itemChanges: 1, staleTokens: "Inspect the pier (open)".length },
        });
        expect(sectionText(sent)).not.toMatch(/Cloud|Inspect/);
    });

    it("composes the newest text once the committed section is lost", async () => {
        const h = chatOf();
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        await h.next("rain");
        h.loseSection();
        const sent = await h.next("quiet");
        expect(sent.sectionReport).toMatchObject({ action: "compose", reason: "initial", patches: 0 });
        expect(sectionText(sent)).toContain("[Thread: Watch the pier]\nWatch the pier (open)");
        expect(sectionText(sent)).not.toMatch(/Cloud|Inspect/);
    });
});

describe("what the report says of the dynamic section", () => {
    const POLICY = { ...UNLIMITED, onCacheExpiry: true };

    it("splits a first snapshot and its updates by owner, with the policy and the time the send had", async () => {
        const h = chatOf();
        const first = await h.send("fog");
        expect(first.sectionReport).toMatchObject({
            action: "compose",
            reason: "initial",
            patches: 0,
            patchTokens: 0,
            loreTokens: 0,
            offLoreTokens: 0,
            changedMost: [],
            policy: POLICY,
            cacheTtlMs: 300_000,
            sentAt: 1_001_000,
        });
        h.setThreads([thread("Watch the pier")]);
        const sent = await h.next("rain");
        const update = around(sent).entries.at(-1)!.content;
        expect(sent.sectionReport).toMatchObject({
            action: "append",
            patches: 1,
            patchTokens: update.length,
            // The update holds the thread and the entry; only the entry's block is the lorebook's.
            loreTokens: "Updated: [Lore]\nCloud".length,
            itemChanges: 1,
            changedMost: [{ owner: "memory", item: expect.any(Number) }],
            sentAt: 1_002_000,
        });
        expect(sent.sectionReport!.loreTokens).toBe(sent.loreCache!.tail);
    });

    it("counts an entry kept while it is off as inactive, and brings it back without sending it again", async () => {
        const h = chatOf();
        await h.send("fog");
        const active = await h.next("rain");
        expect(active.sectionReport).toMatchObject({ patches: 1, offLoreTokens: 0 });
        h.setThreads([thread("Watch the pier")]);
        const off = await h.next("quiet");
        expect(off.sectionReport).toMatchObject({ action: "append", patches: 2, offLoreTokens: "Cloud".length });
        expect(off.sectionReport!.loreTokens).toBe(active.sectionReport!.loreTokens);
        h.setThreads([thread("Leave the pier")]);
        const back = await h.next("rain");
        expect(back.sectionReport).toMatchObject({
            action: "append",
            patches: 3,
            offLoreTokens: 0,
            loreTokens: active.sectionReport!.loreTokens,
            itemChanges: 2,
            changedMost: [{ owner: "memory", item: expect.any(Number) }],
        });
        expect(sectionText(back).match(/\nCloud/g)).toHaveLength(1);
    });

    it("names whose items changed most, both owners when they tie", async () => {
        const h = chatOf({ lore: [mist, loreEntry("{{getvar::season}} cloud", { key: "rain", id: "cloud" })] });
        await h.send("fog");
        expect((await h.next("rain")).sectionReport).toMatchObject({ itemChanges: 0, changedMost: [] });
        h.setThreads([thread("Watch the pier")]);
        h.chat.scriptstate = { ...h.chat.scriptstate, $season: "Winter" };
        const sent = await h.next("rain");
        expect(sent.sectionReport).toMatchObject({ action: "append", itemChanges: 1 });
        const [memory, lore] = sent.sectionReport!.changedMost!;
        expect([memory.owner, lore.owner]).toEqual(["memory", "lore"]);
        // The lorebook's only item is its first.
        expect(lore.item).toBe(1);
        h.setThreads([thread("Leave the pier")]);
        expect((await h.next("rain")).sectionReport).toMatchObject({ itemChanges: 2, changedMost: [memory] });
    });

    it("tells apart items of one owner by their place, whether one changed most or several did", async () => {
        const h = chatOf({ threads: [thread("Inspect the pier"), thread("Mend the nets", "nets")] });
        await h.send("fog");
        h.setThreads([thread("Watch the pier"), thread("Dry the nets", "nets")]);
        const tied = (await h.next("quiet")).sectionReport!;
        expect(tied).toMatchObject({ action: "append", itemChanges: 1 });
        expect(tied.changedMost!.map(({ owner }) => owner)).toEqual(["memory", "memory"]);
        const [pier, nets] = tied.changedMost!;
        expect(pier.item).not.toBe(nets.item);
        h.setThreads([thread("Leave the pier"), thread("Dry the nets", "nets")]);
        expect((await h.next("quiet")).sectionReport).toMatchObject({ itemChanges: 2, changedMost: [pier] });
        h.setThreads([thread("Leave the pier"), thread("Sell the nets", "nets")]);
        await h.next("quiet");
        h.setThreads([thread("Leave the pier"), thread("Burn the nets", "nets")]);
        expect((await h.next("quiet")).sectionReport).toMatchObject({ itemChanges: 3, changedMost: [nets] });
    });

    it("reports an automatic compaction with what it replaced and the limit it reached", async () => {
        const section = { ...UNLIMITED, patchCount: 2 };
        const h = chatOf({ section });
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        const appended = await h.next("rain");
        h.setThreads([thread("Leave the pier")]);
        const sent = await h.next("quiet");
        const before = appended.sectionReport!;
        expect(sent.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "patchCount",
            reached: ["patchCount"],
            patches: 0,
            patchTokens: 0,
            staleTokens: 0,
            changedMost: [],
            policy: { ...POLICY, patchCount: 2 },
            before: {
                patches: before.patches,
                baseTokens: before.baseTokens,
                patchTokens: before.patchTokens,
                staleTokens: before.staleTokens,
            },
        });
        // A later send judged by another policy leaves the earlier reports as they were.
        section.patchCount = 9;
        h.setThreads([thread("Burn the pier")]);
        const later = await h.next("quiet");
        expect(later.sectionReport!.policy).toMatchObject({ patchCount: 9 });
        expect(sent.sectionReport!.policy).toMatchObject({ patchCount: 2 });
    });
});

describe("text the dynamic section may no longer send", () => {
    it("leaves out a deleted lorebook entry and every version of it", async () => {
        const h = chatOf();
        await h.send("fog");
        await h.next("rain");
        h.setLore([mist, { ...cloud, content: "Storm" }, hail]);
        const edited = await h.next("rain");
        expect(sectionText(edited)).toMatch(/Cloud[^]*Storm/);
        h.setLore([mist, hail]);
        const deleted = await h.next("rain");
        expect(deleted.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(deleted.texts.join("\n")).not.toMatch(/Cloud|Storm/);
    });

    it("leaves out a memory page set to never", async () => {
        const ada = charPage("ada", "Ada", "Keeper", "always");
        const ben = charPage("ben", "Ben", "Pilot");
        const h = chatOf({ pages: [ada] });
        await h.send("fog");
        // The page waits in the section while the long-term part stays as it was sent.
        h.setStage(["ben"]);
        h.setPages([ada, ben]);
        expect(sectionText(await h.next("quiet"))).toContain("[Ben: identity]\nPilot");
        h.setPages([ada, { ...ben, contextMode: "never" }]);
        const hidden = await h.next("quiet");
        expect(hidden.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(hidden.texts.join("\n")).not.toMatch(/Pilot|Ben/);
    });

    describe("of a relationship once nothing may name whom it is with", () => {
        const [ada, ben] = [charPage("ada", "Ada", "x", "always"), charPage("ben", "Ben", "Pilot", "auto")];
        const { relationships: _, ...legacy } = ada;
        const inProse = (body: string): MemoryPage => ({
            ...legacy,
            sections: [{ ...ada.sections[0], heading: "relationships", body }],
        });
        const byName = (name: string, standing: string): MemoryRelationship => ({
            id: `with-${name}`,
            target: { kind: "name", name },
            standing,
            locked: false,
            updatedAt: 1,
            provenance: [],
            sources: [],
        });
        const threads = Array.from({ length: 6 }, (_, i) => thread(`Find lantern ${i}`, `t${i}`));
        /** Sends with Ben in sight, then with him out of it, `toolSchemaTokens` of the context taken. */
        const hide = async (
            page: MemoryPage,
            toolSchemaTokens: number,
            { trashed = false, section = UNLIMITED, reply = "reply1", ...send }: HideOptions = {},
        ) => {
            const messages: Entry[] = FIRST.map((entry) => ({ ...entry }));
            messages[1].data = reply;
            const h = chatOf({ maxContext: 4000, pages: [page, ben], threads, messages, section });
            const before = await h.send("rain");
            expect(before.texts.join("\n")).toContain("Ben: Trusts him");
            if (trashed) h.setPages([page], [{ ...ben, trashedAt: 1 }]);
            else h.setPages([page, { ...ben, contextMode: "never" }]);
            return h.sendRaw("rain", { toolSchemaTokens, ...send });
        };
        type HideOptions = {
            trashed?: boolean;
            reply?: string;
            section?: HarnessOptions["section"];
            editRequest?: (formated: OpenAIChat[]) => OpenAIChat[];
        };
        const textOf = (sent: Awaited<ReturnType<typeof hide>>) => {
            if (sent.type !== "prompt") throw new Error(JSON.stringify(sent));
            return sent.formated.map(({ content }) => content).join("\n");
        };

        it.each([
            { toolSchemaTokens: 3520, section: true },
            { toolSchemaTokens: 3530, section: false },
        ])("leaves it out beside $toolSchemaTokens tokens of tools", async ({ toolSchemaTokens, section }) => {
            const sent = await hide(inProse("Ben: Trusts him"), toolSchemaTokens);
            expect(textOf(sent)).not.toMatch(/Trusts|relationships/);
            if (sent.type !== "prompt") return;
            expect(sent.dynamicSection !== undefined).toBe(section);
            const { items, excluded } = sent.generationInfo.context!.memory!;
            expect(items!.map(({ id }) => id)).not.toContain("ada");
            expect(excluded).toContainEqual(expect.objectContaining({ id: "ada", reason: "never" }));
        });

        it("leaves it out where it was all that memory held", async () => {
            const page = inProse("Ben: Trusts him");
            const h = chatOf({ pages: [page, ben], threads: [] });
            expect(sectionText(await h.send("rain"))).toContain("Ben: Trusts him");
            h.setPages([page, { ...ben, contextMode: "never" }]);
            const sent = await h.send("rain");
            expect(sent.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
            expect(sent.section).toBeUndefined();
            for (const { texts } of [sent, await h.next("rain")]) {
                expect(texts.join("\n")).not.toMatch(/Ben|Trusts|Current point/);
            }
        });

        const note = (formated: OpenAIChat[]): OpenAIChat[] => [
            { role: "system", content: "n".repeat(40) },
            ...formated,
        ];
        it.each([
            { name: "prose, hidden", page: inProse("- Ben: Trusts him\n- Cole: Owes her") },
            { name: "prose, trashed", page: inProse("- Ben: Trusts him\n- Cole: Owes her"), trashed: true },
            {
                name: "a record, hidden",
                page: {
                    ...ada,
                    sections: [],
                    relationships: [byName("Ben", "Trusts him"), byName("Cole", "Owes her")],
                },
            },
            {
                name: "a record, trashed",
                page: {
                    ...ada,
                    sections: [],
                    relationships: [byName("Ben", "Trusts him"), byName("Cole", "Owes her")],
                },
                trashed: true,
            },
            {
                name: "prose, hidden, a hook's note added",
                page: inProse("- Ben: Trusts him\n- Cole: Owes her"),
                editRequest: note,
            },
        ])("sends the others alone, whether as a section or as the card's text ($name)", async ({ page, ...how }) => {
            const seen = new Set<string>();
            // One of several relationships is listed while a recent message names whom it is with.
            const reply = "Ben and Cole wait.";
            for (let toolSchemaTokens = 3300; toolSchemaTokens < 3720; toolSchemaTokens += 10) {
                const sent = await hide(page, toolSchemaTokens, { ...how, reply });
                if (sent.type !== "prompt") {
                    seen.add(sent.type);
                    continue;
                }
                expect(textOf(sent), `${toolSchemaTokens}`).not.toContain("Trusts");
                expect(textOf(sent)).toContain("Cole: Owes her");
                seen.add(sent.dynamicSection ? "section" : "card");
                const { memory, input } = sent.generationInfo.context!;
                expect(input + toolSchemaTokens).toBeLessThanOrEqual(4000 - 10);
                expect(memory!.items!.find(({ id }) => id === "ada")).toMatchObject({ verified: true });
                if (sent.dynamicSection) continue;
                // The records, tokens and exclusions of a send that had no section to give up.
                const card = await hide(page, toolSchemaTokens, { ...how, reply, section: undefined });
                if (card.type !== "prompt") throw new Error(JSON.stringify(card));
                expect(sent.formated).toEqual(card.formated);
                expect(sent.generationInfo.context).toEqual(card.generationInfo.context);
            }
            expect([...seen]).toEqual(["section", "card", "error"]);
        });
    });

    it("takes the lorebook out when the setting goes off, without sending an entry twice", async () => {
        const h = chatOf();
        await h.send("fog");
        await h.next("rain");
        h.host.db.promptSettings.loreCacheMode = undefined;
        const off = await h.next("rain");
        expect(off.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(off.texts.join("\n").match(/Cloud/g)).toHaveLength(1);
        expect(sectionText(off)).not.toContain("Cloud");
    });

    it("renders an entry it keeps again, so no old variable stays current", async () => {
        const h = chatOf({ lore: [loreEntry("{{getvar::season}} cloud", { key: "rain", id: "cloud" })] });
        await h.send("fog");
        const sent = await h.next("rain");
        expect(sectionText(sent)).toContain("Fall cloud");
        h.chat.scriptstate = { ...h.chat.scriptstate, $season: "Winter" };
        const kept = await h.next("quiet");
        expect(around(kept).entries.at(-1)!.content).toContain("Updated: [Lore]\nWinter cloud");
    });
});

describe("the dynamic section against the budgets", () => {
    /** Memory's part of a prompt: the long-term entry, the section's memory and the current point. */
    const spent = ({ report }: Sent) => ({ tokens: report.memory!.tokens, budget: report.memory!.budget! });
    const requiredTokens = (sent: Sent) => sent.report.input + 10;

    it("counts what the section keeps against the memory budget, and rebuilds at the budget", async () => {
        const h = chatOf({ maxContext: 1800 });
        await h.send("fog");
        const seen: unknown[] = [];
        for (let turn = 0; turn < 6; turn++) {
            h.setThreads([thread(`Watch pier number ${turn} until the ferry comes in`)]);
            const sent = await h.next("quiet");
            expect(spent(sent).tokens).toBeLessThanOrEqual(spent(sent).budget);
            seen.push(sent.sectionReport?.reason);
            if (sent.sectionReport?.reason === "budget") {
                expect(sent.sectionReport).toMatchObject({ action: "rebuild", patches: 0 });
                expect(sent.sectionReport.before!.patches).toBeGreaterThan(0);
                expect(sectionText(sent).match(/pier number/g)).toHaveLength(2);
            }
        }
        expect(seen).toContain("budget");
        expect(seen).toContain(undefined);
    });

    it("counts lorebook entries it keeps against the lore budget", async () => {
        const entry = (id: string) => loreEntry(id.repeat(300), { key: id, id });
        const h = chatOf({ lore: [mist, ...["ab", "cd", "ef"].map(entry)] });
        await h.send("fog");
        const [first, second] = [await h.next("ab"), await h.next("cd")];
        // 600 tokens each under a budget of 1000: the second one leaves no room for the first.
        expect(first.sectionReport).toMatchObject({ action: "append" });
        expect(second.sectionReport).toMatchObject({ action: "rebuild", reason: "budget", patches: 0 });
        expect(sectionText(second)).toContain("cdcd");
        expect(sectionText(second)).not.toContain("abab");
    });

    it("counts entries the lorebook card keeps against the same budget", async () => {
        const entry = (id: string) => loreEntry(id.repeat(200), { key: id, id });
        const run = async (first: string) => {
            const h = chatOf({ lore: ["ab", "cd", "ef"].map(entry) });
            const sent = await h.send(first);
            expect(sent.report.lore.cache!.card > 400).toBe(first === "ab");
            await h.next("cd");
            return h.next("ef");
        };
        // Two entries of 400 fit the 1000 tokens, and a third the card still sends does not.
        expect((await run("fog")).sectionReport).toMatchObject({ action: "append", patches: 2 });
        const over = await run("ab");
        expect(over.loreCache?.reason).toBeUndefined();
        expect(over.sectionReport).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sectionText(over)).not.toContain("cdcd");
    });

    it("trims history before it gives up its updates, and compacts when that is not enough", async () => {
        const setup = async (maxContext: number) => {
            const h = chatOf({ maxContext: 8000, windowTurns: 2 });
            await h.send("fog");
            for (const title of ["Watch the pier", "Leave the pier"]) {
                h.setThreads([thread(title)]);
                await h.next("quiet", {}, "r".repeat(200));
            }
            h.host.db.maxContext = maxContext;
            // The same memory budget whatever the context, so that only the context decides.
            h.host.db.hypaV3Presets[0].settings.memoryTokensRatio = 3200 / maxContext;
            return h;
        };
        const roomy = await (await setup(8000)).next("quiet");
        expect(roomy.sectionReport).toMatchObject({ action: "reuse", patches: 2 });

        const tight = await (await setup(requiredTokens(roomy) + 50 - 20)).next("quiet");
        expect(tight.sectionReport).toMatchObject({ action: "reuse", patches: 2 });
        expect(tight.report.history.kept).toBeLessThan(roomy.report.history.kept);
        expect(tight.report.input).toBeLessThan(roomy.report.input);

        // What no trim removes: everything but the history before the protected turns.
        const fixed = requiredTokens(roomy) + 50 - roomy.report.sections.find(({ kind }) => kind === "history")!.tokens;
        const compacted = await (await setup(fixed + 230)).next("quiet");
        expect(compacted.sectionReport).toMatchObject({ action: "rebuild", reason: "context", patches: 0 });
        expect(compacted.report.input).toBeLessThanOrEqual(fixed + 230 - 10);
        expect(sectionText(compacted)).not.toMatch(/Inspect|Watch/);

        const failed = await (await setup(300)).sendRaw("quiet");
        expect(failed).toMatchObject({ type: "error", error: expect.stringContaining("Required Tokens") });
    });

    it.each([{ memory: undefined }, { memory: false as const }, { memory: "hypaV3" as const }])(
        "stops no send that fits with the card's own text (memory: $memory)",
        async ({ memory }) => {
            const run = async (section: HarnessOptions["section"], maxContext: number) => {
                const h = chatOf({ memory, section, maxContext: 8000 });
                await h.send("fog");
                await h.next("rain");
                h.setThreads([thread("Watch the pier")]);
                await h.next("hail");
                h.host.db.maxContext = maxContext;
                h.host.db.hypaV3Presets[0].settings.memoryTokensRatio = Math.min(1, 1000 / maxContext);
                return h.sendRaw("hail");
            };
            const seen = new Set<string>();
            for (let maxContext = 120; maxContext < 1000; maxContext += 8) {
                const [card, sent] = [await run(undefined, maxContext), await run(UNLIMITED, maxContext)];
                expect(sent.type, `${maxContext}`).toBe(card.type);
                if (sent.type !== "prompt") {
                    expect(sent).toEqual(card);
                    seen.add(sent.type);
                    continue;
                }
                const report = sent.generationInfo.context!;
                expect(report.input).toBeLessThanOrEqual(maxContext - 10);
                seen.add(
                    report.dynamicSection ? `${report.dynamicSection.action} ${report.dynamicSection.reason}` : "card",
                );
            }
            // A memory budget too small for its required records comes first, then what the context decides.
            seen.delete("alert");
            expect([...seen]).toEqual(["error", "card", "rebuild context", "reuse undefined"]);
        },
    );

    it("compacts where it stands when only the offered tools leave no room for its updates", async () => {
        const h = chatOf({ maxContext: 4000, windowTurns: 2 });
        await h.send("fog");
        for (const title of ["Watch the pier", "Leave the pier"]) {
            h.setThreads([thread(title)]);
            await h.next("quiet");
        }
        const roomy = await h.next("quiet", { skipCommit: true });
        const history = roomy.report.sections.find(({ kind }) => kind === "history")!.tokens;
        const toolSchemaTokens = 4000 - 10 - (roomy.report.input - history) - 20;
        const sent = await h.send("quiet", { toolSchemaTokens });
        expect(sent.sectionReport).toMatchObject({ action: "rebuild", reason: "context", patches: 0 });
        expect(sent.report.input + toolSchemaTokens + 10).toBeLessThanOrEqual(4000);
        expect(around(sent).after[0].content).toMatch(/^Current point/);
        expect(sectionText(sent)).not.toMatch(/Inspect|Watch/);
        expect(sent.report.memory).toMatchObject({ dynamic: expect.any(Number) });
        expect(sent.report.memory!.items!.every(({ verified }) => verified)).toBe(true);

        const none = await h.sendRaw("quiet", { toolSchemaTokens: 4000 });
        expect(none).toMatchObject({ type: "error", error: expect.stringContaining("At token rechecking") });
    });

    it.each([
        { memory: undefined, first: true },
        { memory: undefined, first: false },
        // Room that only hooks take is known once they ran.
        { memory: undefined, first: true, note: "Note".padEnd(400, ".") },
        { memory: undefined, first: false, note: "Note".padEnd(400, ".") },
        { memory: false as const, first: true },
        { memory: false as const, first: false },
        { memory: "hypaV3" as const, first: true },
        { memory: "hypaV3" as const, first: false },
    ])(
        "stops no send for the tools that fits with the card's own text (memory: $memory, first: $first, note: $note)",
        async ({ memory, first, note }: { memory?: false | "hypaV3"; first: boolean; note?: string }) => {
            const editRequest = (formated: OpenAIChat[]): OpenAIChat[] =>
                note ? [{ role: "system", content: note }, ...formated] : formated;
            const run = async (section: HarnessOptions["section"], toolSchemaTokens: number) => {
                const h = chatOf({ memory, section, maxContext: 4000 });
                await h.send("fog", { editRequest });
                await h.next("rain", { editRequest });
                const text = first ? "rain" : "hail";
                if (first) h.loseSection();
                else h.setThreads([thread("Watch the pier")]);
                return { h, text, sent: await h.sendRaw(text, { toolSchemaTokens, editRequest }) };
            };
            const smallest = (await run(undefined, 0)).sent;
            if (smallest.type !== "prompt") throw new Error(JSON.stringify(smallest));
            const seen = new Set<string>();
            // From where everything fits to where the card's own text no longer does.
            const roomy = 4000 - 10 - smallest.generationInfo.inputTokens!;
            for (let toolSchemaTokens = roomy - 700; toolSchemaTokens < roomy + 80; toolSchemaTokens += 7) {
                const [card, { h, text, sent }] = [
                    (await run(undefined, toolSchemaTokens)).sent,
                    await run(UNLIMITED, toolSchemaTokens),
                ];
                expect(sent.type, `${toolSchemaTokens}`).toBe(card.type);
                if (sent.type !== "prompt" || card.type !== "prompt") {
                    expect(sent).toEqual(card);
                    seen.add(sent.type);
                    continue;
                }
                const report = sent.generationInfo.context!;
                expect(report.input + toolSchemaTokens).toBeLessThanOrEqual(4000 - 10);
                if (sent.dynamicSection) {
                    seen.add(`${report.dynamicSection!.action} ${report.dynamicSection!.reason}`);
                    continue;
                }
                // The very prompt the card sends without the section, its protected history and records included.
                if (!seen.has("card")) {
                    seen.add("card");
                    expect(sent.formated).toEqual(card.formated);
                    // HypaV3 counts for its next summary with what it was shown.
                    const summarizeIn = memory === "hypaV3" ? { summarizeIn: expect.any(Number) } : {};
                    const { context } = card.generationInfo;
                    expect(report).toEqual({
                        ...context,
                        ...(context!.memory ? { memory: { ...context!.memory, ...summarizeIn } } : {}),
                    });
                    expect(sent.memoryBlock).toEqual(card.memoryBlock);
                    // A section this send did not carry is not continued.
                    const committed = await h.send(text, { toolSchemaTokens, editRequest });
                    expect(committed.section).toBeUndefined();
                    expect((await h.next("quiet rain")).sectionReport).toMatchObject({
                        action: "compose",
                        reason: "initial",
                    });
                }
            }
            expect([...seen]).toEqual(
                first ? ["compose initial", "card", "error"] : ["append undefined", "rebuild context", "card", "error"],
            );
        },
    );

    it("sends a first section's records as the card has them where only the tools leave no room for names", async () => {
        const at = (section: HarnessOptions["section"], toolSchemaTokens: number) =>
            chatOf({ maxContext: 4000, section }).sendRaw("rain", { toolSchemaTokens });
        const [card, sent] = [await at(undefined, 3705), await at(UNLIMITED, 3705)];
        expect(sent).toMatchObject({ type: "prompt" });
        expect(sent).not.toHaveProperty("dynamicSection");
        expect(sent.type === "prompt" && sent.formated).toEqual(card.type === "prompt" && card.formated);
        expect(await at(UNLIMITED, 3730)).toEqual(await at(undefined, 3730));
        expect(await at(UNLIMITED, 3730)).toMatchObject({ type: "error" });
    });

    it("shows hooks the text it has room for beside the tools", async () => {
        const run = async (section: HarnessOptions["section"], toolSchemaTokens: number, to: string) => {
            const h = chatOf({ maxContext: 4000, section });
            const editRequest = (formated: OpenAIChat[]) =>
                formated.map((chat) => ({ ...chat, content: chat.content.replace("Inspect the", to) }));
            return h.sendRaw("rain", { toolSchemaTokens, editRequest });
        };
        // The hook writes into the section, or into the card's text where only that fits.
        const [card, sent] = [await run(undefined, 3705, "Look at the"), await run(UNLIMITED, 3705, "Look at the")];
        expect(sent.type === "prompt" && bare(sent.formated)).toEqual(card.type === "prompt" && bare(card.formated));
        expect(sent.type === "prompt" && sent.formated.map(({ content }) => content).join()).toContain("Look at the");
        // What it wrote into a section that had room is not thrown away, though it leaves none.
        expect(await run(UNLIMITED, 3700, "Inspect all of the")).toMatchObject({
            type: "error",
            error: expect.stringContaining("At token rechecking"),
        });
    });

    it.each([{ memory: false as const }, { memory: "hypaV3" as const }])(
        "fits the history to a section with lore alone (memory: $memory)",
        async ({ memory }) => {
            const h = chatOf({
                memory,
                maxContext: 900,
                messages: Array.from({ length: 11 }, (_, i) => ({
                    chatId: i % 2 ? `a${i}` : `u${i}`,
                    role: i % 2 ? "char" : "user",
                    data: `${i}`.padEnd(100, "."),
                })),
            });
            await h.send("fog");
            let before = await h.next("rain", {}, "r".repeat(100));
            for (const [index, text] of ["hail", "quiet"].entries()) {
                const sent = await h.next(text, {}, `${index}`.padEnd(100, "."));
                expect(sent.sectionReport).toMatchObject(
                    index === 0 ? { action: "append", patches: 1 } : { action: "reuse", patches: 1 },
                );
                expectContinued(before, sent);
                expect(sent.report.input).toBeLessThanOrEqual(900 - 10);
                expect(sent.report.history.kept).toBeLessThan(sent.report.history.total);
                expect(sent.report.adjustment).toBe(0);
                if (memory === false) {
                    // The meter's room is what the prompt leaves of the context, the section counted whole.
                    expect(sent.report.trim?.headroom).toBe(900 - 10 - 50 - sent.report.input);
                }
                before = sent;
            }
            expect(before.report.lore.cache?.tail).toBeGreaterThan(DYNAMIC_UPDATE_GUIDANCE.length);
        },
    );

    it("measures the room left with the section it sends, not with the one it expected", async () => {
        const h = chatOf({ template: HISTORY_FIRST, memory: false });
        await h.send("fog");
        await h.next("rain");
        // The history in front of the card is taken to have grown until it turns out to be the same.
        const sent = await h.send("hail");
        expect(sent.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(sent.report.trim?.headroom).toBe(8000 - 10 - 50 - sent.report.input);
    });
});

describe("what a send hands over to commit", () => {
    const ready = async () => {
        const h = chatOf();
        await h.send("fog");
        h.setThreads([thread("Watch the pier")]);
        return h;
    };

    it("starts from the same section again after a send that committed nothing", async () => {
        const h = await ready();
        const lost = await h.next("rain", { skipCommit: true });
        expect(lost.sectionReport).toMatchObject({ action: "append", patches: 1 });
        const again = await h.send("rain", { skipCommit: true });
        const sent = await h.send("rain");
        expect(bare(again.formated)).toEqual(bare(lost.formated));
        expect(bare(sent.formated)).toEqual(bare(lost.formated));
        expect(sent.section!.patches).toHaveLength(1);
        // An answer to other words than the failed send's holds nothing of it.
        const h2 = await ready();
        await h2.next("rain", { skipCommit: true });
        expect(sectionText(await h2.send("hail"))).not.toContain("Cloud");
    });

    it("commits what a hook copied word for word, and reports it as sent", async () => {
        const h = await ready();
        const plain = await h.next("rain", { skipCommit: true });
        const sent = await h.send("rain", { editRequest: (formated) => structuredClone(formated) });
        expect(sent.section).toBeDefined();
        expect(bare(sent.formated)).toEqual(bare(plain.formated));
        // Each send reports its own time; the clock moved between the two.
        const sentAt = sent.report.dynamicSection?.sentAt;
        expect(sentAt).toBeGreaterThan(plain.report.dynamicSection!.sentAt!);
        expect(sent.report).toEqual({
            ...plain.report,
            attributionExact: false,
            dynamicSection: { ...plain.report.dynamicSection, sentAt },
        });
    });

    /** Counts its runs: a hook may have effects, so a send runs it once however often it plans. */
    const hookOf = (from: RegExp, to: string) => {
        const hook = (formated: OpenAIChat[]) => {
            hook.runs += 1;
            hook.shown = bare(formated);
            return formated.map((chat) => ({ ...chat, content: chat.content.replace(from, to) }));
        };
        hook.runs = 0;
        hook.shown = [] as ReturnType<typeof bare>;
        return hook;
    };
    it.each([{ memory: undefined }, { memory: false as const }, { memory: "hypaV3" as const }])(
        "compares and commits the front a hook made of it (memory: $memory)",
        async ({ memory }) => {
            const h = chatOf({ memory });
            await h.send("fog");
            h.loseSection();
            await h.next("rain");
            const patched = await h.next("hail");
            expect(patched.sectionReport).toMatchObject({ action: "append", patches: 1 });
            expectSentFront(patched);

            // The lorebook card assembly placed is the same, and what the hook sends of it is not.
            const editRequest = hookOf(/^Mist$/, "Dense mist");
            const hooked = await h.next("hail", { editRequest });
            expect(editRequest.runs).toBe(1);
            expect(around(hooked).front.map(({ content }) => content)).toContain("Dense mist");
            expect(hooked.sectionReport).toMatchObject({
                action: "rebuild",
                reason: "prefixChanged",
                patches: 0,
                before: { patches: 1 },
            });
            expect(sectionText(hooked)).not.toMatch(/<Update|Cloud/);
            expect(hooked.section!.front!.assembled).toBe(patched.section!.front!.assembled);
            expectSentFront(hooked);
            // Every token is some part's but the ones the hook added.
            expect(hooked.report.adjustment).toBe("Dense ".length);

            // The same hook makes the same front, which is no change.
            const next = await h.next("rain hail", { editRequest });
            expect(next.sectionReport).toMatchObject({ action: "append", patches: 1 });
            expectContinued(hooked, next);
            expectSentFront(next);
            // Assembly saw that coming, so the hook was shown the section that was sent.
            expect(editRequest.shown).toEqual(expect.arrayContaining(around(next).entries));
            const same = await h.next("rain hail", { editRequest });
            expect(same.sectionReport).toMatchObject({ action: "reuse", patches: 1 });

            const plain = await h.next("rain hail");
            expect(plain.sectionReport).toMatchObject({ action: "rebuild", reason: "prefixChanged", patches: 0 });
            expectSentFront(plain);
        },
    );

    it("continues a section whose changed front a hook changes back", async () => {
        const rules = { type: "plain", type2: "main", role: "system", text: "Day 1" } satisfies PromptItem;
        const h = chatOf({
            memory: false,
            maxContext: 900,
            template: [rules, loreCard, dynamic, wholeChat],
            // A snapshot's card would be built anew behind the change, before any hook.
            loreCacheMode: "split",
        });
        const editRequest = hookOf(/^Day \d$/, "Day");
        await h.send("fog", { editRequest });
        await h.next("rain", { editRequest });
        const patched = await h.next("hail", { editRequest });
        expect(patched.sectionReport).toMatchObject({ action: "append", patches: 2 });
        rules.text = "Day 2";
        const same = await h.next("quiet", { editRequest });
        // The hook was shown a compacted section behind the change, and the one that was sent stands behind none.
        expect(editRequest.shown[0].content).toBe("Day 2");
        expect(same.formated[0].content).toBe("Day");
        expect(same.sectionReport).toMatchObject({ action: "reuse", patches: 2 });
        expectContinued(patched, same);
        expectSentFront(same);
        // The room is measured with the section that was sent.
        const shortened = "Day 2".length - "Day".length;
        expect(same.report.trim?.headroom).toBe(900 - 10 - 50 - same.report.input - shortened);
        expect(editRequest.runs).toBe(4);
    });

    it.each([{ to: "It is dusk." }, { to: "" }])(
        "leaves the current point as a hook made it when it exchanges the section ($to)",
        async ({ to }) => {
            const h = chatOf({ maxContext: 4000 });
            const rewrite = (formated: OpenAIChat[], front = "Mist") =>
                formated
                    .map((chat) => ({
                        ...chat,
                        content: chat.content.replace(/^Current point: .*/, to).replace(/^Mist$/, front),
                    }))
                    .filter(({ content }) => content !== "");
            const editRequest = (formated: OpenAIChat[]) => rewrite(formated);
            await h.send("fog", { editRequest });
            const patched = await h.next("rain", { editRequest });
            expect(patched.sectionReport).toMatchObject({ action: "append", patches: 1 });
            const changed = await h.next("hail", { editRequest: (formated) => rewrite(formated, "Dense mist") });
            expect(changed.sectionReport).toMatchObject({ action: "rebuild", reason: "prefixChanged" });
            expect(changed.texts.join("\n")).not.toContain("Current point");
            expect(changed.texts.filter((text) => text === to)).toHaveLength(to ? 1 : 0);
            expectSentFront(changed);

            // The card's own text says the point again, so it does not take the place of a section the hook was
            // shown, though what the hook added leaves that no room.
            h.setThreads(["pier", "dock", "mast"].map((id) => thread(`Inspect the ${id}`, id)));
            const seen = new Set<string>();
            for (let toolSchemaTokens = 2800; toolSchemaTokens < 3600; toolSchemaTokens += 20) {
                let shown = false;
                const sent = await h.sendRaw("hail", {
                    toolSchemaTokens,
                    editRequest: (formated) => {
                        shown = formated.some(({ content }) => content.startsWith("Current point"));
                        return [...rewrite(formated), { role: "system", content: "n".repeat(400) }];
                    },
                });
                if (!shown) continue;
                seen.add(sent.type);
                if (sent.type !== "prompt") continue;
                expect(sent.formated.some(({ content }) => content.includes("Current point"))).toBe(false);
            }
            expect([...seen]).toEqual(["prompt", "error"]);
        },
    );

    it("tells fronts apart by role, name, text and media", () => {
        const image = { type: "image" as const, base64: "abcd", width: 1, height: 2 };
        const chat: OpenAIChat = { role: "user", content: "Look", name: "Ada", multimodals: [image] };
        const fronts: OpenAIChat[][] = [
            [chat],
            [],
            [chat, chat],
            [{ ...chat, role: "assistant" }],
            [{ ...chat, name: undefined }],
            [{ ...chat, content: "Look " }],
            [{ ...chat, multimodals: undefined }],
            [{ ...chat, multimodals: [{ ...image, base64: "abcde" }] }],
            [{ ...chat, multimodals: [{ ...image, width: 3 }] }],
            // What a hook may hand back.
            [{ ...chat, multimodals: [{ ...image, base64: undefined as unknown as string }] }],
        ];
        expect(new Set(fronts.map(dynamicFrontHash)).size).toBe(fronts.length);
        const sameFront = [{ ...structuredClone(chat), memo: "u1", removable: true, cachePoint: true }];
        expect(dynamicFrontHash(sameFront)).toBe(dynamicFrontHash([chat]));
    });

    it.each([
        {
            change: "rewrote",
            editRequest: (formated: OpenAIChat[]) =>
                formated.map((chat) => ({ ...chat, content: chat.content.replace("Cloud", "Fog bank") })),
        },
        {
            change: "removed",
            editRequest: (formated: OpenAIChat[]) => formated.filter(({ content }) => !content.includes("<Update 1>")),
        },
        {
            change: "split",
            editRequest: (formated: OpenAIChat[]) => {
                const at = formated.findIndex(({ content }) => content.includes("<Update 1>"));
                return formated.toSpliced(at, 0, { role: "system", content: "Note" });
            },
        },
    ])("commits no section a hook $change", async ({ editRequest }) => {
        const h = await ready();
        const sent = await h.next("rain", { editRequest });
        expect(sent.section).toBeUndefined();
        expect(sent.sectionReport).toBeUndefined();
        expect((await h.next("rain")).sectionReport).toMatchObject({ action: "compose", reason: "initial" });
    });

    it("says of each record and token which part of the prompt holds it", async () => {
        const h = await ready();
        const sent = await h.next("rain");
        const { front, entries, after } = around(sent);
        const update = entries.at(-1)!.content;
        expect(update).toContain("Watch the pier (open)\n\nUpdated: [Lore]\nCloud");
        const { report, formated, memoryBlock } = sent;
        expect(report.memory!.items!.map(({ id, verified }) => [id, verified])).toEqual([
            ["ada", true],
            ["pier", true],
        ]);
        const tokens = (chats: { content: string }[]) =>
            chats.reduce((sum, { content }) => sum + content.length + 3, 0);
        const lore = "Updated: [Lore]\nCloud".length;
        expect(report.lore.cache).toMatchObject({ card: "Mist".length + 3, tail: lore });
        expect(report.sections).toEqual(
            expect.arrayContaining([
                { kind: "lorebook", tokens: "Mist".length + 3 + lore },
                { kind: "memory", tokens: tokens([front[0], ...entries, after[0]]) - lore },
            ]),
        );
        expect(report.memory).toMatchObject({ dynamic: tokens([...entries, after[0]]) - lore, coverage: "covered" });
        expect(report.adjustment).toBe(0);
        expect(memoryBlock!.map((index) => formated[index].content)).toEqual([
            front[0].content,
            ...entries.map(({ content }) => content),
            after[0].content,
        ]);
    });

    it("says whether ongoing details stand in the section", async () => {
        const page = charPage("ada", "Ada", "Keeper", "always");
        const carrying = (...items: string[]): MemoryPage => ({
            ...page,
            entries: items.map((label) => ({
                id: label,
                slot: "inventory",
                label,
                text: `${label} of brass`,
                pinned: true,
                updatedAt: 1,
                provenance: [],
                sources: [],
                locked: false,
            })),
        });
        const h = chatOf({ pages: [carrying("Lantern")] });
        const sends = [await h.send("fog")];
        h.setPages([carrying("Lantern", "Compass")]);
        sends.push(await h.next("quiet"));
        expect(sends.map(({ sectionReport }) => sectionReport?.action)).toEqual(["compose", "append"]);
        for (const [index, sent] of sends.entries()) {
            expect(sectionText(sent)).toContain(`${["Lantern", "Compass"][index]} of brass`);
            expect(sent.memoryPlacement).toMatchObject({ midTermIncluded: true });
        }
        expect((await (await ready()).next("rain")).memoryPlacement).toMatchObject({ midTermIncluded: false });
    });

    it("names the current turn while the section says anything of memory, selected or not", async () => {
        const ben = charPage("ben", "Ben", "");
        const pages = [{ ...ben, sections: [{ ...ben.sections[0], heading: "currentState", body: "Asleep" }] }];
        const h = chatOf({ pages, threads: [], stage: ["ben"] });
        await h.send("fog");
        h.setStage([]);
        const kept = await h.next("quiet");
        expect(kept.report.memory?.items ?? []).toEqual([]);
        expect(sectionText(kept)).toContain("[Ben: currentState]\nAsleep");
        expect(around(kept).after[0].content).toBe("Current point: Turn 3.");
        const none = chatOf({ pages: [], threads: [] });
        expect((await none.send("fog")).texts.join("\n")).not.toContain("Current point");
    });

    it("reports a record it may say nothing of as left out", async () => {
        const [ada, ben] = [charPage("ada", "Ada", "x", "always"), charPage("ben", "Ben", "Pilot", "never")];
        const line = { ...ada.sections[0], heading: "relationships", body: "Ben: Trusts him" };
        const { relationships: _, ...legacy } = ada;
        const sent = await chatOf({ pages: [{ ...legacy, sections: [line] }, ben] }).send("fog");
        expect(sent.texts.join("\n")).not.toMatch(/Ben|Trusts/);
        const { items, excluded } = sent.report.memory!;
        expect(items!.map(({ id }) => id)).toEqual(["pier"]);
        expect(excluded).toContainEqual(expect.objectContaining({ id: "ada", reason: "never" }));
    });

    it("sends the card's own text where required records fit the memory budget only without their names", async () => {
        const present = (id: string) => {
            const page = charPage(id, id, "x", "always");
            // The card names the page once, the section with each of its texts.
            const sections = ["currentState", "condition"].map((heading) => ({
                ...page.sections[0],
                heading,
                body: "-",
            }));
            return { ...page, sections };
        };
        const [ada, ...others] = ["ada", "ben", "cal", "dee", "eve"].map(present);
        const { relationships: _, ...legacy } = ada;
        const line = { ...ada.sections[0], heading: "relationships", body: "Fay: Trusts her" };
        const fay = charPage("fay", "Fay", "Pilot", "never");
        const pages = [{ ...legacy, sections: [...ada.sections, line] }, ...others, fay];
        let cards = 0;
        for (let maxContext = 600; maxContext < 840; maxContext += 10) {
            const [card, offered] = await Promise.all(
                [undefined, UNLIMITED].map((section) =>
                    chatOf({ maxContext, pages, threads: [], section, lore: [cloud] }).sendRaw("quiet"),
                ),
            );
            expect(offered.type).toBe(card.type);
            if (card.type !== "prompt" || offered.type !== "prompt" || offered.dynamicSection) continue;
            cards += 1;
            expect(offered.formated).toEqual(card.formated);
            expect(offered.formated.map(({ content }) => content).join("\n")).not.toMatch(/Fay|Trusts/);
            expect(offered.generationInfo.context).toEqual(card.generationInfo.context);
        }
        expect(cards).toBeGreaterThan(0);
    });

    it("reports a record the section had no room for as left out for the budget", async () => {
        const threads = Array.from({ length: 4 }, (_, i) => thread(`Find lantern ${i} by the wall`, `t${i}`));
        // The card names no thread twice, so it holds one more than the section's named blocks do.
        const sizes = Array.from({ length: 40 }, (_, i) => 900 + i * 10);
        let left = 0;
        for (const maxContext of sizes) {
            const [card, section] = await Promise.all(
                [undefined, UNLIMITED].map((policy) => chatOf({ maxContext, threads, section: policy }).send("fog")),
            );
            const ids = (sent: Sent) => sent.report.memory!.items!.map(({ id }) => id);
            const dropped = ids(card).filter((id) => !ids(section).includes(id));
            expect(section.report.memory!.items!.every(({ verified }) => verified)).toBe(true);
            for (const id of dropped) {
                left += 1;
                expect(section.report.memory!.excluded).toContainEqual(
                    expect.objectContaining({ id, reason: "budget" }),
                );
                expect(section.texts.join("\n")).not.toContain(`lantern ${id.slice(1)}`);
            }
        }
        expect(left).toBeGreaterThan(0);
    });
});

describe("changes after the first dynamic lore snapshot", () => {
    const target = loreEntry("Background".repeat(60), { id: "a", comment: "target" });
    const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

    it("gives the memory precedence rule when the first memory follows lore alone", async () => {
        const h = placementHarness({ template: SECTION_FIRST, lore: [target], section: {}, loreCacheMode: "split" });
        const a = await h.send("fog");
        expect(a.section).toBeDefined();
        expect(a.texts.join(" ")).not.toContain(RULE_HEADER);
        const loreBase = a.texts[0];

        h.setThreads([thread("Investigate warehouse")]);
        const sent = await h.send("fog");
        const full = sent.texts.join(" ");
        expect(full).toContain("Investigate warehouse");
        expect(full).toContain(RULE_HEADER);
        expect(occurrences(full, RULE_HEADER)).toBe(1);
        expect(full.indexOf(RULE_HEADER)).toBeLessThan(full.indexOf("Investigate warehouse"));
        expect(full).toContain(DYNAMIC_UPDATE_GUIDANCE);
        // Preserves the previous lore-only prefix without rebuilding it.
        expect(sent.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(sent.texts[0]).toBe(loreBase);

        // Reuse and subsequent memory updates keep the rule once without duplicating it.
        const reused = await h.send("fog");
        expect(reused.sectionReport).toMatchObject({ action: "reuse", patches: 1 });
        expect(occurrences(reused.texts.join(" "), RULE_HEADER)).toBe(1);

        h.setThreads([thread("Investigate warehouse", "t1"), thread("Inspect pier", "t2")]);
        const second = await h.send("fog");
        expect(second.sectionReport).toMatchObject({ action: "append", patches: 2 });
        expect(occurrences(second.texts.join(" "), RULE_HEADER)).toBe(1);

        // After compaction, the rebuilt base still carries the rule once and follow-up patches do not duplicate it.
        const compacted = await h.send("fog", { compact: true });
        expect(compacted.sectionReport).toMatchObject({ action: "rebuild", reason: "compact", patches: 0 });
        expect(occurrences(compacted.texts.join(" "), RULE_HEADER)).toBe(1);
        expect(compacted.texts.join(" ").indexOf(RULE_HEADER)).toBeLessThan(
            compacted.texts.join(" ").indexOf("Investigate warehouse"),
        );

        h.setThreads([
            thread("Investigate warehouse", "t1"),
            thread("Inspect pier", "t2"),
            thread("Check lighthouse", "t3"),
        ]);
        const afterCompact = await h.send("fog");
        expect(afterCompact.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(occurrences(afterCompact.texts.join(" "), RULE_HEADER)).toBe(1);
    });

    it("adds the rule once on a later patch after lore-only patches, and skips it when long-term memory already carries it", async () => {
        const extra = loreEntry("Harbor fog".repeat(10), { id: "b", key: "rain", comment: "extra" });
        const h = placementHarness({
            template: SECTION_FIRST,
            lore: [target, extra],
            section: {},
            loreCacheMode: "split",
        });
        const first = await h.send("fog");
        expect(first.texts.join(" ")).not.toContain(RULE_HEADER);

        const lorePatch = await h.send("fog rain");
        expect(lorePatch.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(lorePatch.texts.join(" ")).not.toContain(RULE_HEADER);
        expect(occurrences(lorePatch.texts.join(" "), DYNAMIC_UPDATE_GUIDANCE)).toBe(1);

        h.setThreads([thread("Investigate warehouse")]);
        const memoryPatch = await h.send("fog rain");
        expect(memoryPatch.sectionReport).toMatchObject({ action: "append", patches: 2 });
        expect(memoryPatch.texts.slice(0, 2)).toEqual(lorePatch.texts.slice(0, 2));
        const joined = memoryPatch.texts.join(" ");
        expect(occurrences(joined, RULE_HEADER)).toBe(1);
        expect(occurrences(joined, DYNAMIC_UPDATE_GUIDANCE)).toBe(1);
        expect(joined.indexOf(RULE_HEADER)).toBeLessThan(joined.indexOf("Investigate warehouse"));

        // When long-term memory already carries RULE_HEADER, adding the first dynamic memory item does not repeat it.
        const keeper = charPage("ada", "Ada", "Keeps the harbor archive", "always");
        const withLongTerm = placementHarness({
            template: SECTION_FIRST,
            lore: [target],
            pages: [keeper],
            section: {},
            loreCacheMode: "split",
        });
        const ltFirst = await withLongTerm.send("fog");
        expect(occurrences(ltFirst.texts.join(" "), RULE_HEADER)).toBe(1);
        withLongTerm.setThreads([thread("Investigate warehouse")]);
        const ltNext = await withLongTerm.send("fog");
        expect(ltNext.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(occurrences(ltNext.texts.join(" "), RULE_HEADER)).toBe(1);
    });

    it("counts the added rule header tokens in a mixed patch toward memory rather than lore", async () => {
        const extra = loreEntry("Rain notes", { id: "b", key: "rain", comment: "extra" });
        const h = placementHarness({
            template: SECTION_FIRST,
            lore: [target, extra],
            section: {},
            loreCacheMode: "split",
        });
        await h.send("fog");
        h.setThreads([thread("Investigate warehouse")]);
        const sent = await h.send("fog rain");
        expect(sent.sectionReport).toMatchObject({ action: "append", patches: 1 });
        const patch = sent.texts.find((text) => text.includes("<Update 1>"))!;
        expect(patch).toContain(RULE_HEADER);
        const loreBlock = "Updated: [Lore (2)]\nRain notes";
        expect(sent.report.lore.cache?.tail).toBe(sent.texts[0].length + 3 + loreBlock.length);
        // The memory report's dynamic total includes the full patch minus the lore block (hence RULE_HEADER too).
        const point = sent.texts.find((text) => /^Current point:/.test(text))!;
        expect(sent.report.memory?.dynamic).toBe(patch.length + 3 - loreBlock.length + point.length + 3);
    });

    it("counts superseded lore text against the lore budget", async () => {
        // 600 + 140 fits. Sending the old and new versions together costs 880 before labels.
        const prev = "W".repeat(140);
        const next = "Y".repeat(140);
        const h = placementHarness({
            template: SECTION_FIRST,
            lore: [target, loreEntry(prev, { id: "new" })],
            section: {},
            loreCacheMode: "split",
            memory: false,
            loreBookToken: 750,
        });
        const first = await h.send("fog");
        expect(first.texts.join(" ")).toContain(prev);
        h.setLore([target, loreEntry(next, { id: "new" })]);
        const sent = await h.send("fog");
        expect(sent.sectionReport).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(sent.texts.join(" ")).toContain(next);
        expect(sent.texts.join(" ")).not.toContain(prev);
    });

    it("avoids rebuilding when superseded lore fits the budget exactly, and rebuilds on the next replacement", async () => {
        const v1 = "W".repeat(140);
        const v2 = "Y".repeat(140);
        const v3 = "Z".repeat(140);
        // Budget 880 fits 600 + 140 (v1) + 140 (v2) exactly, even with auto-compaction disabled.
        const h = placementHarness({
            template: SECTION_FIRST,
            lore: [target, loreEntry(v1, { id: "new" })],
            section: UNLIMITED,
            loreCacheMode: "split",
            memory: false,
            loreBookToken: 880,
        });
        await h.send("fog");
        h.setLore([target, loreEntry(v2, { id: "new" })]);
        const fits = await h.send("fog");
        expect(fits.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(fits.texts.join(" ")).toContain(v1);
        expect(fits.texts.join(" ")).toContain(v2);

        // Next replacement would transmit 600 + 140 + 140 + 140 = 1020 > 880, so it compacts before sending.
        h.setLore([target, loreEntry(v3, { id: "new" })]);
        const over = await h.send("fog");
        expect(over.sectionReport).toMatchObject({ action: "rebuild", reason: "budget", patches: 0 });
        expect(over.texts.join(" ")).toContain(v3);
        expect(over.texts.join(" ")).not.toContain(v1);
        expect(over.texts.join(" ")).not.toContain(v2);
    });
});
