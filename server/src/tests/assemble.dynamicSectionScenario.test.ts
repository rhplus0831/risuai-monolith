// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY } from "../../../shared/dynamicCompaction.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { DYNAMIC_UPDATE_GUIDANCE } from "../prompt/dynamicSection.ts";
import {
    bare,
    CHANGED_PERSON,
    CHANGED_STANDING,
    EVENT_SUMMARY,
    firstStanding,
    HARBOR,
    KEEPER,
    keyed,
    KEYS,
    LATE,
    markedIndexes,
    personName,
    RULES,
    runScenario,
    type ScenarioSend,
    scenarioChat,
    sectionOf,
    type Sent,
    updateBodies,
    WITHOUT_DYNAMIC_CARD,
    words,
} from "./dynamicSectionScenario.ts";
import { createPromptCachePool } from "./fixtures/memory/structured/cacheDiagnostics.ts";
import { chat, createAdapterRuns, json } from "./llmProviderAdaptersHarness.ts";

// A role-play session whose template puts the `dynamic` card in front of the chat, sent turn after turn
// through assembly at the size of a long chat (`dynamicSectionScenario.ts`), then put on the wire by the
// provider adapters. One character is one token, with three more per message. What a provider's cache then
// reads is estimated from the request bodies alone (`createPromptCachePool`), never measured: no figure
// here says what a provider bills.

const { run } = createAdapterRuns({ next: 0 });

/** The item text the section keeps of Ada's standing with the `index`th person. */
const relationshipText = (index: number, standing: string) => `${personName(index)}: ${standing}`;
const relationshipUpdate = (index: number, standing: string) =>
    `Updated: [Ada: relationship with ${personName(index)}]\n${relationshipText(index, standing)}`;
const LATE_UPDATE = `Updated: [Lore (11)]\n${LATE.content}`;
const EVENT_UPDATE = `Updated: [Turn 3 event]\nTurn 3: (Morning) storm: ${EVENT_SUMMARY}`;

/** Sum of the characters of a section's entries, the counter's tokens without message overhead. */
const tokens = (entries: readonly { content: string }[]) =>
    entries.reduce((sum, { content }) => sum + content.length, 0);

/** How many leading entries of `next` are `before`'s, role and text. */
function sharedEntries(before: readonly OpenAIChat[], next: readonly OpenAIChat[]) {
    const [a, b] = [bare(before), bare(next)];
    const at = a.findIndex((entry, index) => entry.role !== b[index]?.role || entry.content !== b[index]?.content);
    return at === -1 ? a.length : at;
}

/** Each scenario send's request body as an adapter builds it for a recording upstream. */
async function wireBodies(
    sends: readonly ScenarioSend[],
    settings: Parameters<typeof run>[0]["settings"],
    answer: any,
) {
    const bodies: any[] = [];
    for (const { sent } of sends) {
        const { calls, result } = await run({
            settings,
            arg: { formated: sent.formated, bias: {}, useStreaming: false },
            upstream: () => answer,
        });
        expect(result).toMatchObject({ type: "success" });
        bodies.push(calls[0].body);
    }
    return bodies;
}

const CLAUDE = "claude-sonnet-4-5-20250929";
const byName = (sends: readonly ScenarioSend[]) => Object.fromEntries(sends.map(({ name, sent }) => [name, sent]));

