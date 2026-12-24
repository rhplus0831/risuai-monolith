// @vitest-environment node
// Fixed cases for what the planning of the dynamic section reuses: a removed entry's name, a section with nothing to
// leave out, and a section at the lore budget's limit. Each drives a situation that generated sequences draw seldom or
// never. One character is one token.
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicControlsPlanningReuse.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, LoreSeed, World } from "./dynamicDevice/types.ts";

const lore = (slot: `L${number}`, marker: string, keyword: string, fields: Partial<LoreSeed> = {}): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} calm`,
    marker,
    ...fields,
});
const world = (...entries: LoreSeed[]): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore: entries,
    pages: [],
    vars: {},
    credential: "Mk0009x",
});
const L1 = lore("L1", "Mk0001x", "zephyr");
const L2 = lore("L2", "Mk0002x", "quokka");
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const edit = (slot: `L${number}`, marker: string): Action => ({
    type: "loreEdit",
    slot,
    text: `${marker} calm`,
    marker,
});

/** Runs a list whose every action has to apply. */
async function play(start: World, ...actions: Action[]) {
    const trace = await runSequence({ world: start, actions }, { freshPair: false });
    expect(trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return { trace, judgement: judge(trace) };
}
/** Failing verdicts as `check/rule/kind: observed`. */
const failed = ({ judgement }: Pick<Run, "judgement">) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, observed }) => `${check}/${rule}/${kind}: ${JSON.stringify(observed)}`);
const lastReport = ({ trace }: Pick<Run, "trace">) => {
    const { action, reason } = trace.requests.at(-1)!.report!;
    return { action, reason };
};

describe("the name of an entry marked removed (L-17)", () => {
    it("is not given to an entry that appears two sends later", async () => {
        // L1 is edited while off, so the second send marks it removed; the third brings L2.
        const run = await play(world(L1, L2), send("L1"), edit("L1", "Mk0011x"), send(), send("L2"));
        expect(failed(run)).toEqual([]);
        expect(JSON.stringify(run.trace.requests.at(-1)!.entries)).toContain("Updated: [Lore (2)]");
    });
});

describe("changed text in front of a section with nothing to leave out (R-09)", () => {
    it("reports the section as reused, not as composed anew", async () => {
        const always = lore("L3", "Mk0003x", "", { activation: "always" });
        const run = await play(world(L1, always), send("L1"), edit("L3", "Mk0013x"), send("L1"));
        // Soft, so that a broken product shows both what the judge says and what the report says.
        expect.soft(failed(run), "the judge").toEqual([]);
        expect.soft(lastReport(run), "the report").toEqual({ action: "reuse", reason: undefined });
    });
});

describe("the lore budget and an entry rendered anew while it is off (T-01, L-25)", () => {
    // "Mk0001x calm " and a value of 7 characters: 20. The second send would carry the old and the new rendering: 40.
    const reads = lore("L1", "Mk0001x", "zephyr", { text: "Mk0001x calm {{getvar::mood}}", reads: "mood" });
    const start = (loreBudget: number): World => ({ ...world(reads), vars: { mood: "Mk0007x" }, loreBudget });
    const steps = [send("L1"), { type: "setVar", name: "mood", value: "Mk0008x" } as Action, send()];

    it("continues the section at exactly the limit", async () => {
        const run = await play(start(40), ...steps);
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "append", reason: undefined });
    });

    it("composes a new base one token above it", async () => {
        const run = await play(start(39), ...steps);
        expect.soft(failed(run), "the judge").toEqual([]);
        expect.soft(lastReport(run), "the report").toEqual({ action: "rebuild", reason: "budget" });
    });
});
