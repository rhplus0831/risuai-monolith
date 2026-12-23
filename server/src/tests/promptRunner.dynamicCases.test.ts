// @vitest-environment node
// Fixed sequences for the dynamic section test device. The acceptance set shows that the device sees what is known
// of the base commit: the known defects (`KNOWN_DEFECTS` in `shrink.ts`), each reported under its rule, and five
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

    // Defects this audit confirmed at the base commit. Each case names the product line behind it.
    describe("reports what the sections keep", () => {
        const verdicts = (run: Run) => failed(run).map(({ check, rule, kind, item }) => [check, rule, kind, item]);
        /** The sweep takes every one of the verdicts for a known defect, and names which. */
        async function explained(run: Run) {
            const { known, failure } = await runCase(run.trace.sequence, async () => run, { cap: 0 });
            expect(failure).toBeNull();
            return [...new Set(known)];
        }
        const twin: Action = {
            type: "loreTwin",
            slot: "L3",
            like: "L1",
            sameId: true,
            text: "Mk0003x north",
            marker: "Mk0003x",
        };
        const off = (slot: `L${number}`): Action => ({ type: "loreOff", slot });

        // server/src/prompt/loreDynamicItems.ts, about line 104.
        it("lore switched off in the chat whose id another entry took (L-12)", async () => {
            const run = await play(world(), send("L1"), twin, off("L1"), send("L1"));
            expect(verdicts(run)).toContainEqual(["scope", "L-12", "send", "L1"]);
            expect(JSON.stringify(run.trace.requests[1].entries)).toContain("Mk0001x");
            expect(await explained(run)).toEqual(["lore switched off in the chat whose id another entry has"]);
        });

        // server/src/prompt/memory/structured/dynamicItems.ts, about line 997.
        it("a goal the writer dropped and a person restored and deleted before the next send (M-09)", async () => {
            const goal = { item: "P1.goal.1", part: "goal", label: "Pier", text: "Mk0012x calm", marker: "Mk0012x" };
            const start = world({ pages: [{ ...PAGE, records: [...PAGE.records, goal as RecordSeed] }] });
            const about = (type: "writerDrop" | "dropUndo" | "recordDelete"): Action => ({ type, item: goal.item });
            const steps = [about("writerDrop"), send(), about("dropUndo"), about("recordDelete"), send()];
            const run = await play(start, send(), ...steps);
            expect(run.trace.requests[1].report).toMatchObject({ action: "append", patches: 1 });
            expect(verdicts(run)).toContainEqual(["scope", "M-09", "send", "P1.goal.1"]);
            expect(await explained(run)).toEqual(["a memory the writer removed, a person restored and then deleted"]);
        });

        // server/src/prompt/runner.ts, about lines 1431-1434.
        it("a chat variable set back by the second reroll (L-07)", async () => {
            const moody = { ...lore("L1", "Mk0001x", "zephyr"), text: "Mk0001x calm {{getvar::mood}}", reads: "mood" };
            const start = world({ lore: [moody], vars: { mood: "Mk0005x" } });
            const set: Action = { type: "setVar", name: "mood", value: "Mk0006x" };
            const run = await play(start, send("L1"), set, { type: "reroll" }, { type: "reroll" });
            expect(verdicts(run)).toContainEqual(["meaning", "L-07", "reroll", "L1"]);
            expect(await explained(run)).toEqual(["a chat variable set back by the second reroll"]);
        });

        const reword: Action = { type: "loreEdit", slot: "L1", text: "Mk0003x north", marker: "Mk0003x" };
        const to = (which: "A" | "B"): Action => ({ type: "connection", to: which });
        const atExpiry: Action = { type: "compact", when: "expiry" };

        // server/src/prompt/dynamicSection.ts, about line 1022. The guide chat-screen, "Dynamic section compaction",
        // names what ends a schedule, and an update on another connection is none of it.
        it("a scheduled compaction that a send on another connection cancelled (R-10)", async () => {
            const both = [send("L1"), to("B"), send("L1"), to("A"), reword, send("L1")];
            const run = await play(world(), ...both, atExpiry, to("B"), send("L1"), to("A"), WAIT, send("L1"));
            expect(run.trace.requests[3].report).toMatchObject({ action: "append" });
            expect(verdicts(run)).toEqual([["cache", "R-10", "send", undefined]]);
            expect(await explained(run)).toEqual([
                "a compaction scheduled for the cache's end that a send on another connection cancelled",
            ]);
        });

        // server/src/prompt/dynamicSection.ts, about line 1061.
        it("a compaction panel with another connection's section after a send that left none (R-01)", async () => {
            const hide: Action = { type: "pageMode", page: "P1", mode: "never" };
            const steps = [send(), to("B"), send("L1"), hide, to("A"), send(), atExpiry];
            const run = await play(world({ pages: [PAGE] }), ...steps);
            expect(run.trace.requests[2].section).toBeNull();
            expect(verdicts(run)).toEqual([["tokens", "R-01", "send", undefined]]);
            expect(await explained(run)).toEqual([
                "a compaction panel that shows another connection's section after a send without one",
            ]);
        });
    });

    describe("accepts", () => {
        it("a schedule that a new base on another connection ended", async () => {
            const reword: Action = { type: "loreEdit", slot: "L1", text: "Mk0003x north", marker: "Mk0003x" };
            const to = (which: "A" | "B"): Action => ({ type: "connection", to: which });
            const start = [send("L1"), reword, send("L1"), { type: "compact", when: "expiry" }] as Action[];
            const run = await play(world(), ...start, to("B"), send("L1"), to("A"), WAIT, send("L1"));
            expect(run.trace.requests[2].report).toMatchObject({ action: "compose" });
            expect(failed(run)).toEqual([]);
        });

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
