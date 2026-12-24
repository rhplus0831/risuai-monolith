// @vitest-environment node
// Fixed cases of the dynamic section test device across its areas: situations that only one or two generated
// sequences in several hundred reach (the name of a rebuild, an entry sent at a position, injected text, a question's
// own exchanges, a goal the memory writer drops). All pass on the unchanged product. One character is one token.
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicControlsMixed.test.ts
import { describe, expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, LoreSeed, PageSeed, World } from "./dynamicDevice/types.ts";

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
const NO_LIMITS = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false };
const world = (fields: Partial<World> = {}): World => ({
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
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const edit = (slot: `L${number}`, marker: string, at?: "depth"): Action => ({
    type: "loreEdit",
    slot,
    text: `${marker} calm`,
    marker,
    ...(at && { at }),
});

const execute = executeWith(runSequence, judge);
async function play(start: World, ...actions: Action[]) {
    const run = await execute({ world: start, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item, expected, observed }) => ({ check, rule, kind, item, expected, observed }));
const asked = ({ trace }: Run) => trace.requests.filter(({ fresh }) => !fresh);
const reasons = (run: Run) => asked(run).map(({ report }) => report?.reason ?? report?.action);
const texts = (run: Run) => asked(run).map(({ entries }) => JSON.stringify(entries));

describe("the name of a rebuild", () => {
    it("is `revoked` over a compaction made before, when that kept the withdrawn text (R-17)", async () => {
        const steps: Action[] = [
            { type: "compact", when: "now" },
            { type: "loreDelete", slot: "L1" },
        ];
        const run = await play(world(), send("L1", "L2"), send("L1"), ...steps, send("L2"));
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "reuse", "revoked"]);
    });

    it("is `patchTokens` where that limit alone is set (R-14)", async () => {
        const start = world({ policy: { ...NO_LIMITS, patchTokens: 100 } });
        const run = await play(start, send("L1"), edit("L1", "Mk0003x"), send("L1"));
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "patchTokens"]);
    });

    it("is `expired` exactly at the assumed end of the cache (R-15)", async () => {
        const start = world({ policy: { ...NO_LIMITS, onCacheExpiry: true } });
        const run = await play(start, send("L1", "L2"), { type: "advance", ms: 300_000 }, send("L1"));
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "expired"]);
    });
});

describe("an entry sent at a position (L-20)", () => {
    it("is marked removed while off, stands behind the chat while active, and comes back to the section", async () => {
        const run = await play(
            world(),
            send("L1", "L2"),
            edit("L1", "Mk0003x", "depth"),
            send("L2"),
            send("L1", "L2"),
            edit("L1", "Mk0004x"),
            send("L1", "L2"),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "promoted", "append"]);
        expect(texts(run)[1]).toContain("Removed: [Lore");
    });
});

describe("injected text, which follows its target by name", () => {
    const pair = [lore("L1", "Mk0001x", "zephyr"), lore("L2", "Mk0002x", "quokka", { injectInto: "L1" })];
    const twin: Action = {
        type: "loreTwin",
        slot: "L3",
        like: "L1",
        sameId: false,
        text: "Mk0003x north",
        marker: "Mk0003x",
    };

    it("goes into a like-named entry once the target is deleted, and leaves it with its source (L-22)", async () => {
        const run = await play(
            world({ lore: pair }),
            send("L1", "L2"),
            twin,
            { type: "loreDelete", slot: "L1" },
            send("L1", "L2"),
            { type: "loreDelete", slot: "L2" },
            send("L1"),
        );
        expect(failed(run)).toEqual([]);
        expect(texts(run)[1]).toMatch(/Mk0003x north\s+(\\n)*Mk0002x calm|Mk0003x north\\nMk0002x calm/);
        expect(texts(run)[2]).not.toContain("Mk0002x");
    });
});

describe("a question's own exchanges (Q-03)", () => {
    it("follow each other in one segment, the unanswered left out", async () => {
        const ask = (via: "preview" | "answer"): Action => ({ type: "ooc", anchor: 0, via });
        const run = await play(world(), send("L1"), ask("preview"), ask("answer"), ask("preview"), send("L1"));
        expect(failed(run)).toEqual([]);
        const last = texts(run)[3];
        expect(last).not.toContain("(question 2)");
        expect(last).toContain("(question 3)");
        expect(last).toContain("(question 4)");
        expect(texts(run)[4]).not.toContain("(question");
    });
});

describe("a goal the memory writer drops", () => {
    const page: PageSeed = {
        slot: "P1",
        title: "Ingrid",
        kind: "character",
        mode: "always",
        records: [
            { item: "P1.state", part: "currentState", text: "Mk0011x calm", marker: "Mk0011x" },
            { item: "P1.goal.1", part: "goal", label: "Pier", text: "Mk0012x calm", marker: "Mk0012x" },
        ],
    };
    const about = (type: "writerDrop" | "dropUndo" | "recordDelete"): Action => ({ type, item: "P1.goal.1" });

    it("is marked removed, sent again once a person undid that, and gone once they deleted it (M-10, M-09)", async () => {
        const run = await play(
            world({ pages: [page] }),
            send(),
            about("writerDrop"),
            send(),
            about("dropUndo"),
            send(),
            about("recordDelete"),
            send(),
        );
        expect(failed(run)).toEqual([]);
        expect(reasons(run)).toEqual(["initial", "append", "append", "revoked"]);
        expect(texts(run)[1]).toContain("Removed: [Ingrid: goals: Pier]");
        expect(texts(run)[3]).not.toContain("Mk0012x");
    });
});
