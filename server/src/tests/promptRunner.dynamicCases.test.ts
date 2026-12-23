// @vitest-environment node
// Fixed sequences for the dynamic section test device. The acceptance set shows that the device sees what is known
// of the base commit: three defects it has to report under their rule, and four behaviors it has to accept. The
// first three describe defects, so they fail once those are fixed: the set runs only when asked for.
//   DYNAMIC_ACCEPTANCE=1 pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicCases.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, ItemId, LoreSeed, PageSeed, RequestKind, World } from "./dynamicDevice/types.ts";

const lore = (slot: `L${number}`, marker: string, keyword: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} calm`,
    marker,
});
const PAGE: PageSeed = {
    slot: "P1",
    title: "Ingrid",
    kind: "character",
    mode: "always",
    records: [{ item: "P1.state", part: "currentState", text: "Mk0011x calm", marker: "Mk0011x" }],
};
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
const WAIT: Action = { type: "advance", ms: 320_000 };
const ask = (anchor: number): Action => ({ type: "ooc", anchor, via: "preview" });

const execute = executeWith(runSequence, judge);
/** Runs a list whose every action has to apply. */
async function play(start: World, ...actions: Action[]) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item }): Partial<CheckVerdict> => ({ check, rule, kind, item }));
/** The one request of a kind, what was expected of it, and the classes of one item's versions with their rules. */
function only({ trace, judgement }: Run, kind: RequestKind) {
    const found = trace.requests.filter((request) => request.kind === kind);
    expect(found).toHaveLength(1);
    const expectation = judgement.expectations.find(({ seq }) => seq === found[0].seq)!;
    const classed = (item: ItemId) =>
        (["must", "may", "mustNot"] as const).flatMap((name) =>
            expectation[name].filter(({ version }) => version.item === item).map(({ rule }) => [name, rule]),
        );
    return { text: JSON.stringify(found[0].entries), expectation, classed };
}

describe.runIf(process.env.DYNAMIC_ACCEPTANCE === "1")("acceptance on the base commit", () => {
    describe("reports", () => {
        it("a warm request after the lore in it was deleted", async () => {
            const run = await play(WARMED, send("L1"), { type: "loreDelete", slot: "L1" }, WAIT);
            expect(only(run, "warm").text).toContain("Mk0001x");
            expect(failed(run)).toEqual([{ check: "scope", rule: "Q-18", kind: "warm", item: "L1" }]);
        });

        it("a warm request after automatic cache refresh was switched off", async () => {
            const run = await play(WARMED, send("L1"), { type: "warming", on: false }, WAIT);
            only(run, "warm");
            expect(failed(run)).toEqual([{ check: "scope", rule: "Q-20", kind: "warm", item: undefined }]);
        });

        it("a question about a past span that carries lore first activated after its anchor", async () => {
            const run = await play(world(), send("L1"), send("L2"), ask(0));
            const question = only(run, "oocPreview");
            expect(question.text).toContain("Mk0002x");
            expect(failed(run)).toEqual([{ check: "scope", rule: "Q-04", kind: "oocPreview", item: "L2" }]);
            // Lore that was active at the anchor stands in the same request and is not reported.
            expect(question.classed("L1")).toEqual([["may", "Q-04"]]);
        });
    });

    describe("accepts", () => {
        it("a warm request with nothing changed, which it also demands", async () => {
            const run = await play(WARMED, send("L1"), WAIT);
            only(run, "warm");
            expect(run.judgement.required).toMatchObject([{ kind: "warm", rule: "Q-16", afterAction: 0 }]);
            expect(failed(run)).toEqual([]);
        });

        it("lore kept while its keyword does not match", async () => {
            const run = await play(world(), send("L1"), send());
            const [, kept] = run.trace.requests;
            expect(JSON.stringify(kept.entries)).toContain("Mk0001x");
            expect(run.judgement.expectations[1].may).toMatchObject([{ rule: "L-05", version: { item: "L1" } }]);
            expect(failed(run)).toEqual([]);
        });

        it("a memory a person added after the anchor, in a question about the span before it", async () => {
            const text = "Mk0012x calm";
            const run = await play(
                world({ pages: [PAGE] }),
                send("L1"),
                {
                    type: "recordAdd",
                    page: "P1",
                    record: { item: "P1.goal.1", part: "goal", label: "Pier", text, marker: "Mk0012x" },
                },
                send("L1"),
                ask(0),
            );
            const question = only(run, "oocPreview");
            expect(question.text).toContain("Mk0012x");
            expect(question.classed("P1.goal.1")).toEqual([["may", "Q-06"]]);
            expect(failed(run)).toEqual([]);
        });

        it("a question that leaves out an event whose only source is after its anchor", async () => {
            const event: Action = {
                type: "seedEvent",
                item: "E1",
                sourceAction: 1,
                text: "Mk0013x calm",
                marker: "Mk0013x",
            };
            const run = await play(world({ pages: [PAGE] }), send("L1"), send("L1"), event, send("L1"), ask(0));
            // The chat itself sends the event, so its absence below is the anchor's doing.
            expect(JSON.stringify(run.trace.requests[2].entries)).toContain("Mk0013x");
            const question = only(run, "oocPreview");
            expect(question.text).not.toContain("Mk0013x");
            expect(question.classed("E1")).toEqual([["mustNot", "Q-05"]]);
            expect(failed(run)).toEqual([]);
        });
    });
});