describe("a session with the dynamic section in front of the chat", () => {
    it("keeps every earlier section entry in front of the next request and adds only what changed", async () => {
        const sends = await runScenario();
        expect(sends.map(({ name, sent }) => [name, sent.sectionReport?.action, sent.sectionReport?.patches])).toEqual([
            ["initial", "compose", 0],
            ["relationship", "append", 1],
            ["newLore", "append", 2],
            ["keywordGoneAndEvent", "append", 3],
            // The entry kept while it was off comes back with nothing to send, and so does a quiet turn.
            ["reactivated", "reuse", 3],
            ["unchanged", "reuse", 3],
            // History lost at the far end of the prompt is behind the section, which stays as it was.
            ["historyTrimmed", "reuse", 3],
        ]);
        // Each update says one thing: the one changed relationship, the new entry, the recorded event.
        expect(updateBodies(sends.at(-1)!.sent)).toEqual([
            relationshipUpdate(CHANGED_PERSON, CHANGED_STANDING),
            LATE_UPDATE,
            EVENT_UPDATE,
        ]);
        const sent = byName(sends);
        expect(sectionOf(sent.relationship).entries.at(-1)!.content).toBe(
            `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\n${relationshipUpdate(CHANGED_PERSON, CHANGED_STANDING)}\n</Update 1>`,
        );
        // The keyword going away removed nothing: the entry stays as sent, and only the event is new.
        expect(sectionOf(sent.keywordGoneAndEvent).entries.at(-1)!.content).toBe(
            `<Update 3>\n${EVENT_UPDATE}\n</Update 3>`,
        );
        expect(sent.keywordGoneAndEvent.sectionReport?.offLoreTokens).toBe(LATE.content.length);
        expect(sent.reactivated.sectionReport?.offLoreTokens).toBe(0);
        expect(sent.historyTrimmed.report.history.kept).toBeLessThan(sent.historyTrimmed.report.history.total);

        for (const [index, { name, sent: next }] of sends.entries()) {
            const { start, end, entries } = sectionOf(next);
            expect(start, name).toBe(3);
            // The front's three markers, then the section's last entry; what changes every turn follows it.
            expect(markedIndexes(next.formated), name).toEqual([0, 1, 2, end]);
            expect(next.formated[end + 1].content, name).toMatch(/^Current point: Turn \d+\.$/);
            expect(bare(next.formated).slice(start, end + 1)).toEqual(entries);
            if (index === 0) continue;
            const before = sends[index - 1].sent;
            const shared = sharedEntries(before.formated, next.formated);
            // Everything the last request sent up to its section's end comes first, byte for byte.
            expect(shared, name).toBe(sectionOf(before).end + 1);
            expect(end - sectionOf(before).end, name).toBe(next.sectionReport?.action === "append" ? 1 : 0);
        }
        expect(sent.initial.formated.slice(0, 3).map(({ content }) => content)).toEqual([
            RULES,
            expect.stringContaining("Current facts:\nKeeper | identity: Keeps the harbor"),
            HARBOR.content,
        ]);
    });

    it("reports the section's tokens before and after each send as the texts it transmitted", async () => {
        const sends = await runScenario();
        const sent = byName(sends);
        const base = sectionOf(sent.initial).entries;
        const memoryBase = base[0].content;
        const loreBase = base[1].content;
        // The example's shape: about 24,000 tokens of ongoing details, about 11,000 of keyword lore.
        expect(memoryBase.length).toBeGreaterThan(24_000);
        expect(loreBase.length).toBeGreaterThan(11_000);
        expect(sent.initial.sectionReport).toMatchObject({
            baseTokens: memoryBase.length + loreBase.length,
            loreTokens: loreBase.length,
            patchTokens: 0,
            staleTokens: 0,
        });
        const stale = relationshipText(CHANGED_PERSON, firstStanding(CHANGED_PERSON)).length;
        for (const { name, sent: next } of sends.slice(1)) {
            const { entries } = sectionOf(next);
            expect(next.sectionReport, name).toMatchObject({
                baseTokens: memoryBase.length + loreBase.length,
                patchTokens: tokens(entries.slice(2)),
                // The replaced standing counts once, however many sends repeat it.
                staleTokens: stale,
                itemChanges: 1,
                loreTokens:
                    loreBase.length +
                    (name === "relationship"
                        ? 0
                        : sent.newLore.sectionReport!.patchTokens - sent.relationship.sectionReport!.patchTokens),
                policy: DEFAULT_DYNAMIC_COMPACTION_POLICY,
                cacheTtlMs: 300_000,
            });
        }
        // The defaults reach nothing in this session: 3 updates of 20, 1 change of 5, about 1% stale of 20%.
        expect(sends.every(({ sent: next }) => next.sectionReport?.reached === undefined)).toBe(true);
        const last = sent.historyTrimmed.sectionReport!;
        expect((last.staleTokens * 100) / (last.baseTokens + last.patchTokens)).toBeLessThan(2);
    });

    it("puts each request on the wire with the last one's blocks first, up to its section's end", async () => {
        const sends = await runScenario();
        const ends = sends.map(({ sent }) => sectionOf(sent).end);
        const anthropic = await wireBodies(
            sends,
            { preset: { aiModel: CLAUDE } },
            json({ content: [{ type: "text", text: "OK" }] }),
        );
        for (const [index, body] of anthropic.entries()) {
            const system = body.system.map((block: any) => [block.text, !!block.cache_control]);
            const { entries } = sectionOf(sends[index].sent);
            expect(system.slice(0, 3 + entries.length)).toEqual([
                [RULES, true],
                [expect.stringContaining("Keeper"), true],
                [HARBOR.content, true],
                ...entries.map(({ content }, at) => [content, at === entries.length - 1]),
            ]);
            expect(JSON.stringify(body)).not.toMatch(/cachePoint|cacheBlock|cacheYield/);
            if (index === 0) continue;
            // The previous request's system blocks up to its section's end, in every field but the markers.
            const strip = (blocks: any[]) => blocks.map(({ type, text }) => ({ type, text }));
            expect(strip(body.system.slice(0, ends[index - 1] + 1))).toEqual(
                strip(anthropic[index - 1].system.slice(0, ends[index - 1] + 1)),
            );
        }
        const openAI = await wireBodies(
            sends,
            { preset: { aiModel: "reverse_proxy", customAPIFormat: LLMFormat.OpenAICompatible } },
            chat("OK"),
        );
        for (const [index, body] of openAI.entries()) {
            expect(JSON.stringify(body)).not.toMatch(/cache_control|cachePoint|cacheBlock|cacheYield/);
            if (index === 0) continue;
            expect(body.messages.slice(0, ends[index - 1] + 1)).toEqual(
                openAI[index - 1].messages.slice(0, ends[index - 1] + 1),
            );
        }
    });

    it("estimates a cache read up to the last section's end, and none of what a compaction replaced", async () => {
        const h = scenarioChat();
        const sends = await runScenario(h);
        h.setStanding(9, "Owes her the boat");
        sends.push({ name: "historyTrimmed", sent: await h.next(`${KEYS} keylate`, { compact: true }) });
        const pool = createPromptCachePool({
            provider: "anthropic",
            modelId: CLAUDE,
            tokenizer: {
                encode: async (text) => Array.from(text, (char) => char.codePointAt(0)!),
                count: async (text) => [...text].length,
            },
            lifetimeMs: 300_000,
            // The provider reads at a marker from an entry an earlier request wrote up to 20 blocks before it.
            anthropicLookbackBlocks: 20,
        });
        const reads: number[] = [];
        for (const [index, { sent }] of sends.entries()) {
            const pooled = await pool.request({ formated: sent.formated }, index * 1000, index);
            expect(pooled.comparison.telemetrySource).toBe("estimated");
            reads.push(pooled.comparison.tokenMetrics.cacheReadTokens);
        }
        const upTo = (sent: Sent, end: number) => tokens(sent.formated.slice(0, end + 1));
        expect(reads[0]).toBe(0);
        for (let index = 1; index < sends.length - 1; index += 1) {
            const before = sends[index - 1].sent;
            // At least everything up to the last request's section end, as one block of a marker reads.
            expect(reads[index]).toBeGreaterThanOrEqual(upTo(before, sectionOf(before).end));
        }
        // The compacted request reads the front alone: its new base differs from the first entry on.
        const compacted = sends.at(-1)!.sent;
        expect(compacted.sectionReport).toMatchObject({ action: "rebuild", reason: "compact" });
        expect(reads.at(-1)).toBe(upTo(compacted, 2));
    });
});

