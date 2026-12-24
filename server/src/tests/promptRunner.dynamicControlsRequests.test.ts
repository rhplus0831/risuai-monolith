// @vitest-environment node
// Fixed control cases for requests other than an ordinary send. All of them pass on the unchanged product: each holds
// a state that a planted defect of the runner or of the cache warmer turns into a failing verdict, and that seeds reach
// seldom or never (a refused send, a wait long enough for every warm call).
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicControlsRequests.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, LoreSeed, Outcome, World } from "./dynamicDevice/types.ts";

const lore = (slot: `L${number}`, marker: string, keyword: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} calm`,
    marker,
});
const world = (fields: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore: [lore("L1", "Mk0001x", "zephyr"), lore("L2", "Mk0002x", "quokka")],
    pages: [],
    vars: {},
    credential: "Mk0009x",
    ...fields,
});
const WARMED = world({ format: "claude", warming: true });
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const wait = (minutes: number): Action => ({ type: "advance", ms: minutes * 60_000 });

const execute = executeWith(runSequence, judge);
async function play(start: World, actions: Action[], results: Outcome["result"][] = actions.map(() => "applied")) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.map(({ result }) => result)).toEqual(results);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item, expected, observed }): Partial<CheckVerdict> => {
            return { check, rule, kind, item, expected, observed };
        });

describe("controls of the other requests", () => {
    it("a long wait after one send brings five warm requests and no sixth", async () => {
        const run = await play(WARMED, [send("L1"), wait(40)]);
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.filter(({ kind }) => kind === "warm")).toHaveLength(5);
    });

    it("a send after five warm requests gets five of its own", async () => {
        const run = await play(WARMED, [send("L1"), wait(40), send("L1"), wait(40)]);
        expect(failed(run)).toEqual([]);
        expect(run.judgement.required).toHaveLength(10);
        expect(run.trace.requests.filter(({ kind }) => kind === "warm")).toHaveLength(10);
    });

    it("a reply that reports no cache use is not warmed", async () => {
        const run = await play(WARMED, [{ type: "send", keywords: ["L1"], reply: "uncached" }, wait(10)]);
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.map(({ kind }) => kind)).toEqual(["send"]);
    });

    it("a question about a past span holds the chat up to its anchor and nothing after it", async () => {
        const run = await play(world(), [send("L1"), send("L1"), { type: "ooc", anchor: 0, via: "preview" }]);
        expect(failed(run)).toEqual([]);
        const question = JSON.stringify(run.trace.requests.find(({ kind }) => kind === "oocPreview")!.entries);
        expect(question).toContain("(step 1)");
        expect(question).not.toContain("(step 2)");
    });

    it("a send is refused while a switch is left without its entry", async () => {
        const run = await play(
            world(),
            [send("L1", "L2"), { type: "loreOff", slot: "L2" }, { type: "loreDelete", slot: "L2" }, send("L1")],
            ["applied", "applied", "applied", "refused"],
        );
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.filter(({ kind }) => kind === "send")).toHaveLength(1);
    });

    it("a send refused for its missing credential leaves the committed section as it was", async () => {
        const run = await play(
            world(),
            [
                send("L1"),
                { type: "credential", op: "delete" },
                send("L2"),
                { type: "credential", op: "replace", value: "Mk0010x" },
                send("L1"),
            ],
            ["applied", "applied", "refused", "applied", "applied"],
        );
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.filter(({ sent, fresh }) => sent && !fresh)).toHaveLength(2);
    });

    it("a send that leaves nothing in the section makes the next one start anew", async () => {
        const run = await play(world(), [send("L1"), { type: "loreDelete", slot: "L1" }, send(), send("L2")]);
        expect(failed(run)).toEqual([]);
    });

    it("the assumed cache lifetime counts from the latest send, one that changed nothing included", async () => {
        const start = world({ policy: { ...world().policy, onCacheExpiry: true } });
        const run = await play(start, [send("L1"), send("L2"), wait(3), send("L2"), wait(3), send("L2")]);
        expect(failed(run)).toEqual([]);
    });

    it("a preview between two sends shows the committed section and leaves it alone", async () => {
        const run = await play(world(), [send("L1"), send("L2"), { type: "preview" }, send("L1")]);
        expect(failed(run)).toEqual([]);
    });
});
