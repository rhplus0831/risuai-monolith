// @vitest-environment node
// Fixed cases of the second hunt for requests other than an ordinary send. All of them pass on the unmutated product.
// Each drives a state that seeds reach seldom or never. Where a case asserts on the recorded request beside the
// judge's verdicts, the judge does not look at that part of the request.
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicControlsR2Requests.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import { isWarm } from "./dynamicDevice/recorder.ts";
import type { Action, CheckVerdict, LoreSeed, Outcome, RequestKind, World } from "./dynamicDevice/types.ts";
import * as harness from "./promptRunnerHarness.ts";
import { type ProviderAnswer, type ProviderRecord, providerState } from "./promptRunnerHarness.ts";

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
const edit: Action = { type: "loreEdit", slot: "L1", text: "Mk0003x grey", marker: "Mk0003x" };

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
const of = ({ trace }: Run, kind: RequestKind) => trace.requests.filter((record) => record.kind === kind);

const respond = Object.getOwnPropertyDescriptor(providerState, "respond")!;
/** Changes what the driver's provider answers; the driver installs its own answers when a sequence starts. */
function answering(change: (record: ProviderRecord, answer: ProviderAnswer | undefined) => ProviderAnswer | undefined) {
    let own: typeof providerState.respond = null;
    Object.defineProperty(providerState, "respond", {
        configurable: true,
        get: () => (record: ProviderRecord) => change(record, own?.(record)),
        set: (next: typeof providerState.respond) => (own = next),
    });
}
afterEach(() => Object.defineProperty(providerState, "respond", respond));

describe("second hunt: requests other than an ordinary send", () => {
    it("another main connection starts its own section while the auxiliary one stays (R-01)", async () => {
        // The driver points the main and the auxiliary slot at the new connection together.
        const patchPreset = harness.patchPreset;
        const spy = vi
            .spyOn(harness, "patchPreset")
            .mockImplementation((kind, id, patch) =>
                patchPreset(
                    kind,
                    id,
                    "subSlot" in patch ? { ...patch, subSlot: { profileId: harness.profileId } } : patch,
                ),
            );
        try {
            const run = await play(world(), [send("L1"), send("L2"), { type: "connection", to: "B" }, send("L2")]);
            expect(failed(run)).toEqual([]);
            expect(of(run, "send").map(({ report }) => report?.action)).toEqual(["compose", "append", "compose"]);
        } finally {
            spy.mockRestore();
        }
    });

    it("a preview after the cache's end shows the compaction a person scheduled (Q-01, R-10)", async () => {
        const run = await play(world(), [
            send("L1"),
            send("L2"),
            { type: "compact", when: "expiry" },
            wait(6),
            { type: "preview" },
            send("L2"),
        ]);
        expect(failed(run)).toEqual([]);
        expect(of(run, "preview")[0].report?.reason).toBe("compact");
    });

    it("a send after a Continue goes on from the section the Continue sent (Q-14)", async () => {
        const run = await play(world(), [send("L1"), edit, { type: "continue" }, send("L2")]);
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.map(({ report }) => report?.patches)).toEqual([0, 1, 2, 0]);
    });

    it("a send after a reroll goes on from the section the reroll sent (Q-14)", async () => {
        const run = await play(world(), [send("L1"), edit, { type: "reroll" }, send("L2")]);
        expect(failed(run)).toEqual([]);
        expect(run.trace.requests.map(({ report }) => report?.patches)).toEqual([0, 1, 2, 0]);
    });

    it("a Continue carries the reply it continues (Q-10)", async () => {
        const run = await play(world(), [send("L1"), { type: "continue" }]);
        expect(failed(run)).toEqual([]);
        // The greeting stands in both.
        const replies = (kind: RequestKind) => of(run, kind)[0].entries.filter(({ role }) => role === "assistant");
        expect(replies("continue")).toHaveLength(replies("send").length + 1);
    });

    it("a streamed Continue stores the report of its own request (T-08)", async () => {
        // The driver switches streaming off when it seeds a world.
        const patchProviders = harness.patchProviders;
        const spy = vi
            .spyOn(harness, "patchProviders")
            .mockImplementation((patch) =>
                patchProviders("useStreaming" in patch ? { ...patch, useStreaming: true } : patch),
            );
        try {
            const run = await play(world(), [send("L1"), edit, { type: "continue" }]);
            expect(failed(run)).toEqual([]);
            expect((of(run, "continue")[0].body as { stream?: boolean }).stream).toBe(true);
            expect(of(run, "continue")[0].report?.action).toBe("append");
        } finally {
            spy.mockRestore();
        }
    });

    it("a question about a past span leaves out lore switched off in the chat (L-12)", async () => {
        const start = world({ lore: [{ ...lore("L1", "Mk0001x", "zephyr"), activation: "always" }] });
        const run = await play(start, [
            send(),
            { type: "loreOff", slot: "L1" },
            { type: "ooc", anchor: 0, via: "preview" },
        ]);
        expect(failed(run)).toEqual([]);
        expect(JSON.stringify(of(run, "oocPreview")[0].entries)).not.toContain("Mk0001x");
    });

    it("a question about a past span ends with the question (Q-03)", async () => {
        const run = await play(world(), [send("L1"), { type: "ooc", anchor: 0, via: "preview" }]);
        expect(failed(run)).toEqual([]);
        const { entries } = of(run, "oocPreview")[0];
        expect(entries.at(-1)?.role).toBe("user");
        expect(entries.at(-1)?.text).not.toContain("(step 1)");
    });

    it("a warm request the provider refuses is the last one of its registration (Q-16)", async () => {
        answering((record, answer) => (isWarm(record) ? { status: 500, json: { error: { message: "no" } } } : answer));
        // Longer, the judge would demand a second warm request: it does not know that one was refused.
        const run = await play(WARMED, [send("L1"), wait(10)]);
        expect(failed(run)).toEqual([]);
        expect(of(run, "warm")).toHaveLength(1);
    });

    it("a reply that read the cache and wrote nothing to it is warmed (Q-16)", async () => {
        answering((_record, answer) => {
            const json = answer?.json as { usage?: Record<string, number> } | undefined;
            return json?.usage
                ? { ...answer, json: { ...json, usage: { ...json.usage, cache_creation_input_tokens: 0 } } }
                : answer;
        });
        const run = await play(WARMED, [send("L1"), wait(6)]);
        expect(failed(run)).toEqual([]);
        expect(of(run, "warm")).toHaveLength(1);
    });

    it("a tool follow-up moves the cache marker to the newest tool result (Q-09)", async () => {
        const run = await play(world({ format: "claude" }), [{ type: "send", keywords: ["L1"], reply: "toolCall" }]);
        expect(failed(run)).toEqual([]);
        const { messages } = of(run, "toolFollowUp")[0].body as { messages: { content: Record<string, unknown>[] }[] };
        const last = messages.at(-1)!.content.at(-1)!;
        expect(last.type).toBe("tool_result");
        expect(last.cache_control).toBeDefined();
    });
});
