// @vitest-environment node
// Fixed sequences for the lore items of the dynamic section that the second round of mutations found the generated ones
// to miss: a kept entry rendered anew (its injected text, its share of the lore budget), what a preview's scan reads,
// and two things the device's world cannot say (an injecting entry with rules of its own, an entry at a position), which
// are asserted on the recorded requests because the reference model does not know them.
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, LoreSeed, World } from "./dynamicDevice/types.ts";

const FIRST = "Mk0001x";
const SECOND = "Mk0002x";
const CALM = "Mk0005x";
const ANGRY = "Mk0006x";

const entry = (slot: `L${number}`, keyword: string, marker: string, rest: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} ${rest}`,
    marker,
});
const first = entry("L1", "zephyr", FIRST, "calm");
const second = entry("L2", "quokka", SECOND, "grey");
const moody: LoreSeed = { ...first, text: `${FIRST} calm {{getvar::mood}}`, reads: "mood" };
const world = (lore: LoreSeed[], more: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore,
    pages: [],
    vars: lore.some(({ reads }) => reads) ? { mood: CALM } : {},
    credential: "Mk0009x",
    ...more,
});
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const setMood: Action = { type: "setVar", name: "mood", value: ANGRY };

const execute = executeWith(runSequence, judge);
async function play(start: World, ...actions: Action[]) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts.filter(({ pass }) => !pass).map(({ check, rule, kind }) => `${check}/${rule}/${kind}`);
const asked = ({ trace }: Run) => trace.requests.filter(({ fresh }) => !fresh);
const texts = (run: Run) => asked(run).map(({ entries }) => JSON.stringify(entries));
const reasons = (run: Run) => asked(run).map(({ report }) => report?.reason ?? report?.action);

describe("a kept entry whose text renders anew while it is off", () => {
    it("keeps the text injected into it on the sends after that (L-25, then L-05)", async () => {
        const run = await play(
            world([moody, { ...second, injectInto: "L1" }]),
            send("L1", "L2"),
            setMood,
            send(),
            send(),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "reuse"]);
        expect(texts(run)[1]).toMatch(new RegExp(`${FIRST} calm ${ANGRY}\\s+${SECOND} grey`));
        expect(texts(run)[2]).not.toContain("Removed:");
    });

    // Both renderings have 20 characters, and one character is one token.
    it.each([
        [40, "append"],
        [39, "budget"],
    ])("counts both renderings against a lore budget of %i (T-01): %s", async (loreBudget, reason) => {
        const run = await play(world([moody], { loreBudget }), send("L1"), setMood, send());
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", reason]);
    });
});

describe("what a preview after a reply activates (W-2: the reply alone)", () => {
    it("takes no entry of the message before the reply into a new base (L-24)", async () => {
        const run = await play(
            world([first, second]),
            send("L1", "L2"),
            { type: "loreOff", slot: "L2" },
            {
                type: "preview",
            },
        );
        expect(failed(run)).toEqual([]);
        expect(texts(run)[1]).not.toContain(FIRST);
    });

    it("marks an entry removed whose rules forbid keeping it (L-06)", async () => {
        const run = await play(world([{ ...first, fleeting: true }, second]), send("L1", "L2"), { type: "preview" });
        expect(failed(run)).toEqual([]);
        expect(texts(run)[1]).toContain("Removed: [Lore");
    });
});

describe("the name of a new base", () => {
    it("is `revoked` when one entry was switched off and another became always active (R-17)", async () => {
        const run = await play(
            world([first, second]),
            send("L1", "L2"),
            { type: "loreActivation", slot: "L1", to: "always" },
            { type: "loreOff", slot: "L2" },
            send(),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "revoked"]);
    });
});

describe("what the device's world cannot say, asserted on the requests alone", () => {
    it("marks a target removed when the entry injected into it may not be kept while off", async () => {
        const source: LoreSeed = { ...second, text: `@@activate_only_after 1\n${second.text}`, injectInto: "L1" };
        const run = await play(world([first, source]), send("L1", "L2"), send());
        expect(texts(run)[0]).toMatch(new RegExp(`${FIRST} calm\\s+${SECOND} grey`));
        expect(texts(run)[1]).toContain("Removed: [Lore]");
    });

    it("drops an entry from the section once the prompt sends it at a position (L-20)", async () => {
        const text = "@@depth 0\nMk0003x north";
        const run = await play(
            world([first, second]),
            send("L1", "L2"),
            { type: "loreEdit", slot: "L1", text, marker: "Mk0003x" },
            send("L1", "L2"),
        );
        expect(reasons(run)).toEqual(["initial", "promoted"]);
        expect(texts(run)[1]).toContain("Mk0003x north");
        expect(texts(run)[1]).not.toContain(FIRST);
    });
});
