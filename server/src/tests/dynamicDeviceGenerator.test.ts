// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
    FACTS_PER_PAGE,
    LONG_WAIT,
    MARKER,
    BOTH_TIERS,
    PINNED_SEEDS,
    RECORDS_MAX,
    TIER_1,
    TIER_2,
    Tracker,
    WARM_WAIT,
    layoutOf,
    project,
    selectionOf,
    sequenceOf,
    withMessageEdits,
} from "./dynamicDevice/generator.ts";
import {
    buildArtifact,
    describeFailure,
    readCase,
    rerunCommand,
    stepsOf,
    writeJson,
} from "./dynamicDevice/artifact.ts";
import { type Execute, type KnownDefect, executeWith, runCase } from "./dynamicDevice/shrink.ts";
import type {
    Action,
    ActionType,
    CheckVerdict,
    RequestKind,
    RequestRecord,
    Sequence,
    Trace,
    World,
} from "./dynamicDevice/types.ts";

// The generator, the shrinking and the artifacts of the dynamic section test device, against a fake runner: no
// server, no request.

const SEEDS = Array.from({ length: 200 }, (_, seed) => seed);
const generated = SEEDS.map((seed) => ({ seed, ...sequenceOf(seed) }));
const typesOf = (sequences: readonly Sequence[]) =>
    new Set(sequences.flatMap(({ actions }) => actions.map(({ type }) => type)));

/** Every text of a sequence with its marker, in the order they appear. */
const versionsOf = ({ world, actions }: Sequence): { marker: string; text: string }[] => [
    ...world.lore,
    ...world.pages.flatMap(({ records }) => records),
    ...actions.flatMap((action): { marker: string; text: string }[] => {
        if (action.type === "recordAdd") return [action.record];
        return "marker" in action ? [action] : [];
    }),
];
/** Values that are a marker and nothing else. */
const bareMarkers = ({ world, actions }: Sequence) => [
    ...Object.values(world.vars),
    ...actions.flatMap((action) => ("value" in action ? [action.value] : [])),
];

/** An action a person does to put the chat back in order, which comes on top of the two changes. */
const repairs = (action: Action) =>
    action.type === "chatRestore" ||
    action.type === "characterRestore" ||
    (action.type === "credential" && action.op === "replace");

