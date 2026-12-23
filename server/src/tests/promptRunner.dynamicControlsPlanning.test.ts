// @vitest-environment node
// Fixed control cases for the planning and accounting of the dynamic section. The totals are counted by hand: one
// character is one token, and every text here is 12 characters long unless a case says otherwise.
//   pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicControlsPlanning.test.ts
import { describe, expect, it, vi } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judgeWith } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, LoreSeed, World } from "./dynamicDevice/types.ts";
import { DYNAMIC_COMPACTION_PATH, type DynamicCompactionPreview } from "../../../shared/dynamicCompaction.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import * as harness from "./promptRunnerHarness.ts";

const lore = (slot: `L${number}`, marker: string, keyword: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: { keyword },
    text: `${marker} calm`,
    marker,
});
const NO_LIMITS = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false };
const world = (fields: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: NO_LIMITS,
    assumedCacheMinutes: 5,
    lore: [lore("L1", "Mk0001x", "zephyr"), lore("L2", "Mk0002x", "quokka"), lore("L3", "Mk0003x", "vortex")],
    pages: [],
    vars: {},
    credential: "Mk0009x",
    ...fields,
});
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });
const edit = (slot: `L${number}`, marker: string, text = `${marker} calm`): Action => ({
    type: "loreEdit",
    slot,
    text,
    marker,
});

/** The driver writes this lore budget into every character; `World` has no field for another. */
const DRIVER_BUDGET = '"tokenBudget":100000';
/** Runs a list whose every action has to apply, in a character with the given lore budget, and judges it by that. */
async function play(loreBudget: number, start: World, ...actions: Action[]) {
    return playSlowly(0, loreBudget, start, ...actions);
}
/** The same with a provider that takes `replyMs` of virtual time for each reply. In the driver a reply takes none. */
async function playSlowly(replyMs: number, loreBudget: number, start: World, ...actions: Action[]) {
    const real = globalThis.fetch;
    let written = 0;
    let replies = 0;
    let characterId = "";
    globalThis.fetch = async (input, init) => {
        if (replyMs > 0 && String(input instanceof Request ? input.url : input) === harness.providerUrl) {
            replies += 1;
            const answer = await real(input, init);
            vi.setSystemTime(Date.now() + replyMs);
            return answer;
        }
        if (typeof init?.body !== "string" || !init.body.includes(DRIVER_BUDGET)) return real(input, init);
        written += 1;
        characterId = /"chaId":"([^"]+)"/.exec(init.body)?.[1] ?? "";
        return real(input, { ...init, body: init.body.replace(DRIVER_BUDGET, `"tokenBudget":${loreBudget}`) });
    };
    try {
        const trace = await runSequence({ world: start, actions }, { freshPair: false });
        expect(written).toBeGreaterThan(0);
        if (replyMs > 0) expect(replies).toBe(trace.requests.length);
        expect(trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
        return { trace, judgement: judgeWith(trace, { loreBudget }), characterId };
    } finally {
        globalThis.fetch = real;
    }
}
const failed = ({ judgement }: Pick<Run, "judgement">) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, seq, expected, observed }): Partial<CheckVerdict> => ({
            check,
            rule,
            seq,
            expected,
            observed,
        }));
const lastReport = ({ trace }: Pick<Run, "trace">) => {
    const { action, reason } = trace.requests.at(-1)!.report!;
    return { action, reason };
};

