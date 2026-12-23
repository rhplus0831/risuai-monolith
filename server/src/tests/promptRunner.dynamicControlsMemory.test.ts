// @vitest-environment node
// Fixed control cases of the dynamic section test device for Structured Memory's items: short sequences that pass
// on the product as it is and fail once a named line of it is broken. Each case names that line.
import { expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, RequestRecord, World } from "./dynamicDevice/types.ts";

/** One keyword entry, and one character page whose only record is its current state: no memory is sent in front. */
const WORLD: World = {
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore: [
        {
            slot: "L1",
            id: "lore-L1",
            comment: "Entry L1",
            home: "character",
            activation: { keyword: "zephyr" },
            text: "Mk0001x calm",
            marker: "Mk0001x",
        },
    ],
    pages: [
        {
            slot: "P1",
            title: "Ingrid",
            kind: "character",
            mode: "always",
            records: [{ item: "P1.state", part: "currentState", text: "Mk0011x calm", marker: "Mk0011x" }],
        },
    ],
    vars: {},
    credential: "Mk0009x",
};
const send: Action = { type: "send", keywords: ["L1"], reply: "ok" };
const mode = (to: "always" | "never"): Action => ({ type: "pageMode", page: "P1", mode: to });

const execute = executeWith(runSequence, judge);
/** Runs a list whose every action has to apply. */
async function play(...actions: Action[]) {
    const run = await execute({ world: WORLD, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item }): Partial<CheckVerdict> => ({ check, rule, kind, item }));
const sectionOf = ({ entries, section }: RequestRecord) =>
    entries.slice(section?.from ?? 0, section?.to ?? 0).map(({ text }) => text);

// dynamicPlacement.ts, `patchLead:` in `planDynamicPlacement`. A page can only be made with a text, so the page
// is out of sight until the section holds lore.
it("gives the memory precedence sentence with the first memory item that joins a section of lore only", async () => {
    const run = await play(mode("never"), send, mode("always"), send);
    const [before, joined] = run.trace.requests.map(sectionOf);
    expect(before).toHaveLength(1);
    expect(before[0]).toContain("Mk0001x");
    expect(joined).toHaveLength(2);
    expect(joined[0]).toBe(before[0]);
    expect(joined[1]).toContain("<Update 1>\nUpdated: [Ingrid: currentState]\nMk0011x");
    // What the judge demands by M-30, so that a pass is a verdict and not a cell nobody looked at.
    expect(run.judgement.expectations.map(({ requiredText }) => requiredText.map(({ rule }) => rule))).toEqual([
        [],
        ["M-30"],
        ["M-30"],
    ]);
    expect(failed(run)).toEqual([]);
});

// dynamicItems.ts, `byPerson.some(leaves)` in `sectionStands`. The generator never deletes a current state, so no
// seed reaches this.
it("sends no copy of a current state a person deleted, though they wrote another before the next send", async () => {
    const run = await play(
        send,
        { type: "recordDelete", item: "P1.state" },
        {
            type: "recordAdd",
            page: "P1",
            record: { item: "P1.state", part: "currentState", text: "Mk0012x calm", marker: "Mk0012x" },
        },
        send,
    );
    expect(failed(run)).toEqual([]);
    const again = run.trace.requests[1];
    expect(JSON.stringify(again.entries)).not.toContain("Mk0011x");
    expect(sectionOf(again).join("\n")).toContain("[Ingrid: currentState]\nMk0012x");
    expect(again.report).toMatchObject({ action: "rebuild", reason: "revoked" });
});

// dynamicPlacement.ts, the condition of `currentPoint` in `planDynamicPlacement`. The judge has no check for M-28,
// so the case reads the requests itself.
it("gives the current turn once behind the section, and no older one, while memory shows anything", async () => {
    const run = await play(send, send, { type: "preview" });
    expect(failed(run)).toEqual([]);
    const points = run.trace.requests.map(({ entries, section }) =>
        entries.flatMap(({ text }, index) => (text.startsWith("Current point:") ? [[index - section!.to, text]] : [])),
    );
    expect(points.slice(0, 2)).toEqual([[[0, "Current point: Turn 1."]], [[0, "Current point: Turn 2."]]]);
    // The preview is taken after the second reply.
    expect(points[2]).toEqual([[0, expect.stringMatching(/^Current point: Turn \d\.$/)]]);
});