describe("compaction in the session", () => {
    /** The session's first send, then the policy's settings over the defaults. */
    async function started(section = {}, options = {}) {
        const h = scenarioChat({ section, ...options });
        const first = await h.send(KEYS);
        return { h, first };
    }

    /** A rebuilt section holds each item once, at its latest text, and the next change is its first update. */
    async function expectCompactedThenAccumulating(
        h: ReturnType<typeof scenarioChat>,
        rebuilt: Sent,
        latest: string[],
        gone: string[],
    ) {
        const { entries } = sectionOf(rebuilt);
        expect(entries).toHaveLength(2);
        const text = entries.map(({ content }) => content).join("\n");
        for (const kept of latest) expect(text.split(kept)).toHaveLength(2);
        for (const old of gone) expect(text).not.toContain(old);
        expect(text).not.toMatch(/<Update \d+>/);
        expect(rebuilt.sectionReport).toMatchObject({ patches: 0, itemChanges: 0, patchTokens: 0, staleTokens: 0 });
        expect(rebuilt.sectionReport!.baseTokens).toBe(tokens(entries));
        h.setStanding(20, "Waves from the pier");
        const next = await h.next(KEYS);
        expect(next.sectionReport).toMatchObject({ action: "append", patches: 1 });
        expect(updateBodies(next)).toEqual([relationshipUpdate(20, "Waves from the pier")]);
        expect(sharedEntries(rebuilt.formated, next.formated)).toBe(sectionOf(rebuilt).end + 1);
    }

    it("compacts at the default item change limit, keeping only the latest standing", async () => {
        const { h } = await started();
        const sent: Sent[] = [];
        for (let change = 1; change <= 5; change += 1) {
            h.setStanding(CHANGED_PERSON, `Standing number ${change}`);
            sent.push(await h.next(KEYS));
        }
        expect(sent.map(({ sectionReport }) => [sectionReport?.action, sectionReport?.itemChanges])).toEqual([
            ["append", 1],
            ["append", 2],
            ["append", 3],
            ["append", 4],
            ["rebuild", 0],
        ]);
        const rebuilt = sent.at(-1)!;
        expect(rebuilt.sectionReport).toMatchObject({
            reason: "itemChanges",
            reached: ["itemChanges"],
            before: { patches: 4, itemChanges: 4 },
        });
        await expectCompactedThenAccumulating(
            h,
            rebuilt,
            [relationshipText(CHANGED_PERSON, "Standing number 5")],
            [firstStanding(CHANGED_PERSON), "Standing number 4"],
        );
    });

    it("compacts once replaced text reaches the default stale share", async () => {
        const { h } = await started();
        const sent: Sent[] = [];
        for (let batch = 0; batch < 4; batch += 1) {
            for (let at = 0; at < 4; at += 1) h.setStanding(batch * 4 + at, `Changed ${batch}.${at}`);
            sent.push(await h.next(KEYS));
        }
        expect(sent.map(({ sectionReport }) => sectionReport?.action)).toEqual([
            "append",
            "append",
            "append",
            "rebuild",
        ]);
        const { before, reason, reached } = sent.at(-1)!.sectionReport!;
        expect([reason, reached]).toEqual(["stalePercent", ["stalePercent"]]);
        // Twelve replaced standings of the three updates, under the limit, and the fourth batch reaches it.
        expect(before!.staleTokens).toBe(
            Array.from({ length: 12 }, (_, index) => relationshipText(index, firstStanding(index)).length).reduce(
                (sum, length) => sum + length,
            ),
        );
        expect(before!.staleTokens * 100).toBeLessThan(20 * (before!.baseTokens + before!.patchTokens));
        await expectCompactedThenAccumulating(
            h,
            sent.at(-1)!,
            [relationshipText(0, "Changed 0.0"), relationshipText(15, "Changed 3.3")],
            [firstStanding(0), firstStanding(15)],
        );
    });

    it("compacts at the update count and at the update tokens a policy sets", async () => {
        const counted = await started({ ...DEFAULT_DYNAMIC_COMPACTION_POLICY, patchCount: 3 });
        const reasons: unknown[] = [];
        for (const person of [30, 31, 32]) {
            counted.h.setStanding(person, `Count ${person}`);
            const next = await counted.h.next(KEYS);
            reasons.push([next.sectionReport?.action, next.sectionReport?.reason]);
        }
        expect(reasons).toEqual([
            ["append", undefined],
            ["append", undefined],
            ["rebuild", "patchCount"],
        ]);

        // New keyword entries alone: the default 10,000 update tokens are reached on the eighth.
        const extra = Array.from({ length: 8 }, (_, index) => keyed(20 + index, words(`extra${index}x`, 140)));
        const { h } = await started({}, { loreBookToken: 40_000 });
        h.setLore([...h.lore(), ...extra]);
        let keys = KEYS;
        const sent: Sent[] = [];
        for (const entry of extra) {
            keys += ` ${entry.key}`;
            sent.push(await h.next(keys));
        }
        expect(sent.slice(0, 7).every(({ sectionReport }) => sectionReport?.action === "append")).toBe(true);
        expect(sent.at(-1)!.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "patchTokens",
            before: { patches: 7 },
        });
        expect(sent.at(-1)!.sectionReport!.before!.patchTokens).toBeLessThan(10_000);
        const lore = sectionOf(sent.at(-1)!).entries[1].content;
        for (const entry of extra) expect(lore.split(entry.content)).toHaveLength(2);
    });

    it("compacts past the assumed cache lifetime, and on a change in front of it", async () => {
        const { h } = await started();
        h.setStanding(CHANGED_PERSON, CHANGED_STANDING);
        await h.next(KEYS);
        const expired = await h.next(KEYS, { elapsed: 300_001 });
        expect(expired.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "expired",
            reached: ["expired"],
            before: { patches: 1 },
        });
        await expectCompactedThenAccumulating(
            h,
            expired,
            [relationshipText(CHANGED_PERSON, CHANGED_STANDING)],
            [firstStanding(CHANGED_PERSON)],
        );

        // Long-term memory in front of the section changed, and then the fixed lorebook entry.
        h.setExtraPages([{ ...KEEPER, id: "warden", title: "Warden" }]);
        const memoryFront = await h.next(KEYS);
        expect(memoryFront.sectionReport).toMatchObject({ action: "rebuild", reason: "prefixChanged" });
        expect(memoryFront.formated[1].content).toContain("Warden");
        h.setStanding(21, "Sails at dawn");
        await h.next(KEYS);
        h.setLore([{ ...HARBOR, content: `${HARBOR.content} closed` }, ...h.lore().slice(1)]);
        const loreFront = await h.next(KEYS);
        expect(loreFront.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "prefixChanged",
            before: { patches: 1 },
        });
        expect(updateBodies(loreFront)).toEqual([]);
        expect(sectionOf(loreFront).entries[0].content).toContain(relationshipText(21, "Sails at dawn"));
    });

    it("compacts on request, the same way as a limit, and the next change is its first update", async () => {
        const { h } = await started();
        h.setStanding(CHANGED_PERSON, CHANGED_STANDING);
        await h.next(KEYS);
        await h.next(`${KEYS} keylate`);
        const compacted = await h.next(KEYS, { compact: true });
        expect(compacted.sectionReport).toMatchObject({
            action: "rebuild",
            reason: "compact",
            before: { patches: 2, staleTokens: relationshipText(CHANGED_PERSON, firstStanding(CHANGED_PERSON)).length },
        });
        expect(compacted.sectionReport?.reached).toBeUndefined();
        // The new base is this send's selection alone: the entry that turned off on it leaves.
        expect(sectionOf(compacted).entries[1].content).not.toContain(LATE.content);
        await expectCompactedThenAccumulating(
            h,
            compacted,
            [relationshipText(CHANGED_PERSON, CHANGED_STANDING)],
            [firstStanding(CHANGED_PERSON)],
        );
    });
});