describe("generated sequences", () => {
    it("gives the same sequence for the same seed and others for other seeds", () => {
        for (const seed of [0, 7, 4711]) expect(sequenceOf(seed)).toEqual(sequenceOf(seed));
        expect(new Set(generated.map(({ world, actions }) => JSON.stringify({ world, actions }))).size).toBe(200);
    });

    it("sends three to six times with at most two changes before each, or three in a pattern, and ends with a send", () => {
        let patterns = 0;
        for (const { seed, actions } of generated) {
            const sends = actions.flatMap(({ type }, index) => (type === "send" ? [index] : []));
            expect(sends.length, `seed ${seed}`).toBeGreaterThanOrEqual(3);
            expect(sends.length, `seed ${seed}`).toBeLessThanOrEqual(6);
            expect(sends[0], `seed ${seed}`).toBe(0);
            expect(sends.at(-1), `seed ${seed}`).toBe(actions.length - 1);
            sends.slice(1).forEach((at, i) => {
                const between = actions.slice(sends[i] + 1, at);
                const last = between.at(-1);
                const changes = between.length - (last && repairs(last) ? 1 : 0);
                expect(changes, `seed ${seed} before action ${at}`).toBeLessThanOrEqual(3);
                if (changes === 3) patterns += 1;
            });
        }
        expect(patterns).toBeGreaterThan(0);
    });

    it("produces every action of the first tier and none of the second", () => {
        const weighted = Object.entries(TIER_1).flatMap(([type, weight]) => (weight > 0 ? [type] : []));
        expect([...typesOf(generated)].sort()).toEqual([...weighted, "send"].sort());
        for (const { world, actions } of generated) {
            for (const action of actions) {
                // What an answer reports of the cache matters to the cache warmer alone.
                const usage = action.type === "send" && /^(uncached|cacheRead|cacheWrite)$/.test(action.reply);
                if (action.type === "send" && !(world.warming && usage)) {
                    expect(action.reply).toBe("ok");
                }
                if (action.type === "ooc") expect(action.via).toBe("preview");
            }
        }
    });

    it("produces the second tier once its weights are switched on", () => {
        const sequences = SEEDS.map((seed) => sequenceOf(seed, BOTH_TIERS));
        const every = Object.keys(TIER_1).filter(
            (type) => !["seedEvent", "messageEdit", "messageDelete"].includes(type),
        );
        expect([...typesOf(sequences)].sort()).toEqual([...every, "send"].sort());
        const actions = sequences.flatMap((sequence) => sequence.actions);
        expect(actions.some((action) => action.type === "send" && action.reply === "rejected")).toBe(true);
        expect(actions.some((action) => action.type === "ooc" && action.via === "answer")).toBe(true);
    });

    it("puts edits of the chat's messages between the actions of a seed, each about a message still there", () => {
        const sequences = SEEDS.map((seed) => withMessageEdits(sequenceOf(seed, BOTH_TIERS), seed));
        const kinds = typesOf(sequences);
        expect([kinds.has("messageEdit"), kinds.has("messageDelete")]).toEqual([true, true]);
        for (const [seed, { actions }] of sequences.entries()) {
            const live = new Set<number>();
            actions.forEach((action, index) => {
                if (action.type === "send") live.add(index);
                if (action.type === "ooc") expect(live, `seed ${seed}`).toContain(action.anchor);
                if (action.type !== "messageEdit" && action.type !== "messageDelete") return;
                expect(live, `seed ${seed}`).toContain(action.send);
                if (action.type === "messageDelete") live.delete(action.send);
            });
            // What the seed draws stays, but for questions about a message that is gone.
            const drawn = sequenceOf(seed, BOTH_TIERS).actions.filter(({ type }) => type === "send");
            expect(actions.filter(({ type }) => type === "send")).toEqual(drawn);
        }
    });

    it("takes the layout of a sweep from DYNAMIC_LAYOUT", () => {
        expect(layoutOf({})).toBe("front");
        expect(layoutOf({ DYNAMIC_LAYOUT: "shipped" })).toBe("shipped");
        expect(() => layoutOf({ DYNAMIC_LAYOUT: "back" })).toThrow("DYNAMIC_LAYOUT");
    });

    it("gives every version its own marker and a short plain text", () => {
        const whole = new RegExp(`^${MARKER.source}$`);
        for (const sequence of generated) {
            const versions = versionsOf(sequence);
            const markers = [...versions.map(({ marker }) => marker), ...bareMarkers(sequence)].filter(Boolean);
            for (const marker of markers) expect(marker).toMatch(whole);
            expect(new Set(markers).size, `seed ${sequence.seed}`).toBe(markers.length);
            for (const { marker, text } of versions) {
                expect(text.length).toBeLessThanOrEqual(40);
                expect(text).toMatch(new RegExp(`^${marker}( [a-z]+){2}( \\{\\{getvar::mood\\}\\})?$`));
            }
        }
    });

    it("keeps keywords out of every text, name and title, however the words are joined", () => {
        for (const { world, actions } of generated) {
            const keywords = world.lore.flatMap(({ activation }) =>
                activation === "always" ? [] : activation.keyword,
            );
            const titles = [
                ...world.pages.map(({ title }) => title),
                ...actions.flatMap((action) => (action.type === "pageRename" ? action.title : [])),
            ];
            expect(new Set(titles).size).toBe(titles.length);
            const texts = JSON.stringify([
                ...versionsOf({ world, actions }).map(({ text, ...rest }) => [text, "label" in rest && rest.label]),
                ...titles,
                ...world.lore.map(({ comment }) => comment),
                ...actions.flatMap((action) => (action.type === "loreRename" ? action.comment : [])),
            ]).toLowerCase();
            for (const keyword of keywords) expect(texts.replace(/[ ",[\]]/g, "")).not.toContain(keyword);
            const prose = versionsOf({ world, actions }).map(({ text }) => text.toLowerCase());
            for (const title of titles) expect(prose.some((text) => text.includes(title.toLowerCase()))).toBe(false);
        }
    });

    it("keeps to the decidable lore and memory, well under the required memory cap", () => {
        const parts = new Set<string>();
        for (const { seed, world, actions } of generated) {
            expect(world.lore.some(({ activation }) => activation !== "always")).toBe(true);
            for (const entry of world.lore) {
                expect(entry.home).toBe("character");
                if (entry.injectInto) {
                    const target = world.lore.find(({ slot }) => slot === entry.injectInto);
                    expect(target).toMatchObject({ activation: { keyword: expect.any(String) } });
                    expect(target?.injectInto ?? target?.fleeting ?? entry.reads).toBeUndefined();
                }
                expect(entry.reads !== undefined).toBe(entry.text.includes("{{getvar::"));
            }
            const state = new Tracker(world);
            for (const action of actions) {
                state.apply(action);
                const standing = [...state.records.values()].filter(({ deleted }) => !deleted);
                expect(standing.length, `seed ${seed}`).toBeLessThanOrEqual(RECORDS_MAX);
                // Each record's text and label, with room for its name and heading.
                const size = standing.reduce((sum, r) => sum + r.text.length + (r.label?.length ?? 0) * 2 + 35, 0);
                expect(size, `seed ${seed}`).toBeLessThan(1_200);
                for (const slot of state.pages.keys()) {
                    const facts = standing.filter(({ page, part }) => page === slot && part === "fact");
                    expect(facts.length).toBeLessThanOrEqual(FACTS_PER_PAGE);
                }
                for (const { part } of standing) parts.add(part);
            }
            for (const page of world.pages) {
                expect(page.records[0].part).toBe(page.kind === "note" ? "note" : "currentState");
            }
            expect(world.warming && world.format !== "claude").toBe(false);
        }
        expect(parts).toEqual(
            new Set(["currentState", "goal", "condition", "fact", "relationship", "identity", "note"]),
        );
    });

    it("produces only actions whose precondition holds, checked by hand for the common ones", () => {
        for (const { seed, world, actions } of generated) {
            const at = (index: number) => `seed ${seed}, action ${index}`;
            const lore = new Map(world.lore.map(({ slot }) => [slot as string, "on"]));
            const pages = new Map(world.pages.map(({ slot }) => [slot as string, "always"]));
            const records = new Map(world.pages.flatMap((page) => page.records.map(({ item }) => [item, "shown"])));
            let credential = true;
            let connection = "A";
            let { warming } = world;
            actions.forEach((action, index) => {
                switch (action.type) {
                    case "send":
                        expect(credential, at(index)).toBe(true);
                        break;
                    case "ooc":
                        expect(action.anchor, at(index)).toBeLessThan(index);
                        expect(actions[action.anchor].type, at(index)).toBe("send");
                        break;
                    case "loreEdit":
                    case "loreRename":
                        expect(lore.get(action.slot), at(index)).not.toBe("deleted");
                        break;
                    case "loreDelete":
                    case "loreOff":
                        expect(lore.get(action.slot), at(index)).toBe("on");
                        lore.set(action.slot, action.type === "loreOff" ? "off" : "deleted");
                        break;
                    case "loreOn":
                        expect(lore.get(action.slot), at(index)).toBe("off");
                        lore.set(action.slot, "on");
                        break;
                    case "recordAdd":
                        expect(pages.get(action.page), at(index)).toBe("always");
                        expect(records.get(action.record.item) ?? "deleted", at(index)).toBe("deleted");
                        records.set(action.record.item, "shown");
                        break;
                    case "recordEdit":
                    case "recordDelete":
                    case "factHide":
                    case "factShow": {
                        expect(pages.get(action.item.split(".")[0]), at(index)).toBe("always");
                        const was = records.get(action.item);
                        if (action.type === "factShow") expect(was, at(index)).toBe("hidden");
                        else if (action.type === "factHide") expect(was, at(index)).toBe("shown");
                        else expect(["shown", "hidden"], at(index)).toContain(was);
                        if (action.type === "recordDelete") records.set(action.item, "deleted");
                        if (action.type === "factHide") records.set(action.item, "hidden");
                        if (action.type === "factShow") records.set(action.item, "shown");
                        break;
                    }
                    case "pageMode":
                        expect(pages.get(action.page), at(index)).toBe(action.mode === "never" ? "always" : "never");
                        pages.set(action.page, action.mode);
                        break;
                    case "pageTrash":
                        expect(pages.get(action.page), at(index)).not.toMatch(/^trashed/);
                        pages.set(action.page, `trashed ${pages.get(action.page)}`);
                        break;
                    case "pageRestore":
                        expect(pages.get(action.page), at(index)).toMatch(/^trashed/);
                        pages.set(action.page, pages.get(action.page)!.replace("trashed ", ""));
                        break;
                    case "connection":
                        expect(action.to, at(index)).not.toBe(connection);
                        connection = action.to;
                        break;
                    case "warming":
                        expect(world.format, at(index)).toBe("claude");
                        expect(action.on, at(index)).toBe(!warming);
                        warming = action.on;
                        break;
                    case "credential":
                        credential = action.op === "replace";
                        break;
                }
            });
        }
    });

    it("draws every compaction limit, injected lore, a rewritten current state and a wait for all five warm requests", () => {
        const limits = ["patchCount", "itemChanges", "stalePercent", "patchTokens"] as const;
        for (const limit of limits) expect(generated.some(({ world }) => world.policy[limit] !== null)).toBe(true);
        expect(generated.some(({ world }) => world.lore.some(({ injectInto }) => injectInto))).toBe(true);
        expect(generated.some(({ world }) => world.lore.some(({ fleeting }) => fleeting))).toBe(true);
        const rewritten = generated.some(({ actions }) =>
            actions.some(
                (action, index) =>
                    action.type === "recordAdd" &&
                    actions[index - 1].type === "recordDelete" &&
                    action.record.part === "currentState",
            ),
        );
        expect(rewritten).toBe(true);
        expect(generated.some(({ actions }) => actions.some((a) => a.type === "advance" && a.ms === LONG_WAIT))).toBe(
            true,
        );
    });

    it("waits past the first warm request in most sequences with automatic cache refresh", () => {
        const warm = generated.filter(({ world }) => world.warming);
        const waited = warm.filter(({ actions }) =>
            actions.some((action) => action.type === "advance" && action.ms >= WARM_WAIT),
        );
        expect(warm.length).toBeGreaterThan(20);
        expect(waited.length / warm.length).toBeGreaterThan(0.6);
    });
});

describe("the seeds a run covers", () => {
    it("reads one seed, a range or a stored case from the environment, and pinned seeds without any", () => {
        expect(selectionOf({})).toEqual({ seeds: [...PINNED_SEEDS] });
        expect(selectionOf({ DYNAMIC_SEED: "4711" })).toEqual({ seeds: [4711] });
        expect(selectionOf({ DYNAMIC_SEEDS: "4000-4003" })).toEqual({ seeds: [4000, 4001, 4002, 4003] });
        expect(selectionOf({ DYNAMIC_CASE: "/tmp/case.json", DYNAMIC_SEED: "1" })).toEqual({
            casePath: "/tmp/case.json",
        });
        for (const wrong of ["9-3", "x", "1-", "-1"]) expect(() => selectionOf({ DYNAMIC_SEEDS: wrong })).toThrow();
    });

    it("pins seeds that cover both formats, a warm wait, lore and memory withdrawals and a past question", () => {
        const pinned = PINNED_SEEDS.map((seed) => sequenceOf(seed));
        expect(new Set(pinned.map(({ world }) => world.format))).toEqual(new Set(["openai", "claude"]));
        expect(
            pinned.some(
                ({ world, actions }) => world.warming && actions.some((a) => a.type === "advance" && a.ms >= WARM_WAIT),
            ),
        ).toBe(true);
        const types = typesOf(pinned);
        for (const type of ["ooc", "reroll", "preview", "loreEdit", "recordEdit", "advance"] as const) {
            expect(types).toContain(type);
        }
        expect(types.has("loreDelete") || types.has("loreOff")).toBe(true);
        expect((["recordDelete", "factHide", "pageMode", "pageTrash"] as const).some((t) => types.has(t))).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------------------------
// A fake runner: requests follow from the actions, and a planted defect decides the verdicts.

const world: World = {
    format: "claude",
    warming: true,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: true },
    assumedCacheMinutes: 5,
    lore: [
        {
            slot: "L1",
            id: "lore-L1",
            comment: "Entry Pier",
            home: "character",
            activation: "always",
            text: "Mk0001x calm grey",
            marker: "Mk0001x",
        },
        {
            slot: "L2",
            id: "lore-L2",
            comment: "Entry Gate",
            home: "character",
            activation: { keyword: "quokka" },
            text: "Mk0002x old plain",
            marker: "Mk0002x",
        },
    ],
    pages: [
        {
            slot: "P1",
            title: "Ingrid",
            kind: "character",
            mode: "always",
            records: [
                { item: "P1.state", part: "currentState", text: "Mk0003x wide soft", marker: "Mk0003x" },
                { item: "P1.fact.1", part: "fact", text: "Mk0004x north old", marker: "Mk0004x" },
            ],
        },
    ],
    vars: {},
    credential: "Mk0009x",
};
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });

/** Noise around the three actions that matter: a send, the deletion of what it sent, a wait. */
const long: Sequence = {
    world,
    actions: [
        send(),
        { type: "recordEdit", item: "P1.state", text: "Mk0005x small calm", marker: "Mk0005x" },
        send("L2"),
        { type: "loreRename", slot: "L1", comment: "Entry Mill" },
        { type: "ooc", anchor: 2, via: "preview" },
        send("L2"),
        { type: "loreDelete", slot: "L2" },
        { type: "factHide", item: "P1.fact.1" },
        { type: "advance", ms: WARM_WAIT },
        { type: "factShow", item: "P1.fact.1" },
        send(),
        { type: "preview" },
        send(),
    ],
};

const KINDS: Partial<Record<ActionType, RequestKind>> = {
    send: "send",
    reroll: "reroll",
    preview: "preview",
    ooc: "oocPreview",
    advance: "warm",
};
const traceOf = (sequence: Sequence): Trace => {
    const requests = sequence.actions.flatMap((action, index): RequestRecord[] => {
        const kind = KINDS[action.type];
        if (!kind) return [];
        const sent = kind !== "preview" && kind !== "oocPreview";
        return [
            {
                seq: 0,
                action: index,
                kind,
                sent,
                at: index,
                connection: "A",
                url: "",
                headers: {},
                body: {},
                entries: [],
                section: null,
            },
        ];
    });
    requests.forEach((request, seq) => (request.seq = seq));
    const outcomes = sequence.actions.map((_, index) => ({ index, result: "applied" as const, at: index }));
    return { sequence, outcomes, requests };
};

type Judge = (sequence: Sequence, trace: Trace) => CheckVerdict[];
/** Runs through the real joining step, and keeps the sequences it was given. */
function fakeRunner(verdicts: Judge) {
    const ran: Sequence[] = [];
    const options: (boolean | undefined)[] = [];
    const execute: Execute = executeWith(
        async (sequence, runOptions) => {
            ran.push(sequence);
            options.push(runOptions?.freshPair);
            return traceOf(sequence);
        },
        (trace) => ({
            expectations: [],
            required: [],
            verdicts: verdicts(trace.sequence, trace),
            counts: [],
            causeUse: [],
        }),
    );
    return { ran, options, execute };
}

/** Planted: a warm request still holds an entry deleted after it was sent. */
const warmLeak: Judge = ({ actions }, { requests }) =>
    requests.flatMap((request): CheckVerdict[] => {
        const verdict = { check: "scope", seq: request.seq, kind: request.kind, action: request.action } as const;
        if (request.kind !== "warm") return [{ ...verdict, pass: true }];
        const gone = actions.findLastIndex((a, i) => i < request.action && a.type === "loreDelete");
        const slot = gone >= 0 && (actions[gone] as { slot: `L${number}` }).slot;
        const held = slot && actions.slice(0, gone).some((a) => a.type === "send" && a.keywords.includes(slot));
        if (!held) return [{ ...verdict, pass: true }];
        return [{ ...verdict, pass: false, rule: "Q-18", item: slot, expected: "absent", observed: "Mk0002x" }];
    });
const failed = (check: CheckVerdict["check"], kind: RequestKind, action: number, seq = 0): CheckVerdict => ({
    check,
    pass: false,
    seq,
    kind,
    action,
});

describe("shrinking", () => {
    it("finds the shortest sequence and world that fail the same way", async () => {
        const { ran, options, execute } = fakeRunner(warmLeak);
        const { failure } = await runCase(long, execute, { known: [] });
        expect(failure).toMatchObject({
            signature: { check: "scope", rule: "Q-18", kind: "warm" },
            reproduced: true,
            verdict: { seq: 1, action: 2, item: "L2" },
        });
        expect(failure!.sequence.actions).toEqual([
            send("L2"),
            { type: "loreDelete", slot: "L2" },
            { type: "advance", ms: WARM_WAIT },
        ]);
        expect(failure!.sequence.world.lore.map(({ slot }) => slot)).toEqual(["L2"]);
        expect(failure!.sequence.world.pages).toEqual([]);
        expect(failure!.shrink).toEqual({ runs: ran.length - 2, capped: false });
        // Only a sequence that ends with a send can be compared with the same send made anew.
        expect(options).toEqual(ran.map(({ actions }) => actions.at(-1)?.type === "send"));
        // No candidate runs twice; the first two runs are the sequence as given.
        expect(new Set(ran.map((sequence) => JSON.stringify(sequence))).size).toBe(ran.length - 1);
    });

    it("keeps the signature: a shorter sequence that fails otherwise is noted and not followed", async () => {
        // Without a preview another check fails, which the shortest sequences would run into.
        const { execute } = fakeRunner((sequence, trace) => [
            ...warmLeak(sequence, trace),
            ...(sequence.actions.some(({ type }) => type === "preview") ? [] : [failed("tokens", "send", 0)]),
            ...(sequence.actions.length < 3 ? [failed("cache", "send", 0)] : []),
        ]);
        const { failure } = await runCase(long, execute, { known: [] });
        expect(failure!.signature).toEqual({ check: "scope", rule: "Q-18", kind: "warm" });
        expect(failure!.sequence.actions).toHaveLength(3);
        expect(failure!.alsoSeen).toContainEqual({ check: "tokens", rule: null, kind: "send" });
        expect(failure!.alsoSeen).toContainEqual({ check: "cache", rule: null, kind: "send" });
    });

    it("stops at the cap with the best sequence so far", async () => {
        const { ran, execute } = fakeRunner(warmLeak);
        const { failure } = await runCase(long, execute, { known: [], cap: 3 });
        expect(failure!.shrink).toEqual({ runs: 3, capped: true });
        expect(ran).toHaveLength(5);
        expect(failure!.sequence.actions.length).toBeLessThan(long.actions.length);
        expect(warmLeak(failure!.sequence, traceOf(failure!.sequence)).some(({ pass }) => !pass)).toBe(true);
    });

    it("does not shorten a failure that does not come back", async () => {
        let runs = 0;
        const { ran, execute } = fakeRunner((sequence, trace) => (runs++ === 0 ? warmLeak(sequence, trace) : []));
        const { failure } = await runCase(long, execute, { known: [] });
        expect(failure).toMatchObject({ reproduced: false, sequence: long, shrink: { runs: 0, capped: false } });
        expect(ran).toHaveLength(2);
    });

    it("counts a known defect and follows only what it does not explain", async () => {
        const known: KnownDefect[] = [
            { name: "warm lore", signature: { check: "scope", rule: "Q-18", kind: "warm" }, item: /^L/ },
        ];
        const alone = fakeRunner(warmLeak);
        expect(await runCase(long, alone.execute, { known })).toMatchObject({ known: ["warm lore"], failure: null });
        expect(alone.ran).toHaveLength(1);

        // The same signature for a memory record is another defect.
        const both = fakeRunner((sequence, trace) => {
            const hidden = sequence.actions.findIndex(({ type }) => type === "factHide");
            const leak: CheckVerdict = { ...failed("scope", "warm", hidden), rule: "Q-18", item: "P1.fact.1" };
            return [...warmLeak(sequence, trace), ...(hidden >= 0 ? [leak] : [])];
        });
        const result = await runCase(long, both.execute, { known });
        expect(result.known).toEqual(["warm lore"]);
        expect(result.failure!.sequence.actions).toEqual([{ type: "factHide", item: "P1.fact.1" }]);
    });

    it("reports an unlabelled request as an error of the device", async () => {
        const execute = executeWith(
            async (sequence) => {
                const trace = traceOf(sequence);
                trace.requests[0].kind = "unlabelled";
                return trace;
            },
            () => ({ expectations: [], required: [], verdicts: [], counts: [], causeUse: [] }),
        );
        await expect(runCase(long, execute)).rejects.toThrow("Device error: request 0");
    });

    it("moves anchors with their send and drops what lost its ground", () => {
        const without = (...gone: number[]) => project(long, (_, index) => !gone.includes(index)).actions;
        expect(without(0, 1)[2]).toEqual({ type: "ooc", anchor: 0, via: "preview" });
        expect(without(2).some(({ type }) => type === "ooc")).toBe(false);
        // Showing a fact again needs the hiding.
        expect(without(7).some(({ type }) => type === "factShow")).toBe(false);
        expect(without()).toEqual(long.actions);
    });
});

describe("a failure's artifact", () => {
    it("reads as steps, names the requests around the failure and runs again from its file", async () => {
        const directory = mkdtempSync(path.join(os.tmpdir(), "dynamic-device-"));
        onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
        const file = path.join(directory, "seed-12.json");
        const { failure } = await runCase(long, fakeRunner(warmLeak).execute, { known: [] });
        const artifact = buildArtifact(failure!, { seed: 12, commit: "abc", file });
        expect(artifact.steps).toEqual([
            "Start: Claude format, automatic cache refresh on, assumed cache lifetime 5 min, compaction limits: none, compaction after the cache expires off.",
            'Start: lorebook entry L2, keyword "quokka": "Mk0002x old plain".',
            "1. Send a message containing the keyword of L2.",
            "2. Lorebook: delete L2.",
            "3. Wait 5 min 20 s.",
        ]);
        expect(artifact.request).toMatchObject({ seq: 1, kind: "warm" });
        expect(artifact.previous).toMatchObject({ seq: 0, kind: "send" });
        const message = describeFailure(artifact);
        expect(message).toContain("The scope check fails on a warm request for L2 (step 3).");
        expect(message).toContain("Rule Q-18: ");
        expect(message).toContain(rerunCommand(file));

        writeJson(file, artifact);
        const stored = readCase(file);
        expect(stored).toEqual({ seed: 12, sequence: failure!.sequence });
        const again = await runCase(stored.sequence, fakeRunner(warmLeak).execute, { known: [], cap: 0 });
        expect(again.failure!.signature).toEqual(artifact.signature);
    });

    it("has a sentence for every action and marks seeded state", () => {
        const every = SEEDS.flatMap((seed) => stepsOf(sequenceOf(seed, { weights: TIER_2 })));
        for (const step of every) expect(step).toMatch(/^(Start: |\d+\. [A-Z]).*\.$/);
        expect(every.join("\n")).not.toMatch(/undefined|\[object/);
        const seeded: Action = {
            type: "seedEvent",
            item: "event-1",
            sourceAction: 0,
            text: "Mk0009x calm old",
            marker: "Mk0009x",
        };
        expect(stepsOf({ world, actions: [send(), seeded] }).at(-1)).toBe(
            '2. Seeded state, not a user action: event event-1 recorded from the reply of step 1: "Mk0009x calm old".',
        );
        const edits: Action[] = [
            { type: "messageEdit", send: 0, part: "message" },
            { type: "messageEdit", send: 0, part: "reply" },
            { type: "messageDelete", send: 0 },
        ];
        const steps = stepsOf({ world: { ...world, layout: "shipped" }, actions: [send(), ...edits] });
        expect(steps[1]).toMatch(/^Start: the `dynamic` card stands before the last message/);
        expect(steps.slice(-3)).toEqual([
            "2. Edit the message (keep its keywords) of step 1.",
            "3. Edit the reply of step 1.",
            "4. Delete the message of step 1 and its reply.",
        ]);
    });
});
