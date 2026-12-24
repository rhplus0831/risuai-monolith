// @vitest-environment node
// Fixed sequences for the lore items of the dynamic section that generated sequences reach seldom or never: text
// injected from one entry into another (`@@inject_lore`), an entry's own rules, its activation, and the lore budget. Each passes on the unchanged product and fails
// once the rule it names is broken there.
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, LoreSeed, World } from "./dynamicDevice/types.ts";

const TARGET = "Mk0001x";
const SOURCE = "Mk0002x";

const target: LoreSeed = {
    slot: "L1",
    id: "lore-L1",
    comment: "Entry L1",
    home: "character",
    activation: { keyword: "zephyr" },
    text: `${TARGET} calm`,
    marker: TARGET,
};
const source: LoreSeed = {
    slot: "L2",
    id: "lore-L2",
    comment: "Entry L2",
    home: "character",
    activation: { keyword: "quokka" },
    text: `${SOURCE} grey`,
    marker: SOURCE,
    injectInto: "L1",
};
const { injectInto: _none, ...plain } = source;
const world = (...lore: LoreSeed[]): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore,
    pages: [],
    vars: {},
    credential: "Mk0009x",
});
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const edit = (slot: `L${number}`, marker: string, rest = "north"): Action => ({
    type: "loreEdit",
    slot,
    text: `${marker} ${rest}`,
    marker,
});

const execute = executeWith(runSequence, judge);
/** Runs a list whose every action has to apply, and gives its requests without the fresh one at the end. */
async function play(start: World, ...actions: Action[]) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item }): Partial<CheckVerdict> => ({ check, rule, kind, item }));
const texts = ({ trace }: Run) =>
    trace.requests.filter(({ fresh }) => !fresh).map(({ entries }) => JSON.stringify(entries));
const reasons = ({ trace }: Run) =>
    trace.requests.filter(({ fresh }) => !fresh).map(({ report }) => report?.reason ?? report?.action);

describe("injected lore", () => {
    it("leaves with the entry it came from when that entry is deleted", async () => {
        const run = await play(world(target, source), send("L1", "L2"), { type: "loreDelete", slot: "L2" }, send("L1"));
        // The first request carried the injected text inside its target, so there was something to withdraw.
        expect(texts(run)[0]).toMatch(new RegExp(`${TARGET} calm\\s+${SOURCE} grey`));
        expect(run.judgement.expectations[1].mustNot).toContainEqual(
            expect.objectContaining({ rule: "L-22", version: expect.objectContaining({ item: "L1" }) }),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "revoked"]);
    });

    it("leaves when its source is switched off after a later update already replaced it", async () => {
        const run = await play(
            world(target, source),
            send("L1", "L2"),
            send("L1"),
            { type: "loreOff", slot: "L2" },
            send("L1"),
        );
        // The source stopped matching first: its text may stay in front of the update then (L-21).
        expect(texts(run)[1]).toContain(SOURCE);
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "revoked"]);
    });

    it("is marked removed with its target when its source is edited while both are off", async () => {
        const run = await play(world(target, source), send("L1", "L2"), edit("L2", "Mk0003x"), send());
        expect(failed(run)).toEqual([]);
        expect(texts(run)[1]).toContain("Removed: [Lore]");
    });
});

describe("an entry's own rules and place", () => {
    it("marks an entry removed when it turns off and its rules forbid keeping it", async () => {
        const run = await play(world({ ...target, fleeting: true }, plain), send("L1", "L2"), send("L2"), send("L1"));
        expect(failed(run)).toEqual([]);
        expect(texts(run)[1]).toMatch(/Removed: \[Lore(?: \(2\))?\]/);
        expect(run.judgement.expectations[2].must).toContainEqual(
            expect.objectContaining({ rule: "L-06", version: expect.objectContaining({ item: "L1" }) }),
        );
    });

    it("takes an entry out of the section when it becomes always active, and back in with its keyword", async () => {
        const to = (to: "always" | "keyword"): Action => ({ type: "loreActivation", slot: "L1", to });
        const run = await play(
            world(target, plain),
            send("L1", "L2"),
            to("always"),
            send("L2"),
            to("keyword"),
            send("L1", "L2"),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run).slice(0, 2)).toEqual(["initial", "promoted"]);
        expect(texts(run).every((text) => text.includes(TARGET))).toBe(true);
    });
});

describe("the lore budget of 100,000", () => {
    const LONG = "a".repeat(40_000);

    it("counts every replaced text of an edited entry", async () => {
        const long = { ...target, text: `${TARGET} ${LONG}` };
        const run = await play(
            world(long),
            send("L1"),
            edit("L1", "Mk0003x", LONG),
            send("L1"),
            edit("L1", "Mk0004x", LONG),
            send("L1"),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "budget"]);
    });

    it("counts injected text with every replaced text of its target", async () => {
        const long = { ...source, text: `${SOURCE} ${LONG}` };
        const run = await play(
            world(target, long),
            send("L1", "L2"),
            edit("L2", "Mk0003x", LONG),
            send("L1", "L2"),
            edit("L2", "Mk0004x", LONG),
            send("L1", "L2"),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "budget"]);
    });
});
