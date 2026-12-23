// @vitest-environment node
import { expect, it } from "vitest";
import { runSequence } from "./dynamicDevice/driver.ts";
import type { Action, LoreSeed, PageSeed, RequestRecord, Sequence, Trace, World } from "./dynamicDevice/types.ts";
import { mkdirSync, writeFileSync } from "node:fs";

// The device's driver on fixed sequences, without its reference model: each kind of action shows in the next
// request, and sequences of one file do not reach each other.

const lore = (slot: `L${number}`, marker: string, keyword?: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: keyword ? { keyword } : "always",
    text: `${marker} text`,
    marker,
});
const LORE = [lore("L1", "Mk0001x"), lore("L2", "Mk0002x", "rain"), lore("L3", "Mk0003x", "hail")];
const PAGES: PageSeed[] = [
    {
        slot: "P1",
        title: "Ada",
        kind: "character",
        mode: "always",
        records: [
            { item: "P1.state", part: "currentState", text: "Mk1001x state", marker: "Mk1001x" },
            { item: "P1.goal.1", part: "goal", label: "Pier", text: "Mk1002x goal", marker: "Mk1002x" },
            { item: "P1.fact.1", part: "fact", text: "Mk1003x fact", marker: "Mk1003x" },
            { item: "P1.rel.P2", part: "relationship", to: "P2", text: "Mk1004x bond", marker: "Mk1004x" },
        ],
    },
    {
        slot: "P2",
        title: "Cole",
        kind: "character",
        mode: "always",
        records: [{ item: "P2.state", part: "currentState", text: "Mk2001x state", marker: "Mk2001x" }],
    },
];
const NOTE: PageSeed = {
    slot: "P3",
    title: "Almanac",
    kind: "note",
    mode: "always",
    records: [{ item: "P3.note", part: "note", text: "Mk3001x tides", marker: "Mk3001x" }],
};
const world = (fields: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore: LORE,
    pages: [],
    vars: {},
    ...fields,
});
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });

const out: unknown[] = [];
async function run(name: string, sequence: Sequence, options?: { freshPair?: boolean }) {
    const trace = await runSequence(sequence, options).catch((error) => {
        dump({ name, error: String(error?.stack ?? error).slice(0, 3000) });
        throw error;
    });
    dump({
        name,
        outcomes: trace.outcomes,
        pair: trace.freshPair,
        requests: trace.requests.map(({ body, ...rest }) => ({ ...rest, bodyKeys: Object.keys(body as object) })),
    });
    return trace;
}
function dump(value: unknown) {
    out.push(value);
    mkdirSync("node_modules/.cache/dynamic-device", { recursive: true });
    writeFileSync("node_modules/.cache/dynamic-device/driver.json", JSON.stringify(out, null, 1));
}
const sectionText = ({ entries, section }: RequestRecord) =>
    section
        ? entries
              .slice(section.from, section.to)
              .map(({ text }) => text)
              .join("\n---\n")
        : "";
const allApplied = ({ outcomes }: Trace) => expect(outcomes.filter(({ result }) => result !== "applied")).toEqual([]);

it("records an ordinary send", async () => {
    const trace = await run("send", { world: world(), actions: [send("L2")] });
    allApplied(trace);
    expect(sectionText(trace.requests[0])).toContain("Mk0002x");
});
it("records memory", async () => {
    const trace = await run("memory", { world: world({ pages: [...PAGES, NOTE] }), actions: [send("L2"), send("L3")] });
    allApplied(trace);
});
it("records Claude format with a warm request", async () => {
    const trace = await run("claude", {
        world: world({ format: "claude", warming: true, pages: [...PAGES, NOTE] }),
        actions: [send("L2"), { type: "advance", ms: 320_000 }],
    });
    allApplied(trace);
});