describe("the session's regressions", () => {
    it("drops a hidden relationship and a deleted entry with every version they had, by a new base", async () => {
        const h = scenarioChat();
        await h.send(KEYS);
        h.setStanding(5, "Changed once");
        await h.next(KEYS);
        h.hidePerson(5);
        const hidden = await h.next(KEYS);
        expect(hidden.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked" });
        const prompt = hidden.formated.map(({ content }) => content).join("\n");
        expect(prompt).not.toContain(personName(5));
        expect(prompt).not.toContain(firstStanding(5));
        h.setLore(h.lore().filter(({ id }) => id !== "l2"));
        const deleted = await h.next(KEYS);
        expect(deleted.sectionReport).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(deleted.formated.map(({ content }) => content).join("\n")).not.toContain("lore2x0");
    });

    it("sends the cards' own text without the dynamic card, with no section to report", async () => {
        const h = scenarioChat({ template: WITHOUT_DYNAMIC_CARD });
        h.host.db.promptSettings.ignoreDynamicSlotPreference = true;
        const first = await h.send(KEYS);
        h.setStanding(CHANGED_PERSON, CHANGED_STANDING);
        const second = await h.next(KEYS);
        for (const sent of [first, second]) {
            expect(sent.section).toBeUndefined();
            expect(sent.sectionReport).toBeUndefined();
            expect(sent.formated.some(({ content }) => /<Update \d+>/.test(content))).toBe(false);
        }
        const prompt = second.formated.map(({ content }) => content).join("\n");
        expect(prompt).toContain(relationshipText(CHANGED_PERSON, CHANGED_STANDING));
        expect(prompt).not.toContain(firstStanding(CHANGED_PERSON));
    });

    it.each([
        { mode: "off" as const, laterLore: false },
        { mode: "snapshot" as const, laterLore: true },
    ])("keeps the lorebook card's entries out of the section with lorebook mode $mode", async ({ mode, laterLore }) => {
        const h = scenarioChat({ loreCacheMode: mode });
        const first = await h.send(KEYS);
        // Keyword lore the first send activated stays with the lorebook card; the section holds memory alone.
        expect(first.sectionReport).toMatchObject({ action: "compose", loreTokens: 0 });
        expect(sectionOf(first).entries).toHaveLength(1);
        const later = await h.next(`${KEYS} keylate`);
        // A snapshot takes an entry that turns on later into the section, as its update; `off` keeps it in the card.
        expect(later.sectionReport?.action).toBe(laterLore ? "append" : "reuse");
        expect(later.sectionReport?.loreTokens).toBe(laterLore ? later.sectionReport!.patchTokens : 0);
        expect(updateBodies(later)).toEqual(laterLore ? [`Updated: [Lore]\n${LATE.content}`] : []);
        // `off` sends every active entry in the card, which changes in front of the section: the same base again.
        expect(later.formated[2].content.includes(LATE.content)).toBe(!laterLore);
        expect(sectionOf(later).entries[0]).toEqual(sectionOf(first).entries[0]);
    });
});
