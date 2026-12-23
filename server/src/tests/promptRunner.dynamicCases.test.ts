// @vitest-environment node
// Fixed sequences for the dynamic section test device. The acceptance set shows that the device sees what is known
// of the base commit: the known defects (`KNOWN_DEFECTS` in `shrink.ts`), each reported under its rule, and four
// behaviors it has to accept. The first group describes defects, so they fail once those are fixed: the set runs only when asked for.
//   DYNAMIC_ACCEPTANCE=1 pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicCases.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run, runCase } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type {
    Action,
    CheckVerdict,
    ItemId,
    LoreSeed,
    PageSeed,
    RecordSeed,
    RequestKind,
    World,
} from "./dynamicDevice/types.ts";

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
        const MEMORY = { ...WARMED, pages: [PAGE] };
        const GOAL: RecordSeed = {
            item: "P1.goal.1",
            part: "goal",
            label: "Pier",
            text: "Mk0012x calm",
            marker: "Mk0012x",
        };
        const WITH_GOAL = { ...MEMORY, pages: [{ ...PAGE, records: [...PAGE.records, GOAL] }] };
        type Leak = [name: string, start: World, change: Action, rule: string, item?: string, held?: string];
        // The verdicts come first: once a defect is fixed, the case fails on an empty list.
        it.each<Leak>([
            ["the lore in it was deleted", WARMED, { type: "loreDelete", slot: "L1" }, "Q-18", "L1", "Mk0001x"],
            [
                "a memory in it was deleted",
                WITH_GOAL,
                { type: "recordDelete", item: "P1.goal.1" },
                "Q-18",
                "P1.goal.1",
                "Mk0012x",
            ],
            [
                "a page in it was set to never",
                MEMORY,
                { type: "pageMode", page: "P1", mode: "never" },
                "Q-18",
                "P1.state",
                "Mk0011x",
            ],
            ["the chat was moved to the trash", WARMED, { type: "chatTrash" }, "Q-18"],
            ["the character was moved to the trash", WARMED, { type: "characterTrash" }, "Q-18"],
            ["automatic cache refresh was switched off", WARMED, { type: "warming", on: false }, "Q-20"],
            ["the connection changed", WARMED, { type: "connection", to: "B" }, "Q-20"],
            ["the credential was replaced", WARMED, { type: "credential", op: "replace", value: "Mk0010x" }, "Q-20"],
            ["the credential was deleted", WARMED, { type: "credential", op: "delete" }, "Q-20"],
        ])("a warm request after %s", async (_name, start, change, rule, item, held) => {
            const run = await play(start, send("L1"), change, WAIT);
            const found = failed(run);
            // A request that still uses the old key is reported for the key too.
            expect(found.filter((one) => one.item !== "KEY")).toEqual([{ check: "scope", rule, kind: "warm", item }]);
            if (change.type === "credential")
                expect(found).toContainEqual({ check: "scope", rule, kind: "warm", item: "KEY" });
            if (held) expect(only(run, "warm").text).toContain(held);
            // The sweep takes every one of these verdicts for a known defect.
            const { known, failure } = await runCase(run.trace.sequence, async () => run);
            expect([known.length, failure]).toEqual([found.length, null]);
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