describe("the lore budget counts every version still sent once", () => {
    // Send 1 holds L1, L2 and L3 (36). L1 is edited and L2 stops matching, so send 2 would carry: L1's new text and
    // L3, active (12 + 12), L1's old text, superseded (12), and L2, kept while off (12): 48.
    const held = [send("L1", "L2", "L3"), edit("L1", "Mk0011x"), send("L1", "L3")];

    it("continues the section at exactly the limit", async () => {
        const run = await play(48, world(), ...held);
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "append", reason: undefined });
        const text = JSON.stringify(run.trace.requests.at(-1)!.entries);
        for (const marker of ["Mk0001x", "Mk0011x", "Mk0002x", "Mk0003x"]) expect(text).toContain(marker);
    });

    it("composes a new base one token above it", async () => {
        // The new text is 13 characters: 49.
        const over = [held[0], edit("L1", "Mk0011x", "Mk0011x calms"), held[2]];
        const run = await play(48, world(), ...over);
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "rebuild", reason: "budget" });
        const text = JSON.stringify(run.trace.requests.at(-1)!.entries);
        for (const marker of ["Mk0001x", "Mk0002x"]) expect(text).not.toContain(marker);
    });

    it("still counts a version that an earlier update replaced", async () => {
        // Three texts of L1 by the third send, one active and two superseded: 36. The second send carries 24.
        const run = await play(
            35,
            world(),
            send("L1"),
            edit("L1", "Mk0011x"),
            send("L1"),
            edit("L1", "Mk0021x"),
            send("L1"),
        );
        expect(run.trace.requests[1].report).toMatchObject({ action: "append" });
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "rebuild", reason: "budget" });
    });
});

const WAIT: Action = { type: "advance", ms: 320_000 };

describe("a person's compaction", () => {
    it("is carried out by the next send although a preview came between (Q-01)", async () => {
        const run = await play(
            100_000,
            world(),
            send("L1", "L2"),
            send("L1"),
            { type: "compact", when: "now" },
            { type: "preview" },
            send("L1"),
        );
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "rebuild", reason: "compact" });
    });

    it("scheduled for the cache's end is settled by the send after it, even with nothing to leave out (Q-14)", async () => {
        const run = await play(
            100_000,
            world(),
            send("L1"),
            { type: "compact", when: "expiry" },
            WAIT,
            send("L1"),
            edit("L1", "Mk0011x"),
            send("L1"),
            WAIT,
            send("L1"),
        );
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "reuse", reason: undefined });
    });
});

describe("the assumed cache lifetime", () => {
    it("counts from the start of a request whose reply took two minutes (R-15)", async () => {
        // 120 s of reply and 200 s of waiting: 320 s since the request started, past the 300 s assumed.
        const run = await playSlowly(
            120_000,
            100_000,
            world({ policy: { ...NO_LIMITS, onCacheExpiry: true } }),
            send("L1", "L2"),
            { type: "advance", ms: 200_000 },
            send("L1"),
        );
        expect(failed(run)).toEqual([]);
        expect(lastReport(run)).toEqual({ action: "rebuild", reason: "expired" });
    });
});

// Requirement R8, fourth item. The answer of the confirmation route is the whole result: no request differs, so the
// device's judge has nothing to say about it and the case asserts the answer itself.
describe("a compaction confirmed after a memory writer run failed", () => {
    it("is accepted, since a failed run changes nothing the preview showed", async () => {
        const run = await play(100_000, world(), send("L1", "L2"), send("L1"));
        const { characterId } = run;
        const chat = { characterId, chatId: "k" };
        const url = `${DYNAMIC_COMPACTION_PATH}/${characterId}/k`;
        const preview = (await harness.api(url)).body as Extract<DynamicCompactionPreview, { held: true }>;
        expect(preview).toMatchObject({ held: true, estimate: { offLoreTokens: 12 } });

        const runId = `failed-${characterId}`;
        writeMemory(harness.runnerStore, characterId, "k", {
            runs: [{ ...memoryRecords([runId]).runs[0], result: "failed" }],
        });
        const read = await harness.api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ chats: [{ characterId, id: "k" }] }),
        });
        const { revision, data } = read.body.chats[0];
        const reply = data.message.at(-1);
        const receipt = { ...reply.generationInfo, memory: { state: "failed", runId } };
        const op = { op: "patchMessage", id: reply.chatId, set: { generationInfo: receipt } } as ChatOp;
        const patched = await harness.batch({ chats: [{ ...chat, baseRevision: revision, ops: [op] }] });
        expect(patched.status, JSON.stringify(patched.body)).toBe(200);

        const confirmed = await harness.api(DYNAMIC_COMPACTION_PATH, {
            method: "POST",
            body: JSON.stringify({ ...chat, stamp: preview.stamp, when: "now" }),
        });
        expect(confirmed).toMatchObject({ status: 200, body: { outcome: "compacted" } });
    });
});
