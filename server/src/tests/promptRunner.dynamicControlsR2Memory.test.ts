// @vitest-environment node
// Fixed control cases of the dynamic section test device for Structured Memory's items, from the second round of
// planted defects: what the generated sequences do not draw. Each case names the line it is about.
import { expect, it } from "vitest";
// The generator comes first (through `shrink.ts`): fast-check keeps the timers it finds when it loads.
import { executeWith, type Run } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Action, CheckVerdict, World } from "./dynamicDevice/types.ts";

/** One keyword entry, and one character page whose only record is its current state. */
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
const reword = (marker: string): Action => ({ type: "recordEdit", item: "P1.state", text: `${marker} calm`, marker });

/** A second page, and a relationship of the first with it. */
const PAIR: World = {
    ...WORLD,
    pages: [
        {
            ...WORLD.pages[0],
            records: [
                ...WORLD.pages[0].records,
                { item: "P1.rel.P2", part: "relationship", to: "P2", text: "Mk0021x calm", marker: "Mk0021x" },
            ],
        },
        {
            slot: "P2",
            title: "Tobias",
            kind: "character",
            mode: "always",
            records: [{ item: "P2.state", part: "currentState", text: "Mk0031x calm", marker: "Mk0031x" }],
        },
    ],
};

const execute = executeWith(runSequence, judge);
/** Runs a list whose every action has to apply. */
const play = (...actions: Action[]) => playIn(WORLD, ...actions);
async function playIn(world: World, ...actions: Action[]) {
    const run = await execute({ world, actions });
    expect(run.trace.outcomes.filter(({ result }) => result !== "applied")).toEqual([]);
    return run;
}
const failed = ({ judgement }: Run) =>
    judgement.verdicts
        .filter(({ pass }) => !pass)
        .map(({ check, rule, kind, item }): Partial<CheckVerdict> => ({ check, rule, kind, item }));

// dynamicItems.ts, `changes.slice(from)` in `sectionStands`. The generator makes at most two changes between two
// sends, and this takes three.
it("sends no copy of a current state a person reworded, then deleted, then wrote anew before the next send", async () => {
    const run = await play(
        send,
        reword("Mk0012x"),
        { type: "recordDelete", item: "P1.state" },
        {
            type: "recordAdd",
            page: "P1",
            record: { item: "P1.state", part: "currentState", text: "Mk0013x calm", marker: "Mk0013x" },
        },
        send,
    );
    expect(failed(run)).toEqual([]);
    const again = JSON.stringify(run.trace.requests[1].entries);
    expect(again).not.toContain("Mk0011x");
    expect(again).toContain("Mk0013x");
});

// dynamicPlacement.ts, `ownerOf` in `reportDynamicSection`. No check of the device reads `changedMost`, so the case
// looks at the stored report itself.
it("names the memory as what changed most where a memory alone was reworded", async () => {
    const run = await play(send, reword("Mk0012x"), send);
    expect(failed(run)).toEqual([]);
    const { report } = run.trace.requests[1];
    expect(report).toMatchObject({ itemChanges: 1, changedMost: [{ owner: "memory", item: 1 }] });
});

// dynamicItems.ts, `absence(...)` of a relationship in `pageState`. Seeds 0-199 delete one only where something else
// composes the section anew as well.
it("sends no copy of a relationship a person deleted, where nothing else asks for a new base", async () => {
    const run = await playIn(PAIR, send, { type: "recordDelete", item: "P1.rel.P2" }, send);
    expect(failed(run)).toEqual([]);
    const [before, after] = run.trace.requests.map(({ entries }) => JSON.stringify(entries));
    expect(before).toContain("Mk0021x");
    expect(after).not.toContain("Mk0021x");
});

// dynamicItems.ts, `previous.some(...)` in `memoryDynamicPatchLead`: a base of lore only, memory in one update, and a
// change to it in the next.
it("gives the memory precedence sentence once, though a second update changes the memory that joined", async () => {
    const mode = (to: "always" | "never"): Action => ({ type: "pageMode", page: "P1", mode: to });
    const run = await play(mode("never"), send, mode("always"), send, reword("Mk0012x"), send);
    expect(failed(run)).toEqual([]);
    const { entries, report } = run.trace.requests[2];
    expect(report).toMatchObject({ action: "append", patches: 2 });
    expect(JSON.stringify(entries).split("These records are authoritative")).toHaveLength(2);
});

// dynamicItems.ts, the titles `relationshipPart` reads the other page's name from.
it("sends a relationship under the new title once a person renamed the other page", async () => {
    const run = await playIn(PAIR, send, { type: "pageRename", page: "P2", title: "Noemi" }, send);
    expect(failed(run)).toEqual([]);
    const { entries, report } = run.trace.requests[1];
    expect(report).toMatchObject({ action: "append", patches: 1 });
    expect(entries.map(({ text }) => text).join("\n")).toContain("Noemi: Mk0021x calm");
});
