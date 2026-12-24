// @vitest-environment node
// Fixed cases of the dynamic section test device for the layout the app ships: the `dynamic` card before the last
// message, where its Insert action and the Default Prompt put it. The chat up to that message stands in front of the
// card, so a new message changes the text there and a reroll does not (R-09). All pass on the unchanged product; the
// defects known under this layout are in promptRunner.dynamicCases.test.ts.
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicShipped.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import { sectionEntries } from "./dynamicDevice/reader.ts";
import type { Action, LoreSeed, PageSeed, RecordSeed, World } from "./dynamicDevice/types.ts";

const lore = (slot: `L${number}`, marker: string, keyword: string, more: Partial<LoreSeed> = {}): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} calm`,
    marker,
    ...more,
});
const record = (item: string, part: RecordSeed["part"], marker: string, label?: string): RecordSeed => ({
    item,
    part,
    text: `${marker} calm`,
    marker,
    ...(label && { label }),
});
const PAGE: PageSeed = {
    slot: "P1",
    title: "Ingrid",
    kind: "character",
    mode: "always",
    records: [record("P1.state", "currentState", "Mk0011x"), record("P1.goal.1", "goal", "Mk0012x", "Pier")],
};
const NO_LIMITS = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false };
const world = (fields: Partial<World> = {}): World => ({
    layout: "shipped",
    format: "openai",
    warming: false,
    policy: NO_LIMITS,
    assumedCacheMinutes: 5,
    lore: [lore("L1", "Mk0001x", "zephyr"), lore("L2", "Mk0002x", "quokka")],
    pages: [],
    vars: {},
    credential: "Mk0009x",
    ...fields,
});
const WITH_PAGE = world({ pages: [PAGE] });

const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const REROLL: Action = { type: "reroll" };
const CONTINUE: Action = { type: "continue" };
const WAIT: Action = { type: "advance", ms: 320_000 };
const compact = (when: "now" | "expiry"): Action => ({ type: "compact", when });
const edit = (slot: `L${number}`, marker: string): Action => ({
    type: "loreEdit",
    slot,
    text: `${marker} calm`,
    marker,
});

const execute = executeWith(runSequence, judge);
/** Runs a list whose every action has to apply, and which the judge has to find nothing wrong with. */
async function play(start: World, ...actions: Action[]) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    expect(run.judgement.verdicts.filter(({ pass }) => !pass)).toEqual([]);
    return run;
}
const asked = ({ trace }: Run) => trace.requests.filter(({ fresh, kind }) => !fresh && kind !== "warm");
/** What the report of each request says: the reason of a new base, or else what was done with the section. */
const reasons = (run: Run) => asked(run).map(({ report }) => report?.reason ?? report?.action);
const sections = (run: Run) =>
    asked(run).map((request) =>
        sectionEntries(request)
            .map(({ text }) => text)
            .join("\n"),
    );
const bodies = (run: Run) => asked(run).map(({ body }) => JSON.stringify(body));
const gaps = ({ judgement }: Run) =>
    judgement.expectations.map(({ notJudged = [] }) => notJudged.map(({ gap }) => gap));

describe.each(["openai", "claude"] as const)("a new message, %s format", (format) => {
    it("rebuilds a section that has an update (R-09)", async () => {
        const run = await play(world({ format }), send("L1"), edit("L1", "Mk0003x"), REROLL, send("L1"));
        expect(reasons(run)).toEqual(["initial", "append", "prefixChanged"]);
        expect(sections(run)[1]).toMatch(/Mk0001x[^]*<Update 1>[^]*Mk0003x/);
        expect(sections(run)[2]).not.toMatch(/Mk0001x|<Update/);
    });

    it("rebuilds a base that only keeps lore whose keyword stopped (R-09, L-05)", async () => {
        const run = await play(world({ format }), send("L1", "L2"), send("L2"));
        expect(reasons(run)).toEqual(["initial", "prefixChanged"]);
        expect(sections(run)[1]).not.toContain("Mk0001x");
    });

    it("rebuilds for lore that comes in, instead of an update (R-09)", async () => {
        const run = await play(world({ format }), send("L1"), send("L1", "L2"));
        expect(reasons(run)).toEqual(["initial", "prefixChanged"]);
        expect(sections(run)[1]).not.toContain("<Update");
    });

    it("reuses a base that a new one would repeat (R-09)", async () => {
        const start = world({ format, pages: [PAGE] });
        const run = await play(start, send("L1"), send("L1"), send("L1"));
        expect(reasons(run)).toEqual(["initial", "reuse", "reuse"]);
        expect(new Set(sections(run)).size).toBe(1);
    });
});

describe("what does not change the text in front of the card", () => {
    it("a reroll goes on with the section, also one with updates", async () => {
        const goal: Action = { type: "recordEdit", item: "P1.goal.1", text: "Mk0013x north", marker: "Mk0013x" };
        const run = await play(WITH_PAGE, send("L1"), send("L1"), edit("L1", "Mk0003x"), REROLL, goal, REROLL, REROLL);
        expect(reasons(run)).toEqual(["initial", "reuse", "append", "append", "reuse"]);
        expect(sections(run)[4]).toContain("<Update 2>");
    });

    it("the last message rewritten and then its reply rerolled", async () => {
        const rewrite: Action = { type: "messageEdit", send: 1, part: "message" };
        const run = await play(world(), send("L1"), send("L1"), edit("L1", "Mk0003x"), rewrite, REROLL);
        expect(reasons(run)).toEqual(["initial", "reuse", "append"]);
        expect(gaps(run)[2]).toEqual(["G29"]);
    });

    it("the last exchange deleted and another message written in its place", async () => {
        const gone: Action = { type: "messageDelete", send: 1 };
        const run = await play(world(), send("L1"), send("L1"), edit("L1", "Mk0003x"), REROLL, gone, send("L1"));
        expect(reasons(run)).toEqual(["initial", "reuse", "append", "reuse"]);
    });

    it("a preview and a question, which leave the committed section as it was (Q-01, Q-08)", async () => {
        const ask: Action = { type: "ooc", anchor: 0, via: "answer" };
        const steps = [send("L1"), send("L1"), edit("L1", "Mk0003x"), REROLL, { type: "preview" } as Action, ask];
        const run = await play(world(), ...steps, REROLL);
        expect(asked(run).map(({ kind }) => kind)).toEqual(["send", "send", "reroll", "preview", "ooc", "reroll"]);
        // After a reply the preview's last message is that reply: the person's own stands in front of the card.
        expect(reasons(run)[3]).toBe("prefixChanged");
        expect(reasons(run)[5]).toBe("reuse");
    });
});

describe("what changes the text in front of the card", () => {
    it.each<[string, Action]>([
        ["rewritten message", { type: "messageEdit", send: 0, part: "message" }],
        ["rewritten reply", { type: "messageEdit", send: 0, part: "reply" }],
        ["deleted exchange", { type: "messageDelete", send: 0 }],
    ])("an earlier %s, seen by a reroll", async (_name, change) => {
        const run = await play(world(), send("L1"), send("L1"), edit("L1", "Mk0003x"), REROLL, change, REROLL);
        expect(reasons(run)).toEqual(["initial", "reuse", "append", "prefixChanged"]);
    });

    it("Continue, whose last message is the reply, and not the Continue after it", async () => {
        const run = await play(WITH_PAGE, send("L1"), CONTINUE, CONTINUE);
        expect(reasons(run)).toEqual(["initial", "prefixChanged", "reuse"]);
        expect(sections(run)[1]).not.toContain("Mk0001x");
        expect(sections(run)[1]).toContain("Mk0011x");
    });

    it("an automatic Continue of the same send (Q-10)", async () => {
        const run = await play(WITH_PAGE, { type: "send", keywords: ["L1"], reply: "unpunctuated" });
        expect(asked(run).map(({ kind }) => kind)).toEqual(["send", "autoContinue"]);
        expect(reasons(run)[1]).toBe("prefixChanged");
    });

    it("neither a retry nor the follow-up of a tool call (Q-11, Q-09)", async () => {
        const by = (reply: "http500" | "toolCall"): Action => ({ type: "send", keywords: ["L1"], reply });
        const run = await play(world(), by("toolCall"), by("http500"));
        expect(asked(run).map(({ kind }) => kind)).toEqual(["send", "toolFollowUp", "send", "retry"]);
        expect(new Set(sections(run)).size).toBe(1);
    });
});

describe("a withdrawal and then a reroll: the text is gone from the whole request", () => {
    const goal: Action = { type: "recordEdit", item: "P1.goal.1", text: "Mk0013x north", marker: "Mk0013x" };
    type Case = [name: string, change: Action, withdraw: Action, gone: RegExp];
    const cases: Case[] = [
        ["lore deleted (L-11)", edit("L1", "Mk0003x"), { type: "loreDelete", slot: "L1" }, /Mk0001x|Mk0003x/],
        ["lore switched off (L-12)", edit("L1", "Mk0003x"), { type: "loreOff", slot: "L1" }, /Mk0001x|Mk0003x/],
        ["a memory deleted (M-09)", goal, { type: "recordDelete", item: "P1.goal.1" }, /Mk0012x|Mk0013x/],
        ["a page set to never (M-13)", goal, { type: "pageMode", page: "P1", mode: "never" }, /Mk001|Ingrid/],
    ];
    it.each(cases)("%s, replaced versions included", async (_name, change, withdraw, gone) => {
        const run = await play(WITH_PAGE, send("L1", "L2"), change, REROLL, withdraw, REROLL);
        expect(reasons(run)).toEqual(["initial", "append", "revoked"]);
        expect(bodies(run)[1]).toMatch(gone);
        expect(bodies(run)[2]).not.toMatch(gone);
    });
    it.each(cases)("%s, from a base alone", async (_name, _change, withdraw, gone) => {
        const run = await play(WITH_PAGE, send("L1", "L2"), withdraw, REROLL);
        expect(reasons(run)).toEqual(["initial", "revoked"]);
        expect(bodies(run)[1]).not.toMatch(gone);
    });
    it.each(cases)("%s, and a new message names the withdrawal too (R-17)", async (_name, change, withdraw, gone) => {
        const run = await play(WITH_PAGE, send("L1", "L2"), change, REROLL, withdraw, send("L2"));
        expect(reasons(run)).toEqual(["initial", "append", "revoked"]);
        expect(bodies(run)[2]).not.toMatch(gone);
    });
});

describe("a person's compaction", () => {
    const updated = [send("L1"), edit("L1", "Mk0003x"), REROLL];

    it("made now is what the next message carries out (R-10)", async () => {
        const run = await play(world(), ...updated, compact("now"), send("L1"));
        expect(reasons(run)).toEqual(["initial", "append", "compact"]);
        expect(asked(run)[2].report).toMatchObject({ requested: "now" });
    });

    it("scheduled for the cache's end is due on a reroll after it", async () => {
        const run = await play(world(), ...updated, compact("expiry"), WAIT, REROLL);
        expect(reasons(run)).toEqual(["initial", "append", "compact"]);
        expect(asked(run)[2].report).toMatchObject({ requested: "expiry" });
    });

    it("scheduled ends with the new base of the next message", async () => {
        const later = [edit("L1", "Mk0004x"), REROLL, WAIT, REROLL];
        const run = await play(world(), ...updated, compact("expiry"), send("L1"), ...later);
        expect(reasons(run)).toEqual(["initial", "append", "prefixChanged", "append", "reuse"]);
    });

    it("scheduled and due with a new message: a new base, under a name no rule picks (G28)", async () => {
        const run = await play(world(), ...updated, compact("expiry"), WAIT, send("L1"));
        expect(sections(run)[2]).not.toMatch(/Mk0001x|<Update/);
        expect(gaps(run)[2]).toEqual(["G28"]);
    });
});

describe("cells no rule decides are counted", () => {
    it("a limit reached together with a new message (G27)", async () => {
        const policy = { ...NO_LIMITS, patchCount: 2 };
        const steps = [send("L1"), edit("L1", "Mk0003x"), REROLL, edit("L1", "Mk0004x"), send("L1")];
        const run = await play(world({ policy }), ...steps);
        expect(gaps(run)[2]).toEqual(["G27"]);
    });

    it("two facts of one page, which change places with the message (G30)", async () => {
        const facts = [record("P1.fact.1", "fact", "Mk0014x"), record("P1.fact.2", "fact", "Mk0015x")];
        const page = { ...PAGE, records: [...PAGE.records, ...facts] };
        const run = await play(world({ pages: [page] }), send("L1"), send("L1"));
        expect(gaps(run)[1]).toEqual(["G30"]);
    });

    it("history left out for want of room (G31)", async () => {
        const start = world({ maxContext: 340 });
        const steps = [send("L1"), send("L1"), send("L1"), send("L1"), send("L1"), edit("L1", "Mk0003x"), REROLL];
        const run = await play(start, ...steps);
        expect(gaps(run).every((one) => one.includes("G31"))).toBe(true);
        // Something was left out, or the case would show nothing.
        expect(bodies(run)[4]).not.toContain("(step 1)");
        expect(sections(run)[4]).toContain("Mk0001x");
    });
});

describe("a cache warm request (Q-17)", () => {
    it("ends before the card, whose section it does not send again", async () => {
        const start = world({ format: "claude", warming: true });
        const run = await play(start, send("L1"), send("L1"), WAIT);
        const warm = run.trace.requests.find(({ kind }) => kind === "warm")!;
        expect(JSON.stringify(warm.body)).toContain("(step 1)");
        expect(JSON.stringify(warm.body)).not.toMatch(/\(step 2\)|Mk0001x/);
    });
});
